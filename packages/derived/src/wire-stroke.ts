import type { Point, Rect } from "@icm/model";
import { intersectSegments } from "./segment-geometry.js";
import { WIRE_HOP_RADIUS, wireHopSegments } from "./wire-hops.js";

type Dash = readonly [number, number];
export type SightlineTest = (from: Point, to: Point) => boolean;
type Paint = (
  bounds: Rect,
  meets?: (box: Rect) => boolean,
  crosses?: SightlineTest,
) => void;

// Solving for a cap from either direction can move the same intersection
// a few ulps across a dash boundary. Use page units for both paths.
const CAP_EPSILON = 1e-9;

/** A point crossing the open caption sightline. Keep both ends of the
 * conductor, including a butt cap. The electrical diagnostic counts
 * only point crossings. Displayed strokes also test collinear ink. */
export function sightlineIntersection(
  from: Point,
  to: Point,
  a: Point,
  b: Point,
) {
  return interiorCrossing(from, to, intersectSegments(from, to, a, b));
}

function interiorCrossing(
  from: Point,
  to: Point,
  hit: ReturnType<typeof intersectSegments>,
) {
  if (
    hit?.kind === "crossing" &&
    Math.hypot(hit.point.x - from.x, hit.point.y - from.y) > 1e-6 &&
    Math.hypot(hit.point.x - to.x, hit.point.y - to.y) > 1e-6
  )
    return hit.point;
}

// Project the hop centre onto the sightline and keep only intersections
// above the chord, excluding the caption and body centres themselves.
function arcCrossesSightline(
  from: Point,
  to: Point,
  x: number,
  y: number,
  dir: number,
  first: number,
  last: number,
) {
  const length = Math.hypot(to.x - from.x, to.y - from.y);
  if (length <= 2e-6) return false;
  const u = (to.x - from.x) / length,
    v = (to.y - from.y) / length;
  const along = (x - from.x) * u + (y - from.y) * v;
  const normal = (x - from.x) * v - (y - from.y) * u;
  const squared = WIRE_HOP_RADIUS ** 2 - normal * normal;
  if (Math.abs(normal) > WIRE_HOP_RADIUS + CAP_EPSILON) return false;
  const half = Math.sqrt(Math.max(0, squared));
  return [along - half, along + half].some((s) => {
    if (s <= 1e-6 || length - s <= 1e-6) return false;
    const height = y - (from.y + s * v);
    if (height < -CAP_EPSILON) return false;
    if (first === 0 && last === Math.PI) return true;
    // Measure the painted sector from the incoming end, including
    // both possible crossings of a single sightline with this arch.
    const angle = Math.atan2(Math.max(0, height), dir * (x - (from.x + s * u)));
    const tol = CAP_EPSILON / WIRE_HOP_RADIUS;
    return angle >= first - tol && angle <= last + tol;
  });
}

const corners = (b: Rect) => [
  { x: b.x, y: b.y },
  { x: b.x + b.width, y: b.y },
  { x: b.x + b.width, y: b.y + b.height },
  { x: b.x, y: b.y + b.height },
];

// Clip a convex polygon to one side of a line. Merely touching the
// boundary of a glyph box does not paint the inside of that box.
function clip(points: Point[], side: (p: Point) => number) {
  let a = points.at(-1);
  const result: Point[] = [];
  if (!a) return result;
  let da = side(a);
  for (const b of points) {
    const db = side(b);
    if (da > 0 !== db > 0) {
      const t = da / (da - db);
      result.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    }
    if (db > 0) result.push(b);
    a = b;
    da = db;
  }
  return result;
}

function dashMeets(start: number, end: number, dash: Dash) {
  const period = dash[0] + dash[1];
  const phase = start % period;
  return start < end && (phase < dash[0] || end - start > period - phase);
}

