import type { Point } from "@icm/model";
import { type Axis, axes, other } from "./topology-graph.js";
import { type ContactPlan, contact } from "./placer-flow-contacts.js";
import type { measurePlacementProxyV2 } from "./placer-scoring.js";
import type { PlacementCandidateV2 } from "./types.js";

type Proxy = ReturnType<typeof measurePlacementProxyV2>;
interface Pin {
  axis: Axis;
  sign: number;
  at: Point;
}
interface Span {
  axis: Axis;
  level: number;
  lo: number;
  hi: number;
  rail: boolean;
}
type Box = Record<Axis, readonly [number, number]>;

// Estimate one possible straight trunk with perpendicular taps. This
// is only used for shortlisting. A real route is required to win.
function trunk(pins: Pin[], axis: Axis, rail: boolean, boxes: Box[]) {
  const normal = other(axis);
  const levels = new Set<number>();
  let low = -Infinity,
    high = Infinity,
    left = Infinity,
    right = -Infinity;
  for (const p of pins) {
    const flat = p.axis === axis;
    const lead = p.at[axis] + (flat ? p.sign : 0);
    left = Math.min(left, lead);
    right = Math.max(right, lead);
    if (flat) levels.add(p.at[normal]);
    else if (p.sign > 0) low = Math.max(low, p.at[normal] + 1);
    else high = Math.min(high, p.at[normal] - 1);
  }
  if (low <= high) {
    if (Number.isFinite(low) && Number.isFinite(high))
      levels.add(Math.round((low + high) / 2));
    else if (Number.isFinite(low)) levels.add(low);
    else if (Number.isFinite(high)) levels.add(high);
  }
  if (!levels.size) levels.add(pins[0]!.at[normal]);
  let best: { cost: number; spans: Span[] } | undefined;
  for (const level of levels) {
    const spans: Span[] = [];
    const taps = new Set<number>();
    let min = Infinity,
      max = -Infinity,
      cost = 0;
    function span(a: Axis, z: number, x: number, y: number) {
      if (x === y) return;
      const lo = Math.min(x, y),
        hi = Math.max(x, y),
        b = other(a);
      cost += (hi - lo) / 80;
      // The contact can lie on the symbol outline. Count only a
      // path entering its interior as an obstruction.
      for (const box of boxes) {
        if (z <= box[b][0] + 0.15 || z >= box[b][1] - 0.15) continue;
        if (lo < box[a][1] - 0.15 && hi > box[a][0] + 0.15) cost += 3.5;
      }
      spans.push({ axis: a, level: z, lo, hi, rail });
    }
    for (const { at, axis: exit, sign } of pins) {
      const h = at[normal];
      let x = at[axis];
      if (exit === axis) {
        if (h !== level) {
          const jog = Math.max(left, Math.min(right, x + sign));
          span(axis, h, x, jog);
          x = jog;
          cost++;
        } else if (sign > 0 ? x >= left + 1 : x <= right - 1) cost += 3;
      } else if ((level - h) * sign <= 0) cost += 3;
      span(normal, x, h, level);
      if (h !== level) taps.add(x);
      min = Math.min(min, x);
      max = Math.max(max, x);
    }
    span(axis, level, min, max);
    if (min < max) {
      if (taps.has(min)) cost++;
      if (taps.has(max)) cost++;
    }
    if (!best || best.cost > cost) best = { cost, spans };
  }
  return best!;
}

function conflict(a: Span, b: Span) {
  if (a.axis === b.axis) {
    if (a.lo >= b.hi || a.hi <= b.lo) return 0;
    if (a.level === b.level) return 4;
    return Math.abs(a.level - b.level) < 1.5 ? 0.25 : 0;
  }
  if (a.lo < b.level && b.level < a.hi && b.lo < a.level && a.level < b.hi)
    return a.rail || b.rail ? 4 : 2.5;
  return 0;
}

export function estimateContacts(
  plan: ContactPlan,
  candidate: PlacementCandidateV2,
  proxy: Proxy,
) {
  const { ir, bodies, trees } = plan;
  const grid = ir.grid;
  const positions = bodies.map(
    (p) => candidate.placements.get(p.device.id)!.position,
  );
  const boxes: Box[] = bodies.map(({ index, pose }) => {
    const at = positions[index]!,
      b = pose.hitBounds;
    const x = (at.x + b.x) / grid,
      y = (at.y + b.y) / grid;
    return { x: [x, x + b.width / grid], y: [y, y + b.height / grid] };
  });
  const interior = bodies.filter((p) => !p.port && !p.rail);
  const lines: Span[] = [];
  let cost = 0;
  for (const { ends, role, rail } of trees) {
    const pins = ends.map((end) => {
      const { axis, sign, body, offset } = contact(end, grid);
      const pos = positions[body.index]!;
      if (body.port) {
        const level = pos[axis] / grid;
        if (
          interior.some((p) =>
            sign > 0
              ? boxes[p.index]![axis][0] - 1 < level
              : boxes[p.index]![axis][1] + 1 > level,
          )
        )
          cost += 1.5;
        if (
          axis === "x" &&
          ((role === "input" && sign < 0) || (role === "output" && sign > 0))
        )
          cost++;
      }
      return {
        axis,
        sign,
        at: { x: pos.x / grid + offset.x, y: pos.y / grid + offset.y },
      };
    });
    const [h, v] = axes.map((a) => trunk(pins, a, rail, boxes));
    const best = h!.cost <= v!.cost ? h! : v!;
    cost += best.cost;
    for (const s of best.spans) for (const t of lines) cost += conflict(s, t);
    lines.push(...best.spans);
  }
  // Express structural losses in approximate bend equivalents, using
  // the same relative costs as the drawing scorer.
  return (
    cost +
    6 * (proxy.potInv + proxy.oriViol + plan.patterns.splitLoadRows) +
    3.3 * proxy.symViol +
    1.5 * (proxy.brokenStacks + proxy.flowInv) +
    proxy.unalignedMir
  );
}
