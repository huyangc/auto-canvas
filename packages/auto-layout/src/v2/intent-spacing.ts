import { spanCost } from "./topology-cost.js";
import type { Tracks } from "./intent-tracks.js";
import {
  type Axis,
  type Graph,
  type Anchor,
  type Pin,
  graphParts,
  from,
  other,
} from "./topology-graph.js";
import type { CompiledCircuitIR, PlacementCandidateV2 } from "./types.js";

type Parts = Graph["parts"];
type Contact = Pick<Pin, "id" | "name">;
// X links are separate drains controlled by the same physical signal.
// Y links join two channel ends. For both axes a reference must have
// a drain tied to its own gate and to a second control of that family.
type Pair = { a: Contact; b: Contact; axis: Axis; reference: boolean };
export type BranchPaths = readonly (Pair & { spans: readonly number[] })[];

// In grid steps. Leave one landing at either end of a reference
// and a separate landing on each side of two independent drops.
// A local reference can span a device row before it looks detached.
export const leadRoom = 2;
const dropRoom = 2 * leadRoom;
export const rowPitch = dropRoom + leadRoom;
// A horizontal bias connection may span both sides of a local stage.
const localControl = 2 * rowPitch;

function contact(parts: Parts, point: Contact) {
  return parts.get(point.id)?.pins.get(point.name);
}
function gate(parts: Parts, id: string) {
  const p = parts.get(id);
  return p?.instance.channel && p.pins.get(p.instance.channel.gate);
}

// Two poles facing across a physical connection define a column.
// Look for a reference where one drain (or collector) also drives
// at least one other gate (or base) of the same family on this tree.
function* branchPairs(
  ir: CompiledCircuitIR,
  netIds: Iterable<string>,
  includeRows: boolean,
): Generator<Pair> {
  for (const netId of netIds) {
    const net = ir.nets.get(netId);
    if (
      !net ||
      net.isRail ||
      ir.effectiveRails.has(net.logicalNetId) ||
      net.policy === "local-port-clusters"
    )
      continue;
    const controls = new Map<string, Contact[]>();
    const poles: Contact[] = [];
    for (const { instanceId: id, pinName: name } of net.terminals) {
      const device = ir.instances.get(id);
      if (!device?.channel) continue;
      const { drain, source, gate } = device.channel;
      if (name === drain || name === source) poles.push({ id, name });
      if (name !== gate || !device.polarity || ir.passSwitches.ids.has(id))
        continue;
      const family = device.kind + device.polarity;
      const group = controls.get(family) ?? [];
      group.push({ id, name: drain });
      controls.set(family, group);
    }
    let reference = false;
    for (const members of controls.values()) {
      if (members.length < 2) continue;
      const drives = members.some(
        (p) => ir.roles.pinNet(p.id, p.name) === netId,
      );
      reference ||= drives;
      if (!includeRows) continue;
      for (const [i, a] of members.entries()) {
        const left = ir.roles.pinNet(a.id, a.name);
        if (left === undefined) continue;
        for (const b of members.slice(i + 1)) {
          const right = ir.roles.pinNet(b.id, b.name);
          // A bank of parallel fingers does not need separate drops.
          if (right !== undefined && left !== right)
            yield {
              a,
              b,
              axis: "x",
              reference: left === netId || right === netId,
            };
        }
      }
    }
    const [a, b] = poles;
    if (
      poles.length === 2 &&
      a &&
      b &&
      a.id !== b.id &&
      !ir.passSwitches.ids.has(a.id) &&
      !ir.passSwitches.ids.has(b.id)
    )
      yield { a, b, axis: "y", reference };
  }
}

export function branchPins(parts: Parts, { a, b, axis }: Pair) {
  const p = contact(parts, a),
    q = contact(parts, b);
  if (!p || !q || !p.outward.y) return;
  if (p.outward.y !== (axis === "x" ? q.outward.y : -q.outward.y)) return;
  return { p, q };
}

