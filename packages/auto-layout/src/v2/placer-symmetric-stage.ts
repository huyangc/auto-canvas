import { compactMacroColumnGapV2 } from "./dc-spine-compaction.js";
import type { DerivedRect } from "@icm/model";
import { isTrueRailV2 } from "./placement-rails.js";
import { hasLocalGroundTerminalV2 } from "./motif-columns.js";
import {
  placementEscapeBoundsV2,
  rectsOverlap,
  snapToGrid,
} from "./placer-scoring.js";
import {
  crossHalfBridgeNetsV2,
  estimateCorridorTracksX,
  getPose,
  type PlacedCol,
  type TopologyState,
} from "./placer-stages.js";
import type { CompiledCircuitIR, StageNodeV2 } from "./types.js";

function allPassiveOrDiode(ir: CompiledCircuitIR, col: PlacedCol): boolean {
  return col.ids.every((id) => {
    const kind = ir.instances.get(id)?.kind;
    return kind === "passive" || kind === "diode";
  });
}

function axisColumnBands(
  ir: CompiledCircuitIR,
  state: TopologyState,
  pairedIds: readonly string[],
  axisCols: readonly PlacedCol[],
): { above: PlacedCol[]; middle: PlacedCol[]; below: PlacedCol[] } {
  const signalNet = (id: string, pin: string) => {
    const net = ir.logicalRoles.pinNet(id, pin);
    return net && !ir.effectiveRails.has(net) ? net : undefined;
  };
  const pairedSignalNets = new Set(
    pairedIds.flatMap((id) =>
      [...getPose(ir, state, id).pinOffsets.keys()].flatMap(
        (pin) => signalNet(id, pin) ?? [],
      ),
    ),
  );
  const channelNets = (cb: PlacedCol, index: 0 | 1) =>
    cb.ids.flatMap((id) => {
      const inst = ir.instances.get(id)!;
      const pin =
        inst.conductingChannel?.[index] ??
        (inst.kind === "source" ? (index === 0 ? "+" : "-") : undefined);
      return pin ? (signalNet(id, pin) ?? []) : [];
    });
  const sourceRail = (column: PlacedCol) => {
    if (column.ids.length !== 1) return undefined;
    const [id] = column.ids;
    if (!id || ir.instances.get(id)?.deviceClass !== "current-source")
      return undefined;
    return [...getPose(ir, state, id).pinOffsets.keys()]
      .map((pin) => isTrueRailV2(ir, ir.logicalRoles.pinNet(id, pin)))
      .find(Boolean);
  };
  const below: PlacedCol[] = [];
  const bridges = axisCols.filter(
    (col) =>
      allPassiveOrDiode(ir, col) &&
      new Set(
        col.ids.flatMap((id) =>
          [...getPose(ir, state, id).pinOffsets.keys()].flatMap((pin) => {
            const net = signalNet(id, pin);
            return net && pairedSignalNets.has(net) ? [net] : [];
          }),
        ),
      ).size > 1,
  );
  const bridgeSet = new Set(bridges);
  const remaining = new Set(axisCols.filter((col) => !bridgeSet.has(col)));
  const downstreamNets = new Set(pairedSignalNets);
  for (let changed = true; changed;) {
    changed = false;
    for (const cb of remaining) {
      const high = channelNets(cb, 0);
      const low = channelNets(cb, 1);
      const sourceConnected =
        cb.ids.some((id) => ir.instances.get(id)?.kind === "source") &&
        [...high, ...low].some((net) => pairedSignalNets.has(net));
      if (
        sourceRail(cb) === "supply" ||
        (!sourceConnected && !high.some((net) => downstreamNets.has(net)))
      )
        continue;
      below.push(cb);
      remaining.delete(cb);
      for (const net of low) downstreamNets.add(net);
      changed = true;
    }
  }

  const above: PlacedCol[] = [];
  const upstreamNets = new Set(pairedSignalNets);
  for (let changed = true; changed;) {
    changed = false;
    for (const cb of remaining) {
      const input =
        sourceRail(cb) === "supply"
          ? [...channelNets(cb, 0), ...channelNets(cb, 1)]
          : channelNets(cb, 1);
      if (!input.some((net) => upstreamNets.has(net))) continue;
      above.unshift(cb);
      remaining.delete(cb);
      for (const net of channelNets(cb, 0)) upstreamNets.add(net);
      changed = true;
    }
  }
  return { above, middle: [...bridges, ...remaining], below };
}

