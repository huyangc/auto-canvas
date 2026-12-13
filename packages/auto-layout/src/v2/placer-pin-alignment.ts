import type { DerivedRect, Point } from "@icm/model";
import { compareIds } from "../recognize.js";
import type { AutoLayoutOptions, Placement } from "../types.js";
import { parallelPassiveGroupsV2 } from "./motif-passives.js";
import { isTrueRailV2 } from "./placement-rails.js";
import {
  measurePlacementProxyV2,
  placementEscapeBoundsV2,
  placementLabelBoundsV2,
  poseOf,
  rectAt,
  rectsOverlap,
  scorePlacementProxyV2,
  snapToGrid,
} from "./placer-scoring.js";
import { ensureTapPortFinalistDiversityV2 } from "./port-seats.js";
import type {
  CompiledCircuitIR,
  CompiledInstanceV2,
  CompiledNetV2,
  PlacementCandidateV2,
  PoseOptionV2,
} from "./types.js";

export function complementaryInverterPairsV2(ir: CompiledCircuitIR) {
  const byNets = new Map<
    string,
    { p: CompiledInstanceV2[]; n: CompiledInstanceV2[] }
  >();
  for (const inst of ir.instances.values()) {
    const { id, channel, polarity } = inst;
    if (!channel || !polarity || inst.kind !== "mos") continue;
    const gate = ir.logicalRoles.pinNet(id, channel.gate);
    const drain = ir.logicalRoles.pinNet(id, channel.drain);
    const source = ir.logicalRoles.pinNet(id, channel.source);
    if (
      !gate ||
      !drain ||
      gate === drain ||
      isTrueRailV2(ir, source) !== (polarity === "p" ? "supply" : "ground")
    )
      continue;
    const key = JSON.stringify([gate, drain]);
    const group = byNets.get(key) ?? { p: [], n: [] };
    group[polarity].push(inst);
    byNets.set(key, group);
  }
  return [...byNets.values()].flatMap(({ p, n }) =>
    p.length === 1 && n.length === 1 ? [[p[0]!, n[0]!] as const] : [],
  );
}

/** Whether moving this block vertically would break a straight stage connection. */
export function hasAlignedBlockFlowV2(
  ir: CompiledCircuitIR,
  placements: ReadonlyMap<string, Placement>,
  id: string,
): boolean {
  const inst = ir.instances.get(id);
  const p = placements.get(id);
  if (inst?.kind !== "block" || !p) return false;
  const pose = poseOf(inst, p);
  if (!pose) return false;
  return [...pose.pinOffsets].some(([name, pin]) => {
    if (!pin.visible || pin.outward.x === 0) return false;
    const net = ir.nets.get(ir.roles.pinNet(inst.id, name) ?? "");
    const output = pin.role.includes("output");
    return (net?.terminals ?? []).some(({ instanceId, pinName }) => {
      if (instanceId === inst.id) return false;
      const peer = ir.instances.get(instanceId);
      const placed = placements.get(instanceId);
      if (peer?.kind !== "block" || !placed) return false;
      const port = poseOf(peer, placed)?.pinOffsets.get(pinName);
      if (
        !port?.visible ||
        port.outward.x !== -pin.outward.x ||
        !port.role.includes(output ? "input" : "output")
      )
        return false;
      if ((placed.position.x - p.position.x) * pin.outward.x <= 0) return false;
      return (
        placed.position.y + port.contact.y === p.position.y + pin.contact.y
      );
    });
  });
}

function singleRailHost([, first, ...rest]: CompiledNetV2["terminals"]) {
  return first &&
    rest.every(({ instanceId }) => instanceId === first.instanceId)
    ? first.instanceId
    : undefined;
}

