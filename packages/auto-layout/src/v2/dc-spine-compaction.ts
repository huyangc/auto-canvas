import { coreDeviceCountV2 } from "./component-semantics.js";
import type { Point } from "@icm/model";
import type { Placement } from "../types.js";
import { parallelPassiveGroupsV2 } from "./motif-passives.js";
import { compareIds } from "../recognize.js";
import { isTrueRailV2 } from "./placement-rails.js";
import {
  placementEscapeBoundsV2,
  placementLabelBoundsV2,
  poseOf,
  rectAt,
  rectsOverlap,
  scorePlacementProxyV2,
  snapToGrid,
} from "./placer-scoring.js";
import {
  getPose,
  type PlacedCol,
  type TopologyState,
} from "./placer-stages.js";
import type {
  CompiledCircuitIR,
  CompiledInstanceV2,
  PlacementCandidateV2,
} from "./types.js";

interface DirectedEdge {
  from: number;
  to: number;
  weight: number;
}

/** Keep all acyclic edges, breaking cycles by weight and then fallback rank. */
export function topologicalOrderNodesV2(
  nodeIds: readonly number[],
  directedEdges: readonly DirectedEdge[],
  fallbackRankOf: (node: number) => number,
): number[] {
  const compare = (a: number, b: number) =>
    fallbackRankOf(a) - fallbackRankOf(b) || compareIds(String(a), String(b));
  const outgoing = new Map(
    nodeIds.map((id) => [id, new Map<number, number>()]),
  );
  const incoming = new Map(
    nodeIds.map((id) => [id, new Map<number, number>()]),
  );
  for (const { from, to, weight } of directedEdges) {
    if (from === to || !outgoing.has(from) || !incoming.has(to)) continue;
    const combined = (outgoing.get(from)!.get(to) ?? 0) + weight;
    outgoing.get(from)!.set(to, combined);
    incoming.get(to)!.set(from, combined);
  }

  const remaining = new Set(nodeIds);
  const ready = nodeIds.filter((id) => !incoming.get(id)!.size).sort(compare);
  const order: number[] = [];
  while (remaining.size) {
    if (!ready.length) {
      // A DFS back edge is part of a cycle. Edges from that cycle to downstream
      // nodes remain intact even when they carry less weight.
      const visited = new Set<number>();
      const path: number[] = [];
      const onPath = new Map<number, number>();
      const findCycle = (from: number): DirectedEdge[] | undefined => {
        visited.add(from);
        onPath.set(from, path.length);
        path.push(from);
        for (const to of outgoing.get(from)!.keys()) {
          const start = onPath.get(to);
          if (start !== undefined) {
            return path.slice(start).map((node, index, cycle) => {
              const next = cycle[index + 1] ?? to;
              return {
                from: node,
                to: next,
                weight: outgoing.get(node)!.get(next)!,
              };
            });
          }
          if (!visited.has(to)) {
            const cycle = findCycle(to);
            if (cycle) return cycle;
          }
        }
        path.pop();
        onPath.delete(from);
      };
      for (const id of [...remaining].sort(compare)) {
        if (visited.has(id)) continue;
        const cycle = findCycle(id);
        if (!cycle) continue;
        const backwards = ({ from, to }: DirectedEdge) =>
          Number(fallbackRankOf(from) <= fallbackRankOf(to));
        const { from, to } = cycle.sort(
          (a, b) =>
            a.weight - b.weight ||
            backwards(a) - backwards(b) ||
            compare(a.from, b.from) ||
            compare(a.to, b.to),
        )[0]!;
        outgoing.get(from)!.delete(to);
        incoming.get(to)!.delete(from);
        if (!incoming.get(to)!.size) ready.push(to);
        break;
      }
      continue;
    }
    const node = ready.shift()!;
    remaining.delete(node);
    order.push(node);
    for (const to of outgoing.get(node)!.keys()) {
      const predecessors = incoming.get(to)!;
      predecessors.delete(node);
      if (!predecessors.size) ready.push(to);
    }
    outgoing.delete(node);
    ready.sort(compare);
  }
  return order;
}

