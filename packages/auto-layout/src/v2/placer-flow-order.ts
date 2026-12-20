import { flowEdgesBetweenNodesV2 } from "./dc-spine-compaction.js";
import { isTrueRailV2 } from "./placement-rails.js";
import type { columnUnits } from "./placer-macro-floorplan.js";
import { poseOf } from "./placer-scoring.js";
import type { CompiledCircuitIR, PlacementCandidateV2 } from "./types.js";

type Units = ReturnType<typeof columnUnits>;

interface Extent {
  left: number;
  right: number;
}

interface ContactSpan extends Extent {
  mask: number;
}

interface Tap {
  local: number;
  peers: number;
}

type TapEnd =
  | (Extent & { tap: Tap })
  | { peers: number; extendLeft: number; extendRight: number };

const returnDemand = 2 / 3;
// Charge only the cuts separating a tap from every possible contact.
export function crossesTap({ local, peers }: Tap, placed: number) {
  return (peers & (local & placed ? placed : ~placed)) === 0;
}

interface Boundary {
  tracks: number;
  reverse: number;
}

interface Prefix {
  mask: number;
  order: number[];
  cost: number;
  boundary: Boundary;
}

// One physical tree uses one horizontal track at a cut, even if it
// drives many gates. Internal contacts still determine the width of
// a matched stage. Measure all offsets in grid steps from a fresh seed.
export function signalSpans(
  ir: CompiledCircuitIR,
  units: Units,
  unitOf: ReadonlyMap<string, number>,
  seed: PlacementCandidateV2,
) {
  const spans = units.map((): ContactSpan[] => []);
  const left = units.map(() => Infinity);
  const right = units.map(() => -Infinity);
  const tracks: number[] = [];
  const endpoints = new Map<
    string,
    { mask: number; pins: Map<number, Extent> }
  >();
  for (const { netA, netB } of ir.feedbackModules) {
    for (const id of [netA, netB])
      endpoints.set(id, { mask: 0, pins: new Map() });
  }
  for (const net of ir.nets.values()) {
    if (
      net.isRail ||
      net.policy === "local-port-clusters" ||
      isTrueRailV2(ir, net.logicalNetId)
    )
      continue;
    const pins = new Map<number, ContactSpan>();
    let mask = 0;
    for (const { instanceId: id, pinName } of net.terminals) {
      const i = unitOf.get(id);
      const at = seed.placements.get(id);
      if (i === undefined || !at) continue;
      const pin = poseOf(ir.instances.get(id)!, at)?.pinOffsets.get(pinName);
      if (!pin?.visible) continue;
      const x = (at.position.x + pin.contact.x) / ir.grid;
      const span = pins.get(i) ?? { left: x, right: x, mask: 0 };
      span.left = Math.min(span.left, x);
      span.right = Math.max(span.right, x);
      pins.set(i, span);
      mask |= 1 << i;
      left[i] = Math.min(left[i]!, x);
      right[i] = Math.max(right[i]!, x);
      units[i]!.input ||= net.role === "input";
      units[i]!.output ||= net.role === "output";
    }
    // Keep the outer contacts at each end of a feedback module,
    // including those of trees local to one column.
    const end = endpoints.get(net.logicalNetId);
    if (end) {
      end.mask |= mask;
      for (const [i, pin] of pins) {
        const extent = end.pins.get(i) ?? { left: Infinity, right: -Infinity };
        extent.left = Math.min(extent.left, pin.left);
        extent.right = Math.max(extent.right, pin.right);
        end.pins.set(i, extent);
      }
    }
    if (pins.size < 2) continue;
    tracks.push(mask);
    for (const [i, span] of pins) {
      span.mask = mask;
      spans[i]!.push(span);
    }
  }
  // Allow a short escape channel on each side of the contacts.
  const margin = 3;
  const offset = (i: number, extent: Extent) => ({
    left: extent.left + (margin - left[i]!),
    right: right[i]! + margin - extent.right,
  });
  const widths = units.map((unit, i) => {
    if (!Number.isFinite(left[i])) return unit.width / ir.grid;
    for (const span of spans[i]!) Object.assign(span, offset(i, span));
    return right[i]! - left[i]! + 2 * margin;
  });
  const returns: number[] = [];
  const taps: Tap[] = [];
  const tapEnds = units.map((): TapEnd[] => []);
  for (const { netA, netB } of ir.feedbackModules) {
    const first = endpoints.get(netA),
      second = endpoints.get(netB);
    if (!first?.mask || !second?.mask || netA === netB) continue;
    const a = first.mask,
      b = second.mask;
    const localA = (a & (a - 1)) === 0;
    const localB = (b & (b - 1)) === 0;
    if (!localA && !localB) {
      returns.push(a | b);
      continue;
    }
    // Two ends confined to the same column cannot affect its order.
    if (a === b) continue;
    const local = localA ? first : second;
    const trunk = localA ? second : first;
    const tap = { local: local.mask, peers: trunk.mask };
    if (a & b) {
      // The tap shares a column with the trunk. It can still project
      // past the outer contact when this column is first or last.
      for (const [i, pin] of local.pins) {
        const peer = trunk.pins.get(i)!;
        const extendLeft = Math.max(0, peer.left - pin.right);
        const extendRight = Math.max(0, pin.left - peer.right);
        if (!extendLeft && !extendRight) continue;
        taps.push(tap);
        tapEnds[i]!.push({ peers: tap.peers, extendLeft, extendRight });
      }
      continue;
    }
    taps.push(tap);
    for (const end of [first, second])
      for (const [i, extent] of end.pins)
        tapEnds[i]!.push({ tap, ...offset(i, extent) });
  }
  return { spans, widths, tracks, returns, taps, tapEnds };
}