// Extend a common control through the two distinct drain nets. Two
// identical devices in the next tier can be read as a pair even when
// their own controls are unrelated. Require an unambiguous channel
// connection at both ends. Never propagate across a common supply.
export function* companionRows(
  ir: CompiledCircuitIR,
  pairs: BranchPaths,
  parts: Parts,
): Generator<[Pin, Pin]> {
  const opposite = new Map<string, Contact>();
  const register = (a: Contact, b: Contact) => {
    if (ir.instances.get(a.id)?.channel?.drain === a.name)
      opposite.set(a.id, b);
  };
  for (const { a, b, axis } of pairs)
    if (axis === "y") {
      const x = contact(parts, a),
        y = contact(parts, b);
      if (
        !x ||
        !y ||
        x.outward.y !== -y.outward.y ||
        (y.y - x.y) * x.outward.y <= 0
      )
        continue;
      register(a, b);
      register(b, a);
    }
  for (const pair of pairs) {
    if (pair.axis !== "x") continue;
    const controls = branchPins(parts, pair);
    if (!controls || controls.p.y !== controls.q.y) continue;
    const a = opposite.get(pair.a.id);
    const b = opposite.get(pair.b.id);
    if (!a || !b || a.id === b.id || a.name !== b.name) continue;
    const left = ir.instances.get(a.id),
      right = ir.instances.get(b.id);
    if (
      left?.polarity &&
      left.kind === right?.kind &&
      left.polarity === right.polarity
    ) {
      const ends = branchPins(parts, { axis: "x", a, b, reference: false });
      if (
        ends &&
        ends.p.y === ends.q.y &&
        ends.p.x === controls.p.x &&
        ends.q.x === controls.q.x
      )
        yield [ends.p, ends.q];
    }
  }

  // Common-source reference groups on one supply bank occupy
  // a single tier. A refolding must not stagger an intact tier.
  const seen = new Map<string, Pin>();
  for (const { axis, reference, a, b } of pairs) {
    if (axis !== "x" || !reference) continue;
    for (const p of [a, b]) {
      const d = ir.instances.get(p.id);
      if (!d?.channel) continue;
      const pin = parts.get(p.id)?.pins.get(d.channel.source);
      if (!pin?.outward.y) continue;
      const net = ir.roles.pinNet(p.id, pin.name);
      if (net === undefined || ir.nets.get(net)?.policy === "local-markers")
        continue;
      const key = JSON.stringify([
        net,
        d.kind,
        d.polarity,
        pin.y,
        pin.outward.y,
      ]);
      const prev = seen.get(key);
      if (prev && prev.id !== p.id) yield [prev, pin];
      seen.set(key, pin);
    }
  }
}

// Take offsets from the two primary layouts before either is routed.
// Only retain terminal identities and relative distances. Reprojection
// resolves the anchors again after translations and changes of side.
export function initialBranchPaths(
  ir: CompiledCircuitIR,
  tracks: Tracks,
  primary: readonly PlacementCandidateV2[],
): BranchPaths {
  if (!tracks.length) return [];
  const seeds = primary
    .slice(0, 2)
    .map((s) => graphParts(ir, s.placements))
    .filter((p) => p !== undefined);
  if (!seeds.length) return [];
  const result = [];
  const netIds = new Set(tracks.map((t) => t.netId));
  for (const pair of branchPairs(ir, netIds, true)) {
    const spans = new Set<number>();
    for (const parts of seeds) {
      const pins = branchPins(parts, pair);
      if (!pins) continue;
      const { p, q } = pins;
      const d = Math.abs(p[pair.axis] - q[pair.axis]);
      if (!d || d % ir.grid) continue;
      spans.add(
        pair.axis === "x"
          ? Math.max(d, dropRoom * ir.grid)
          : Math.min(rowPitch * ir.grid, Math.max(d, leadRoom * ir.grid)),
      );
    }
    result.push({ ...pair, spans: [...spans] });
  }
  return result;
}