export function flowEdgesBetweenNodesV2(
  ir: CompiledCircuitIR,
  nodeOf: ReadonlyMap<string, number>,
): DirectedEdge[] {
  return ir.flowPairs.flatMap(({ aId, bId, sign }) => {
    const a = nodeOf.get(aId);
    const b = nodeOf.get(bId);
    if (a === undefined || b === undefined || a === b) return [];
    return [{ from: sign === 1 ? a : b, to: sign === 1 ? b : a, weight: 1 }];
  });
}

export function isHorizontalSignalBridgeV2(
  ir: CompiledCircuitIR,
  inst: CompiledInstanceV2,
  n0: string | undefined,
  n1: string | undefined,
): boolean {
  if (ir.feedbackModules.some((module) => module.memberIds.includes(inst.id)))
    return true;
  if (
    inst.symbolId.includes("capacitor") &&
    !isTrueRailV2(ir, n0) &&
    !isTrueRailV2(ir, n1)
  )
    return true;
  return [
    [n0, n1],
    [n1, n0],
  ].some(([source, input]) => {
    if (
      !source ||
      !input ||
      !ir.sourceOnlyNets.has(source) ||
      isTrueRailV2(ir, source)
    )
      return false;
    const pending = [input];
    const seen = new Set([source, input]);
    for (const next of pending) {
      if (isTrueRailV2(ir, next)) continue;
      for (const net of ir.nets.values()) {
        if (net.logicalNetId !== next) continue;
        for (const { instanceId, pinName, role } of net.terminals) {
          const peer = ir.instances.get(instanceId);
          if (
            peer?.channel?.gate === pinName ||
            (peer?.kind === "block" && role.includes("input"))
          )
            return true;
          if (!peer?.symbolId.includes("capacitor")) continue;
          for (const otherPin of peer.poses[0]?.pinOffsets.keys() ?? []) {
            const other = ir.logicalRoles.pinNet(peer.id, otherPin);
            if (!other || seen.has(other)) continue;
            seen.add(other);
            pending.push(other);
          }
        }
      }
    }
    return false;
  });
}

export function interBandGapV2(
  ir: CompiledCircuitIR,
  firstBand: readonly { stage: CompiledCircuitIR["stages"][number] }[],
  secondBand: readonly { stage: CompiledCircuitIR["stages"][number] }[],
): number {
  const first = new Set(firstBand.flatMap(({ stage }) => stage.memberIds));
  const second = new Set(secondBand.flatMap(({ stage }) => stage.memberIds));
  const crossing = new Set<string>();
  for (const net of ir.nets.values()) {
    if (
      !net.isRail &&
      net.terminals.some(({ instanceId }) => first.has(instanceId)) &&
      net.terminals.some(({ instanceId }) => second.has(instanceId))
    )
      crossing.add(net.logicalNetId);
  }
  return Math.min(16, 8 + crossing.size) * ir.grid;
}

