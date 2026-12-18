import type { Point } from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import {
  applyChannelMove,
  canCompact,
  channelGeometry,
} from "../channel-compaction.js";
import { functionalRelations, feedbackLimit } from "./functional-relations.js";
import { preservePortSeats } from "../drawing-ports.js";
import {
  constraints,
  type Constraints,
  preservesStructure,
} from "./topology-constraints.js";
import { symmetry, offsets } from "./topology-cost.js";
import { type Axis, type Graph, feedback } from "./topology-graph.js";
import type { Drawing } from "./topology-captions.js";
import type { CompiledCircuitIR, PlacementCandidateV2 } from "./types.js";

type Gap = { axis: Axis; start: number; amount: number; saved: number };

// Sweep across projected device boxes and vertices. Between events
// each lead crossing the gap saves the same amount of wire. Allow
// gaps inside an inferred group, keeping load attachments rigid.
function gaps(
  graph: Graph,
  axis: Axis,
  grid: number,
  guards: Constraints,
  stop: () => boolean,
) {
  const events: { lo: number; hi: number; change: number }[] = [];
  const size = axis === "x" ? "width" : "height";
  for (const { box, at } of graph.parts.values()) {
    events.push({
      lo: Math.min(at.position[axis], box[axis]),
      hi: Math.max(at.position[axis], box[axis] + box[size]),
      change: 0,
    });
  }
  for (const [a, b] of guards.loads) {
    const p = graph.parts.get(a)?.at.position[axis];
    const q = graph.parts.get(b)?.at.position[axis];
    if (p === undefined || q === undefined) return;
    events.push({ lo: Math.min(p, q), hi: Math.max(p, q), change: 0 });
  }
  for (const { line } of graph.leads) {
    if (stop()) return;
    for (const [i, p] of line.entries()) {
      const v = p[axis];
      // A neighbour at a higher coordinate opens a span, a lower
      // one closes it. Perpendicular legs only reserve their track.
      const previous = line[i - 1]?.[axis] ?? v;
      const next = line[i + 1]?.[axis] ?? v;
      events.push({
        lo: v,
        hi: v,
        change: Math.sign(previous - v) + Math.sign(next - v),
      });
    }
  }
  if (stop()) return;
  events.sort((a, b) => a.lo - b.lo);
  const cuts: Gap[] = [];
  let end = -Infinity,
    active = 0;
  for (const { lo, hi, change } of events) {
    if (stop()) return;
    if (active > 0 && lo - end >= 3 * grid) {
      const amount = (Math.floor((lo - end) / grid) - 2) * grid;
      cuts.push({ axis, start: lo, amount, saved: amount * active });
    }
    active += change;
    end = Math.max(hi, end);
  }
  return cuts;
}

// Account for every traversing branch. If the simultaneous move
// is rejected, separate the two axes and the single most valuable cut.
function* choices(x: Gap[], y: Gap[]) {
  const all = [...x, ...y];
  if (!all.length) return;
  yield all;
  if (x.length && y.length) {
    const sum = (cuts: Gap[]) => cuts.reduce((n, c) => n + c.saved, 0);
    if (sum(x) >= sum(y)) {
      yield x;
      yield y;
    } else {
      yield y;
      yield x;
    }
  }
  const first = all.reduce((a, b) => (a.saved >= b.saved ? a : b));
  if ((first.axis === "x" ? x : y).length > 1) yield [first];
}

export function tightenBranches(
  ir: CompiledCircuitIR,
  original: Drawing,
  seed: PlacementCandidateV2,
  resolver: SymbolResolver,
  stop: () => boolean,
) {
  if (stop() || original.final.annotations.length || !canCompact(original))
    return;
  const graph = feedback(ir, seed, original.final, resolver, stop);
  if (!graph || stop()) return;
  // Rebuild the relationship limits from the verified winner, including
  // newly aligned pairs and their current placement and route geometry.
  const guards = constraints(ir, graph, seed, resolver);
  if (stop()) return;
  const x = gaps(graph, "x", ir.grid, guards, stop);
  if (!x || stop()) return;
  const y = gaps(graph, "y", ir.grid, guards, stop);
  if (!y || (!x.length && !y.length) || stop()) return;
  const related = functionalRelations(ir, graph, resolver, stop);
  if (!related || stop()) return;
  const keepsFeedback = feedbackLimit(ir, graph, resolver, stop);
  if (!keepsFeedback || stop()) return;
  const geometry = channelGeometry(original, resolver, stop);
  if (!geometry || stop()) return;
  const ports = preservePortSeats(resolver, stop);
  if (stop()) return;
  const sym = symmetry(ir, resolver);
  if (stop()) return;
  const before = offsets(graph.parts, sym);
  const structure = preservesStructure(ir, seed, stop);
  for (const cuts of choices(x, y)) {
    if (stop()) return;
    // Apply every cut in the original coordinate frame. The same
    // monotone map moves the plan's poses, junctions and route vertices.
    const move = (p: Point) => {
      const out = { ...p };
      for (const { axis, start, amount } of cuts)
        if (p[axis] >= start) out[axis] -= amount;
      return out;
    };
    const next = applyChannelMove(
      ir.source,
      resolver,
      original,
      stop,
      ir.presentedSource,
      { move, paths: geometry.paths, labels: geometry.labels },
      ports,
      undefined,
      (doc) => {
        const after = feedback(ir, seed, doc, resolver, stop);
        return (
          !!after &&
          !stop() &&
          related.placement(after.parts) &&
          !stop() &&
          guards.placement(after.parts) &&
          !stop() &&
          guards.leads(after) &&
          !stop() &&
          offsets(after.parts, sym).every(
            (n, i) => n <= (before[i] ?? -Infinity) + 1e-6,
          ) &&
          !stop() &&
          structure(graph.parts, after.parts) &&
          !stop() &&
          keepsFeedback(after)
        );
      },
    );
    if (stop()) return;
    if (next !== original) return next;
  }
}
