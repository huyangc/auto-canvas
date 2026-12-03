import { endpointKey, intersectSegments, pointOnSegment } from "@icm/derived";
import {
  electricalConnectionGrid,
  type Point,
  type RouteEndpoint,
} from "@icm/model";
import type { ClearPath, RouteClearance } from "./route-clearance.js";

export interface RouteNetChannel {
  from: RouteEndpoint;
  to: RouteEndpoint;
  /** Transverse coordinate of the reserved row or column, in page units. */
  track: number;
}

type Segment = readonly [Point, Point];
const same = (a: Point, b: Point) => a.x === b.x && a.y === b.y;

/** The only existing part of this net a new edge may touch is its own endpoint. */
function hitsTree(p: Point, q: Point, [s, t]: Segment, tips: readonly Point[]) {
  if (!intersectSegments(p, q, s, t)) return false;
  const tip = tips.find(
    (u) => (same(u, p) || same(u, q)) && (same(u, s) || same(u, t)),
  );
  if (!tip) return true;
  const far = same(tip, p) ? q : p;
  const otherFar = same(tip, s) ? t : s;
  return (
    pointOnSegment(far, tip, otherFar) || pointOnSegment(otherFar, tip, far)
  );
}

/** Assign space to an elected edge. All other tree edges keep their original
 * endpoints and planning costs. Validate against the tree as it stands now. */
export function assignChannelTrack(
  path: ClearPath,
  channel: RouteNetChannel,
  from: RouteEndpoint,
  to: RouteEndpoint,
  grid: number,
  segments: readonly Segment[],
  clearance: RouteClearance,
  overOtherPins: (points: readonly Point[], ends: readonly Point[]) => boolean,
): ClearPath {
  if (
    path.points?.length !== 4 ||
    !Number.isFinite(channel.track) ||
    channel.track % electricalConnectionGrid(grid) !== 0
  )
    return path;
  const source = endpointKey(from),
    target = endpointKey(to);
  const first = endpointKey(channel.from),
    last = endpointKey(channel.to);
  if (!(
    (source === first && target === last) ||
    (source === last && target === first)
  ))
    return path;
  const [a, u, v, b] = path.points as [Point, Point, Point, Point];
  const axis = a.y === b.y ? "x" : a.x === b.x ? "y" : undefined;
  if (!axis) return path;
  const cross = axis === "x" ? "y" : "x";
  const distance = Math.abs(channel.track - a[cross]);
  // This reservation only opens up the short side of an existing U.
  if (
    u[axis] !== a[axis] ||
    v[axis] !== b[axis] ||
    u[cross] !== v[cross] ||
    Math.abs(u[cross] - a[cross]) >= 2 * grid ||
    distance < 2 * grid ||
    distance > 3 * grid
  )
    return path;
  const tips = [a, b];
  const waypoints = tips.map((p) => ({ ...p, [cross]: channel.track }));
  const points = [a, ...waypoints, b];
  if (
    clearance.conflict(points, [from, to]) ||
    overOtherPins(points, tips) ||
    points
      .slice(1)
      .some((q, i) => segments.some((s) => hitsTree(points[i]!, q, s, tips)))
  )
    return path;
  return { ...path, points, waypoints };
}