/** Close each move over its stack, passive group, and single-host rail taps. */
export function pinAlignmentUnitsV2(
  ir: CompiledCircuitIR,
  candidate: PlacementCandidateV2,
  axis: "x" | "y",
  fixed?: ReadonlySet<string>,
) {
  const { placements } = candidate;
  const locked = new Set(candidate.alignedStageRowIds);
  const links: (readonly string[])[] = [
    ...[...ir.stacks, ...ir.columnAlignmentStacks].map(({ a, b }) => [
      a.id,
      b.id,
    ]),
    ...parallelPassiveGroupsV2(ir),
    ...complementaryInverterPairsV2(ir).map((pair) => pair.map(({ id }) => id)),
    ...ir.stages.flatMap(({ columns }) =>
      columns.flatMap(({ members, parallelPassives }) =>
        axis === "x" || parallelPassives ? [members] : [],
      ),
    ),
  ];
  for (const { symmetry } of ir.stages) {
    if (!symmetry) continue;
    for (const id of symmetry.axis) locked.add(id);
    for (const pair of symmetry.pairs) {
      if (axis === "x") pair.forEach((id) => locked.add(id));
      else links.push(pair);
    }
  }
  const companions = new Set<string>();
  for (const clusters of candidate.localRailClusters?.values() ?? []) {
    for (const cluster of clusters) {
      const marker = cluster[0]?.instanceId;
      const host = singleRailHost(cluster);
      if (marker && host) {
        links.push([host, marker]);
        companions.add(marker);
      } else {
        cluster.forEach(({ instanceId }) => locked.add(instanceId));
      }
    }
  }
  for (const { hostInstanceId } of candidate.addedMarkers)
    locked.add(hostInstanceId);

  if (axis === "x") {
    const bands = new Map<number, string[]>();
    for (const [id, { position }] of placements) {
      const x = snapToGrid(position.x, ir.grid);
      const band = bands.get(x) ?? [];
      band.push(id);
      bands.set(x, band);
    }
    links.push(...bands.values());
  }

  const unitById = new Map(
    [...placements.keys()].map((id) => [id, new Set([id])]),
  );
  for (const link of links) {
    const joined = new Set(
      link.flatMap((id) => [...(unitById.get(id) ?? [id])]),
    );
    for (const id of joined) unitById.set(id, joined);
  }
  return [...new Set(unitById.values())]
    .map((unit) => {
      const ids = [...unit].sort(compareIds);
      const movable = ids.every((id) => {
        const inst = ir.instances.get(id);
        return (
          inst &&
          placements.has(id) &&
          !inst.fixed &&
          !fixed?.has(id) &&
          !locked.has(id) &&
          (companions.has(id) ||
            (inst.kind !== "ground" && inst.kind !== "vdd")) &&
          (axis === "x" || !hasAlignedBlockFlowV2(ir, placements, id))
        );
      });
      return { ids, movable };
    })
    .sort((a, b) => compareIds(a.ids[0]!, b.ids[0]!));
}

export function placedAlignmentPinsV2(
  ir: CompiledCircuitIR,
  placements: ReadonlyMap<string, Placement>,
  net: CompiledNetV2,
) {
  return net.terminals.flatMap(({ instanceId: id, pinName }) => {
    const at = placements.get(id);
    const inst = ir.instances.get(id);
    const pin = at && inst && poseOf(inst, at)?.pinOffsets.get(pinName);
    if (!at || !pin?.visible) return [];
    return [
      {
        id,
        pinName,
        outward: pin.outward,
        x: at.position.x + pin.contact.x,
        y: at.position.y + pin.contact.y,
      },
    ];
  });
}

export function isPinAlignmentSignalV2(
  ir: CompiledCircuitIR,
  net: CompiledNetV2,
) {
  return !net.isRail && !isTrueRailV2(ir, net.logicalNetId);
}