function facingGates(parts: Parts, a: string, b: string) {
  const p = gate(parts, a),
    q = gate(parts, b);
  if (
    p &&
    q &&
    p.y === q.y &&
    p.outward.x === -q.outward.x &&
    (q.x - p.x) * p.outward.x > 0
  )
    return { p, q };
}

// The gate connection may run through taps. Walk monotonically on
// that conductor, stopping at any bend or different device terminal.
function straightControl(g: Graph, a: string, b: string) {
  const gates = facingGates(g.parts, a, b);
  if (!gates) return false;
  const { p, q } = gates;
  let at: Anchor = p.id;
  let x = p.x;
  while ((q.x - x) * p.outward.x > 0) {
    const arm = (g.incident.get(at) ?? []).find((l) => {
      if (l.line.length !== 2) return false;
      const { start, end } = from(l, at);
      return (
        (!start.outward || start === p) &&
        end.y === p.y &&
        (end.x - x) * p.outward.x > 0
      );
    });
    if (!arm) return false;
    const { end } = from(arm, at);
    if (end.outward) return end === q;
    at = end.id;
    x = end.x;
  }
  return false;
}

type Interval = {
  a: Pin;
  b: Pin;
  axis: Axis;
  min: number;
  max: number;
  reference: boolean;
};
function aligned(parts: Parts, path: Pair) {
  const pins = branchPins(parts, path);
  if (!pins) return;
  let { p, q } = pins;
  const { axis } = path;
  if (p[other(axis)] !== q[other(axis)]) return;
  if (p[axis] > q[axis]) [p, q] = [q, p];
  if (axis === "y" && p.outward.y <= 0) return;
  return { a: p, b: q, gap: q[axis] - p[axis] };
}

// A high-fanout reference can have a single conducting column even
// when the tree is too large to project tracks. Scan its poles without
// enumerating pairs of control pins or adding any projection anchors.
export function referenceColumns(ir: CompiledCircuitIR) {
  return [...branchPairs(ir, ir.nets.keys(), false)].filter((p) => p.reference);
}

export function intervals(grid: number, paths: readonly Pair[], parts: Parts) {
  const bounds: Interval[] = [];
  const staggered: Pair[] = [];
  for (const path of paths) {
    const { axis, reference } = path;
    const span = aligned(parts, path);
    if (!span) {
      if (axis === "x" || reference) staggered.push(path);
      continue;
    }
    const { a, b, gap } = span;
    const min = axis === "x" ? dropRoom : reference ? leadRoom : 0;
    bounds.push({
      a,
      b,
      axis,
      reference,
      min: Math.min(gap, min * grid),
      max:
        axis === "y" && reference ? Math.max(gap, rowPitch * grid) : Infinity,
    });
  }
  return { bounds, staggered };
}

function separation(parts: Parts, { a, b, axis }: Interval) {
  const p = contact(parts, a),
    q = contact(parts, b);
  if (
    !p ||
    !q ||
    p.outward.y !== a.outward.y ||
    q.outward.y !== b.outward.y ||
    p[other(axis)] !== q[other(axis)]
  )
    return;
  return q[axis] - p[axis];
}