export function compactBandVerticalY(
  ir: CompiledCircuitIR,
  state: TopologyState,
  columns: readonly PlacedCol[],
  symmetricPairs: readonly (readonly [string, string])[],
  bandTopY: number,
): void {
  const grid = ir.grid;
  const byId = new Map(
    columns.flatMap((col, index) => col.ids.map((id) => [id, index] as const)),
  );
  const locked = columns.map((col) =>
    col.ids.some((id) => ir.instances.get(id)!.fixed),
  );
  for (const [index, col] of columns.entries()) {
    if (locked[index]) col.shiftY = 0;
  }
  const symmetryLinks = symmetricPairs.flatMap(([a, b]) => {
    const left = byId.get(a);
    const right = byId.get(b);
    return left === undefined || right === undefined
      ? []
      : [[left, right] as const];
  });
  const alignedMirrors = ir.mirrorGroups.flatMap(({ memberIds }) => {
    const rows = new Map<number, number>();
    return memberIds.flatMap((id) => {
      const column = byId.get(id);
      const gate = ir.instances.get(id)?.channel?.gate;
      if (column === undefined || !gate) return [];
      const col = columns[column]!;
      const pin = getPose(ir, state, id).pinOffsets.get(gate);
      if (!pin?.visible) return [];
      const y = col.shiftY + col.localPos.get(id)!.y + pin.contact.y;
      const peer = rows.get(y);
      if (peer === undefined) rows.set(y, column);
      return peer === undefined || peer === column
        ? []
        : [[peer, column] as const];
    });
  });

  interface Terminal {
    column: number;
    originY: number;
    centerY: number;
    contactY: number;
    exitY: number;
  }
  const byNet = new Map<string, { highs: Terminal[]; lows: Terminal[] }>();
  for (const [id, column] of byId) {
    const inst = ir.instances.get(id)!;
    const pair = inst.conductingChannel;
    if (!pair) continue;
    const col = columns[column]!;
    const pose = getPose(ir, state, id);
    const localY = col.localPos.get(id)!.y;
    const originY = inst.fixed ? localY - bandTopY : snapToGrid(localY, grid);
    const pins = [...pose.pinOffsets.values()].filter((pin) => pin.visible);
    if (!pins.length) continue;
    const centerY =
      originY + pins.reduce((sum, pin) => sum + pin.contact.y, 0) / pins.length;
    for (const [index, name] of pair.entries()) {
      const net = ir.logicalRoles.pinNet(id, name);
      const pin = pose.pinOffsets.get(name);
      if (!net || ir.effectiveRails.has(net) || !pin?.visible) continue;
      const terms = byNet.get(net) ?? { highs: [], lows: [] };
      (index === 0 ? terms.highs : terms.lows).push({
        column,
        originY,
        centerY,
        contactY: originY + pin.contact.y,
        exitY: pin.outward.y,
      });
      byNet.set(net, terms);
    }
  }
  const constraints = [...byNet.values()].flatMap(({ highs, lows }) =>
    lows.flatMap((a) =>
      highs
        .filter((b) => b.column !== a.column)
        .map((b) => ({
          from: a.column,
          to: b.column,
          delta: Math.max(
            grid + Math.max(a.centerY - b.centerY, a.originY - b.originY),
            a.exitY === 1 && b.exitY === -1
              ? a.contactY - b.contactY + 2 * grid
              : -Infinity,
          ),
          originDelta: a.originY - b.originY,
        })),
    ),
  );
  const incident = new Set(constraints.flatMap(({ from, to }) => [from, to]));

  const solve = (links: readonly (readonly [number, number])[]) => {
    const roots = columns.map((_, i) => i);
    const root = (i: number): number => {
      if (roots[i] !== i) roots[i] = root(roots[i]!);
      return roots[i]!;
    };
    for (const [a, b] of links) roots[root(b)] = root(a);
    const groups = columns.map((_, i) => root(i));
    const groupIds = [...new Set(groups)];
    const fixed = new Set(groups.filter((_, i) => locked[i]));
    const initialY = columns.map((col) => col.shiftY);
    const edges = constraints
      .map(({ from, to, delta }) => ({
        from: groups[from]!,
        to: groups[to]!,
        weight: 1,
        delta: delta + initialY[from]! - initialY[to]!,
      }))
      .filter(({ from, to }) => from !== to);
    const rank = new Map<number, number>();
    const limit = new Map<number, number>();
    for (const [i, group] of groups.entries()) {
      rank.set(
        group,
        Math.min(rank.get(group) ?? Infinity, initialY[i]! + columns[i]!.minY),
      );
      limit.set(
        group,
        Math.min(
          limit.get(group) ?? Infinity,
          Math.max(0, 28 * grid - initialY[i]!),
        ),
      );
    }
    const order = topologicalOrderNodesV2(groupIds, edges, (id) =>
      rank.get(id)!,
    );
    const shifts = new Map(groupIds.map((id) => [id, 0]));
    const outgoing = new Map<number, typeof edges>();
    for (const edge of edges) {
      const list = outgoing.get(edge.from) ?? [];
      list.push(edge);
      outgoing.set(edge.from, list);
    }
    const processed = new Set<number>();
    for (const from of order) {
      processed.add(from);
      for (const { to, delta } of outgoing.get(from) ?? []) {
        if (fixed.has(to) || processed.has(to)) continue;
        const y = Math.ceil((shifts.get(from)! + delta) / grid) * grid;
        shifts.set(to, Math.min(limit.get(to)!, Math.max(shifts.get(to)!, y)));
      }
    }
    return groups.map((id, i) => initialY[i]! + shifts.get(id)!);
  };

  if (constraints.length) {
    const countInversions = (shifts: readonly number[]) =>
      constraints.filter(
        ({ from, to, originDelta }) =>
          shifts[from]! + originDelta > shifts[to]!,
      ).length;
    const rigid = solve([...symmetryLinks, ...alignedMirrors]);
    const separate = alignedMirrors.length ? solve(symmetryLinks) : rigid;
    const current = columns.map(({ shiftY }) => shiftY);
    const preferred =
      countInversions(rigid) <= countInversions(separate) ? rigid : separate;
    if (countInversions(preferred) <= countInversions(current)) {
      columns.forEach((col, i) => {
        col.shiftY = preferred[i]!;
      });
    }
  }

  alignSignalSpine(
    ir,
    state,
    columns,
    byId,
    new Set([
      ...incident,
      ...locked.flatMap((fixed, i) => (fixed ? [i] : [])),
      ...symmetryLinks.flat(),
      ...alignedMirrors.flat(),
    ]),
    bandTopY,
  );

  const stageByDevice = new Map(
    ir.stages.flatMap((stage) =>
      stage.memberIds.map((id) => [id, stage] as const),
    ),
  );
  const paired = new Set(symmetryLinks.flat());
  const nets = new Map(
    [...ir.nets.values()].map((net) => [net.logicalNetId, net]),
  );
  for (const [index, column] of columns.entries()) {
    const [id] = column.ids;
    if (
      !id ||
      column.ids.length !== 1 ||
      locked[index] ||
      paired.has(index) ||
      ir.instances.get(id)?.deviceClass !== "current-source"
    )
      continue;
    const pins = [...getPose(ir, state, id).pinOffsets].filter(
      ([, pin]) => pin.visible,
    );
    if (pins.length !== 2) continue;
    for (const [name, pin] of pins) {
      const net = ir.logicalRoles.pinNet(id, name);
      if (!net || isTrueRailV2(ir, net)) continue;
      const railName = pins.find(([other]) => other !== name)?.[0];
      const rail =
        railName && isTrueRailV2(ir, ir.logicalRoles.pinNet(id, railName));
      if (!rail) continue;
      const owner = stageByDevice.get(id);
      const contacts = (nets.get(net)?.terminals ?? []).flatMap(
        ({ instanceId, pinName }) => {
          const peerIndex = byId.get(instanceId);
          if (
            peerIndex === undefined ||
            peerIndex === index ||
            stageByDevice.get(instanceId) !== owner
          )
            return [];
          const peer = columns[peerIndex]!;
          const offset = getPose(ir, state, instanceId).pinOffsets.get(pinName);
          if (!offset?.visible) return [];
          const localY = peer.localPos.get(instanceId)!.y;
          const y = ir.instances.get(instanceId)?.fixed
            ? localY - bandTopY
            : localY + peer.shiftY;
          return y + offset.contact.y;
        },
      );
      if (!contacts.length) continue;
      const local = column.localPos.get(id)!.y + pin.contact.y;
      column.shiftY =
        rail === "ground"
          ? Math.max(
              column.shiftY,
              Math.ceil((Math.max(...contacts) + 2 * grid - local) / grid) *
                grid,
            )
          : Math.min(
              column.shiftY,
              Math.floor((Math.min(...contacts) - 2 * grid - local) / grid) *
                grid,
            );
    }
  }
}

