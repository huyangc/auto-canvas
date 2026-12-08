import { parallelPassiveGroupsV2 } from "./motif-passives.js";
import { reflectOrientation, type Point } from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { compareIds } from "../recognize.js";
import type { AutoLayoutOptions, Placement } from "../types.js";
import {
  deriveEffectiveRails,
  deriveLogicalNetRolesV2,
  isMarkerV2,
} from "./energy-device-roles.js";
import { enclosedSignalPortsV2 } from "./energy-envelope.js";
import {
  countGeometricBendsV2,
  extractRouteGeometryPairs,
} from "./energy-routing.js";
import { countPinDeparturesV2 } from "./energy-wire-cost.js";
import {
  buildMergedNetWires,
  buildSubdividedWireGraph,
  collectNetPairCrossings,
  mergedNetSegments,
  properCrossingHit,
} from "./energy-wire-merge.js";
import { compareEnergyV2, computeEnergyV2 } from "./energy.js";
import { emitAndPolishLayoutV2, type EmitOutcomeV2 } from "./label-and-emit.js";
import type { MarkerAnchorV2 } from "./marker-anchors.js";
import { routeLayoutV2 } from "./pathfinder-router.js";
import { oppositePortSeatV2 } from "./port-perimeter.js";
import { pushedOutPortSeatV2 } from "./port-seats.js";
import { portNet } from "./port-topology.js";
import { hasAlignedBlockFlowV2 } from "./placer-pin-alignment.js";
import {
  placementEscapeBoundsV2,
  placementLabelBoundsV2,
  poseOf,
  rectsOverlap,
  scorePlacementProxyV2,
  snapToGrid,
} from "./placer-scoring.js";
import type {
  CompiledCircuitIR,
  CompiledNetV2,
  EnergyBreakdownV2,
  PlacementCandidateV2,
  RoutedLayoutV2,
} from "./types.js";

interface EvaluatedLayoutV2 {
  routed: RoutedLayoutV2;
  outcome: EmitOutcomeV2;
  energy: EnergyBreakdownV2;
}

const pointKey = ({ x, y }: Point) => `${x},${y}`;

function measureTrouble(
  document: EmitOutcomeV2["finalDocument"],
  resolver: SymbolResolver,
  hasCrossings: boolean,
) {
  const pairs = extractRouteGeometryPairs(document, resolver);
  const nets = [...buildMergedNetWires(pairs)].map(([id, wires]) => {
    const nodes = buildSubdividedWireGraph(wires);
    const netPairs = pairs.filter(({ logicalNet }) => logicalNet === id);
    const baseIds = new Set(netPairs.map(({ netId }) => netId));
    const departures = countPinDeparturesV2(
      {
        ...document,
        routes: document.routes.filter(({ netId }) => baseIds.has(netId)),
      },
      resolver,
    );
    return {
      id,
      nodes,
      byPoint: new Map(nodes.map((node) => [pointKey(node.point), node])),
      segments: mergedNetSegments(wires),
      crossings: new Set<string>(),
      crossedNets: new Set<string>(),
      corners:
        countGeometricBendsV2(document, resolver, netPairs) +
        departures.tangential +
        departures.sideways,
    };
  });
  if (hasCrossings) {
    for (const [index, a] of nets.entries()) {
      for (const b of nets.slice(index + 1)) {
        const record = (
          hit: NonNullable<ReturnType<typeof properCrossingHit>>,
        ) => {
          const key = hit.exactKey ?? pointKey(hit.pt);
          a.crossings.add(key);
          b.crossings.add(key);
          a.crossedNets.add(b.id);
          b.crossedNets.add(a.id);
        };
        for (const [a0, a1] of a.segments) {
          for (const [b0, b1] of b.segments) {
            const hit = properCrossingHit(a0, a1, b0, b1);
            if (hit) record(hit);
          }
        }
        collectNetPairCrossings(
          a.nodes,
          a.segments,
          b.nodes,
          b.segments,
          record,
        );
      }
    }
  }
  return new Map(nets.map((net) => [net.id, net]));
}