function preservesPotentialOrder(
  ir: CompiledCircuitIR,
  { placements, localRailClusters }: PlacementCandidateV2,
  moved: ReadonlySet<string>,
  dy: number,
) {
  const maintainsOrder = (upper: string, lower: string, gap: number) =>
    gap + (Number(moved.has(lower)) - Number(moved.has(upper))) * dy >=
    Math.min(0, gap);
  const supplyPins: { id: string; y: number }[] = [];
  const groundPins: { id: string; y: number }[] = [];
  for (const net of ir.nets.values()) {
    const rail = isTrueRailV2(ir, net.logicalNetId);
    if (rail === "supply" || rail === "ground") {
      const target = rail === "supply" ? supplyPins : groundPins;
      for (const pin of placedAlignmentPinsV2(ir, placements, net)) {
        target.push({ id: pin.id, y: pin.y });
      }
    }
  }
  for (const supply of supplyPins) {
    for (const ground of groundPins) {
      if (!moved.has(supply.id) && !moved.has(ground.id)) continue;
      if (!maintainsOrder(supply.id, ground.id, ground.y - supply.y))
        return false;
    }
  }
  for (const net of ir.nets.values()) {
    if (!net.terminals.some(({ instanceId }) => moved.has(instanceId)))
      continue;
    const pins = placedAlignmentPinsV2(ir, placements, net);
    const rail = isTrueRailV2(ir, net.logicalNetId);
    if (rail) {
      const local = new Set(
        localRailClusters
          ?.get(net.netId)
          ?.flat()
          .map(({ instanceId, pinName }) =>
            JSON.stringify([instanceId, pinName]),
          ),
      );
      // Clustered tap order is preserved by translating the marker with its host.
      const unclustered = pins.filter(
        ({ id, pinName }) => !local.has(JSON.stringify([id, pinName])),
      );
      const markers = unclustered.filter(({ id }) => {
        const kind = ir.instances.get(id)?.kind;
        return kind === "ground" || kind === "vdd";
      });
      for (const marker of markers) {
        for (const pin of unclustered) {
          if (markers.includes(pin)) continue;
          const [upper, lower] =
            rail === "supply" ? [marker, pin] : [pin, marker];
          if (!maintainsOrder(upper.id, lower.id, lower.y - upper.y))
            return false;
        }
      }
      continue;
    }
    const conducting = pins.filter(
      ({ id }) =>
        !["current-source", "vccs", "cccs"].includes(
          ir.instances.get(id)?.deviceClass ?? "",
        ),
    );
    for (const a of conducting) {
      if (ir.instances.get(a.id)?.conductingChannel?.[1] !== a.pinName)
        continue;
      for (const b of conducting) {
        if (ir.instances.get(b.id)?.conductingChannel?.[0] !== b.pinName)
          continue;
        const gap =
          placements.get(b.id)!.position.y - placements.get(a.id)!.position.y;
        if (!maintainsOrder(a.id, b.id, gap)) return false;
        if (
          a.x === b.x &&
          a.outward.y === 1 &&
          b.outward.y === -1 &&
          !maintainsOrder(a.id, b.id, b.y - a.y)
        )
          return false;
      }
    }
  }
  return true;
}

function alignmentBounds(
  ir: CompiledCircuitIR,
  id: string,
  at: Placement,
  includeLabel = true,
) {
  const inst = ir.instances.get(id);
  const pose = inst && poseOf(inst, at);
  if (!inst || !pose) return [];
  const escape = placementEscapeBoundsV2(pose, at.position);
  const label = includeLabel && placementLabelBoundsV2(inst, pose, at.position);
  return label ? [escape, label] : [escape];
}

/** Translate the whole unit and check clearance against stationary instances. */
export function translatePinAlignmentUnitV2(
  ir: CompiledCircuitIR,
  candidate: PlacementCandidateV2,
  ids: readonly string[],
  axis: "x" | "y",
  delta: number,
  obstacles: readonly DerivedRect[] = [],
) {
  const moved = new Set(ids);
  const { placements: before } = candidate;
  if (
    axis === "y" &&
    (ids.some((id) => hasAlignedBlockFlowV2(ir, before, id)) ||
      !preservesPotentialOrder(ir, candidate, moved, delta))
  )
    return;
  const placements = new Map(before);
  const stationary = [...before].flatMap(([id, at]) =>
    moved.has(id) ? [] : alignmentBounds(ir, id, at, axis === "x"),
  );
  stationary.push(...obstacles);
  for (const id of ids) {
    const at = before.get(id)!;
    const placement = {
      ...at,
      position: { ...at.position, [axis]: at.position[axis] + delta },
    };
    const bounds = alignmentBounds(ir, id, placement, axis === "x");
    if (
      !bounds.length ||
      bounds.some((box) =>
        stationary.some((other) => rectsOverlap(box, other, ir.grid)),
      )
    )
      return;
    placements.set(id, placement);
  }
  const proxy = measurePlacementProxyV2(
    ir,
    placements,
    candidate.localRailClusters,
  );
  const translated: PlacementCandidateV2 = {
    ...candidate,
    placements,
    reservedLabelBoxes: [...placements].flatMap(([id, at]) =>
      alignmentBounds(ir, id, at).slice(1),
    ),
    proxyEnergy: proxy.score,
  };
  return { candidate: translated, proxy };
}

