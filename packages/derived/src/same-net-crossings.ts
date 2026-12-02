import type { Point, SchematicDocument } from "@icm/model";
import type { ResolvedDocumentRoutingGeometry } from "./resolved-route-geometry.js";
import { buildBoundsSpatialIndex } from "./spatial-index.js";
import { intersectSegments } from "./segment-geometry.js";

const samePoint = (a: Point, b: Point) => a.x === b.x && a.y === b.y;

function interiorIncidentRays(
  segments: readonly { from: Point; to: Point }[],
  index: number,
  point: Point,
): readonly [Point, Point] | null {
  const first = segments[0]?.from;
  const last = segments.at(-1)?.to;
  if (!first || !last || samePoint(point, first) || samePoint(point, last))
    return null;
  const segment = segments[index]!;
  let before: Point;
  let after: Point;
  if (samePoint(point, segment.from)) {
    const prev = segments[index - 1];
    if (!prev) return null;
    before = prev.from;
    after = segment.to;
  } else if (samePoint(point, segment.to)) {
    const next = segments[index + 1];
    if (!next) return null;
    before = segment.from;
    after = next.to;
  } else {
    before = segment.from;
    after = segment.to;
  }
  const v1 = { x: before.x - point.x, y: before.y - point.y };
  const v2 = { x: after.x - point.x, y: after.y - point.y };
  if ((v1.x === 0 && v1.y === 0) || (v2.x === 0 && v2.y === 0)) return null;
  return [v1, v2];
}

function sameDirection(a: Point, b: Point): boolean {
  return a.x * b.y - a.y * b.x === 0 && a.x * b.x + a.y * b.y > 0;
}

function raysCross(
  a: readonly [Point, Point],
  b: readonly [Point, Point],
): boolean {
  for (const ra of a)
    for (const rb of b) if (sameDirection(ra, rb)) return false;
  const ordered = [
    { owner: 0, angle: Math.atan2(a[0].y, a[0].x) },
    { owner: 0, angle: Math.atan2(a[1].y, a[1].x) },
    { owner: 1, angle: Math.atan2(b[0].y, b[0].x) },
    { owner: 1, angle: Math.atan2(b[1].y, b[1].x) },
  ].sort((left, right) => left.angle - right.angle);
  return (
    ordered[0]!.owner !== ordered[1]!.owner &&
    ordered[1]!.owner !== ordered[2]!.owner &&
    ordered[2]!.owner !== ordered[3]!.owner
  );
}

/** Drawn interior crossings between scalar routes of the same electrical net. */
export function sameNetCrossingPoints(
  document: SchematicDocument,
  geometry: ResolvedDocumentRoutingGeometry,
  visible?: ReadonlySet<string>,
) {
  const segments = document.routes
    .filter(
      (route) => !route.members?.length && (!visible || visible.has(route.id)),
    )
    .flatMap((route) => {
      const routeSegments = geometry.routes.get(route.id)?.segments ?? [];
      return routeSegments.map(({ from, to }, index) => ({
        bounds: {
          x: Math.min(from.x, to.x),
          y: Math.min(from.y, to.y),
          width: Math.abs(to.x - from.x),
          height: Math.abs(to.y - from.y),
        },
        value: { route, from, to, index, routeSegments },
      }));
    });
  const index = buildBoundsSpatialIndex(
    segments,
    Math.max(80, document.presentation.grid * 8),
  );
  const points = new Map<string, { point: Point; routeIds: Set<string> }>();
  for (const { bounds, value: a } of segments) {
    for (const b of index.queryBounds(bounds)) {
      if (a.route.netId !== b.route.netId || a.route.id >= b.route.id) continue;
      const hit = intersectSegments(a.from, a.to, b.from, b.to);
      if (hit?.kind !== "crossing") continue;
      const { point } = hit;
      const raysA = interiorIncidentRays(a.routeSegments, a.index, point);
      const raysB = interiorIncidentRays(b.routeSegments, b.index, point);
      if (!raysA || !raysB || !raysCross(raysA, raysB)) continue;
      const key = `${point.x},${point.y}`;
      const entry = points.get(key) ?? { point, routeIds: new Set<string>() };
      entry.routeIds.add(a.route.id);
      entry.routeIds.add(b.route.id);
      points.set(key, entry);
    }
  }
  return [...points.values()];
}