export function branchSpacing(
  ir: CompiledCircuitIR,
  paths: BranchPaths,
  initial: Graph,
) {
  const { bounds, staggered } = intervals(ir.grid, paths, initial.parts);
  // Preserve a gate row only if the conductor runs all the way
  // across. A wide bias distribution can already span several stages.
  function local(parts: Parts, pair: Pair) {
    const pins = branchPins(parts, pair);
    return !!pins && Math.abs(pins.q.x - pins.p.x) <= localControl * ir.grid;
  }
  const direct: { pair: Pair; short: boolean }[] = [];
  const indirect: Pair[] = [];
  for (const pair of paths) {
    if (pair.axis !== "x") continue;
    if (straightControl(initial, pair.a.id, pair.b.id))
      direct.push({
        pair,
        short: pair.reference && local(initial.parts, pair),
      });
    else indirect.push(pair);
  }
  // In projection only positions are known. A possible straight
  // control must still be traced through the actual taps after replay.
  function control(parts: Parts, { a, b }: Pair, graph?: Graph) {
    return graph
      ? straightControl(graph, a.id, b.id)
      : !!facingGates(parts, a.id, b.id);
  }
  function extendsRow(parts: Parts, span: Interval, graph?: Graph) {
    const end = (id: string) => id === span.a.id || id === span.b.id;
    return indirect.some(
      (pair) =>
        (end(pair.a.id) || end(pair.b.id)) && control(parts, pair, graph),
    );
  }
  function fits(parts: Parts, graph?: Graph) {
    for (const { pair, short } of direct) {
      if ((short && !local(parts, pair)) || !control(parts, pair, graph))
        return false;
    }
    for (const span of bounds) {
      const gap = separation(parts, span);
      if (
        gap === undefined ||
        gap < span.min ||
        (gap > span.max && !extendsRow(parts, span, graph))
      )
        return false;
    }
    // A new row or column has no pre-existing spacing to preserve.
    for (const pair of staggered) {
      const span = aligned(parts, pair);
      if (!span) continue;
      const min = pair.axis === "x" ? dropRoom : leadRoom;
      if (
        span.gap < min * ir.grid ||
        (pair.axis === "y" && span.gap > rowPitch * ir.grid)
      )
        return false;
    }
    return true;
  }
  return {
    projection(parts: Parts) {
      return fits(parts);
    },
    keeps(next: Graph) {
      return fits(next.parts, next);
    },
    improves(next: Graph, direction: "widen" | "either" = "either") {
      return bounds.some((span) => {
        if (span.axis === "y" && !span.reference) return false;
        const gap = separation(next.parts, span);
        if (gap === undefined) return false;
        const d = span.b[span.axis] - span.a[span.axis];
        const room = span.axis === "x" ? dropRoom : leadRoom;
        if (d < room * ir.grid && gap > d) return true;
        if (direction === "widen" || !span.reference) return false;
        const reach = span.axis === "x" ? localControl : rowPitch;
        return d > reach * ir.grid && gap < d;
      });
    },
    recoversRow(before: Graph, after: Graph) {
      // A pre-existing long link may stay. Count only its length in
      // excess of the target row pitch toward a turn allowance.
      const row = rowPitch * ir.grid;
      return bounds.some((span) => {
        if (!Number.isFinite(span.max)) return false;
        const a = separation(before.parts, span),
          b = separation(after.parts, span);
        return (
          a !== undefined && b !== undefined && a - Math.max(row, b) >= row
        );
      });
    },
  };
}

// Rank proposals in the same units as the wire estimate. A reference
// crossing one local row gets ten times the ordinary span weight.
// Allow twice that reach along a shared gate. The landing penalty
// is one turn for a column and half a turn per independent exit.
// Complete drawings use the intervals and the normal energy checks.
export function branchPressure(grid: number, paths: BranchPaths, parts: Parts) {
  let cost = 0;
  for (const pair of paths) {
    const pins = branchPins(parts, pair);
    if (!pins) continue;
    const { p, q } = pins;
    if (pair.axis === "y") {
      if (!pair.reference || p.x !== q.x) continue;
      const d = Math.abs(p.y - q.y) / grid;
      cost +=
        Math.max(0, d - dropRoom) * (10 * spanCost) + Math.max(0, leadRoom - d);
    } else if (p.y === q.y) {
      const d = Math.abs(p.x - q.x) / grid;
      cost += Math.max(0, dropRoom + 1 - d) * 0.5;
      if (pair.reference)
        cost += Math.max(0, d - localControl) * (5 * spanCost);
    }
  }
  return cost;
}