// SVG butt caps stop exactly at the endpoint, even on wide wires.
// For a diagonal, project only the part of the box inside the strip onto
// the wire. Check a dash interval without enumerating a long wire's dashes.
function line(
  paint: Paint,
  from: Point,
  to: Point,
  w: number,
  offset: number,
  dash: Dash | undefined,
) {
  const dx = to.x - from.x,
    dy = to.y - from.y;
  const length = Math.hypot(dx, dy);
  if (!length) return;
  const u = dx / length,
    v = dy / length;
  const rx = Math.abs(v * w),
    ry = Math.abs(u * w);
  const bounds = {
    x: Math.min(from.x, to.x) - rx,
    y: Math.min(from.y, to.y) - ry,
    width: Math.abs(dx) + 2 * rx,
    height: Math.abs(dy) + 2 * ry,
  };
  const crosses: SightlineTest = (a, b) => {
    const intersection = intersectSegments(a, b, from, to);
    if (intersection?.kind === "overlap") {
      // Project the open sightline onto this oriented piece. The first
      // point of overlap may be in a gap with a painted dash farther on.
      const start = u * (a.x - from.x) + v * (a.y - from.y);
      const end = u * (b.x - from.x) + v * (b.y - from.y);
      const low = Math.max(0, Math.min(start, end) + 1e-6);
      const high = Math.min(length, Math.max(start, end) - 1e-6);
      return (
        low < high && (!dash || dashMeets(offset + low, offset + high, dash))
      );
    }
    const hit = interiorCrossing(a, b, intersection);
    if (!hit || !dash) return !!hit;
    const distance = u * (hit.x - from.x) + v * (hit.y - from.y);
    const at = Math.min(length, Math.max(0, distance));
    const period = dash[0] + dash[1];
    const phase = (offset + at) % period;
    // A dash that would start at the very end of this piece (or end at
    // the start) has no painted length here. The next piece owns it.
    if (Math.min(phase, period - phase) <= CAP_EPSILON)
      return length - at > CAP_EPSILON;
    if (Math.abs(phase - dash[0]) <= CAP_EPSILON) return at > CAP_EPSILON;
    return phase < dash[0];
  };
  if (!dash && (!dx || !dy)) paint(bounds, undefined, crosses);
  else
    paint(
      bounds,
      (box) => {
        const normal = (p: Point) => u * (p.y - from.y) - v * (p.x - from.x);
        const strip = clip(
          clip(corners(box), (p) => w - normal(p)),
          (p) => w + normal(p),
        );
        if (!strip.length) return false;
        const s = strip.map((p) => u * (p.x - from.x) + v * (p.y - from.y));
        const low = Math.max(0, Math.min(...s)),
          high = Math.min(length, Math.max(...s));
        return dash ? dashMeets(offset + low, offset + high, dash) : low < high;
      },
      crosses,
    );
  return { x: u, y: v };
}

// The outside corner of a bend is not part of either butt-capped leg.
// The profile uses miter joins, falling back to a bevel at acute turns.
function join(
  paint: Paint,
  p: Point,
  a: Point,
  b: Point,
  w: number,
  limit: number,
) {
  const sign = Math.sign(a.x * b.y - a.y * b.x);
  if (!sign) return;
  const dx = sign * w * (a.y + b.y),
    dy = -sign * w * (a.x + b.x);
  if ((!a.x || !a.y) && (!b.x || !b.y) && limit >= Math.SQRT2) {
    paint({
      x: p.x + Math.min(0, dx),
      y: p.y + Math.min(0, dy),
      width: w,
      height: w,
    });
    return;
  }
  const factor = 1 + a.x * b.x + a.y * b.y;
  const outline = [p, { x: p.x + sign * w * a.y, y: p.y - sign * w * a.x }];
  if (factor > 0 && 2 <= factor * limit * limit)
    outline.push({ x: p.x + dx / factor, y: p.y + dy / factor });
  outline.push({ x: p.x + sign * w * b.y, y: p.y - sign * w * b.x });
  const xs = outline.map((q) => q.x),
    ys = outline.map((q) => q.y);
  const x = Math.min(...xs),
    y = Math.min(...ys);
  paint(
    { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y },
    (box) => {
      let polygon = clip(outline, (q) => q.x - box.x);
      polygon = clip(polygon, (q) => box.x + box.width - q.x);
      polygon = clip(polygon, (q) => q.y - box.y);
      return clip(polygon, (q) => box.y + box.height - q.y).length > 0;
    },
  );
}

