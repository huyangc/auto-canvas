import type { Anchor, Axis, End } from "./topology-graph.js";
import { other, axes, along, length, terminals } from "./topology-graph.js";
import type { Estimate } from "./topology-cost.js";
import type { Relations } from "./functional-relations.js";
import { type Change, offset, targets } from "./topology-moves.js";
import type { Constraints } from "./topology-constraints.js";
import type { CompiledCircuitIR } from "./types.js";
import { snapToGrid } from "./placer-scoring.js";

type Edge = { to: Anchor; gap: number };

// Each edge allows the first branch to move by 'gap' before pushing
// the next one. Equality edges keep a row, a column or a load intact.
// Relax only the connected region under pressure on this axis.
function movement(
  ir: CompiledCircuitIR,
  state: Estimate,
  axis: Axis,
  guards: Constraints,
  related: Relations,
  space: number,
  stop: () => boolean,
) {
  const { graph } = state,
    grid = ir.grid,
    across = other(axis);
  const forward = new Map<Anchor, Edge[]>(),
    backward = new Map<Anchor, Edge[]>();
  function addEdge(a: Anchor, b: Anchor, gap: number) {
    const l = forward.get(a) ?? [];
    l.push({ to: b, gap });
    forward.set(a, l);
    const r = backward.get(b) ?? [];
    r.push({ to: a, gap });
    backward.set(b, r);
  }
  function tie(a: Anchor, b: Anchor) {
    if (a === b) return;
    addEdge(a, b, 0);
    addEdge(b, a, 0);
  }
  const parts = [...graph.parts.values()].sort(
    (a, b) => a.box[axis] - b.box[axis],
  );
  const span = axis === "x" ? "width" : "height",
    side = axis === "x" ? "height" : "width";
  for (const [i, p] of parts.entries()) {
    if (stop()) return;
    for (let j = i + 1; j < parts.length; j++) {
      const q = parts[j];
      if (!q) continue;
      if (
        q.box[across] > p.box[across] + p.box[side] + grid * 0.85 ||
        p.box[across] > q.box[across] + q.box[side] + grid * 0.85
      )
        continue;
      const d = q.box[axis] - p.box[axis] - p.box[span];
      if (d > 50 * grid) break;
      addEdge(
        p.instance.id,
        q.instance.id,
        Math.max(0, Math.floor(d / grid - 0.85) * grid),
      );
    }
  }
  for (const [id, load] of guards.loads) tie(id, load);
  if (axis === "y") {
    for (const row of guards.rows) {
      const first = row[0];
      if (first !== undefined) for (const id of row) tie(id, first);
    }
  }
  for (const { a, b, axis: k, distance } of related.pairs)
    if (k === axis && distance === 0) tie(a.id, b.id);
  for (const { a, b, line } of graph.leads) {
    if (line.length !== 2) continue;
    if (a[axis] === b[axis]) {
      tie(a.id, b.id);
      continue;
    }
    const low = a[axis] < b[axis] ? a : b,
      high = a === low ? b : a;
    const reserve = grid * space;
    addEdge(low.id, high.id, Math.max(0, high[axis] - low[axis] - reserve));
  }
  function push(root: Anchor, amount: number, dir: number) {
    const edges = dir === 1 ? forward : backward;
    const shifts = new Map<Anchor, number>([[root, amount]]);
    const queue = [root];
    for (const z of queue) {
      // A cyclic or unusually dense neighborhood can use up the work
      // limit. Never emit only the prefix that happened to fit.
      if (queue.length > 48 || stop()) return;
      for (const { to, gap } of edges.get(z) ?? []) {
        const next = (shifts.get(z) ?? 0) - gap;
        if (next > (shifts.get(to) ?? 0)) {
          shifts.set(to, next);
          queue.push(to);
        }
      }
    }
    return [...shifts].map(([id, n]) =>
      offset(graph, id, along(axis, n * dir)),
    );
  }
  return function shift(id: Anchor, d: number) {
    if (!d || Math.abs(d) > 50 * grid || d % grid) return;
    return push(id, Math.abs(d), Math.sign(d));
  };
}

