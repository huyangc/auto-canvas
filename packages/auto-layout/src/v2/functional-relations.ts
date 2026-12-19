import {
  preserveNetworkGroups,
  type NetworkPhase,
} from "./functional-networks.js";
import type { SymbolResolver } from "@icm/symbols";
import { isMarkerV2 } from "./energy-device-roles.js";
import {
  isDirectionalSignalPairOnNet,
  signalFlowGraphV2,
} from "./energy-signal-flow.js";
import { measure, turnCost } from "./topology-cost.js";
import {
  length,
  marker,
  other,
  terminals,
  type Axis,
  type Graph,
  type Pin,
} from "./topology-graph.js";
import type { CompiledCircuitIR, RoutedNetResultV2 } from "./types.js";

type Parts = Graph["parts"];
type Pair = { a: Pin; b: Pin; axis: Axis; distance: number; paired?: boolean };

// An asymmetric load can hide the correspondence between two parallel
// branches from structural symmetry. Follow each previously recognized
// pair by one hop, through the same kind of channel contact on both sides.
// Each signal must drive exactly one other channel control. A common
// fanout or a rail does not establish a one-to-one correspondence.
function receivers(
  ir: CompiledCircuitIR,
  graph: Graph,
  resolver: SymbolResolver,
  stop: () => boolean,
) {
  type Target = { id: string; net: string };
  const drivers = new Map<
    string,
    Partial<Record<"source" | "drain", Target>>
  >();
  // Distinct physical trees can share one logical signal. Count its
  // complete fanout but require the receiver on the actual branch.
  const loads = new Map<string, Set<string>>();
  for (const net of ir.nets.values()) {
    if (stop()) return;
    if (net.isRail || ir.effectiveRails.has(net.logicalNetId)) continue;
    for (const { instanceId, pinName } of net.terminals) {
      if (ir.instances.get(instanceId)?.channel?.gate !== pinName) continue;
      const ids = loads.get(net.logicalNetId) ?? new Set<string>();
      ids.add(instanceId);
      loads.set(net.logicalNetId, ids);
    }
  }
  const devices = new Map(ir.cleaned.instances.map((d) => [d.id, d]));
  // Both ends are channels, so current-source stimulus roles do not apply.
  const stimuli = new Map<string, string>();
  for (const [tree, leads] of graph.trees) {
    if (stop()) return;
    const net = ir.nets.get(tree.netId);
    if (!net || net.isRail) continue;
    const controls = loads.get(net.logicalNetId);
    if (!controls || controls.size !== 1) continue;
    const [target] = controls;
    if (target === undefined || ir.passSwitches.ids.has(target)) continue;
    const gate = ir.instances.get(target)?.channel?.gate;
    const load = devices.get(target);
    const pins = terminals(leads);
    if (!load || !pins.some((q) => q.id === target && q.name === gate))
      continue;
    for (const p of pins) {
      const ch = graph.parts.get(p.id)?.instance.channel;
      if (!ch || ir.passSwitches.ids.has(p.id)) continue;
      const role =
        p.name === ch.source
          ? "source"
          : p.name === ch.drain
            ? "drain"
            : undefined;
      if (!role) continue;
      const source = devices.get(p.id);
      // A control tied to its own channel is a return. Check the logical
      // signal even when the tie lives on another physical tree.
      if (
        !source ||
        p.id === target ||
        !isDirectionalSignalPairOnNet(
          source,
          load,
          net.logicalNetId,
          ir.logicalRoles,
          resolver,
          stimuli,
        )
      )
        continue;
      const out = drivers.get(p.id) ?? {};
      out[role] = { id: target, net: net.logicalNetId };
      drivers.set(p.id, out);
    }
  }
  return drivers;
}