function alignSignalSpine(
  ir: CompiledCircuitIR,
  state: TopologyState,
  columns: readonly PlacedCol[],
  byId: ReadonlyMap<string, number>,
  immovable: ReadonlySet<number>,
  bandTopY: number,
): void {
  const movable = new Set(
    columns.flatMap((col, i) => {
      if (col.ids.length !== 1 || immovable.has(i)) return [];
      const inst = ir.instances.get(col.ids[0]!)!;
      const kind = inst.kind;
      if (kind === "passive") {
        const pins = [
          ...getPose(ir, state, inst.id).pinOffsets.values(),
        ].filter((pin) => pin.visible);
        if (pins.length !== 2 || pins[0]!.contact.y !== pins[1]!.contact.y)
          return [];
      } else if (kind !== "source" && kind !== "block") return [];
      return [i];
    }),
  );
  if (!movable.size) return;

  const receiverNets = new Set(
    [...byId].flatMap(([id]) => {
      const gate = ir.instances.get(id)?.channel?.gate;
      const net = gate && ir.logicalRoles.pinNet(id, gate);
      return net ? [net] : [];
    }),
  );
  const peers = new Map<number, { own: number; peer: number; y: number }[]>();
  const localY = (id: string, column: number, offset: number) =>
    snapToGrid(columns[column]!.localPos.get(id)!.y, ir.grid) + offset;
  for (const net of ir.nets.values()) {
    if (isTrueRailV2(ir, net.logicalNetId)) continue;
    const pins = net.terminals.flatMap(({ instanceId: id, pinName, role }) => {
      const col = byId.get(id);
      const pin =
        col === undefined
          ? undefined
          : getPose(ir, state, id).pinOffsets.get(pinName);
      if (col === undefined || !pin?.visible) return [];
      const inst = ir.instances.get(id)!;
      const channel = inst.channel;
      const signal =
        movable.has(col) ||
        channel?.gate === pinName ||
        channel?.drain === pinName ||
        role.includes("input") ||
        role.includes("output");
      return signal
        ? [
            {
              col,
              id,
              role,
              y: localY(id, col, pin.contact.y),
              exitY: pin.outward.y,
            },
          ]
        : [];
    });
    for (const a of pins) {
      if (!movable.has(a.col)) continue;
      const list = peers.get(a.col) ?? [];
      for (const b of pins) {
        if (a.col === b.col) continue;
        const own = ir.instances.get(a.id)!;
        const other = ir.instances.get(b.id)!;
        // A vertically exiting independent source needs room for its bend
        // into a gate, unless it is the start of a horizontal series spine.
        if (
          own.kind === "source" &&
          columns[b.col]!.ids.some((id) => ir.instances.get(id)?.channel)
        )
          continue;
        if (
          own.kind === "block" &&
          other.kind === "block" &&
          !(a.role.includes("input") && b.role.includes("output"))
        )
          continue;
        const shortInput =
          own.kind === "source" &&
          other.kind === "passive" &&
          [...getPose(ir, state, b.id).pinOffsets.keys()].some((name) =>
            receiverNets.has(ir.logicalRoles.pinNet(b.id, name) ?? ""),
          );
        list.push({
          own: a.y,
          peer: b.col,
          y: b.y - (shortInput ? 2 * ir.grid * a.exitY : 0),
        });
      }
      peers.set(a.col, list);
    }
  }

  const fixedBounds = [...ir.instances.values()].flatMap((inst) => {
    if (!inst.fixed) return [];
    const pos = ir.cleaned.instances.find(({ id }) => id === inst.id)?.placement
      ?.position;
    return pos ? [rectAt(getPose(ir, state, inst.id).hitBounds, pos)] : [];
  });
  const bounds = (col: PlacedCol, shiftY: number) => ({
    x: col.originX + col.minX,
    y: bandTopY + shiftY + col.minY,
    width: col.maxX - col.minX,
    height: col.maxY - col.minY,
  });

  const anchored = new Set(
    columns.flatMap((_, i) => (movable.has(i) ? [] : [i])),
  );
  while (movable.size) {
    let changed = false;
    for (const i of movable) {
      const col = columns[i]!;
      const targets = (peers.get(i) ?? [])
        .filter(({ peer }) => anchored.has(peer))
        .map(({ own, peer, y }) => y + columns[peer]!.shiftY - own)
        .filter((y) => y >= 0 && snapToGrid(y, ir.grid) === y)
        .sort(
          (a, b) =>
            Math.abs(a - col.shiftY) - Math.abs(b - col.shiftY) || a - b,
        );
      const target = targets.find((y) => {
        const box = bounds(col, y);
        return (
          !fixedBounds.some((fixed) => rectsOverlap(box, fixed, ir.grid)) &&
          !columns.some(
            (other) =>
              other !== col &&
              rectsOverlap(box, bounds(other, other.shiftY), ir.grid),
          )
        );
      });
      if (target === undefined) continue;
      col.shiftY = target;
      movable.delete(i);
      anchored.add(i);
      changed = true;
    }
    if (changed) continue;
    // A block-only cascade has no transistor anchor. Keep the leftmost
    // remaining block at its seed height and propagate from there.
    const block = [...movable]
      .filter((i) => ir.instances.get(columns[i]!.ids[0]!)!.kind === "block")
      .sort((a, b) => columns[a]!.originX - columns[b]!.originX)[0];
    if (block === undefined) break;
    movable.delete(block);
    anchored.add(block);
  }
}

