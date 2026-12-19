import type { Point } from "@icm/model";
import { pushTogether } from "./functional-align.js";
import { lanes } from "./functional-lanes.js";
import type { Relations } from "./functional-relations.js";
import type { Graph, Anchor, Axis, Part } from "./topology-graph.js";
import {
  add,
  along,
  difference,
  marker,
  terminals,
  other,
  from,
  same,
  key,
  straightGroups,
} from "./topology-graph.js";
import type { Estimate, Symmetry } from "./topology-cost.js";
import { poseOf } from "./placer-scoring.js";
import type { CompiledCircuitIR } from "./types.js";
import type { Constraints } from "./topology-constraints.js";
import { type Change, reflect, carry, at, offset } from "./topology-moves.js";

// Flip about the conduction line, not the device origin. Keep both
// conduction contacts stationary and let the control pin change sides.
export function flip(part: Part | undefined, axis?: Axis) {
  if (!part) return;
  const ch = part.instance.channel;
  if (!ch) return;
  const gate = part.pins.get(ch.gate),
    drain = part.pins.get(ch.drain),
    source = part.pins.get(ch.source);
  if (!gate || !drain || !source) return;
  axis ??= source.x === drain.x ? "x" : "y";
  if (!gate.outward[axis] || source[axis] !== drain[axis]) return;
  for (const pose of part.instance.poses) {
    const high = pose.pinOffsets.get(ch.drain),
      low = pose.pinOffsets.get(ch.source);
    if (
      !high ||
      !low ||
      pose.pinOffsets.get(ch.gate)?.outward[axis] !== -gate.outward[axis]
    )
      continue;
    const position = difference(drain, high.contact);
    if (
      same(add(position, low.contact), source) &&
      same(high.outward, drain.outward) &&
      same(low.outward, source.outward)
    )
      return at(part.instance.id, position, pose);
  }
}

// Keep perpendicular runs straight. If a pin would pass its neighbour,
// move the neighbour as well. This is a proposal, never a partial edit.
function attach(graph: Graph, move: Change[], stop: () => boolean) {
  const used = new Map<Anchor, Change>();
  for (const c of move) used.set("id" in c ? c.id : c.tap, c);
  for (const [id, c] of used) {
    if (stop() || used.size > 20) return;
    const p = typeof id === "string" ? graph.parts.get(id) : undefined;
    const pose = p && "id" in c ? poseOf(p.instance, c.at) : undefined;
    for (const lead of graph.incident.get(id) ?? []) {
      if (lead.line.length !== 2) continue;
      const { start, end } = from(lead, id);
      if (used.has(end.id)) continue;
      const tip =
        "id" in c && start.outward
          ? pose?.pinOffsets.get(start.name)?.contact
          : undefined;
      const q = "id" in c ? tip && add(c.at.position, tip) : c.at;
      if (!q || same(q, start)) continue;
      const across = start.x === end.x ? "x" : "y",
        axis = other(across);
      const part =
        typeof end.id === "string" ? graph.parts.get(end.id) : undefined;
      const d = difference(q, start);
      if (
        !(part && marker(part)) &&
        (end[axis] - start[axis]) * (end[axis] - q[axis]) > 0
      )
        d[axis] = 0;
      if (d.x || d.y) used.set(end.id, offset(graph, end.id, d));
    }
  }
  if (used.size > move.length) return [...used.values()];
}

function* faces(ir: CompiledCircuitIR, graph: Graph, stop: () => boolean) {
  const columns = straightGroups(graph, "x");
  let rows: ReturnType<typeof straightGroups> | undefined;
  for (const [id, part] of graph.parts) {
    if (stop()) return;
    const ch = part.instance.channel;
    if (!ch) continue;
    const axis = part.pins.get(ch.gate)?.outward.y ? "y" : "x";
    const change = flip(part, axis);
    if (!change) continue;
    yield [change];
    const otherFlips: Change[] = [change];
    const tracks =
      axis === "x" ? columns : (rows ??= straightGroups(graph, "y"));
    for (const k of tracks.get(id) ?? []) {
      if (typeof k !== "string" || k === id) continue;
      const next = flip(graph.parts.get(k), axis);
      if (next) {
        yield [change, next];
        otherFlips.push(next);
      }
    }
    if (otherFlips.length > 2) yield otherFlips;
  }
  for (const [tree, leads] of graph.trees) {
    if (stop()) return;
    if (ir.nets.get(tree.netId)?.isRail) continue;
    const contacts = terminals(leads);
    if (contacts.length > 14) continue;
    const gates = contacts.filter(
      (p) => graph.parts.get(p.id)?.instance.channel?.gate === p.name,
    );
    for (const [i, p] of gates.entries()) {
      const part = graph.parts.get(p.id);
      const a = flip(part);
      if (!a) continue;
      for (const q of gates.slice(i + 1)) {
        const b = flip(graph.parts.get(q.id));
        if (b) yield [a, b];
      }
    }
  }
}