// The common datum is the control contact. Device origins can differ
// across a mirrored pair and taps can be replaced when a tree is rebuilt.
function relatedPins(
  ir: CompiledCircuitIR,
  graph: Graph,
  resolver: SymbolResolver,
  stop: () => boolean,
) {
  const { parts } = graph;
  const pairs: Pair[] = [];
  const order: Pick<Pair, "a" | "b" | "axis">[] = [];
  const seen = new Map<string, Pair>();
  function controls(left: string, right: string, paired = true) {
    if (left === right) return;
    const a = parts.get(left),
      b = parts.get(right);
    if (
      !a?.instance.channel ||
      !b?.instance.channel ||
      a.instance.kind !== b.instance.kind ||
      a.instance.polarity !== b.instance.polarity
    )
      return;
    const key = JSON.stringify([left, right].sort());
    const known = seen.get(key);
    if (known) {
      if (paired) known.paired = true;
      return known;
    }
    const p = a.pins.get(a.instance.channel.gate),
      q = b.pins.get(b.instance.channel.gate);
    if (p && q) {
      const pair: Pair = {
        a: p,
        b: q,
        axis: "y",
        distance: Math.abs(p.y - q.y),
        paired,
      };
      pairs.push(pair);
      seen.set(key, pair);
      return pair;
    }
  }
  for (const { members, extraMemberIds } of ir.groups) {
    if (stop()) return;
    controls(...members, !extraMemberIds?.length);
  }
  for (const stage of ir.stages) {
    if (stop()) return;
    for (const pair of stage.symmetry?.pairs ?? []) controls(...pair);
  }
  for (const { memberIds } of ir.mirrorGroups) {
    if (stop()) return;
    for (const [i, id] of memberIds.entries())
      for (const other of memberIds.slice(0, i)) {
        const pair = controls(id, other, memberIds.length === 2);
        // A shared bias can fan out across several rows. Within a row
        // keep the control order from the drawing, independent of IDs.
        if (!pair || memberIds.length < 3 || pair.distance) continue;
        const { a, b } = pair;
        if (a.x < b.x) order.push({ a, b, axis: "y" });
        if (b.x < a.x) order.push({ a: b, b: a, axis: "y" });
      }
  }
  if (pairs.length) {
    const targets = receivers(ir, graph, resolver, stop);
    if (!targets || stop()) return;
    for (const { a, b } of pairs.slice()) {
      if (stop()) return;
      for (const pin of ["source", "drain"] as const) {
        const x = targets.get(a.id)?.[pin],
          y = targets.get(b.id)?.[pin];
        if (!x || !y || x.net === y.net || x.id === b.id || y.id === a.id)
          continue;
        controls(x.id, y.id);
      }
    }
  }
  // Adjacent copies on a signal bus form a row or a column. A common
  // supply alone is not evidence of a repeated functional unit.
  for (const [tree, leads] of graph.trees) {
    if (stop()) return;
    if (ir.nets.get(tree.netId)?.isRail || leads.length < 2) continue;
    const banks = new Map<string, Pin[]>();
    for (const p of terminals(leads)) {
      const part = parts.get(p.id);
      if (
        !part ||
        marker(part) ||
        (part.instance.channel && !ir.passSwitches.ids.has(p.id))
      )
        continue;
      const key = JSON.stringify([
        part.instance.symbolId,
        p.name,
        p.outward.x,
        p.outward.y,
      ]);
      const pins = banks.get(key) ?? [];
      pins.push(p);
      banks.set(key, pins);
    }
    for (const pins of banks.values()) {
      if (pins.length < 3) continue;
      const span = (axis: Axis) =>
        Math.max(...pins.map((p) => p[axis])) -
        Math.min(...pins.map((p) => p[axis]));
      const along = span("x") >= span("y") ? "x" : "y",
        axis = other(along);
      pins.sort((p, q) => p[along] - q[along]);
      for (let i = 1; i < pins.length; i++) {
        const a = pins[i - 1],
          b = pins[i];
        if (!a || !b || a[along] === b[along]) continue;
        const pair = { a, b, axis, distance: Math.abs(a[axis] - b[axis]) };
        pairs.push(pair);
        if (pair.distance === 0) order.push(pair);
      }
    }
  }
  return { pairs, order };
}

function position(parts: Parts, p: Pin, axis: Axis) {
  return parts.get(p.id)?.pins.get(p.name)?.[axis];
}

function separation(parts: Parts, { a, b, axis }: Pair) {
  const x = position(parts, a, axis),
    y = position(parts, b, axis);
  return x === undefined || y === undefined ? Infinity : Math.abs(x - y);
}