// A return that must extend a trunk can change the order of entire
// stages. Keep the trunk layout as well as a distinct return layout.
export function signalOrdersV2(
  ir: CompiledCircuitIR,
  units: Units,
  unitOf: ReadonlyMap<string, number>,
  seed: PlacementCandidateV2,
  stop: () => boolean,
) {
  const data = signalSpans(ir, units, unitOf, seed);
  const trunk = data.tracks.length > 0 || data.returns.length > 0;
  if (!trunk && !data.taps.length) return [];
  const flow = flowEdgesBetweenNodesV2(ir, unitOf);
  const first = orderColumns(
    units,
    flow,
    trunk ? { ...data, taps: [] } : data,
    stop,
  );
  if (!first || stop()) return [];
  if (!trunk || !data.taps.length) return [first];
  const next = orderColumns(units, flow, data, stop);
  if (!next || stop()) return [];
  return next.some((v, i) => first[i] !== v) ? [first, next] : [first];
}

// Expand left to right. Once a prefix has been costed, only the set
// of placed units matters to the remaining cuts. Keep one ordering per
// subset, then a bounded beam so long chains never require 2^n states.
function orderColumns(
  units: Units,
  flow: ReturnType<typeof flowEdgesBetweenNodesV2>,
  {
    spans,
    widths,
    tracks,
    returns,
    taps,
    tapEnds,
  }: ReturnType<typeof signalSpans>,
  stop: () => boolean,
) {
  const all = (1 << units.length) - 1;
  function boundary(placed: number): Boundary {
    const remaining = all ^ placed;
    let demand = 0,
      reverse = 0;
    for (const m of tracks) if (placed & m && remaining & m) demand++;
    // A passive return can share the escape channel with the signal
    // on either end. Keep it local without counting another full bus.
    for (const m of returns)
      if (placed & m && remaining & m) demand += returnDemand;
    for (const tap of taps) if (crossesTap(tap, placed)) demand += returnDemand;
    for (const { from, to } of flow)
      if (placed & (1 << to) && remaining & (1 << from)) reverse += 0.05;
    for (const [i, unit] of units.entries()) {
      if (remaining & (1 << i)) {
        if (unit.input) reverse += 2;
        else if (!spans[i]!.length) reverse++;
        else if (unit.bias) reverse += 0.5;
      } else if (unit.output) reverse += 2;
    }
    return { tracks: demand, reverse };
  }
  let beam: Prefix[] = [{ mask: 0, order: [], cost: 0, boundary: boundary(0) }];
  for (let pass = 0; pass < units.length; pass++) {
    if (stop()) return;
    const next = new Map<number, Prefix>();
    for (const prefix of beam) {
      for (const [i, unit] of units.entries()) {
        const bit = 1 << i;
        if (prefix.mask & bit) continue;
        const mask = prefix.mask | bit;
        const remaining = all ^ mask;
        const prior = next.get(mask);
        const a = prefix.boundary,
          b = prior?.boundary ?? boundary(mask);
        const width = widths[i]!;
        // Integrate live demand to each column centre. Correct a tree's
        // first/last half-width to the actual contact that faces the cut.
        let delta = ((a.tracks + b.tracks + a.reverse + b.reverse) * width) / 2;
        let through = a.tracks;
        for (const span of spans[i]!) {
          const before = prefix.mask & span.mask;
          if (before) through--;
          if (before && remaining & span.mask) continue;
          delta += (before ? span.left : span.right) - width / 2;
        }
        // A tap extension starts or stops at the facing contact. At
        // a terminal column it does not pass through unrelated bodies.
        if (taps.length)
          for (const end of tapEnds[i]!) {
            if ("peers" in end) {
              if (!(prefix.mask & end.peers))
                delta += returnDemand * end.extendLeft;
              if (!(remaining & end.peers))
                delta += returnDemand * end.extendRight;
              continue;
            }
            const { tap, left, right } = end;
            if (crossesTap(tap, prefix.mask)) {
              through -= returnDemand;
              delta += returnDemand * (left - width / 2);
            } else if (crossesTap(tap, mask)) {
              delta += returnDemand * (right - width / 2);
            }
          }
        // Converging tracks compete for space. Passing straight across
        // unrelated devices also competes with their vertical branches.
        delta += b.tracks * Math.max(0, b.tracks - 1);
        delta += through * (unit.members.length + 0.3 * width);
        const cost = prefix.cost + delta;
        if (!prior || cost < prior.cost)
          next.set(mask, {
            mask,
            cost,
            boundary: b,
            order: [...prefix.order, i],
          });
      }
    }
    beam = [...next.values()].sort((a, b) => a.cost - b.cost).slice(0, 40);
  }
  return beam[0]?.order;
}