function branchBends(
  net: ReturnType<typeof measureTrouble> extends Map<string, infer Net>
    ? Net
    : never,
  contact: Point,
  outward: Point,
  terminals: ReadonlySet<string>,
): number {
  const start = net.byPoint.get(pointKey(contact));
  if (!start) return 0;
  let bends = 0;
  for (const first of start.nbrs) {
    let before = start.point;
    let here = first;
    let direction = outward;
    const seen = new Set([pointKey(before)]);
    while (true) {
      const key = pointKey(here);
      const step = { x: here.x - before.x, y: here.y - before.y };
      if (
        direction.x * step.y !== direction.y * step.x ||
        direction.x * step.x + direction.y * step.y < 0
      )
        bends++;
      const node = net.byPoint.get(key);
      if (
        !node ||
        node.nbrs.length !== 2 ||
        terminals.has(key) ||
        seen.has(key)
      )
        break;
      seen.add(key);
      const next = node.nbrs.find(
        (point) => pointKey(point) !== pointKey(before),
      )!;
      direction = step;
      before = here;
      here = next;
    }
  }
  return bends;
}

function worldPin(
  ir: CompiledCircuitIR,
  candidate: PlacementCandidateV2,
  id: string,
  name: string,
) {
  const at = candidate.placements.get(id);
  const pin = at && poseOf(ir.instances.get(id)!, at)?.pinOffsets.get(name);
  if (!at || !pin?.visible) return;
  return {
    contact: {
      x: at.position.x + pin.contact.x,
      y: at.position.y + pin.contact.y,
    },
    outward: pin.outward,
  };
}

function perturbation(
  ir: CompiledCircuitIR,
  candidate: PlacementCandidateV2,
  moves: ReadonlyMap<string, Placement>,
  rigidGroups: readonly (readonly string[])[] = [],
): PlacementCandidateV2 | undefined {
  const placements = new Map(candidate.placements);
  for (const [id, at] of moves) placements.set(id, at);
  const boxes = [...placements].flatMap(([id, at]) => {
    const pose = poseOf(ir.instances.get(id)!, at);
    return pose
      ? [{ id, box: placementEscapeBoundsV2(pose, at.position) }]
      : [];
  });
  for (const a of boxes) {
    if (!moves.has(a.id)) continue;
    if (
      boxes.some(
        (b) =>
          b.id !== a.id &&
          !rigidGroups.some(
            (group) => group.includes(a.id) && group.includes(b.id),
          ) &&
          rectsOverlap(a.box, b.box, ir.grid),
      )
    )
      return;
  }
  return {
    ...candidate,
    placements,
    reservedLabelBoxes: [...placements].flatMap(([id, at]) => {
      const inst = ir.instances.get(id)!;
      const pose = poseOf(inst, at);
      return (pose && placementLabelBoundsV2(inst, pose, at.position)) ?? [];
    }),
    proxyEnergy: scorePlacementProxyV2(
      ir,
      placements,
      candidate.localRailClusters,
    ),
  };
}