function compactPinAlignmentV2(
  ir: CompiledCircuitIR,
  initial: PlacementCandidateV2,
  canPolish: () => boolean,
): PlacementCandidateV2 {
  let best = initial;
  const { grid } = ir;
  const nets = [...ir.nets.values()].filter((net) =>
    isPinAlignmentSignalV2(ir, net),
  );
  const units = pinAlignmentUnitsV2(ir, initial, "y");
  const unitOf = new Map(
    units.flatMap((unit) => unit.ids.map((id) => [id, unit] as const)),
  );
  const netsByUnit = new Map<(typeof units)[number], typeof nets>();
  for (const net of nets) {
    for (const unit of new Set(
      net.terminals.map(({ instanceId }) => unitOf.get(instanceId)),
    )) {
      if (!unit?.movable || unit.ids.length < 2) continue;
      const own = netsByUnit.get(unit) ?? [];
      own.push(net);
      netsByUnit.set(unit, own);
    }
  }
  let xProxy: ReturnType<typeof measurePlacementProxyV2> | undefined;
  const tryMove = (ids: readonly string[], axis: "x" | "y", delta: number) => {
    const next = translatePinAlignmentUnitV2(ir, best, ids, axis, delta);
    if (!next || next.proxy.score >= best.proxyEnergy) return false;
    if (axis === "x") {
      xProxy ??= measurePlacementProxyV2(
        ir,
        best.placements,
        best.localRailClusters,
      );
      if (
        next.proxy.sigCross > xProxy.sigCross ||
        next.proxy.railCross > xProxy.railCross ||
        next.proxy.bodyCrossPen > xProxy.bodyCrossPen ||
        next.proxy.wireEst >= xProxy.wireEst
      )
        return false;
      xProxy = next.proxy;
    }
    best = next.candidate;
    return true;
  };
  let yTrials = 16;
  for (const unit of units) {
    if (yTrials === 0 || !canPolish()) break;
    const shifts = new Map<number, number>();
    for (const net of netsByUnit.get(unit) ?? []) {
      const pins = placedAlignmentPinsV2(ir, best.placements, net);
      for (const a of pins) {
        if (unitOf.get(a.id) !== unit) continue;
        for (const b of pins) {
          if (
            unitOf.get(b.id) === unit ||
            best.placements.get(a.id)!.position.x ===
              best.placements.get(b.id)!.position.x
          )
            continue;
          const dy = snapToGrid(b.y - a.y, grid);
          if (dy && Math.abs(dy) <= 6 * grid)
            shifts.set(dy, (shifts.get(dy) ?? 0) + 1);
        }
      }
    }
    const ranked = [...shifts].sort(
      ([a, countA], [b, countB]) =>
        countB - countA || Math.abs(a) - Math.abs(b) || a - b,
    );
    for (const [dy] of ranked.slice(0, 3)) {
      if (yTrials === 0 || !canPolish()) break;
      yTrials--;
      if (tryMove(unit.ids, "y", dy)) break;
    }
  }

  if (!canPolish()) return best;
  const columns = pinAlignmentUnitsV2(ir, best, "x");
  const columnsById = new Map(
    columns.flatMap((col) => col.ids.map((id) => [id, col] as const)),
  );
  const netsByColumn = new Map(
    columns.map((col) => [col, new Set<CompiledNetV2>()]),
  );
  for (const net of nets) {
    for (const { id } of placedAlignmentPinsV2(ir, best.placements, net))
      netsByColumn.get(columnsById.get(id)!)!.add(net);
  }
  const bands = columns
    .flatMap((column) => {
      const boxes = column.ids.flatMap((id) => {
        const at = best.placements.get(id);
        return at ? alignmentBounds(ir, id, at) : [];
      });
      return boxes.length
        ? [
            {
              column,
              left: Math.min(...boxes.map(({ x }) => x)),
              right: Math.max(...boxes.map(({ x, width }) => x + width)),
            },
          ]
        : [];
    })
    .sort(
      (a, b) =>
        a.left - b.left || compareIds(a.column.ids[0]!, b.column.ids[0]!),
    );
  let xTrials = 12;
  let rightmost = bands[0];
  for (const right of bands.slice(1)) {
    if (!rightmost || xTrials === 0 || !canPolish()) break;
    const left = rightmost;
    const gap = Math.min(
      6,
      Math.floor((right.left - left.right - 3 * grid) / grid),
    );
    if (
      gap > 0 &&
      [...netsByColumn.get(left.column)!].some((net) =>
        netsByColumn.get(right.column)!.has(net),
      )
    ) {
      for (const [band, direction] of [
        [right, -1],
        [left, 1],
      ] as const) {
        if (!band.column.movable || xTrials === 0 || !canPolish()) continue;
        xTrials--;
        const dx = direction * gap * grid;
        if (tryMove(band.column.ids, "x", dx)) {
          band.left += dx;
          band.right += dx;
          break;
        }
      }
    }
    if (right.right > left.right) rightmost = right;
  }
  return best;
}

