import { parallelPassiveGroupsV2 } from "./motif-passives.js";
import { compareIds } from "../recognize.js";
import type { AutoLayoutOptions, Placement } from "../types.js";
import {
  pinAlignmentTargetsYV2,
  whitespacePullInsV2,
} from "./dc-spine-compaction.js";
import {
  measurePlacementProxyV2,
  placementEscapeBoundsV2,
  placementLabelBoundsV2,
  poseOf,
  preservesMirrorFacingV2,
  rectsOverlap,
  snapToGrid,
} from "./placer-scoring.js";
import type { TopologyState } from "./placer-stages.js";
import type {
  CompiledCircuitIR,
  PlacementCandidateV2,
  StageNodeV2,
} from "./types.js";

export function polishPlacementV2(
  ir: CompiledCircuitIR,
  candidate: PlacementCandidateV2,
  search?: AutoLayoutOptions["search"],
): PlacementCandidateV2 {
  const { grid } = ir;
  const placements = new Map(candidate.placements);
  const pose = (id: string, at = placements.get(id)!) =>
    poseOf(ir.instances.get(id)!, at)!;
  const boundsAt = (id: string, at: Placement) =>
    placementEscapeBoundsV2(pose(id, at), at.position);
  const boxes = new Map(
    [...placements].map(([id, at]) => [id, boundsAt(id, at)]),
  );
  const measure = () =>
    measurePlacementProxyV2(ir, placements, candidate.localRailClusters);
  let best = measure();
  const initialScore = best.score;
  const fixed = new Set(
    [...ir.instances.values()].filter((inst) => inst.fixed).map(({ id }) => id),
  );
  const stackLinks = [...ir.stacks, ...ir.columnAlignmentStacks];
  const stacks = stackLinks.map(({ a, b }) => [a.id, b.id] as const);
  const passiveGroups = parallelPassiveGroupsV2(ir);
  const parallelPassives = new Set(passiveGroups.flat());
  const symmetry = ir.stages.flatMap(({ symmetry }) =>
    symmetry ? [[...symmetry.pairs.flat(), ...symmetry.axis]] : [],
  );
  const clusters = [...(candidate.localRailClusters?.values() ?? [])].flatMap(
    (clusters) =>
      clusters.map((pins) => pins.map(({ instanceId }) => instanceId)),
  );
  const stackMembers = new Set(stacks.flat());
  const constrained = new Set([
    ...fixed,
    ...parallelPassives,
    ...symmetry.flat(),
    ...clusters.flat(),
    ...(candidate.alignedStageRowIds ?? []),
  ]);
  const movable = [...placements.keys()]
    .sort(compareIds)
    .filter(
      (id) =>
        !constrained.has(id) &&
        !["port", "ground", "vdd"].includes(ir.instances.get(id)!.kind),
    );
  const movableSet = new Set(movable);
  const nets = [...ir.nets.values()].filter((net) => !net.isRail);
  const peers = new Map<
    string,
    { id: string; pin: string; peerPin: string }[]
  >();
  for (const net of nets) {
    const terminals = net.terminals.filter(({ instanceId }) =>
      placements.has(instanceId),
    );
    for (const { instanceId: id, pinName: pin } of terminals) {
      if (!movableSet.has(id) || stackMembers.has(id)) continue;
      const other = peers.get(id) ?? [];
      for (const { instanceId, pinName } of terminals) {
        if (id !== instanceId)
          other.push({ id: instanceId, pin, peerPin: pinName });
      }
      peers.set(id, other);
    }
  }
  const degree = new Map<string, Set<string>>();
  for (const net of nets) {
    const ids = new Set(net.terminals.map(({ instanceId }) => instanceId));
    for (const id of ids) {
      const adjacent = degree.get(id) ?? new Set<string>();
      for (const other of ids) if (other !== id) adjacent.add(other);
      degree.set(id, adjacent);
    }
  }
  for (const list of peers.values()) {
    list.sort(
      (a, b) =>
        (degree.get(b.id)?.size ?? 0) - (degree.get(a.id)?.size ?? 0) ||
        compareIds(a.id, b.id) ||
        compareIds(a.pin, b.pin) ||
        compareIds(a.peerPin, b.peerPin),
    );
  }

  // Scoring compares net geometry pairwise. Budget fewer trials on denser inputs.
  const terminalCount = nets.reduce(
    (sum, net) => sum + net.terminals.length,
    0,
  );
  const budget = Math.max(
    32,
    Math.min(96, Math.floor(4800 / Math.max(1, terminalCount))),
  );
  let evaluations = 0;
  const canTry = () =>
    !search?.signal?.aborted &&
    (search?.deadline === undefined || Date.now() < search.deadline);
  const tryMove = (moves: ReadonlyMap<string, Placement>, compact = false) => {
    if (evaluations >= budget || !moves.size || !canTry()) return;
    evaluations++;
    const next = new Map([...moves].map(([id, at]) => [id, boundsAt(id, at)]));
    for (const [id, box] of next) {
      const previous = placements.get(id)!;
      const move = moves.get(id)!;
      for (const [other, prior] of boxes) {
        if (other === id || !rectsOverlap(box, next.get(other) ?? prior, grid))
          continue;
        const peer = moves.get(other);
        if (!peer) return;
        const peerBefore = placements.get(other)!;
        // A rigid move retains clearance already established within a column.
        if (
          move.rotation !== previous.rotation ||
          move.mirror !== previous.mirror ||
          peer.rotation !== peerBefore.rotation ||
          peer.mirror !== peerBefore.mirror ||
          move.position.x - previous.position.x !==
            peer.position.x - peerBefore.position.x ||
          move.position.y - previous.position.y !==
            peer.position.y - peerBefore.position.y
        )
          return;
      }
    }

    const previous = [...moves.keys()].map(
      (id) => [id, placements.get(id)!] as const,
    );
    for (const [id, at] of moves) placements.set(id, at);
    const score = measure();
    if (
      score.score < best.score &&
      (!compact ||
        (score.sigCross <= best.sigCross &&
          score.railCross <= best.railCross &&
          score.bodyCrossPen <= best.bodyCrossPen &&
          score.wireEst <= best.wireEst))
    ) {
      best = score;
      for (const [id, bounds] of next) boxes.set(id, bounds);
    } else {
      for (const [id, at] of previous) placements.set(id, at);
    }
  };

  const translated = (ids: readonly string[], axis: "x" | "y", delta: number) =>
    ids.map((id) => {
      const at = placements.get(id)!;
      return [
        id,
        {
          ...at,
          position: { ...at.position, [axis]: at.position[axis] + delta },
        },
      ] as const;
    });
  const columns = ir.stages.flatMap((stage) =>
    stage.columns.flatMap(({ members }) => {
      const ids = members.filter((id) => placements.has(id));
      return ids.length ? [{ ids, stage }] : [];
    }),
  );
  const columnMembers = new Set(columns.flatMap(({ ids }) => ids));
  const orderedColumns = [
    ...columns,
    ...movable
      .filter((id) => !columnMembers.has(id))
      .map((id) => ({ ids: [id], stage: undefined })),
  ];
  const colX = ({ ids }: (typeof orderedColumns)[number]) =>
    Math.min(...ids.map((id) => placements.get(id)!.position.x));
  const stackSafe = (ids: readonly string[]) =>
    stacks.every(([a, b]) => ids.includes(a) === ids.includes(b));

  const canShiftColumn = ({ ids }: (typeof orderedColumns)[number]) =>
    ids.every((id) => movableSet.has(id)) && stackSafe(ids);
  const columnBounds = ({ ids }: (typeof orderedColumns)[number]) => {
    const members = ids.map((id) => boxes.get(id)!);
    return {
      left: Math.min(...members.map((box) => box.x)),
      right: Math.max(...members.map((box) => box.x + box.width)),
      top: Math.min(...members.map((box) => box.y)),
      bottom: Math.max(...members.map((box) => box.y + box.height)),
    };
  };

  // Move each matched column as a unit. The reflected pair keeps its
  // midpoint while stack and rail-cluster contacts keep their relative X.
  const inwardBudget = Math.floor(budget / 3);
  const horizontalGroups = [...clusters, ...passiveGroups];
  for (const stage of ir.stages) {
    if (!stage.symmetry || !canTry() || evaluations >= inwardBudget) continue;
    const [group] = columnGroups(
      ir,
      stage,
      stage.columns.map((_, i) => i),
    );
    if (!group) continue;
    for (const [a, b] of group.partners) {
      if (evaluations >= inwardBudget || !canTry()) break;
      const left = stage.columns[a]!.members;
      const right = stage.columns[b]!.members;
      const stationary = [...left, ...right].some(
        (id) =>
          !placements.has(id) ||
          fixed.has(id) ||
          stage.symmetry?.axis.includes(id),
      );
      if (
        stationary ||
        !stackSafe(left) ||
        !stackSafe(right) ||
        horizontalGroups.some((ids) =>
          [left, right].some(
            (column) =>
              ids.some((id) => column.includes(id)) &&
              !ids.every((id) => column.includes(id)),
          ),
        )
      )
        continue;
      const anchors = stage.symmetry.pairs.filter(
        ([l, r]) => left.includes(l) && right.includes(r),
      );
      const spans = anchors.map(
        ([l, r]) =>
          placements.get(r)!.position.x - placements.get(l)!.position.x,
      );
      const inward = Math.sign(spans[0]!);
      for (const steps of [3, 2, 1]) {
        if (evaluations >= inwardBudget || !canTry()) break;
        const delta = steps * grid * inward;
        if (spans.some((span) => span * inward <= 2 * Math.abs(delta)))
          continue;
        const before = best;
        tryMove(
          new Map([
            ...translated(left, "x", delta),
            ...translated(right, "x", -delta),
          ]),
          true,
        );
        if (best !== before) break;
      }
    }
  }

  for (let sweep = 0; sweep < 2 && evaluations < budget && canTry(); sweep++) {
    const before = best.score;
    const sweepEnd = sweep === 0 ? Math.ceil(budget / 2) : budget;
    orderedColumns.sort((a, b) => colX(a) - colX(b));
    const swapEnd = evaluations + Math.floor((sweepEnd - evaluations - 2) / 2);
    for (const [i, a] of orderedColumns.entries()) {
      if (evaluations >= swapEnd) break;
      if (!canShiftColumn(a)) continue;
      const neighbors = orderedColumns
        .slice(i + 1)
        .filter(
          (b, offset) => offset === 0 || (a.stage && a.stage === b.stage),
        );
      for (const b of neighbors) {
        if (evaluations >= swapEnd) break;
        if (!canShiftColumn(b)) continue;
        if (a.ids.length === 1 && b.ids.length === 1) {
          const left = a.ids[0]!;
          const right = b.ids[0]!;
          const l = ir.instances.get(left)!;
          const r = ir.instances.get(right)!;
          if (
            (l.deviceClass ?? l.kind) !== (r.deviceClass ?? r.kind) ||
            placements.get(left)!.position.y !==
              placements.get(right)!.position.y
          )
            continue;
        }
        const delta = colX(b) - colX(a);
        if (delta)
          tryMove(
            new Map([
              ...translated(a.ids, "x", delta),
              ...translated(b.ids, "x", -delta),
            ]),
          );
      }
    }

    // Current column order is used by the shared mirror-facing constraint.
    const state = {
      colOrders: ir.stages.map(({ columns }) =>
        columns
          .map((_, i) => i)
          .sort(
            (a, b) =>
              Math.min(
                ...columns[a]!.members.map(
                  (id) => placements.get(id)?.position.x ?? Infinity,
                ),
              ) -
              Math.min(
                ...columns[b]!.members.map(
                  (id) => placements.get(id)?.position.x ?? Infinity,
                ),
              ),
          ),
      ),
      poseIndex: new Map(
        movable.map((id) => [
          id,
          ir.instances.get(id)!.poses.indexOf(pose(id)),
        ]),
      ),
    };
    for (const id of movable) {
      if (evaluations >= sweepEnd - 2 || !canTry()) break;
      const inst = ir.instances.get(id)!;
      const current = pose(id);
      const at = placements.get(id)!;
      const stacked = stackMembers.has(id);
      const gate = inst.channel?.gate;
      const gateNet = gate && ir.logicalRoles.pinNet(id, gate);
      const drivenGate =
        !!gateNet &&
        (ir.logicalRoles.byNet.get(gateNet) === "input" ||
          nets.some(
            (net) =>
              net.logicalNetId === gateNet &&
              net.terminals.some(({ instanceId, pinName, role }) => {
                const peer = ir.instances.get(instanceId);
                return (
                  instanceId !== id &&
                  (role.includes("output") ||
                    (peer?.kind === "port" && net.role !== "output") ||
                    !!peer?.conductingChannel?.includes(pinName))
                );
              }),
          ));
      if (stacked && (!drivenGate || !inst.conductingChannel)) continue;
      const stackPins = stackLinks.flatMap(({ a, b }) =>
        a.id === id ? [a.pin.name] : b.id === id ? [b.pin.name] : [],
      );
      for (const option of inst.poses) {
        if (evaluations >= sweepEnd - 2) break;
        if (
          option === current ||
          option.rotation !== current.rotation ||
          (inst.conductingChannel ?? []).some(
            (name) =>
              option.pinOffsets.get(name)?.outward.y !==
              current.pinOffsets.get(name)?.outward.y,
          ) ||
          !preservesMirrorFacingV2(ir, state, id, option)
        )
          continue;
        const first = stackPins[0];
        const dx = first
          ? current.pinOffsets.get(first)!.contact.x -
            option.pinOffsets.get(first)!.contact.x
          : 0;
        if (
          snapToGrid(dx, grid) !== dx ||
          stackPins.some((name) => {
            const before = current.pinOffsets.get(name);
            const after = option.pinOffsets.get(name);
            return (
              !before ||
              !after ||
              after.contact.x + dx !== before.contact.x ||
              after.contact.y !== before.contact.y
            );
          })
        )
          continue;
        tryMove(
          new Map([
            [
              id,
              {
                ...at,
                mirror: option.mirror,
                position: { x: at.position.x + dx, y: at.position.y },
              },
            ],
          ]),
        );
      }
      if (stacked) continue;
      const own = pose(id);
      const connected = (peers.get(id) ?? []).flatMap((peer) => {
        const a = own.pinOffsets.get(peer.pin);
        const b = pose(peer.id).pinOffsets.get(peer.peerPin);
        if (!a?.visible || !b?.visible) return [];
        const position = placements.get(peer.id)!.position;
        return [
          {
            x: position.x + b.contact.x - a.contact.x,
            y: position.y + b.contact.y - a.contact.y,
          },
        ];
      });
      for (const target of pinAlignmentTargetsYV2(connected, grid)) {
        if (evaluations >= sweepEnd - 2 || !canTry()) break;
        const delta = target - placements.get(id)!.position.y;
        if (delta) tryMove(new Map(translated([id], "y", delta)));
      }
      const targetX = connected[0]?.x;
      if (
        targetX !== undefined &&
        evaluations < sweepEnd - 2 &&
        snapToGrid(targetX, grid) === targetX
      ) {
        const delta = targetX - placements.get(id)!.position.x;
        if (delta) tryMove(new Map(translated([id], "x", delta)));
      }
    }

    // Rigidly align movable multi-device columns vertically to eliminate
    // inter-stage Z-jogs while keeping internal stacks intact.
    for (const col of orderedColumns) {
      if (evaluations >= sweepEnd - 2 || !canTry()) break;
      if (col.ids.length < 2 || !canShiftColumn(col)) continue;
      const colSet = new Set(col.ids);
      const deltas: number[] = [];
      for (const net of nets) {
        const inside = net.terminals.filter(
          (t) => colSet.has(t.instanceId) && placements.has(t.instanceId),
        );
        const outside = net.terminals.filter(
          (t) => !colSet.has(t.instanceId) && placements.has(t.instanceId),
        );
        if (!inside.length || !outside.length) continue;
        for (const a of inside) {
          const pa = pose(a.instanceId).pinOffsets.get(a.pinName);
          if (!pa?.visible) continue;
          const ay = placements.get(a.instanceId)!.position.y + pa.contact.y;
          for (const b of outside) {
            const pb = pose(b.instanceId).pinOffsets.get(b.pinName);
            if (!pb?.visible) continue;
            const by = placements.get(b.instanceId)!.position.y + pb.contact.y;
            const dy = snapToGrid(by - ay, grid);
            if (dy !== 0 && Math.abs(dy) <= 12 * grid) deltas.push(dy);
          }
        }
      }
      if (!deltas.length) continue;
      const freq = new Map<number, number>();
      for (const dy of deltas) freq.set(dy, (freq.get(dy) ?? 0) + 1);
      const topDeltas = [...freq.entries()]
        .sort((a, b) => b[1] - a[1] || Math.abs(a[0]) - Math.abs(b[0]))
        .slice(0, 2)
        .map(([dy]) => dy);
      for (const dy of topDeltas) {
        if (evaluations >= sweepEnd - 2 || !canTry()) break;
        tryMove(new Map(translated(col.ids, "y", dy)));
      }
    }

    // A neighboring column can have a clear corridor even when unrelated
    // devices in other rows prevent a cut across the full drawing.
    orderedColumns.sort((a, b) => colX(a) - colX(b));
    for (
      let i = 1;
      i < orderedColumns.length && evaluations < sweepEnd - 2;
      i++
    ) {
      const left = orderedColumns[i - 1]!;
      const right = orderedColumns[i]!;
      const a = columnBounds(left);
      const b = columnBounds(right);
      if (a.bottom <= b.top || b.bottom <= a.top) continue;
      const delta = Math.floor((b.left - a.right - 3 * grid) / grid) * grid;
      if (delta <= 0) continue;
      if (canShiftColumn(right))
        tryMove(new Map(translated(right.ids, "x", -delta)), true);
      else if (canShiftColumn(left))
        tryMove(new Map(translated(left.ids, "x", delta)), true);
    }

    for (const axis of ["x", "y"] as const) {
      if (evaluations >= sweepEnd) break;
      const axisEnd = axis === "x" ? sweepEnd - 1 : sweepEnd;
      for (const move of whitespacePullInsV2(axis, grid, boxes, fixed, [
        ...stacks,
        ...passiveGroups,
        ...clusters,
        ...symmetry,
        ...(axis === "x" ? columns.map(({ ids }) => ids) : []),
      ])) {
        if (evaluations >= axisEnd) break;
        const current = best;
        tryMove(new Map(translated(move.ids, axis, move.delta)), true);
        if (best !== current) break;
      }
    }
    if (before === best.score) break;
  }
  if (best.score === initialScore) return candidate;
  return {
    ...candidate,
    placements,
    proxyEnergy: best.score,
    reservedLabelBoxes: [...placements].flatMap(
      ([id, at]) =>
        placementLabelBoundsV2(ir.instances.get(id)!, pose(id), at.position) ??
        [],
    ),
  };
}