function visiblePinRows(
  ir: CompiledCircuitIR,
  state: TopologyState,
  col: PlacedCol,
) {
  return col.ids.flatMap((id) =>
    [...getPose(ir, state, id).pinOffsets].flatMap(([name, pin]) =>
      pin.visible
        ? [
            {
              net: ir.logicalRoles.pinNet(id, name),
              y: col.localPos.get(id)!.y + pin.contact.y,
              channel: ir.instances.get(id)?.conductingChannel?.includes(name),
            },
          ]
        : [],
    ),
  );
}

function bridgeShiftY(
  ir: CompiledCircuitIR,
  state: TopologyState,
  col: PlacedCol,
  paired: ReadonlySet<PlacedCol>,
): number {
  if (!allPassiveOrDiode(ir, col)) return col.shiftY;
  const pins = visiblePinRows(ir, state, col);
  const nets = new Set(
    pins.flatMap(({ net }) =>
      net && !ir.effectiveRails.has(net) ? [net] : [],
    ),
  );
  const pinsAtPeers = [...paired].flatMap((peer) =>
    visiblePinRows(ir, state, peer).flatMap(({ net, y, channel }) =>
      net && nets.has(net) ? [{ y: y + peer.shiftY, channel, net }] : [],
    ),
  );
  const channelNets = new Set(
    pinsAtPeers.filter(({ channel }) => channel).map(({ net }) => net),
  );
  const contacts = pinsAtPeers
    .filter(({ channel, net }) => channel || !channelNets.has(net))
    .map(({ y }) => y);
  if (!contacts.length) return col.shiftY;
  const target = contacts.reduce((sum, y) => sum + y, 0) / contacts.length;
  const ys = pins.map(({ y }) => y);
  return snapToGrid(target - (Math.min(...ys) + Math.max(...ys)) / 2, ir.grid);
}

function gateY(
  ir: CompiledCircuitIR,
  state: TopologyState,
  col: PlacedCol,
  id: string,
): number | undefined {
  const gate = ir.instances.get(id)?.channel?.gate;
  const local = col.localPos.get(id);
  const offset = gate && getPose(ir, state, id).pinOffsets.get(gate);
  if (local && offset) return col.shiftY + local.y + offset.contact.y;
}

function columnRect(col: PlacedCol): DerivedRect {
  return {
    x: col.originX + col.minX,
    y: col.shiftY + col.minY,
    width: col.maxX - col.minX,
    height: col.maxY - col.minY,
  };
}

function tuckLowerBiasColumn(
  ir: CompiledCircuitIR,
  state: TopologyState,
  col: PlacedCol,
  byDev: ReadonlyMap<string, PlacedCol>,
  below: readonly PlacedCol[],
  pairedBottom: number,
  placed: ReadonlySet<PlacedCol>,
  side: "left" | "right",
): boolean {
  if (!below.length || col.ids.some((id) => ir.instances.get(id)?.fixed))
    return false;
  const groups = ir.mirrorGroups.filter((group) =>
    group.memberIds.some((id) => col.ids.includes(id)),
  );
  const peers = groups.flatMap((group) =>
    group.memberIds.filter((id) => !col.ids.includes(id)),
  );
  if (
    !peers.length ||
    peers.some((id) => !below.some((axis) => axis.ids.includes(id)))
  )
    return false;
  const group = groups.find((group) => group.memberIds.includes(peers[0]!))!;
  const own = gateY(
    ir,
    state,
    col,
    group.memberIds.find((id) => col.ids.includes(id))!,
  );
  const target = gateY(ir, state, byDev.get(peers[0]!)!, peers[0]!);
  if (own === undefined || target === undefined) return false;
  const grid = ir.grid;
  const shiftY = col.shiftY + snapToGrid(target - own, grid);
  if (shiftY + col.minY < pairedBottom + 3 * grid) return false;
  const bandLeft = Math.min(...below.map((axis) => axis.originX + axis.minX));
  const bandRight = Math.max(...below.map((axis) => axis.originX + axis.maxX));
  const originX =
    side === "left"
      ? Math.floor((bandLeft - grid - col.maxX) / grid) * grid
      : Math.ceil((bandRight + grid - col.minX) / grid) * grid;
  const box = columnRect({ ...col, shiftY, originX });
  if ([...placed].some((other) => rectsOverlap(box, columnRect(other), grid)))
    return false;
  col.originX = originX;
  col.shiftY = shiftY;
  return true;
}