// Pivot on a signal pin, then place the branches that share the new
// row/column with it. A corner at one end of a return can disappear
// only if its other end and the adjacent tap can move in the same trial.
function* rootMoves(
  ir: CompiledCircuitIR,
  state: Estimate,
  stop: () => boolean,
) {
  const { graph } = state;
  const grid = ir.grid;
  // Visit crossed and bent return branches before spending the pose
  // budget on low-cost interfaces.
  const costs = new Map<string, number>();
  const charge = (id: string, n: number) =>
    costs.set(id, (costs.get(id) ?? 0) + n);
  for (const id of ir.feedbackDevices) charge(id, 4);
  for (const { a, b, line } of graph.leads) {
    for (const p of [a, b]) if (p.outward) charge(p.id, line.length - 2);
  }
  for (const pair of state.pairs) {
    if (stop()) return;
    for (const { lead } of pair) {
      for (const p of [lead.a, lead.b]) if (p.outward) charge(p.id, 6);
    }
  }
  const priority = [...graph.parts].sort(
    ([a], [b]) => (costs.get(b) ?? 0) - (costs.get(a) ?? 0),
  );
  for (const [id, p] of priority) {
    if (stop()) return;
    const nodes = graph.incident.get(id) ?? [];
    if (!nodes.length || nodes.length > 6 || marker(p)) continue;
    const signal = nodes.filter((l) => !ir.nets.get(l.tree.netId)?.isRail);
    if (!signal.length) continue;
    const current = p.at.position;
    for (const pose of [
      p.pose,
      ...p.instance.poses.filter((t) => t !== p.pose),
    ]) {
      if (stop()) return;
      const visited = new Set<string>();
      function* place(position: Point) {
        if (visited.has(key(position))) return;
        visited.add(key(position));
        const c = at(id, position, pose);
        const primary = [c];
        const active = new Set<Anchor>([id]);
        const linked: Change[] = [];
        const loose: Change[] = [];
        for (const lead of nodes) {
          const { start, end, line } = from(lead, id);
          if (!start.outward) continue;
          const pin = pose.pinOffsets.get(start.name);
          if (!pin || active.has(end.id)) continue;
          const q = add(position, pin.contact),
            otherPart = end.outward && graph.parts.get(end.id);
          if (otherPart && marker(otherPart)) {
            active.add(end.id);
            if (line.length === 2) {
              let d = difference(q, start);
              if (!same(pin.outward, start.outward)) {
                const sep = grid * 2;
                d = difference(
                  {
                    x: q.x + pin.outward.x * sep,
                    y: q.y + pin.outward.y * sep,
                  },
                  end,
                );
              }
              if (d.x || d.y) primary.push(offset(graph, end.id, d));
            }
            continue;
          }
          if (ir.nets.get(lead.tree.netId)?.isRail) continue;
          const across = pin.outward.x ? "y" : "x",
            axis = other(across);
          const desired = pin.outward[axis];
          const delta = q[across] - end[across];
          const gap = (end[axis] - q[axis]) * desired;
          if (!delta || gap < grid || Math.abs(delta) > 24 * grid) continue;
          const o = offset(graph, end.id, along(across, delta));
          if (end.outward && end.outward[axis] !== -desired) loose.push(o);
          else linked.push(o);
          active.add(end.id);
        }
        if (primary.length > 1 || pose !== p.pose) yield primary;
        if (linked.length) yield [...primary, ...linked];
        if (loose.length) yield [...primary, ...linked, ...loose];
        if (linked.length + loose.length > 1) {
          for (const item of [...linked, ...loose]) yield [...primary, item];
        }
      }
      if (pose !== p.pose) yield* place(current);
      for (const lead of signal) {
        const { start, end, line } = from(lead, id);
        if (!start.outward) continue;
        const pin = pose.pinOffsets.get(start.name);
        if (!pin) continue;
        const axis = pin.outward.x ? "x" : "y",
          across = other(axis);
        const out = pin.outward[axis];
        const pivot = difference(start, pin.contact);
        const points = [
          end,
          ...terminals(graph.trees.get(lead.tree) ?? []).filter(
            (q) => q.id !== id && q !== end,
          ),
        ].slice(0, 5);
        for (const q of points) {
          if (stop()) return;
          const target = difference(q, pin.contact);
          yield* place({ ...pivot, [across]: target[across] });
          for (const gap of [1, 2, 3, 5, 7, 10]) {
            const pos = { ...target, [axis]: target[axis] - out * grid * gap };
            yield* place(pos);
            if (line.length > 2)
              yield* place({ ...pos, [across]: pivot[across] });
          }
        }
      }
    }
  }
}

export function* jointPlacements(
  ir: CompiledCircuitIR,
  state: Estimate,
  sym: Symmetry,
  guards: Constraints,
  related: Relations,
  stop: () => boolean,
) {
  const { graph } = state;
  const seen = new Set<string>();
  function* extend() {
    for (const m of pushTogether(ir, state, guards, related, stop)) {
      yield m;
      yield reflect(graph, m, sym);
    }
    if (stop()) return;
    for (const m of faces(ir, graph, stop)) {
      for (const base of [m, reflect(graph, m, sym)]) {
        if (!base) continue;
        yield base;
        yield attach(graph, base, stop);
        yield carry(graph, base);
      }
    }
    if (stop()) return;
    yield* lanes(ir, state, stop);
    if (stop()) return;
    for (const m of rootMoves(ir, state, stop)) {
      for (const base of [m, reflect(graph, m, sym)]) {
        if (!base) continue;
        yield base;
        yield attach(graph, base, stop);
      }
    }
  }
  for (const move of extend()) {
    if (stop()) return;
    if (!move) continue;
    const signature = JSON.stringify(move);
    if (seen.has(signature)) continue;
    seen.add(signature);
    yield { move, signature };
  }
}