function columnGroups(
  ir: CompiledCircuitIR,
  stage: StageNodeV2,
  order: readonly number[],
) {
  const fixed = (idx: number) =>
    stage.columns[idx]!.members.some((id) => ir.instances.get(id)?.fixed);
  if (!stage.symmetry) {
    const groups: { left: number[]; partners: Map<number, number> }[] = [];
    let left: number[] = [];
    for (const index of order) {
      if (fixed(index)) {
        left = [];
        continue;
      }
      if (!left.length) groups.push({ left, partners: new Map() });
      left.push(index);
    }
    return groups;
  }

  if (stage.symmetry.tailSubpairs?.length) return [];
  const columnOf = new Map(
    stage.columns.flatMap(({ members }, index) =>
      members.map((id) => [id, index] as const),
    ),
  );
  const partners = new Map<number, number>();
  const reverse = new Map<number, number>();
  for (const [left, right] of stage.symmetry.pairs) {
    const l = columnOf.get(left)!;
    const r = columnOf.get(right)!;
    if (l === r || fixed(l) || fixed(r)) continue;
    if (
      (partners.has(l) && partners.get(l) !== r) ||
      (reverse.has(r) && reverse.get(r) !== l)
    )
      return [];
    partners.set(l, r);
    reverse.set(r, l);
  }
  return [{ left: order.filter((index) => partners.has(index)), partners }];
}