export function compactMacroColumnGapV2(
  ir: CompiledCircuitIR,
  tracks: number,
): number | undefined {
  if (ir.instances.size >= 16 && coreDeviceCountV2(ir) > 10)
    return Math.max(2, Math.min(3, Math.ceil(tracks / 2) + 1)) * ir.grid;
}

export function columnGapV2(
  ir: CompiledCircuitIR,
  column: PlacedCol,
  tracks: number,
  tight = false,
): number {
  if (tight)
    return (
      compactMacroColumnGapV2(ir, tracks) ??
      Math.max(2, Math.min(4, tracks)) * ir.grid
    );
  const inst =
    column.ids.length === 1 ? ir.instances.get(column.ids[0]!) : undefined;
  const axialPassive =
    inst?.kind === "passive" &&
    !inst.conductingChannel &&
    ![...ir.instances.values()].some(
      ({ channel, kind }) => channel || kind === "block",
    );
  return (
    Math.max(axialPassive ? 2 : 3, tracks + (axialPassive ? 1 : 2)) * ir.grid
  );
}

export function placedNetPinPointsV2(
  ir: CompiledCircuitIR,
  state: TopologyState,
  placements: ReadonlyMap<string, Placement>,
  netId: string | undefined,
  excludeMinor: boolean,
  outputsOnly: boolean,
): Point[] {
  if (!netId) return [];
  return (ir.nets.get(netId)?.terminals ?? []).flatMap(
    ({ instanceId, pinName }) => {
      const placed = placements.get(instanceId);
      const inst = ir.instances.get(instanceId);
      if (!placed || !inst) return [];
      if (
        excludeMinor &&
        (inst.kind === "port" || inst.kind === "ground" || inst.kind === "vdd")
      )
        return [];
      const pin = getPose(ir, state, instanceId).pinOffsets.get(pinName);
      if (!pin || (outputsOnly && !pin.role.includes("output"))) return [];
      return [
        {
          x: placed.position.x + pin.contact.x,
          y: placed.position.y + pin.contact.y,
        },
      ];
    },
  );
}

