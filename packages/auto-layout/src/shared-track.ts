import { plannedGeometry } from "./planning-reuse.js";
import { endpointKey, intersectSegments } from "@icm/derived";
import { documentObjectIds, type SchematicEdit } from "@icm/edit-engine";
import {
  createRoutePath,
  createdRouteChildIds,
  deriveStableId,
  routeEndpoints,
  type RouteBranch,
  type RouteEndpoint,
  type Point,
  type SchematicDocument,
} from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";

type Arm = {
  route: RouteBranch;
  far: Point;
  near: Point;
  bend: Point;
  reverse: boolean;
};

// Keep the existing leg and bend identities on the side away from the tap.
function shorten(
  { route, reverse }: Arm,
  end: RouteEndpoint,
  position: Point,
): RouteBranch {
  const [first, middle, last] = route.legs;
  const pivot = reverse ? middle : first;
  if (pivot?.to.kind !== "bend" || !middle || !last)
    throw new Error("Expected two bends");
  const kept = { ...pivot, to: { ...pivot.to, position } };
  return reverse
    ? { ...route, start: end, legs: [kept, last] }
    : {
        ...route,
        legs: [kept, { ...middle, to: { kind: "endpoint", endpoint: end } }],
      };
}

// Two doglegs reaching the same pin can share the final stub. Do not
// duplicate that segment: split at an explicit, three-way junction.
export function* sharedTracks(
  source: SchematicDocument,
  doc: SchematicDocument,
  paths: Map<RouteBranch, readonly Point[]>,
) {
  const groups = new Map<string, Arm[]>();
  for (const [route, line] of paths) {
    if (line.length !== 4 || route.legs.some((l) => l.mode !== "manual"))
      continue;
    for (const [i, pin] of routeEndpoints(route).entries()) {
      if (pin.kind !== "terminal") continue;
      const key = endpointKey(pin),
        arms = groups.get(key) ?? [];
      arms.push({
        route,
        far: line[i ? 0 : 3]!,
        near: line[i ? 3 : 0]!,
        bend: line[i ? 1 : 2]!,
        reverse: i === 0,
      });
      groups.set(key, arms);
    }
  }
  const occupied = new Set([
    ...documentObjectIds(source),
    ...documentObjectIds(doc),
  ]);
  for (const arms of groups.values()) {
    if (arms.length !== 2) continue;
    const a = arms[0]!,
      b = arms[1]!,
      netId = a.route.netId;
    if (a.route === b.route || netId !== b.route.netId) continue;
    const axis = a.far.x === a.bend.x ? "y" : "x",
      span = axis === "x" ? "y" : "x";
    if (
      b.far[span] !== b.bend[span] ||
      (a.far[span] - a.near[span]) * (b.far[span] - a.near[span]) >= 0
    )
      continue;
    const pin = routeEndpoints(a.route)[a.reverse ? 0 : 1];
    const ids = ["shared-track", a.route.id, b.route.id];
    const id = deriveStableId("route", ...ids),
      junctionId = deriveStableId("junction", ...ids);
    if (
      [id, junctionId, ...createdRouteChildIds(id, 1)].some((i) =>
        occupied.has(i),
      )
    )
      continue;
    const start = { kind: "junction" as const, junctionId };
    const trunk = createRoutePath({
      id,
      netId,
      start,
      end: pin,
      bends: [],
      modes: ["manual"],
    });
    const grid = doc.presentation.grid,
      low = Math.min(a.bend[axis], b.bend[axis]),
      high = Math.max(a.bend[axis], b.bend[axis]);
    for (const value of new Set([
      low - grid,
      high + grid,
      low,
      high,
      low + grid,
      high - grid,
    ])) {
      if ([a.near, a.far, b.far].some((p) => p[axis] === value)) continue;
      const position = { ...a.near, [axis]: value };
      const routes = [a, b].map((arm) =>
        shorten(arm, start, { ...arm.bend, [axis]: value }),
      );
      yield {
        routes: [...routes, trunk],
        prefix: [
          { kind: "add_junction", junctionId, position, netId },
        ] as SchematicEdit[],
      };
    }
  }
}

// The normal crossing audit deliberately ignores same-net pairs. Only
// permit contact at both branch endpoints, never a common stretch of wire.
export function ambiguousContact(
  doc: SchematicDocument,
  resolver: SymbolResolver,
  changed: RouteBranch[],
) {
  for (const route of changed) {
    const one = plannedGeometry(doc, resolver, route);
    if (!one) return true;
    for (const other of doc.routes) {
      if (other.id === route.id || other.netId !== route.netId) continue;
      const two = plannedGeometry(doc, resolver, other);
      if (!two) return true;
      for (const a of one.segments)
        for (const b of two.segments) {
          const hit = intersectSegments(a.from, a.to, b.from, b.to);
          if (!hit) continue;
          const ends = (line: readonly Point[]) =>
            [line[0]!, line.at(-1)!].some(
              (p) => p.x === hit.point.x && p.y === hit.point.y,
            );
          if (!ends(one.centerline) || !ends(two.centerline)) return true;
          if (hit.kind === "overlap") {
            const k = a.from.x === a.to.x ? "y" : "x";
            if (
              Math.min(
                Math.max(a.from[k], a.to[k]),
                Math.max(b.from[k], b.to[k]),
              ) >
              Math.max(
                Math.min(a.from[k], a.to[k]),
                Math.min(b.from[k], b.to[k]),
              )
            )
              return true;
          }
        }
    }
  }
  return false;
}