function columnBarycenters(
  ir: CompiledCircuitIR,
  candidate: PlacementCandidateV2,
  stage: StageNodeV2,
) {
  const columnOf = new Map(
    stage.columns.flatMap(({ members }, index) =>
      members.map((id) => [id, index] as const),
    ),
  );
  const sums = stage.columns.map(() => ({ sum: 0, count: 0 }));
  for (const net of ir.nets.values()) {
    if (net.isRail) continue;
    const pins = net.terminals.flatMap(({ instanceId, pinName }) => {
      const at = candidate.placements.get(instanceId);
      const pose = at && poseOf(ir.instances.get(instanceId)!, at);
      const pin = pose && pose.pinOffsets.get(pinName);
      if (!at || !pin?.visible) return [];
      return [
        { column: columnOf.get(instanceId), x: at.position.x + pin.contact.x },
      ];
    });
    for (const { column } of pins) {
      if (column === undefined) continue;
      const peers = pins.filter((pin) => pin.column !== column);
      if (!peers.length) continue;
      const entry = sums[column]!;
      entry.sum += peers.reduce((sum, pin) => sum + pin.x, 0) / peers.length;
      entry.count++;
    }
  }
  return sums.map(({ sum, count }) => (count ? sum / count : undefined));
}

/** Score pin spans and their vertical endpoint order on each realized trial. */
export function polishColumnOrderV2(
  ir: CompiledCircuitIR,
  initial: { state: TopologyState; candidate: PlacementCandidateV2 },
  realize: (state: TopologyState) => PlacementCandidateV2,
  search?: AutoLayoutOptions["search"],
): typeof initial {
  let best = initial;
  // Full realization and pairwise net scoring dominate each trial.
  let trials = ir.instances.size > 35 ? 8 : 16;
  let reinsertionTrials = 12;
  const canTry = () =>
    trials > 0 &&
    !search?.signal?.aborted &&
    (search?.deadline === undefined || Date.now() < search.deadline);
  for (const stageIndex of best.state.stageOrder) {
    if (!canTry()) break;
    const stage = ir.stages[stageIndex]!;
    for (const { left, partners } of columnGroups(
      ir,
      stage,
      best.state.colOrders[stageIndex]!,
    )) {
      const order = best.state.colOrders[stageIndex]!;
      if (left.length < 2 || !canTry()) continue;
      const barycenters = columnBarycenters(ir, best.candidate, stage);
      const right = [...left]
        .reverse()
        .flatMap((index) => partners.get(index) ?? []);
      let current = left;
      const tryOrder = (next: number[], reinsertion = false) => {
        if (!canTry() || next.every((index, i) => index === current[i])) return;
        const replacements = new Map(left.map((index, i) => [index, next[i]!]));
        right.forEach((index, i) =>
          replacements.set(index, partners.get(next[next.length - 1 - i]!)!),
        );
        const colOrders = [...best.state.colOrders];
        colOrders[stageIndex] = order.map(
          (index) => replacements.get(index) ?? index,
        );
        const state = { ...best.state, colOrders };
        if (reinsertion) reinsertionTrials--;
        else trials--;
        const candidate = realize(state);
        if (candidate.proxyEnergy < best.candidate.proxyEnergy) {
          best = { state, candidate };
          current = next;
        }
      };

      if (left.every((index) => barycenters[index] !== undefined)) {
        tryOrder([...left].sort((a, b) => barycenters[a]! - barycenters[b]!));
      }
      const adjacentTrials = Math.min(left.length - 1, Math.ceil(trials / 2));
      for (let i = 0; i < adjacentTrials && canTry(); i++) {
        const next = [...current];
        [next[i], next[i + 1]] = [next[i + 1]!, next[i]!];
        tryOrder(next);
      }
      if (!stage.symmetry && stage.columns.length <= 10) {
        for (
          let span = 2;
          span < left.length && canTry() && reinsertionTrials;
          span++
        ) {
          for (
            let i = 0;
            i + span < left.length && canTry() && reinsertionTrials;
            i++
          ) {
            const j = i + span;
            for (const [from, to] of [
              [i, j],
              [j, i],
            ] as const) {
              if (!canTry() || !reinsertionTrials) break;
              const next = [...current];
              const [column] = next.splice(from, 1);
              next.splice(to, 0, column!);
              tryOrder(next, true);
            }
          }
        }
      }
      for (let span = left.length; span >= 3 && canTry(); span--) {
        for (let i = 0; i + span <= left.length && canTry(); i++) {
          tryOrder([
            ...current.slice(0, i),
            ...current.slice(i, i + span).reverse(),
            ...current.slice(i + span),
          ]);
        }
      }
    }
  }
  return best;
}