function* relocationSeats(
  ir: CompiledCircuitIR,
  candidate: PlacementCandidateV2,
  id: string,
  nets: readonly CompiledNetV2["terminals"][],
) {
  const current = candidate.placements.get(id)!;
  const inst = ir.instances.get(id)!;
  const peers = nets.flatMap((pins) => {
    const own = pins.filter(({ instanceId }) => instanceId === id);
    return own.flatMap(({ pinName }) =>
      pins.flatMap((peer) => {
        if (peer.instanceId === id) return [];
        const pin = worldPin(ir, candidate, peer.instanceId, peer.pinName);
        return pin ? [{ pinName, point: pin.contact }] : [];
      }),
    );
  });
  if (!peers.length) return;
  const median = (values: number[]) => {
    values.sort((a, b) => a - b);
    return (
      (values[Math.floor((values.length - 1) / 2)]! +
        values[Math.floor(values.length / 2)]!) /
      2
    );
  };
  const seatsByAxis = new Map<
    boolean,
    { placement: Placement; distance: number }[]
  >();
  for (const pose of inst.poses) {
    const pins = [...pose.pinOffsets.values()].filter(({ visible }) => visible);
    if (pins.length !== 2) continue;
    const [a, b] = pins;
    const horizontal =
      Math.abs(a!.contact.x - b!.contact.x) >
      Math.abs(a!.contact.y - b!.contact.y);
    const targets = peers.map(({ pinName, point }) => {
      const pin = pose.pinOffsets.get(pinName)!.contact;
      return { x: point.x - pin.x, y: point.y - pin.y };
    });
    const center = {
      x: snapToGrid(median(targets.map(({ x }) => x)), ir.grid),
      y: snapToGrid(median(targets.map(({ y }) => y)), ir.grid),
    };
    const box = placementEscapeBoundsV2(pose, { x: 0, y: 0 });
    const dx = Math.ceil(box.width / ir.grid) + 1;
    const dy = Math.ceil(box.height / ir.grid) + 1;
    const seats = seatsByAxis.get(horizontal) ?? [];
    seatsByAxis.set(horizontal, seats);
    for (const [x, y] of [
      [0, 0],
      [-dx, 0],
      [dx, 0],
      [0, -dy],
      [0, dy],
      [-2 * dx, 0],
      [2 * dx, 0],
      [0, -2 * dy],
      [0, 2 * dy],
    ] as const) {
      const position = { x: center.x + x * ir.grid, y: center.y + y * ir.grid };
      if (
        position.x === current.position.x &&
        position.y === current.position.y
      )
        continue;
      const distance = targets.reduce(
        (sum, target) =>
          sum +
          Math.abs(target.x - position.x) +
          Math.abs(target.y - position.y),
        0,
      );
      seats.push({
        placement: { position, rotation: pose.rotation, mirror: pose.mirror },
        distance,
      });
    }
  }
  const groups = [...seatsByAxis.values()].map((seats) =>
    seats.sort((a, b) => a.distance - b.distance),
  );
  groups.sort(
    (a, b) => (a[0]?.distance ?? Infinity) - (b[0]?.distance ?? Infinity),
  );
  const clearSeats = groups.map(function* (seats) {
    for (const { placement } of seats) {
      const trial = perturbation(ir, candidate, new Map([[id, placement]]));
      if (trial) yield trial;
    }
  });
  for (let round = 0; round < (groups.length === 1 ? 4 : 2); round++) {
    for (const seats of clearSeats) {
      const trial = seats.next();
      if (!trial.done) yield trial.value;
    }
  }
}

function crossedColumnPairs(
  ir: CompiledCircuitIR,
  candidate: PlacementCandidateV2,
  trouble: ReturnType<typeof measureTrouble>,
  terminals: ReadonlyMap<string, CompiledNetV2["terminals"]>,
  locked: (id: string) => boolean,
  distance: 1 | 2,
) {
  const netsByDevice = new Map<string, Set<string>>();
  const spans: { left: number; right: number }[] = [];
  for (const [net, pins] of terminals) {
    if (!trouble.get(net)?.crossings.size) continue;
    const xs = pins.flatMap(({ instanceId, pinName }) => {
      const nets = netsByDevice.get(instanceId) ?? new Set<string>();
      nets.add(net);
      netsByDevice.set(instanceId, nets);
      const pin = worldPin(ir, candidate, instanceId, pinName);
      return pin ? [pin.contact.x] : [];
    });
    spans.push({ left: Math.min(...xs), right: Math.max(...xs) });
  }

  const links = [...ir.stacks, ...ir.columnAlignmentStacks];
  const clusters = [...(candidate.localRailClusters?.values() ?? [])].flat();
  const pairs = ir.stages.flatMap(({ symmetry, columns }) => {
    const symmetric = new Set(
      symmetry ? [...symmetry.pairs.flat(), ...symmetry.axis] : [],
    );
    const ordered = columns
      .flatMap(({ members }) => {
        if (
          !members.length ||
          members.some((id) => !candidate.placements.has(id))
        )
          return [];
        const boxes = members.map((id) => {
          const at = candidate.placements.get(id)!;
          return placementEscapeBoundsV2(
            poseOf(ir.instances.get(id)!, at)!,
            at.position,
          );
        });
        const left = Math.min(...boxes.map(({ x }) => x));
        const right = Math.max(...boxes.map(({ x, width }) => x + width));
        const band = candidate.bandByInstance?.get(members[0]!) ?? 0;
        const safe =
          members.every(
            (id) => (candidate.bandByInstance?.get(id) ?? 0) === band,
          ) &&
          members.every((id) => !symmetric.has(id) && !locked(id)) &&
          links.every(
            ({ a, b }) => members.includes(a.id) === members.includes(b.id),
          ) &&
          clusters.every((pins) => {
            const inside = pins.filter(({ instanceId }) =>
              members.includes(instanceId),
            ).length;
            return inside === 0 || inside === pins.length;
          });
        const nets = new Set(
          members.flatMap((id) => [...(netsByDevice.get(id) ?? [])]),
        );
        return [{ members, left, right, safe, nets, band }];
      })
      .sort((a, b) => a.band - b.band || a.left - b.left);
    return ordered.slice(distance).flatMap((b, i) => {
      const a = ordered[i]!;
      if (!a.safe || !b.safe || a.band !== b.band || a.right + ir.grid > b.left)
        return [];
      const directlyCrossed = [...a.nets].some((net) =>
        [...trouble.get(net)!.crossedNets].some((other) => b.nets.has(other)),
      );
      if (distance === 2) {
        const middle = ordered[i + 1]!;
        return (a.nets.size || b.nets.size) &&
          a.right + ir.grid <= middle.left &&
          middle.right + ir.grid <= b.left
          ? [{ a, b, directlyCrossed }]
          : [];
      }
      const spansBoth = spans.some(
        ({ left, right }) =>
          left <= (a.left + a.right) / 2 && right >= (b.left + b.right) / 2,
      );
      return directlyCrossed || spansBoth ? [{ a, b, directlyCrossed }] : [];
    });
  });
  return pairs.sort(
    (a, b) => Number(b.directlyCrossed) - Number(a.directlyCrossed),
  );
}