export function* pushTogether(
  ir: CompiledCircuitIR,
  state: Estimate,
  guards: Constraints,
  related: Relations,
  stop: () => boolean,
): Generator<Change[]> {
  const { graph, pairs } = state,
    grid = ir.grid;
  const crossed = new Set(
    pairs.flatMap((pair) => pair.map((t) => t.lead.tree)),
  );
  const priorities = [...graph.trees]
    .map(([tree, leads]) => {
      const pins = terminals(leads);
      const inLoop =
        new Set(
          pins.filter((p) => ir.feedbackDevices.has(p.id)).map((p) => p.id),
        ).size >= 2 && !ir.nets.get(tree.netId)?.isRail;
      const score =
        Number(crossed.has(tree)) * 6 +
        Number(inLoop) * 5 +
        leads.filter((l) => l.line.length >= 3).length;
      return { tree, leads, pins, score };
    })
    .sort((a, b) => b.score - a.score);
  for (const space of [2, 1]) {
    const x = movement(ir, state, "x", guards, related, space, stop);
    if (!x || stop()) return;
    const y = movement(ir, state, "y", guards, related, space, stop);
    if (!y || stop()) return;
    const shift = { x, y };
    const seen = {
      x: new Map<Anchor, Set<number>>(),
      y: new Map<Anchor, Set<number>>(),
    };
    function* offer(id: Anchor, axis: Axis, d: number) {
      const group = seen[axis].get(id) ?? new Set<number>();
      if (!d || group.has(d)) return;
      group.add(d);
      seen[axis].set(id, group);
      const m = shift[axis](id, d);
      if (m?.length) yield m;
    }
    function* line(a: End, b: End, axis: Axis) {
      if (a.id === b.id || a[axis] === b[axis]) return;
      const d = b[axis] - a[axis];
      yield* offer(a.id, axis, d);
      yield* offer(b.id, axis, -d);
      if (Math.abs(d) >= 3 * grid) {
        const mid = snapToGrid(d / 2, grid);
        const l = shift[axis](a.id, mid),
          r = shift[axis](b.id, mid - d);
        if (l && r) {
          const left = new Set(targets(l));
          if (!targets(r).some((id) => left.has(id))) yield [...l, ...r];
        }
      }
    }
    // Move a branch onto its mate's level or split the gap. Look up
    // the current pins again after a pose change in a previous batch.
    for (const { a, b, axis } of related.pairs) {
      if (stop()) return;
      const l = graph.parts.get(a.id)?.pins.get(a.name);
      const r = graph.parts.get(b.id)?.pins.get(b.name);
      if (l && r) yield* line(l, r, axis);
    }
    for (const { leads, tree, pins } of priorities) {
      if (stop()) return;
      for (const { a, b, line: path } of leads) {
        if (stop()) return;
        if (path.length < 3) continue;
        for (const axis of axes) {
          yield* line(a, b, axis);
          for (const pt of path.slice(1, -1)) {
            yield* offer(a.id, axis, pt[axis] - a[axis]);
            yield* offer(b.id, axis, pt[axis] - b[axis]);
          }
        }
      }
      if (ir.nets.get(tree.netId)?.isRail || pins.length > 12) continue;
      for (const [i, p] of pins.entries()) {
        for (const q of pins.slice(i + 1)) {
          if (p.id === q.id) continue;
          for (const axis of axes) {
            if (!p.outward[axis] || !q.outward[axis]) yield* line(p, q, axis);
          }
        }
      }
    }
    for (const pair of state.pairs) {
      if (stop()) return;
      for (const s of pair) {
        const t = pair[s === pair[0] ? 1 : 0];
        const axis = s.vertical ? "x" : "y",
          across = other(axis);
        for (const p of [s.lead.a, s.lead.b]) {
          for (const q of [t.a, t.b]) {
            const d = q[axis] - p[axis];
            for (const margin of [2, 1, 4])
              yield* offer(p.id, axis, d + Math.sign(d) * margin * grid);
          }
          const d = t.a[across] - p[across];
          for (const margin of [2, 1, 4])
            yield* offer(p.id, across, d + Math.sign(d) * margin * grid);
        }
      }
    }
    for (const { leads } of priorities) {
      if (stop()) return;
      for (const { a, b } of leads) {
        const d = length(a, b);
        if (d <= 3 * grid) continue;
        for (const axis of axes) {
          const gap = b[axis] - a[axis];
          for (const v of [2, 4, 7]) {
            if (Math.abs(gap) <= v * grid) continue;
            const x = gap - Math.sign(gap) * v * grid;
            yield* offer(a.id, axis, x);
            yield* offer(b.id, axis, -x);
          }
        }
      }
    }
  }
}