/** Align neighboring pins, then improve rigid-unit geometry. */
export function polishPinAlignmentV2(
  ir: CompiledCircuitIR,
  cand: PlacementCandidateV2,
  canPolish: () => boolean,
): PlacementCandidateV2 {
  const symIds = new Set(
    ir.stages.flatMap((st) =>
      st.symmetry ? [...st.symmetry.pairs.flat(), ...st.symmetry.axis] : [],
    ),
  );
  const stackLinks = [...ir.stacks, ...ir.columnAlignmentStacks];
  const stackIds = new Set([
    ...stackLinks.flatMap(({ a, b }) => [a.id, b.id]),
    ...parallelPassiveGroupsV2(ir).flat(),
  ]);
  const companionMarkers = new Map<string, string[]>();
  for (const clusters of cand.localRailClusters?.values() ?? []) {
    for (const cluster of clusters) {
      const [marker, ...hosts] = cluster;
      const host = singleRailHost(cluster);
      if (
        marker &&
        host &&
        !ir.instances.get(marker.instanceId)?.fixed &&
        !cand.alignedStageRowIds?.has(marker.instanceId)
      ) {
        const companions = companionMarkers.get(host) ?? [];
        companions.push(marker.instanceId);
        companionMarkers.set(host, companions);
      } else {
        for (const t of hosts) symIds.add(t.instanceId);
      }
    }
  }
  const feedbackIds = new Set(ir.feedbackModules.flatMap((m) => m.memberIds));
  const grid = ir.grid;
  const pls = new Map(cand.placements);
  const scorePlacement = () =>
    scorePlacementProxyV2(ir, pls, cand.localRailClusters);
  const boxMap = new Map<string, DerivedRect>();
  for (const [id, p] of pls) {
    const inst = ir.instances.get(id);
    if (!inst) continue;
    const pose = poseOf(inst, p);
    if (pose) boxMap.set(id, rectAt(pose.hitBounds, p.position));
  }

  const columnX = (inst: CompiledInstanceV2) => {
    const at = pls.get(inst.id);
    const pose = at && poseOf(inst, at);
    const drain = pose?.pinOffsets.get(inst.channel!.drain);
    const source = pose?.pinOffsets.get(inst.channel!.source);
    if (
      at &&
      drain?.visible &&
      source?.visible &&
      drain.contact.x === source.contact.x
    )
      return at.position.x + drain.contact.x;
  };
  // Trial moves live only in the copy above. On cancellation return
  // the intact seed instead of publishing a partially polished drawing.
  let aligned = false;
  for (const [pmos, nmos] of complementaryInverterPairsV2(ir)) {
    if (!canPolish()) return cand;
    if (pmos.fixed || nmos.fixed) continue;
    for (const [moving, peer] of [
      [nmos, pmos],
      [pmos, nmos],
    ] as const) {
      if (
        symIds.has(moving.id) ||
        cand.alignedStageRowIds?.has(moving.id) ||
        stackLinks.some(
          ({ a, b }) =>
            (a.id === moving.id && b.id !== peer.id) ||
            (b.id === moving.id && a.id !== peer.id),
        )
      )
        continue;
      const from = columnX(moving);
      const to = columnX(peer);
      if (from === undefined || to === undefined || from === to) break;
      const dx = to - from;
      if (dx % grid !== 0) continue;
      const ids = [moving.id, ...(companionMarkers.get(moving.id) ?? [])];
      if (!ids.every((id) => boxMap.has(id))) continue;
      const moved = ids.map((id) => {
        const placement = pls.get(id)!;
        const bounds = boxMap.get(id)!;
        const position = {
          ...placement.position,
          x: placement.position.x + dx,
        };
        const pose = poseOf(ir.instances.get(id)!, placement)!;
        return {
          id,
          placement: { ...placement, position },
          bounds: { ...bounds, x: bounds.x + dx },
          clearance: placementEscapeBoundsV2(pose, position),
        };
      });
      if (
        moved.some(({ clearance }) =>
          [...boxMap].some(
            ([id, other]) =>
              !ids.includes(id) && rectsOverlap(clearance, other, grid),
          ),
        )
      )
        continue;
      for (const { id, placement, bounds } of moved) {
        pls.set(id, placement);
        boxMap.set(id, bounds);
      }
      aligned = true;
      break;
    }
  }
  if (!canPolish()) return cand;
  const initialScore = aligned ? scorePlacement() : cand.proxyEnergy;
  let bestScore = initialScore;

  for (const inst of ir.instances.values()) {
    if (!canPolish()) return cand;
    if (
      inst.fixed ||
      symIds.has(inst.id) ||
      stackIds.has(inst.id) ||
      cand.alignedStageRowIds?.has(inst.id)
    )
      continue;
    if (
      inst.kind !== "passive" &&
      inst.kind !== "source" &&
      inst.kind !== "port" &&
      inst.kind !== "block"
    ) {
      continue;
    }
    const p = pls.get(inst.id);
    if (!p) continue;
    const pose = poseOf(inst, p);
    if (!pose) continue;
    const alignedFlow = hasAlignedBlockFlowV2(ir, pls, inst.id);
    const tryPlacement = (placement: Placement, option: PoseOptionV2) => {
      if (alignedFlow && placement.position.y !== p.position.y) return false;
      const companions = companionMarkers.get(inst.id) ?? [];
      const previous = pls.get(inst.id)!;
      const moves = new Map([[inst.id, placement]]);
      const nextBoxes = new Map([
        [inst.id, rectAt(option.hitBounds, placement.position)],
      ]);
      for (const id of companions) {
        const marker = pls.get(id);
        const bounds = boxMap.get(id);
        if (!marker || !bounds || option !== pose) return false;
        const dx = placement.position.x - previous.position.x;
        const dy = placement.position.y - previous.position.y;
        moves.set(id, {
          ...marker,
          position: { x: marker.position.x + dx, y: marker.position.y + dy },
        });
        nextBoxes.set(id, { ...bounds, x: bounds.x + dx, y: bounds.y + dy });
      }
      for (const bounds of nextBoxes.values()) {
        for (const [id, other] of boxMap) {
          if (!moves.has(id) && rectsOverlap(bounds, other, grid)) return false;
        }
      }
      if (!canPolish()) return false;
      const oldPlacements = [...moves.keys()].map(
        (id) => [id, pls.get(id)!] as const,
      );
      for (const [id, move] of moves) pls.set(id, move);
      const score = scorePlacement();
      if (score < bestScore - 1e-3) {
        bestScore = score;
        for (const [id, bounds] of nextBoxes) boxMap.set(id, bounds);
        return true;
      }
      for (const [id, old] of oldPlacements) pls.set(id, old);
      return false;
    };

    const localTap = companionMarkers.has(inst.id);
    const canRotate =
      inst.kind === "passive" &&
      !feedbackIds.has(inst.id) &&
      !localTap &&
      !inst.conductingChannel &&
      inst.poses.length > 1 &&
      [...pose.pinOffsets].filter(([, off]) => off.visible).length === 2 &&
      [...pose.pinOffsets].every(
        ([name, off]) =>
          !off.visible ||
          !isTrueRailV2(ir, ir.logicalRoles.pinNet(inst.id, name)),
      );

    for (const option of canRotate ? inst.poses : [pose]) {
      if (!canPolish()) return cand;
      const oriented = {
        ...p,
        rotation: option.rotation,
        mirror: option.mirror,
      };
      const alternate = option !== pose;
      if (alternate) tryPlacement(oriented, option);
      const xs = new Set<number>();
      const ys = new Set<number>();
      for (const [pinName, off] of option.pinOffsets) {
        if (!canPolish()) return cand;
        if (!off.visible) continue;
        const netId = ir.roles.pinNet(inst.id, pinName);
        const net = netId ? ir.nets.get(netId) : undefined;
        if (!net || isTrueRailV2(ir, net.logicalNetId)) continue;
        for (const t of net.terminals) {
          if (!canPolish()) return cand;
          if (t.instanceId === inst.id) continue;
          const tp = pls.get(t.instanceId);
          const tInst = ir.instances.get(t.instanceId);
          if (!tp || !tInst) continue;
          const tOff = poseOf(tInst, tp)?.pinOffsets.get(t.pinName);
          if (!tOff?.visible) continue;
          const x = snapToGrid(
            tp.position.x + tOff.contact.x - off.contact.x,
            grid,
          );
          const exactY = tp.position.y + tOff.contact.y - off.contact.y;
          const y = snapToGrid(exactY, grid);
          if (
            x !== p.position.x &&
            Math.abs(x - p.position.x) <=
              (localTap ? 16 : alternate ? 6 : 3) * grid
          )
            xs.add(x);
          if (
            y !== p.position.y &&
            Math.abs(y - p.position.y) <=
              (y === exactY ? 24 : alternate ? 6 : 4) * grid
          )
            ys.add(y);
        }
      }

      const positions = [
        ...[...ys].map((y) => ({ x: p.position.x, y })),
        ...[...xs].map((x) => ({ x, y: p.position.y })),
      ];
      if (alternate || localTap) {
        for (const x of xs) {
          if (!canPolish()) return cand;
          for (const y of ys) positions.push({ x, y });
        }
      }
      for (const position of positions) {
        if (!canPolish()) return cand;
        if (
          tryPlacement({ ...oriented, position }, option) &&
          !canRotate &&
          !localTap &&
          inst.kind !== "block" &&
          !feedbackIds.has(inst.id)
        )
          break;
      }
    }
  }

  if (!canPolish()) return cand;
  const polished =
    !aligned && bestScore >= initialScore - 1e-3
      ? cand
      : {
          ...cand,
          placements: pls,
          proxyEnergy: bestScore,
          ...(aligned && {
            reservedLabelBoxes: [...pls].flatMap(([id, at]) => {
              const inst = ir.instances.get(id)!;
              const pose = poseOf(inst, at);
              return (
                (pose && placementLabelBoundsV2(inst, pose, at.position)) ?? []
              );
            }),
          }),
        };
  return compactPinAlignmentV2(ir, polished, canPolish);
}