// Use the existing directed signal graph. A passive cycle by itself,
// two instances sharing a rail, or two independent marker trees do not
// define a feedback path. Measure the conductors on each physical tree.
export function feedbackLimit(
  ir: CompiledCircuitIR,
  reference: Graph,
  resolver: SymbolResolver,
  stop: () => boolean,
) {
  if (stop()) return;
  // Use the same effective rails as the drawing energy. Stage ordering
  // can additionally cut a net on a supply name hint alone.
  const active = ir.cleaned.instances.filter((i) => !isMarkerV2(i, resolver));
  if (stop()) return;
  const { feedbackNets, sccOf } = signalFlowGraphV2(
    ir.cleaned,
    active,
    resolver,
    ir.logicalRoles,
    ir.effectiveRails,
  );
  if (stop()) return;
  if (!feedbackNets.size) return () => true;
  type Cost = { wire: number; turns: number; cross: number };
  function read(graph: Graph) {
    const paths = new Map<string, Cost>();
    const selected = new Map<RoutedNetResultV2, Cost[]>();
    for (const [tree, leads] of graph.trees) {
      if (stop()) return;
      const net = ir.nets.get(tree.netId);
      if (!net || net.isRail || !feedbackNets.has(net.logicalNetId)) continue;
      const first = new Map<string, string>();
      const loops = new Set<string>();
      for (const { id } of terminals(leads)) {
        const component = sccOf.get(id);
        if (component === undefined) continue;
        const host = first.get(component);
        if (host === undefined) first.set(component, id);
        else if (host !== id) loops.add(component);
      }
      if (!loops.size) continue;
      let wire = 0,
        turns = 0;
      for (const l of leads) {
        turns +=
          l.line.length -
          2 +
          turnCost(l.a, l.firstStep) +
          turnCost(l.b, l.lastStep);
        for (const [i, p] of l.line.entries()) {
          const prev = l.line[i - 1];
          if (prev) wire += length(prev, p);
        }
      }
      const costs: Cost[] = [];
      for (const id of loops) {
        const cost = paths.get(id) ?? { wire: 0, turns: 0, cross: 0 };
        cost.wire += wire;
        cost.turns += turns;
        paths.set(id, cost);
        costs.push(cost);
      }
      selected.set(tree, costs);
    }
    if (!selected.size) return paths;
    if (stop()) return;
    // Count a crossing once within each loop, including when both
    // wires in the crossing belong to that same feedback component.
    const { pairs } = measure(ir, graph);
    if (stop()) return;
    for (const pair of pairs) {
      if (stop()) return;
      const loops = new Set(
        pair.flatMap((t) => selected.get(t.lead.tree) ?? []),
      );
      for (const cost of loops) cost.cross++;
    }
    return paths;
  }
  const before = read(reference);
  if (!before || stop()) return;
  return (g: Graph, wireSlack = 0) => {
    const next = read(g);
    if (!next || next.size !== before.size || stop()) return false;
    for (const [id, cost] of next) {
      const prior = before.get(id);
      if (
        !prior ||
        cost.turns > prior.turns ||
        cost.wire > prior.wire + wireSlack ||
        cost.cross > prior.cross
      )
        return false;
    }
    return true;
  };
}

export function functionalRelations(
  ir: CompiledCircuitIR,
  graph: Graph,
  resolver: SymbolResolver,
  stop: () => boolean,
  phase: NetworkPhase = "checked",
) {
  const related = relatedPins(ir, graph, resolver, stop);
  if (!related || stop()) return;
  const keepsBranches = preserveNetworkGroups(ir, graph, stop, phase);
  if (!keepsBranches || stop()) return;
  const { pairs, order } = related;
  // A one-to-one pair can become closer, even if the branches were
  // initially staggered. Larger bias banks can occupy several rows.
  // Protect aligned and nearly aligned neighbours in those banks.
  const levels = pairs.filter((p) => p.paired || p.distance <= ir.grid);
  type Flow = CompiledCircuitIR["flowPairs"][number];
  function progress(parts: Parts, { aId, bId, sign }: Flow) {
    const a = parts.get(aId),
      b = parts.get(bId);
    return a && b ? Math.sign(sign * (b.at.position.x - a.at.position.x)) : -1;
  }
  const directions = ir.flowPairs
    .map((pair) => ({ pair, order: progress(graph.parts, pair) }))
    .filter((r) => r.order >= 0);
  if (stop()) return;
  return {
    pairs,
    placement: (parts: Parts) =>
      keepsBranches(parts) &&
      levels.every((p) => separation(parts, p) <= p.distance) &&
      directions.every((p) => progress(parts, p.pair) >= p.order) &&
      order.every(({ a, b, axis }) => {
        const along = other(axis),
          x = position(parts, a, along),
          y = position(parts, b, along);
        return x !== undefined && y !== undefined && x < y;
      }),
    alignment: (parts: Parts) =>
      pairs.reduce((n, p) => {
        const d = separation(parts, p);
        return n + Number(d === 0) + Number(d <= ir.grid) * 0.5;
      }, 0),
  };
}

export type Relations = NonNullable<ReturnType<typeof functionalRelations>>;