export function layoutSymmetricStageColumns(
  ir: CompiledCircuitIR,
  stage: StageNodeV2,
  state: TopologyState,
  colBoxes: PlacedCol[],
  cursorX: number,
  tight = false,
): number {
  const grid = ir.grid;
  const sym = stage.symmetry!;
  const byDev = new Map<string, PlacedCol>();
  for (const cb of colBoxes) {
    for (const id of cb.ids) byDev.set(id, cb);
  }

  // Align the two columns once, using their uppermost paired members.
  const aligned = new Set<PlacedCol>();
  for (const [l, r] of sym.pairs) {
    const lc = byDev.get(l)!;
    const rc = byDev.get(r)!;
    if (aligned.has(lc)) continue;
    aligned.add(lc);
    const [firstLeft, firstRight] = lc.ids.flatMap((id) =>
      sym.pairs.filter(
        ([left, right]) => left === id && byDev.get(right) === rc,
      ),
    )[0]!;
    const ly = lc.shiftY + lc.localPos.get(firstLeft)!.y;
    const ry = rc.shiftY + rc.localPos.get(firstRight)!.y;
    lc.shiftY += Math.max(0, ry - ly);
    rc.shiftY += Math.max(0, ly - ry);
  }

  const usedCols = new Set<number>();
  const axisCbs: PlacedCol[] = [];
  const axisSet = new Set(sym.axis);
  for (const cb of colBoxes) {
    if (cb.ids.some((id) => axisSet.has(id))) {
      axisCbs.push(cb);
      usedCols.add(cb.colIdx);
    }
  }

  const bridgeRows = crossHalfBridgeNetsV2(ir, stage).length > 0;
  const pairedCols = new Set(sym.pairs.flat().map((id) => byDev.get(id)!));
  const bands = axisColumnBands(ir, state, sym.pairs.flat(), axisCbs);
  const stackAxis = (
    columns: readonly PlacedCol[],
    bottom = -Infinity,
    clearance = 3 * grid,
  ) => {
    for (const cb of columns) {
      const id = cb.ids[0]!;
      const inst = ir.instances.get(id)!;
      const pose = getPose(ir, state, id);
      const pin =
        inst.conductingChannel?.[0] ?? (pose.pinOffsets.has("+") ? "+" : "0");
      const pinX = cb.parallelPassives
        ? 0
        : (pose.pinOffsets.get(pin)?.contact.x ?? 0);
      cb.originX = snapToGrid(-(cb.localPos.get(id)!.x + pinX), grid);
      const minShift = bottom + clearance - cb.minY;
      cb.shiftY = Math.max(cb.shiftY, Math.ceil(minShift / grid) * grid);
      bottom = cb.shiftY + cb.maxY;
      clearance = (hasLocalGroundTerminalV2(ir, cb.ids.at(-1)!) ? 7 : 3) * grid;
    }
    return bottom;
  };
  const headBottom = stackAxis(bands.above);
  for (const cb of bands.above) cb.axisHead = true;
  if (bands.above.length) {
    const pairedTop = Math.min(
      ...[...pairedCols].map((cb) => cb.shiftY + cb.minY),
    );
    const dy = Math.max(
      0,
      Math.ceil((headBottom + 3 * grid - pairedTop) / grid) * grid,
    );
    for (const cb of pairedCols) cb.shiftY += dy;
  }
  const pairedBottom = Math.max(
    0,
    ...[...pairedCols].map((cb) => cb.shiftY + cb.maxY),
  );
  if (bridgeRows) {
    for (const cb of aligned) {
      const id = cb.ids[0]!;
      if (
        cb.ids.length !== 1 ||
        ir.instances.get(id)?.kind !== "passive" ||
        !hasLocalGroundTerminalV2(ir, id)
      )
        continue;
      const peer = byDev.get(sym.pairs.find(([left]) => left === id)![1])!;
      cb.shiftY = peer.shiftY = pairedBottom - cb.maxY;
      cb.minX = getPose(ir, state, id).hitBounds.x;
      cb.maxX = cb.minX + getPose(ir, state, id).hitBounds.width;
      const peerBox = getPose(ir, state, peer.ids[0]!).hitBounds;
      peer.minX = peerBox.x;
      peer.maxX = peerBox.x + peerBox.width;
    }
  }
  let leftEdge = bridgeRows ? 0 : -grid;
  let rightEdge = bridgeRows ? 0 : grid;
  for (const cb of bands.middle) {
    cb.shiftY = bridgeShiftY(ir, state, cb, pairedCols);
  }
  bands.middle.sort((a, b) => a.shiftY + a.minY - (b.shiftY + b.minY));
  const middleBottom = stackAxis(bands.middle, headBottom, 2 * grid);
  stackAxis(bands.below, Math.max(middleBottom, pairedBottom));
  for (const cb of bands.middle) {
    if (cb.shiftY + cb.minY <= pairedBottom + grid) {
      leftEdge = Math.min(leftEdge, cb.originX + cb.minX);
      rightEdge = Math.max(rightEdge, cb.originX + cb.maxX);
    }
  }

  const colOrder = new Map(colBoxes.map((cb, idx) => [cb, idx]));
  const innerFirst = [...sym.pairs].sort(
    ([l], [r]) => colOrder.get(byDev.get(r)!)! - colOrder.get(byDev.get(l)!)!,
  );
  const escapeBounds = (column: PlacedCol) =>
    [...column.localPos].map(([id, point]) =>
      placementEscapeBoundsV2(getPose(ir, state, id), point),
    );
  let innerLeft = leftEdge;
  let innerRight = rightEdge;
  let hasInnerPair = false;
  for (const [l, r] of innerFirst) {
    const lc = byDev.get(l)!;
    const rc = byDev.get(r)!;
    if (usedCols.has(lc.colIdx)) continue;
    usedCols.add(lc.colIdx);
    usedCols.add(rc.colIdx);

    const tracks = estimateCorridorTracksX(
      ir,
      new Set(lc.ids),
      new Set(rc.ids),
    );
    const gap = tight
      ? (compactMacroColumnGapV2(ir, tracks) ??
        Math.max(2, Math.min(3, tracks)) * grid)
      : Math.max(bridgeRows ? 2 : 3, tracks + 1) * grid;
    const lxLoc = lc.localPos.get(l)!.x;
    const rxLoc = rc.localPos.get(r)!.x;
    const compactOuter = tight && hasInnerPair;
    const leftBounds = tight ? escapeBounds(lc) : [];
    const rightBounds = tight ? escapeBounds(rc) : [];
    const leftInner = compactOuter
      ? Math.max(...leftBounds.map(({ x, width }) => x + width))
      : lc.maxX;
    const rightInner = compactOuter
      ? Math.min(...rightBounds.map(({ x }) => x))
      : rc.minX;
    const needLeftHalf = Math.abs(
      (compactOuter ? innerLeft : leftEdge) - gap - (leftInner - lxLoc),
    );
    const needRightHalf =
      gap + rxLoc - rightInner + (compactOuter ? innerRight : rightEdge);
    const required = Math.max(needLeftHalf, needRightHalf);
    const halfSpan = Math.max(
      compactOuter
        ? Math.ceil(required / grid) * grid
        : snapToGrid(required, grid),
      (bridgeRows || tight ? 3 : 4) * grid,
    );
    lc.originX = snapToGrid(-halfSpan - lxLoc, grid);
    rc.originX = snapToGrid(halfSpan - rxLoc, grid);
    leftEdge = Math.min(leftEdge, lc.originX + lc.minX);
    rightEdge = Math.max(rightEdge, rc.originX + rc.maxX);
    if (tight) {
      // Adjacent pairs share the gap between their pin escapes.
      innerLeft = Math.min(
        innerLeft,
        ...leftBounds.map(({ x }) => lc.originX + x),
      );
      innerRight = Math.max(
        innerRight,
        ...rightBounds.map(({ x, width }) => rc.originX + x + width),
      );
      hasInnerPair = true;
    }
  }

  const colOrderWithAxis = colBoxes.findIndex((cb) => usedCols.has(cb.colIdx));
  const aux = colBoxes.filter((cb) => !usedCols.has(cb.colIdx));
  const leftAux = aux.filter(
    (cb) =>
      stage.columns[cb.colIdx]?.role === "bias" &&
      colOrder.get(cb)! < colOrderWithAxis,
  );
  const leftSet = new Set(leftAux);
  const rightAux = aux.filter((cb) => !leftSet.has(cb));
  const placed = new Set([...pairedCols, ...axisCbs]);
  for (const cb of [...leftAux].reverse()) {
    if (
      !tuckLowerBiasColumn(
        ir,
        state,
        cb,
        byDev,
        bands.below,
        pairedBottom,
        placed,
        "left",
      )
    ) {
      cb.originX = snapToGrid(
        leftEdge - (tight ? 2 : 4) * grid - cb.maxX,
        grid,
      );
      leftEdge = Math.min(leftEdge, cb.originX + cb.minX);
    }
    placed.add(cb);
  }
  for (const cb of rightAux) {
    if (
      stage.columns[cb.colIdx]?.role !== "bias" ||
      !tuckLowerBiasColumn(
        ir,
        state,
        cb,
        byDev,
        bands.below,
        pairedBottom,
        placed,
        "right",
      )
    ) {
      cb.originX = snapToGrid(
        rightEdge + (tight ? 2 : 4) * grid - cb.minX,
        grid,
      );
      rightEdge = Math.max(rightEdge, cb.originX + cb.maxX);
    }
    placed.add(cb);
  }

  const stageMinX = Math.min(...colBoxes.map((cb) => cb.originX + cb.minX));
  const shiftStageX = snapToGrid(
    (cursorX === 0 ? 0 : cursorX + (tight ? 2 : 4) * grid) - stageMinX,
    grid,
  );
  for (const cb of colBoxes) cb.originX += shiftStageX;
  return Math.max(...colBoxes.map((cb) => cb.originX + cb.maxX));
}

