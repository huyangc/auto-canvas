import type { CompiledCircuitIR } from "./types.js";
import type { Estimate } from "./topology-cost.js";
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
  { tracks }: Estimate,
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
    tips = 0;
  for (const { a, b, line } of g.leads) {
    if (line.length === 2 && fork(g, a) && fork(g, b) && length(a, b) < reach)
      taps++;
  }
  for (const { a, b, step, run } of closeParallels(state, reach, stop)) {
    if (Math.abs(step) > ir.grid) close += run;
    else if (run > 0) adjacent += run;
    else if (a.netId !== b.netId) tips++;
  }
  return {
    taps,
    adjacent,
    close,
    near: crossingsNearBranches(state, reach),
    tips,
  };
}

type Clearance = ReturnType<typeof branchClearance>;

// Compare a pure spacing change in both projection and replay. A
// shorter run one step apart can become a longer run two steps apart.
export function clearanceChange(before: Clearance, after: Clearance) {
  if (
    after.taps > before.taps ||
    after.near > before.near ||
    after.tips > before.tips ||
    after.adjacent > before.adjacent ||
    (after.adjacent === before.adjacent && after.close > before.close)
  )
    return "worse";
  if (
    after.taps < before.taps ||
    after.near < before.near ||
    after.tips < before.tips ||
    after.adjacent < before.adjacent ||
    after.close < before.close
  )
    return "better";
  return "same";
}
