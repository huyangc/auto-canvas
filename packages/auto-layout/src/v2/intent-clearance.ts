import type { CompiledCircuitIR } from "./types.js";
import type { Point } from "@icm/model";
import type { Estimate, Track } from "./topology-cost.js";
import { length, type End, type Graph } from "./topology-graph.js";

// Use the same definition of a nearby crossing in the fast projection
// and the wider clearance check after replay. Count each crossing once.
export function crossingsNearBranches(state: Estimate, radius: number) {
  let count = 0;
  for (const [a, b] of state.pairs) {
    const x = a.vertical ? a.a.x : b.a.x,
      y = a.vertical ? b.a.y : a.a.y;
    const near = (p: typeof a.lead.a) =>
      fork(state.graph, p) && Math.abs(p.x - x) + Math.abs(p.y - y) <= radius;
    if (near(a.lead.a) || near(a.lead.b) || near(b.lead.a) || near(b.lead.b))
      count++;
  }
  return count;
}

function fork(g: Graph, p: End) {
  return !p.outward && (g.incident.get(p.id)?.length ?? 0) >= 3;
}

// Iterate over each pair of parallel segments once, keeping signed
// separation so a placement can move either end away from the other.
export function* closeParallels(
  { tracks }: Pick<Estimate, "tracks">,
  radius: number,
  stop: () => boolean,
) {
  for (const [i, a] of tracks.entries()) {
    if (stop()) return;
    for (let j = 0; j < i; j++) {
      const b = tracks[j];
      if (!b || a.vertical !== b.vertical) continue;
      const step = a.vertical ? a.x - b.x : a.y - b.y;
      if (!step || Math.abs(step) > radius) continue;
      const run = a.vertical
        ? Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y)
        : Math.min(a.right, b.right) - Math.max(a.x, b.x);
      if (run >= 0) yield { a, b, step, run };
    }
  }
}

// A point between two collinear pieces is not a wire end. Look past
// a vertex in the same polyline or through a junction of this tree.
// A perpendicular branch at the junction does not end the straight run.
function endsAt(g: Graph, track: Track, level: number) {
  const { a, b, vertical, lead } = track;
  const axis = vertical ? "y" : "x";
  const fixed = vertical ? "x" : "y";
  const first = a[axis] === level;
  const end = first ? a : b;
  const other = first ? b : a;
  const continues = (p: Point) =>
    p[fixed] === end[fixed] && (p[axis] - level) * (other[axis] - level) < 0;
  if (end !== lead.line[0] && end !== lead.line.at(-1)) {
    const i = lead.line.indexOf(end);
    const next = lead.line[first ? i - 1 : i + 1];
    return !next || !continues(next);
  }
  const contact = first ? lead.a : lead.b;
  for (const link of g.incident.get(contact.id) ?? []) {
    if (link.tree !== lead.tree) continue;
    if (link.a === contact && continues(link.firstStep)) return false;
    if (link.b === contact && continues(link.lastStep)) return false;
  }
  return true;
}

// Count shared end levels once per pair, including parallel runs
// with the same start or end. Only real ends qualify, so splitting
// either run in two does not change the result.
export function alignedEnds(g: Graph, a: Track, b: Track) {
  if (a.netId === b.netId) return 0;
  const axis = a.vertical ? "y" : "x";
  let count = 0;
  for (const end of [a.a, a.b]) {
    const level = end[axis];
    if (level !== b.a[axis] && level !== b.b[axis]) continue;
    if (endsAt(g, a, level) && endsAt(g, b, level)) count++;
  }
  return count;
}

// A turn pushed next to the end of an unrelated lead can obscure
// the break between them, even without a positive parallel overlap.
export function branchClearance(
  ir: CompiledCircuitIR,
  state: Estimate,
  stop: () => boolean,
) {
  const { graph: g } = state;
  const reach = 2 * ir.grid;
  let adjacent = 0,
    close = 0,
    taps = 0,
    tips = 0,
    closeTips = 0;
  for (const { a, b, line } of g.leads) {
    if (line.length === 2 && fork(g, a) && fork(g, b) && length(a, b) < reach)
      taps++;
  }
  for (const { a, b, step, run } of closeParallels(state, reach, stop)) {
    if (Math.abs(step) > ir.grid) {
      close += run;
      closeTips += alignedEnds(g, a, b);
    } else {
      adjacent += run;
      tips += alignedEnds(g, a, b);
    }
  }
  return {
    taps,
    adjacent,
    close,
    near: crossingsNearBranches(state, reach),
    tips,
    closeTips,
  };
}

type Clearance = ReturnType<typeof branchClearance>;

// Compare branch clearance in both projection and replay. A
// shorter run one step apart can become a longer run two steps apart.
// Likewise, moving aligned ends from one to two steps frees a track.
export function clearanceChange(before: Clearance, after: Clearance) {
  if (
    after.taps > before.taps ||
    after.near > before.near ||
    after.tips > before.tips ||
    (after.tips === before.tips && after.closeTips > before.closeTips) ||
    after.adjacent > before.adjacent ||
    (after.adjacent === before.adjacent && after.close > before.close)
  )
    return "worse";
  if (
    after.taps < before.taps ||
    after.near < before.near ||
    after.tips < before.tips ||
    after.closeTips < before.closeTips ||
    after.adjacent < before.adjacent ||
    after.close < before.close
  )
    return "better";
  return "same";
}