/** A feedback bridge still participates in DC and forward-order constraints. */
export function constrainDetachedBridgeSeatV2(
  ir: CompiledCircuitIR,
  id: string,
  placements: ReadonlyMap<string, Placement>,
  preferred: Point,
): Point {
  const x = { min: -Infinity, max: Infinity };
  const y = { min: -Infinity, max: Infinity };
  for (const { aId, bId, sign } of ir.flowPairs) {
    const from = sign === 1 ? aId : bId;
    const to = sign === 1 ? bId : aId;
    const upstream = to === id ? placements.get(from) : undefined;
    const downstream = from === id ? placements.get(to) : undefined;
    if (upstream) x.min = Math.max(x.min, upstream.position.x);
    if (downstream) x.max = Math.min(x.max, downstream.position.x);
  }
  const channel = ir.instances.get(id)?.conductingChannel;
  if (channel) {
    const [high, low] = channel.map((pin) => ir.logicalRoles.pinNet(id, pin));
    for (const [peerId, placement] of placements) {
      const peer = ir.instances.get(peerId)?.conductingChannel;
      if (!peer) continue;
      if (
        high &&
        !ir.effectiveRails.has(high) &&
        ir.logicalRoles.pinNet(peerId, peer[1]) === high
      ) {
        y.min = Math.max(y.min, placement.position.y + ir.grid);
      }
      if (
        low &&
        !ir.effectiveRails.has(low) &&
        ir.logicalRoles.pinNet(peerId, peer[0]) === low
      ) {
        y.max = Math.min(y.max, placement.position.y - ir.grid);
      }
    }
  }
  const clamp = (val: number, { min, max }: typeof x) =>
    min <= max ? Math.min(max, Math.max(min, val)) : val;
  return { x: clamp(preferred.x, x), y: clamp(preferred.y, y) };
}