export function alignCrossColumnMirrorsInBand(
  ir: CompiledCircuitIR,
  state: TopologyState,
  bandCols: PlacedCol[],
  bandSymPairs: readonly (readonly [string, string])[],
) {
  const grid = ir.grid;
  const colOfDev = new Map<string, PlacedCol>();
  for (const cb of bandCols) {
    for (const id of cb.ids) colOfDev.set(id, cb);
  }
  const partnerOfCol = new Map<PlacedCol, PlacedCol>();
  for (const [l, r] of bandSymPairs) {
    const lc = colOfDev.get(l);
    const rc = colOfDev.get(r);
    if (lc && rc && lc !== rc) {
      partnerOfCol.set(lc, rc);
      partnerOfCol.set(rc, lc);
    }
  }

  for (const mg of ir.mirrorGroups) {
    const entries: { id: string; cb: PlacedCol; gateY: number }[] = [];
    for (const id of mg.memberIds) {
      const inst = ir.instances.get(id);
      const cb = colOfDev.get(id);
      if (!inst || !cb || inst.fixed || !inst.channel) continue;
      const y = gateY(ir, state, cb, id);
      if (y === undefined) continue;
      entries.push({ id, cb, gateY: y });
    }
    if (entries.length < 2) continue;
    if (new Set(entries.map((e) => e.cb)).size < 2) continue;
    const targetY = snapToGrid(Math.max(...entries.map((e) => e.gateY)), grid);
    // Moving a head down for gate alignment can break its conducting order.
    if (entries.some(({ cb, gateY }) => cb.axisHead && targetY > gateY))
      continue;

    const shifts = new Map<PlacedCol, number>();
    for (const { cb, gateY } of entries) {
      const dy = snapToGrid(targetY - gateY, grid);
      const partner = partnerOfCol.get(cb);
      shifts.set(cb, Math.max(dy, shifts.get(cb) ?? 0));
      if (partner) shifts.set(partner, Math.max(dy, shifts.get(partner) ?? 0));
    }
    for (const [col, dy] of shifts) col.shiftY += dy;
    if (!ir.sharedStageAxes.size) continue;

    // Independent mirror branches at the same gate level can share a
    // horizontal bus. Give each branch its own seat on that row.
    const movable = new Set(
      entries
        .map(({ cb }) => cb)
        .filter((col) => col.ids.length === 1 && !partnerOfCol.has(col)),
    );
    const occupied = bandCols
      .filter((col) => !movable.has(col))
      .map(columnRect);
    for (const col of movable) {
      const origin = col.originX;
      for (let distance = 0; ; distance += grid) {
        const offset = [-distance, distance].find((dx) => {
          col.originX = origin + dx;
          return occupied.every(
            (box) => !rectsOverlap(box, columnRect(col), grid),
          );
        });
        if (offset === undefined) continue;
        occupied.push(columnRect(col));
        break;
      }
    }
  }
}

/** Keep stage-local conducting stacks on the shared bilateral axis. */
export function layoutSharedStageAxisV2(
  ir: CompiledCircuitIR,
  stage: StageNodeV2,
  columns: readonly PlacedCol[],
  axisX: number,
  shared: Map<string, { x: number; bottom: number }>,
): number {
  const cohort = ir.sharedStageAxes.get(stage.id);
  if (!cohort) return axisX;
  const prior = shared.get(cohort);
  const minY = Math.min(...columns.map((col) => col.shiftY + col.minY));
  const shift = prior
    ? Math.max(
        0,
        Math.ceil((prior.bottom + 4 * ir.grid - minY) / ir.grid) * ir.grid,
      )
    : 0;
  const x = prior?.x ?? axisX;
  for (const col of columns) {
    col.originX += x - axisX;
    col.shiftY += shift;
  }
  shared.set(cohort, {
    x,
    bottom: Math.max(...columns.map((col) => col.shiftY + col.maxY)),
  });
  return x;
}
