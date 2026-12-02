import type { Point, SchematicDocument } from "@icm/model";
import type { ResolvedDocumentRoutingGeometry } from "./resolved-route-geometry.js";
import { buildBoundsSpatialIndex } from "./spatial-index.js";
import { intersectSegments } from "./segment-geometry.js";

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
    .flatMap((route) =>
      (geometry.routes.get(route.id)?.segments ?? []).map(({ from, to }) => ({
        bounds: {
          x: Math.min(from.x, to.x),
          y: Math.min(from.y, to.y),
          width: Math.abs(to.x - from.x),
          height: Math.abs(to.y - from.y),
        },
        value: { route, from, to },
      })),
    );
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
      if (
        [a.from, a.to, b.from, b.to].some(
          (end) => end.x === point.x && end.y === point.y,
        )
      )
        continue;
      const key = `${point.x},${point.y}`;
      const entry = points.get(key) ?? { point, routeIds: new Set<string>() };
      entry.routeIds.add(a.route.id);
      entry.routeIds.add(b.route.id);
      points.set(key, entry);
    }
  }
  return [...points.values()];
}