/**
 * Empty cuts preserve orthogonal ordering and leave a grid track between
 * opposing pin escapes. A cut may transport a rigid group as a whole.
 */
export function* whitespacePullInsV2(
  axis: "x" | "y",
  grid: number,
  boxes: ReadonlyMap<
    string,
    { x: number; y: number; width: number; height: number }
  >,
  fixed: ReadonlySet<string>,
  rigidGroups: readonly (readonly string[])[],
  gap = 3 * grid,
) {
  const span = axis === "x" ? "width" : "height";
  const order = [...boxes].sort(([, a], [, b]) => a[axis] - b[axis]);
  const limits = new Map(order.map(([id, box]) => [id, box[axis]]));
  const groupSpans = rigidGroups.map((ids) => {
    const positions = ids.flatMap((id) => limits.get(id) ?? []);
    return { min: Math.min(...positions), max: Math.max(...positions) };
  });
  const gaps: { cut: number; delta: number }[] = [];
  let end = -Infinity;
  for (const [, box] of order) {
    const cut = box[axis];
    const delta = Math.floor((cut - end - gap) / grid) * grid;
    if (
      Number.isFinite(delta) &&
      delta > 0 &&
      !groupSpans.some(({ min, max }) => min < cut && cut <= max)
    ) {
      gaps.push({ cut, delta });
    }
    end = Math.max(end, cut + box[span]);
  }

  for (const { cut, delta } of gaps.sort((a, b) => b.delta - a.delta)) {
    const before = order.filter(([, box]) => box[axis] < cut).map(([id]) => id);
    const after = order.filter(([, box]) => box[axis] >= cut).map(([id]) => id);
    if (!after.some((id) => fixed.has(id))) yield { ids: after, delta: -delta };
    else if (!before.some((id) => fixed.has(id))) yield { ids: before, delta };
  }
}