// Intersect a rectangle with the upper half-annulus, or the angular
// slice covered by one dash. The nearest point can be on an edge. The
// farthest point must be a vertex. The centre lies on the chord.
function arc(
  paint: Paint,
  x: number,
  y: number,
  dir: number,
  w: number,
  start: number,
  end: number,
) {
  const r = WIRE_HOP_RADIUS,
    outer = r + w,
    inner = Math.max(0, r - w);
  const first = start / r,
    last = end / r;
  paint(
    { x: x - outer, y: y - outer, width: 2 * outer, height: outer },
    (box) => {
      let vertices = corners(box).map((q) => ({
        x: dir * (x - q.x),
        y: y - q.y,
      }));
      vertices = clip(vertices, (q) => q.y);
      if (first > 0)
        vertices = clip(
          vertices,
          (q) => q.y * Math.cos(first) - q.x * Math.sin(first),
        );
      if (last < Math.PI)
        vertices = clip(
          vertices,
          (q) => q.x * Math.sin(last) - q.y * Math.cos(last),
        );
      if (!vertices.some((q) => q.x * q.x + q.y * q.y > inner * inner))
        return false;
      let a = vertices.at(-1);
      if (!a) return false;
      for (const b of vertices) {
        const dx = b.x - a.x,
          dy = b.y - a.y,
          d = dx * dx + dy * dy;
        const t = d ? Math.max(0, Math.min(1, -(a.x * dx + a.y * dy) / d)) : 0;
        if ((a.x + t * dx) ** 2 + (a.y + t * dy) ** 2 < outer * outer)
          return true;
        a = b;
      }
      return false;
    },
    (from, to) => arcCrossesSightline(from, to, x, y, dir, first, last),
  );
}

export function strokePath(
  points: readonly Point[],
  hops: ReadonlyMap<number, readonly number[]> | undefined,
  width: number,
  miterLimit: number,
  dash: Dash | undefined,
  paint: Paint,
) {
  let prior: Point | undefined;
  let offset = 0;
  const w = width / 2;
  const period = dash ? dash[0] + dash[1] : 0;
  for (let index = 1; index < points.length; index++) {
    const from = points[index - 1],
      to = points[index];
    if (!from || !to) continue;
    const xs = hops?.get(index - 1);
    for (const piece of xs ? wireHopSegments(from, to, xs) : [{ from, to }]) {
      const a = piece.from,
        b = piece.to;
      if (a.x === b.x && a.y === b.y) continue;
      const curved = "centre" in piece;
      const length = curved
        ? Math.PI * WIRE_HOP_RADIUS
        : Math.hypot(b.x - a.x, b.y - a.y);
      const tangent = curved
        ? { x: 0, y: -1 }
        : line(paint, a, b, w, offset, dash);
      if (!tangent) continue;
      const phase = dash ? offset % period : 0;
      if (prior && (!dash || (phase > 0 && phase < dash[0])))
        join(paint, a, prior, tangent, w, miterLimit);
      if (curved) {
        const emit = (lo: number, hi: number) =>
          arc(paint, piece.centre, a.y, Math.sign(b.x - a.x), w, lo, hi);
        if (!dash) emit(0, length);
        else
          for (let s = -phase; s < length; s += period) {
            const lo = Math.max(0, s),
              hi = Math.min(length, s + dash[0]);
            if (lo < hi) emit(lo, hi);
          }
      }
      prior = curved ? { x: 0, y: 1 } : tangent;
      offset += length;
    }
  }
}