/** Seat an unbranched passive path between local rail taps on one signal row.
 * Its perpendicular terminal exits can turn at the two grid-landed end pins. */
function compactPinTipSpineV2(
  ir: CompiledCircuitIR,
  candidate: PlacementCandidateV2,
): PlacementCandidateV2 | undefined {
  const taps = new Map<string, { marker: string; railPin: string }>();
  for (const clusters of candidate.localRailClusters?.values() ?? []) {
    for (const cluster of clusters) {
      if (cluster.length !== 2) continue;
      const [marker, host] = cluster;
      if (!marker || !host || ir.instances.get(marker.instanceId)?.fixed)
        continue;
      taps.set(host.instanceId, {
        marker: marker.instanceId,
        railPin: host.pinName,
      });
    }
  }
  if (
    !taps.size ||
    candidate.alignedStageRowIds?.size ||
    [...ir.instances.values()].some(({ fixed }) => fixed)
  )
    return;
  const byId = candidate.placements;
  const remaining = new Set(
    [...ir.instances.values()]
      .filter(({ kind }) => kind !== "ground" && kind !== "vdd")
      .map(({ id }) => id),
  );
  const source = [...ir.instances.values()].find(
    ({ id, deviceClass }) => deviceClass === "voltage-source" && taps.has(id),
  );
  if (!source) return;
  const at = byId.get(source.id);
  const sourcePose = at && poseOf(source, at);
  const sourcePin = [...(sourcePose?.pinOffsets ?? [])].find(
    ([name, off]) => off.visible && name !== taps.get(source.id)?.railPin,
  );
  if (!at || !sourcePin || !sourcePose) return;
  const pinIsGridLanded = ({
    contact,
    landing,
  }: {
    contact: Point;
    landing: Point;
  }) => contact.x === landing.x && contact.y === landing.y;
  if (!pinIsGridLanded(sourcePin[1]) || !sourcePin[1].outward.y) return;

  const spine = [
    {
      id: source.id,
      pose: sourcePose,
      enter: sourcePin[0],
      exit: sourcePin[0],
    },
  ];
  remaining.delete(source.id);
  while (remaining.size) {
    const prev = spine.at(-1)!;
    const net = ir.nets.get(ir.roles.pinNet(prev.id, prev.exit) ?? "");
    if (net?.isRail || net?.terminals.length !== 2) return;
    const next = net.terminals.find(({ instanceId }) => instanceId !== prev.id);
    if (!next || !remaining.delete(next.instanceId)) return;
    const { instanceId: id, pinName: enter } = next;
    const instance = ir.instances.get(id)!;
    if (
      !["resistor", "capacitor", "inductor"].includes(
        instance.deviceClass ?? "",
      )
    )
      return;
    const tap = taps.get(id);
    if (!!tap !== !remaining.size) return;
    const sourcePlacement = byId.get(id);
    const options =
      tap && sourcePlacement
        ? [poseOf(instance, sourcePlacement)]
        : instance.poses;
    for (const pose of options) {
      if (!pose) continue;
      const pins = [...pose.pinOffsets].filter(([, pin]) => pin.visible);
      const entry = pose.pinOffsets.get(enter);
      const other = pins.find(([name]) => name !== enter);
      if (
        !entry ||
        !other ||
        pins.length !== 2 ||
        !pinIsGridLanded(entry) ||
        !pinIsGridLanded(other[1])
      )
        continue;
      if (
        tap
          ? entry.outward.y === 0
          : entry.outward.x !== -1 || other[1].outward.x !== 1
      )
        continue;
      spine.push({ id, pose, enter, exit: other[0] });
      break;
    }
    if (spine.at(-1)?.id !== id) return;
  }
  if (!taps.has(spine.at(-1)!.id)) return;
  const placements = new Map(byId);
  const row = at.position.y + sourcePin[1].contact.y;
  const boxes = [rectAt(sourcePose.hitBounds, at.position)];
  let xOut = at.position.x + sourcePin[1].contact.x;

  for (const { id, pose, enter, exit } of spine.slice(1)) {
    const old = byId.get(id)!;
    const pin = pose.pinOffsets.get(enter)!;
    const position = {
      x: xOut + ir.grid - pin.contact.x,
      y: row - pin.contact.y,
    };
    let box = rectAt(pose.hitBounds, position);
    while (boxes.some((b) => rectsOverlap(box, b, 2))) {
      position.x += ir.grid;
      box = rectAt(pose.hitBounds, position);
    }
    boxes.push(box);
    placements.set(id, {
      position,
      rotation: pose.rotation,
      mirror: pose.mirror,
    });
    xOut = position.x + pose.pinOffsets.get(exit)!.contact.x;
    const tap = taps.get(id);
    if (tap) {
      const marker = byId.get(tap.marker)!;
      placements.set(tap.marker, {
        ...marker,
        position: {
          x: marker.position.x + position.x - old.position.x,
          y: marker.position.y + position.y - old.position.y,
        },
      });
    }
  }
  return {
    ...candidate,
    placements,
    reservedLabelBoxes: [],
    proxyEnergy: scorePlacementProxyV2(
      ir,
      placements,
      candidate.localRailClusters,
    ),
  };
}

export function selectPlacementFinalistsV2(
  ir: CompiledCircuitIR,
  pool: PlacementCandidateV2[],
  maxRouteTrials: number,
  search?: AutoLayoutOptions["search"],
): PlacementCandidateV2[] {
  pool.sort((a, b) => a.proxyEnergy - b.proxyEnergy);
  const canPolish = () =>
    !search?.signal?.aborted &&
    (search?.deadline === undefined || Date.now() < search.deadline);
  const polish = (ir: CompiledCircuitIR, candidate: PlacementCandidateV2) =>
    canPolish() ? polishPinAlignmentV2(ir, candidate, canPolish) : candidate;
  const polished = pool.slice(0, maxRouteTrials).map((c) => polish(ir, c));
  polished.sort((a, b) => a.proxyEnergy - b.proxyEnergy);
  const finalists = ensureTapPortFinalistDiversityV2(
    ir,
    pool,
    polished.slice(0, maxRouteTrials),
    polish,
  );
  const compact = canPolish() && compactPinTipSpineV2(ir, pool[0]!);
  if (compact) finalists.push(compact);
  return finalists;
}