/** Pull toward the median pin alignment, then test the nearest exact rows. */
export function pinAlignmentTargetsYV2(
  peerOrigins: readonly Point[],
  grid: number,
) {
  const ys = peerOrigins.map(({ y }) => y).sort((a, b) => a - b);
  if (!ys.length) return [];
  const median =
    (ys[Math.floor((ys.length - 1) / 2)]! + ys[Math.floor(ys.length / 2)]!) / 2;
  const exact = [...new Set(ys)].filter((y) => snapToGrid(y, grid) === y);
  exact.sort((a, b) => Math.abs(a - median) - Math.abs(b - median) || a - b);
  return [...new Set([snapToGrid(median, grid), ...exact.slice(0, 3)])];
}

/** Close empty tracks while keeping structural groups and clustered markers rigid. */
export function compactPlacementSpacingV2(
  ir: CompiledCircuitIR,
  candidate: PlacementCandidateV2,
  axesToCompact: readonly ("x" | "y")[] = ["x", "y"],
): PlacementCandidateV2 {
  const placements = new Map(candidate.placements);
  const poses = new Map(
    [...placements].map(([id, at]) => [id, poseOf(ir.instances.get(id)!, at)!]),
  );
  const boxes = new Map(
    [...placements].map(([id, at]) => [
      id,
      placementEscapeBoundsV2(poses.get(id)!, at.position),
    ]),
  );
  const fixed = new Set(
    [...ir.instances.values()].filter(({ fixed }) => fixed).map(({ id }) => id),
  );
  const rigid = [
    ...parallelPassiveGroupsV2(ir),
    ...[...ir.stacks, ...ir.columnAlignmentStacks].map(({ a, b }) => [
      a.id,
      b.id,
    ]),
    ...ir.stages.flatMap(({ symmetry }) =>
      symmetry ? [[...symmetry.pairs.flat(), ...symmetry.axis]] : [],
    ),
    ...ir.mirrorGroups.map(({ memberIds }) => memberIds),
    ...[...(candidate.localRailClusters?.values() ?? [])].flatMap((clusters) =>
      clusters.map((pins) => pins.map(({ instanceId }) => instanceId)),
    ),
    [...(candidate.alignedStageRowIds ?? [])],
  ];
  const axes = new Map<string, string[]>();
  for (const stage of ir.stages) {
    const cohort = ir.sharedStageAxes.get(stage.id);
    if (!cohort) continue;
    const members = axes.get(cohort) ?? [];
    members.push(...stage.memberIds);
    axes.set(cohort, members);
  }
  for (const axis of axesToCompact) {
    const groups =
      axis === "x"
        ? [
            ...rigid,
            ...axes.values(),
            ...ir.stages.flatMap(({ columns }) =>
              columns.map(({ members }) => members),
            ),
          ]
        : rigid;
    for (let iteration = 0; iteration < 4; iteration++) {
      const { value: move } = whitespacePullInsV2(
        axis,
        ir.grid,
        boxes,
        fixed,
        groups,
        ir.grid,
      ).next();
      if (!move) break;
      for (const id of move.ids) {
        const at = placements.get(id)!;
        const box = boxes.get(id)!;
        placements.set(id, {
          ...at,
          position: { ...at.position, [axis]: at.position[axis] + move.delta },
        });
        boxes.set(id, { ...box, [axis]: box[axis] + move.delta });
      }
    }
  }
  return {
    ...candidate,
    placements,
    reservedLabelBoxes: [...placements].flatMap(
      ([id, at]) =>
        placementLabelBoundsV2(
          ir.instances.get(id)!,
          poses.get(id)!,
          at.position,
        ) ?? [],
    ),
    proxyEnergy: scorePlacementProxyV2(
      ir,
      placements,
      candidate.localRailClusters,
    ),
  };
}