function swapColumns(
  ir: CompiledCircuitIR,
  candidate: PlacementCandidateV2,
  { a, b }: ReturnType<typeof crossedColumnPairs>[number],
) {
  const moves = new Map<string, Placement>();
  // Round inward to keep both columns within their original outer span.
  for (const [column, delta] of [
    [a, Math.floor((b.right - a.right) / ir.grid) * ir.grid],
    [b, Math.ceil((a.left - b.left) / ir.grid) * ir.grid],
  ] as const) {
    for (const id of column.members) {
      const at = candidate.placements.get(id)!;
      moves.set(id, {
        ...at,
        position: { ...at.position, x: at.position.x + delta },
      });
    }
  }
  return perturbation(ir, candidate, moves, [a.members, b.members]);
}

/** Try a bounded set of edits against the same electrical and energy checks as the finalists. */
export function refineRoutedLayoutV2(
  ir: CompiledCircuitIR,
  initial: EvaluatedLayoutV2,
  resolver: SymbolResolver,
  options: AutoLayoutOptions,
  probes: readonly MarkerAnchorV2[] = [],
): EvaluatedLayoutV2 {
  const markers = new Set(
    ir.cleaned.instances
      .filter((inst) => isMarkerV2(inst, resolver))
      .map(({ id }) => id),
  );
  const deviceCount = ir.instances.size - markers.size;
  let trials = Math.min(6, options.search?.evaluations ?? 6);
  let relocationTrials = Math.min(12, options.search?.evaluations ?? 12);
  // Leave time for a complete route and edit preview near a caller deadline.
  const canContinue = () =>
    !options.search?.signal?.aborted &&
    (options.search?.deadline === undefined ||
      Date.now() + 40 < options.search.deadline);
  const hasTime = () => trials > 0 && canContinue();
  if (!initial.outcome.gate0.ok || !hasTime()) return initial;

  const fixed = (id: string) =>
    ir.instances.get(id)?.fixed || options.fixedInstanceIds?.has(id);
  let best = initial;
  const tryMove = (
    candidate: PlacementCandidateV2 | undefined,
    relocation = false,
  ) => {
    if (
      !candidate ||
      !canContinue() ||
      (relocation ? relocationTrials : trials) <= 0
    )
      return false;
    if (relocation) relocationTrials--;
    else trials--;
    const routed = routeLayoutV2(ir, candidate, resolver, options);
    if (
      options.search?.signal?.aborted ||
      (options.search?.deadline !== undefined &&
        Date.now() >= options.search.deadline)
    )
      return false;
    const outcome = emitAndPolishLayoutV2(
      ir,
      routed,
      resolver,
      options,
      probes,
    );
    if (
      !outcome?.gate0.ok ||
      options.search?.signal?.aborted ||
      (options.search?.deadline !== undefined &&
        Date.now() >= options.search.deadline)
    )
      return false;
    const energy = computeEnergyV2(outcome.finalDocument, resolver);
    if (compareEnergyV2(energy, best.energy) >= 0) return false;
    best = { routed, outcome, energy };
    return true;
  };

  const attemptedPorts = new Set<string>();
  while (
    best.energy.details.enclosedSignalPorts > 0 &&
    attemptedPorts.size < 4 &&
    hasTime()
  ) {
    const document = best.outcome.finalDocument;
    const { logicalRoles } = deriveLogicalNetRolesV2(document, resolver);
    const rails = deriveEffectiveRails(document, resolver, logicalRoles);
    const port = enclosedSignalPortsV2(
      document,
      resolver,
      rails,
      extractRouteGeometryPairs(document, resolver),
    ).find(({ id }) => !fixed(id) && !attemptedPorts.has(id));
    if (!port) break;
    attemptedPorts.add(port.id);
    const candidate = best.routed.candidate;
    const seat = pushedOutPortSeatV2(ir, candidate.placements, port);
    if (seat) tryMove(perturbation(ir, candidate, new Map([[port.id, seat]])));
  }

  const { crossings, visibleCorners } = best.energy.details;
  if ((crossings === 0 && visibleCorners <= 2 * deviceCount) || !hasTime())
    return best;

  const parallelPassives = new Set([
    ...parallelPassiveGroupsV2(ir).flat(),
    ...ir.stages.flatMap(({ columns }) =>
      columns.flatMap(({ members, parallelPassives }) =>
        parallelPassives ? members : [],
      ),
    ),
  ]);
  const rigid = new Set([
    ...parallelPassives,
    ...[...ir.stacks, ...ir.columnAlignmentStacks].flatMap(({ a, b }) => [
      a.id,
      b.id,
    ]),
    ...ir.stages.flatMap(({ symmetry }) =>
      symmetry ? [...symmetry.pairs.flat(), ...symmetry.axis] : [],
    ),
    ...(best.routed.candidate.alignedStageRowIds ?? []),
    ...[...(best.routed.candidate.localRailClusters?.values() ?? [])].flatMap(
      (clusters) =>
        clusters.flatMap((pins) => pins.map(({ instanceId }) => instanceId)),
    ),
  ]);
  const canTranslate = (id: string) =>
    !fixed(id) &&
    !markers.has(id) &&
    !rigid.has(id) &&
    !hasAlignedBlockFlowV2(ir, best.routed.candidate.placements, id);
  const relocate = () => {
    if (
      best.energy.details.crossings < 2 ||
      relocationTrials <= 0 ||
      !canContinue()
    )
      return;
    const congestion = measureTrouble(
      best.outcome.finalDocument,
      resolver,
      true,
    );
    const netsByDevice = new Map<
      string,
      Map<string, CompiledNetV2["terminals"]>
    >();
    const scores = new Map<string, number>();
    for (const net of ir.nets.values()) {
      if (net.isRail) continue;
      const count = congestion.get(net.logicalNetId)?.crossings.size ?? 0;
      for (const id of new Set(
        net.terminals.map(({ instanceId }) => instanceId),
      )) {
        const kind = ir.instances.get(id)?.kind;
        if (
          (kind !== "passive" && kind !== "diode" && kind !== "other") ||
          !canTranslate(id)
        )
          continue;
        const nets = netsByDevice.get(id) ?? new Map();
        netsByDevice.set(id, nets);
        const pins = nets.get(net.logicalNetId) ?? [];
        pins.push(...net.terminals);
        if (!nets.has(net.logicalNetId) && count >= 2)
          scores.set(id, (scores.get(id) ?? 0) + count);
        nets.set(net.logicalNetId, pins);
      }
    }
    const targets = [...scores]
      .sort(([a, x], [b, y]) => y - x || compareIds(a, b))
      .slice(0, 3);
    for (const [id] of targets) {
      if (
        best.energy.details.crossings < 2 ||
        relocationTrials <= 0 ||
        !canContinue()
      )
        break;
      const candidate = best.routed.candidate;
      if (!candidate.placements.has(id)) continue;
      for (const seat of relocationSeats(ir, candidate, id, [
        ...netsByDevice.get(id)!.values(),
      ])) {
        if (relocationTrials <= 0 || !canContinue() || tryMove(seat, true))
          break;
      }
    }
  };
  if (ir.instances.size > 24) {
    relocate();
    return best;
  }
  const logicalTerminals = new Map<string, CompiledNetV2["terminals"]>();
  for (const net of ir.nets.values()) {
    const pins = logicalTerminals.get(net.logicalNetId) ?? [];
    pins.push(...net.terminals);
    logicalTerminals.set(net.logicalNetId, pins);
  }
  let trouble = measureTrouble(
    best.outcome.finalDocument,
    resolver,
    crossings > 0,
  );
  const severity = new Map<string, number>();
  for (const [netId, pins] of logicalTerminals) {
    const net = trouble.get(netId);
    if (!net) continue;
    for (const id of new Set(pins.map(({ instanceId }) => instanceId))) {
      severity.set(
        id,
        (severity.get(id) ?? 0) + 4 * net.crossings.size + net.corners,
      );
    }
  }
  const devices = [...severity]
    .filter(([id, score]) => score > 0 && !fixed(id) && !markers.has(id))
    .sort(([a, scoreA], [b, scoreB]) => scoreB - scoreA || compareIds(a, b))
    .slice(0, 4);

  const tryTroubledMove = (candidate: PlacementCandidateV2 | undefined) => {
    if (tryMove(candidate)) {
      trouble = measureTrouble(
        best.outcome.finalDocument,
        resolver,
        best.energy.details.crossings > 0,
      );
    }
  };

  if (crossings > 0) {
    const ports = [...ir.instances.values()]
      .flatMap((port) => {
        if (port.kind !== "port" || fixed(port.id)) return [];
        const netId = portNet(ir, port)?.logicalNetId;
        const count = netId ? (trouble.get(netId)?.crossings.size ?? 0) : 0;
        return netId && count ? [{ port, netId, count }] : [];
      })
      .sort((a, b) => b.count - a.count || compareIds(a.port.id, b.port.id))
      .slice(0, 4);
    for (const { port, netId } of ports) {
      if (!hasTime() || best.energy.details.crossings === 0) break;
      if (!trouble.get(netId)?.crossings.size) continue;
      const candidate = best.routed.candidate;
      const seat = oppositePortSeatV2(ir, candidate.placements, port);
      if (seat)
        tryTroubledMove(
          perturbation(ir, candidate, new Map([[port.id, seat]])),
        );
    }
  }

  const attempted = new Map<string[], Set<string[]>>();
  for (const distance of [1, 2] as const) {
    const limit = distance === 1 ? 4 : 3;
    for (
      let swap = 0;
      swap < limit && best.energy.details.crossings >= distance && hasTime();
      swap++
    ) {
      const candidate = best.routed.candidate;
      const pair = crossedColumnPairs(
        ir,
        candidate,
        trouble,
        logicalTerminals,
        (id) => Boolean(fixed(id)) || markers.has(id),
        distance,
      ).find(
        ({ a, b }) =>
          !attempted.get(a.members)?.has(b.members) &&
          !attempted.get(b.members)?.has(a.members),
      );
      if (!pair) break;
      const peers = attempted.get(pair.a.members) ?? new Set<string[]>();
      peers.add(pair.b.members);
      attempted.set(pair.a.members, peers);
      tryTroubledMove(swapColumns(ir, candidate, pair));
    }
  }

  const beforeRelocation = best;
  relocate();
  if (best !== beforeRelocation) {
    trouble = measureTrouble(
      best.outcome.finalDocument,
      resolver,
      best.energy.details.crossings > 0,
    );
  }

  if (best.energy.details.railCrossings > 0 && hasTime()) {
    const railDevices = new Map<
      string,
      { count: number; direction: -1 | 1; net: string }
    >();
    for (const {
      netId,
      logicalNetId,
      isRail,
      role,
      terminals,
    } of ir.nets.values()) {
      if (!isRail) continue;
      const count = trouble.get(logicalNetId)?.crossings.size ?? 0;
      const rail = ir.effectiveRails.get(netId) ?? role;
      if (!count || (rail !== "supply" && rail !== "ground")) continue;
      for (const { instanceId: id } of terminals) {
        if (
          count > (railDevices.get(id)?.count ?? 0) &&
          ir.instances.get(id)?.kind !== "port" &&
          canTranslate(id)
        ) {
          railDevices.set(id, {
            count,
            direction: rail === "supply" ? -1 : 1,
            net: logicalNetId,
          });
        }
      }
    }
    const targets = [...railDevices]
      .sort(([a, x], [b, y]) => y.count - x.count || compareIds(a, b))
      .slice(0, 3);
    for (const [id, { direction, net }] of targets) {
      if (!hasTime() || best.energy.details.railCrossings === 0) break;
      if (!trouble.get(net)?.crossings.size) continue;
      const candidate = best.routed.candidate;
      const at = candidate.placements.get(id);
      if (!at) continue;
      for (const steps of [2, 4]) {
        if (!hasTime()) break;
        const move = {
          ...at,
          position: {
            ...at.position,
            y: at.position.y + direction * steps * ir.grid,
          },
        };
        const before = best;
        tryTroubledMove(perturbation(ir, candidate, new Map([[id, move]])));
        if (best !== before) break;
      }
    }
  }

  for (const [id] of devices) {
    if (!hasTime()) break;
    const inst = ir.instances.get(id)!;
    const candidate = best.routed.candidate;
    const at = candidate.placements.get(id);
    if (!at) continue;
    const pose = poseOf(inst, at)!;
    const flipped = { ...at, ...reflectOrientation(at, "left-right") };
    const mirror = inst.poses.find(
      ({ rotation, mirror }) =>
        rotation === flipped.rotation && mirror === flipped.mirror,
    );
    if (
      mirror &&
      !parallelPassives.has(id) &&
      (inst.channel ||
        pose.pinOffsets.size === 2 ||
        ir.stages.some(({ symmetry }) =>
          symmetry?.pairs.some((pair) => pair.includes(id)),
        )) &&
      (!rigid.has(id) ||
        !inst.conductingChannel ||
        inst.conductingChannel.every(
          (name) =>
            mirror.pinOffsets.get(name)?.contact.x ===
            pose.pinOffsets.get(name)?.contact.x,
        ))
    ) {
      tryTroubledMove(perturbation(ir, candidate, new Map([[id, flipped]])));
    }
    if (!canTranslate(id) || !hasTime()) continue;

    const current = best.routed.candidate;
    const position = current.placements.get(id)!;
    const alignments = [...logicalTerminals]
      .flatMap(([netId, pins]) => {
        const net = trouble.get(netId);
        if (!net || !pins.some(({ instanceId }) => instanceId === id))
          return [];
        const located = pins.flatMap(({ instanceId, pinName }) => {
          const pin = worldPin(ir, current, instanceId, pinName);
          return pin ? [{ ...pin, instanceId }] : [];
        });
        const terminals = new Set(
          located.map(({ contact }) => pointKey(contact)),
        );
        return located
          .filter(({ instanceId }) => instanceId === id)
          .flatMap((own) =>
            located
              .filter(({ instanceId }) => instanceId !== id)
              .map(({ contact }) => ({
                bends: branchBends(net, own.contact, own.outward, terminals),
                netCorners: net.corners,
                delta: contact.y - own.contact.y,
                distance:
                  Math.abs(contact.x - own.contact.x) +
                  Math.abs(contact.y - own.contact.y),
              })),
          );
      })
      .filter(
        ({ delta }) =>
          delta !== 0 &&
          snapToGrid(position.position.y + delta, ir.grid) ===
            position.position.y + delta,
      );
    alignments.sort(
      (a, b) =>
        b.bends - a.bends ||
        b.netCorners - a.netCorners ||
        a.distance - b.distance,
    );

    let trial: PlacementCandidateV2 | undefined;
    for (const { delta } of alignments) {
      trial = perturbation(
        ir,
        current,
        new Map([
          [
            id,
            {
              ...position,
              position: {
                ...position.position,
                y: position.position.y + delta,
              },
            },
          ],
        ]),
      );
      if (trial) break;
    }
    if (!trial) {
      const stage = ir.stages.find(({ memberIds }) => memberIds.includes(id));
      const sameClass =
        stage?.memberIds
          .filter((peer) => {
            const other = ir.instances.get(peer)!;
            return (
              current.placements.has(peer) &&
              (other.deviceClass ?? other.kind) ===
                (inst.deviceClass ?? inst.kind)
            );
          })
          .sort((a, b) => {
            const pa = current.placements.get(a)!.position;
            const pb = current.placements.get(b)!.position;
            return pa.x - pb.x || pa.y - pb.y || compareIds(a, b);
          }) ?? [];
      const index = sameClass.indexOf(id);
      for (const peer of [sameClass[index + 1], sameClass[index - 1]]) {
        if (!peer || !canTranslate(peer)) continue;
        const other = current.placements.get(peer)!;
        trial = perturbation(
          ir,
          current,
          new Map([
            [id, { ...position, position: other.position }],
            [peer, { ...other, position: position.position }],
          ]),
        );
        if (trial) break;
      }
    }
    tryTroubledMove(trial);
  }
  return best;
}
