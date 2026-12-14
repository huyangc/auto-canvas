import { createTouchCheck } from "./routing-audit.js";
import { plannedGeometry } from "./planning-reuse.js";
import { endpointKey, intersectSegments } from "@icm/derived";
import { documentObjectIds, type SchematicEdit } from "@icm/edit-engine";
import {
  equalJsonValue,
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
  stopped: () => boolean,
) {
  const groups = new Map<string, Arm[]>();
  let scanned = 0;
  for (const [route, line] of paths) {
    if (++scanned % 32 === 0 && stopped()) return;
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
  if (!groups.size || stopped()) return;
  const occupied = new Set([
    ...documentObjectIds(source),
    ...documentObjectIds(doc),
  ]);
  for (const arms of groups.values()) {
    if (stopped()) return;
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
  stopped: () => boolean = () => false,
) {
  if (stopped()) return true;
  // The proposed snapshot is mutable and cannot use the frozen route
  // cache. Index endpoints once for all branches in this contact scan.
  const lookup = {
    instancesById: new Map(doc.instances.map((i) => [i.id, i])),
    junctionsById: new Map(doc.junctions.map((j) => [j.id, j])),
  };
  let touchesWithoutJoin: ReturnType<typeof createTouchCheck> | undefined;
  let comparisons = 0;
  for (const route of changed) {
    const one = plannedGeometry(doc, resolver, route, lookup);
    if (!one) return true;
    for (const other of doc.routes) {
      if (stopped()) return true;
      if (other.id === route.id || other.netId !== route.netId) continue;
      const two = plannedGeometry(doc, resolver, other, lookup);
      if (!two) return true;
      for (const a of one.segments)
        for (const b of two.segments) {
          if (++comparisons % 64 === 0 && stopped()) return true;
          const hit = intersectSegments(a.from, a.to, b.from, b.to);
          if (!hit) continue;
          touchesWithoutJoin ??= createTouchCheck(doc, resolver);
          if (touchesWithoutJoin(hit.point, one, two)) return true;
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

// Inspect the proposed geometry before edit normalization can coalesce
// branches. Include all new arms and their junction in the same snapshot.
export function proposedTracks(
  before: SchematicDocument,
  prefix: readonly SchematicEdit[],
  routes: RouteBranch[],
): SchematicDocument {
  const replaced = new Set(routes.map((r) => r.id));
  type Placement = NonNullable<
    SchematicDocument["instances"][number]["placement"]
  >;
  const moves = new Map<string, Partial<Placement>>();
  for (const e of prefix) {
    if (
      e.kind === "move_instance" ||
      e.kind === "rotate_instance" ||
      e.kind === "mirror_instance"
    ) {
      const patch = moves.get(e.instanceId) ?? {};
      if (e.kind === "move_instance") patch.position = e.position;
      if (e.kind === "rotate_instance") patch.rotation = e.rotation;
      if (e.kind === "mirror_instance") patch.mirror = e.mirror;
      moves.set(e.instanceId, patch);
    }
  }
  const taps = new Map(
    prefix.flatMap((e) =>
      e.kind === "move_junction" ? [[e.junctionId, e.position] as const] : [],
    ),
  );
  return {
    ...before,
    instances: moves.size
      ? before.instances.map((i) => {
          const patch = moves.get(i.id);
          return patch && i.placement
            ? { ...i, placement: { ...i.placement, ...patch } }
            : i;
        })
      : before.instances,
    routes: [...before.routes.filter((r) => !replaced.has(r.id)), ...routes],
    junctions: [
      ...before.junctions.map((j) => {
        const position = taps.get(j.id);
        return position ? { ...j, position } : j;
      }),
      ...prefix.flatMap((edit) =>
        edit.kind === "add_junction"
          ? [
              {
                id: edit.junctionId,
                role: "branch" as const,
                netId: edit.netId,
                position: edit.position,
              },
            ]
          : [],
      ),
    ],
  };
}

// A transaction can renumber legs on a shortened arm. Other branches
// (including their styles), junctions and the proposed paths must survive.
export function tracksPreserved(
  proposed: SchematicDocument,
  after: SchematicDocument,
  resolver: SymbolResolver,
  routes: RouteBranch[],
) {
  if (
    !equalJsonValue(proposed.instances, after.instances) ||
    proposed.routes.length !== after.routes.length ||
    proposed.junctions.length !== after.junctions.length
  )
    return false;
  const wires = new Map(after.routes.map((r) => [r.id, r]));
  const taps = new Map(after.junctions.map((j) => [j.id, j]));
  if (proposed.junctions.some((j) => !equalJsonValue(j, taps.get(j.id))))
    return false;
  const changed = new Set(routes.map((r) => r.id));
  return proposed.routes.every((r) => {
    const actual = wires.get(r.id);
    if (!actual) return false;
    if (!changed.has(r.id)) return equalJsonValue(r, actual);
    return (
      r.netId === actual.netId &&
      equalJsonValue(routeEndpoints(r), routeEndpoints(actual)) &&
      equalJsonValue(
        plannedGeometry(proposed, resolver, r)?.centerline,
        plannedGeometry(after, resolver, actual)?.centerline,
      )
    );
  });
}
