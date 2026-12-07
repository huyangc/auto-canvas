import type { Point, RouteEndpoint, RouteBranch } from "@icm/model";
import type { SchematicEdit } from "@icm/edit-engine";
import { compareText, stableId } from "./python-json.js";
import {
  comparePoint,
  distance,
  integerPoint,
  pairs,
  key,
  type Vertex,
  meetings,
  on,
  position,
  same,
  wireGraph,
  type Segment,
  type Terminal,
} from "./native-geometry.js";

export type Contacts = Map<string, { point: Point; members: Terminal[] }>;

export function continuation(
  source: Point,
  direction: Point,
  segments: Segment[],
) {
  let nearest: Point | undefined;
  for (const segment of segments) {
    const [a, b] = segment.map((p) => integerPoint(position(p))) as [
      Point,
      Point,
    ];
    if (!on(source, a, b)) continue;
    for (const p of [a, b]) {
      const dx = p.x - source.x,
        dy = p.y - source.y;
      if (
        dx * direction.y === dy * direction.x &&
        dx * direction.x + dy * direction.y > 0 &&
        (!nearest || distance(source, p) < distance(source, nearest))
      )
        nearest = p;
    }
  }
  return nearest ?? source;
}
export function extendTree(source: Point, path: Point[], segments: Segment[]) {
  const clean = [source, ...path].map(integerPoint).filter((p, i, points) => {
    const previous = points[i - 1];
    return !previous || !same(previous, p);
  });
  let suffix: Point[] | undefined;
  for (const [i, [a, b]] of pairs(clean).entries()) {
    const contacts = segments.flatMap(([c, d]) =>
      meetings(a, b, integerPoint(position(c)), integerPoint(position(d))),
    );
    if (on(source, a, b)) contacts.push(source);
    if (contacts.length) {
      const last = contacts.reduce((x, y) =>
        distance(y, a) > distance(x, a) ? y : x,
      );
      suffix = [last, ...clean.slice(i + 1)];
    }
  }
  if (!suffix)
    throw new Error(
      "The formal port extension does not meet its original signal tree",
    );
  for (const [a, b] of pairs(suffix)) {
    if (!same(a, b))
      segments.push([
        [a.x, a.y],
        [b.x, b.y],
      ]);
  }
}

export function nativeRoutes(
  netId: string,
  segments: Segment[],
  contacts: Contacts,
  {
    allowIsolated = false,
    authoredBodyLeads,
  }: { allowIsolated?: boolean; authoredBodyLeads?: ReadonlySet<string> } = {},
): SchematicEdit[] {
  const hasBodyLead = (endpoint: RouteEndpoint) =>
    endpoint.kind === "terminal" &&
    endpoint.pinName === "B" &&
    (authoredBodyLeads?.has(endpoint.instanceId) ?? false);
  const lines = segments
    .map(([a, b]): [Point, Point] => [
      integerPoint(position(a)),
      integerPoint(position(b)),
    ])
    .filter(([a, b]) => !same(a, b));
  const graph = wireGraph(
    lines,
    [...contacts.values()].map((c) => c.point),
    "A native signal route must be orthogonal",
  );
  // A draft may leave a pin that needed no fixed stub off its net's tree;
  // the draft membership joins keep it on the net.
  for (const id of contacts.keys())
    if (lines.length && !graph.has(id) && !allowIsolated)
      throw new Error("A native terminal is absent from its planned wire tree");

  const sorted = (vertices: Iterable<Vertex>) =>
    [...vertices].sort((a, b) => comparePoint(a.point, b.point));
  const stops = sorted(
    [...graph.values()].filter(
      (v) => v.neighbors.size !== 2 || contacts.has(key(v.point)),
    ),
  );
  if (graph.size && !stops.length)
    throw new Error("A route-only loop without a terminal cannot be exported");
  const edits: SchematicEdit[] = [],
    endpoints = new Map<Vertex, RouteEndpoint>();
  for (const id of stops) {
    const contact = contacts.get(key(id.point));
    if (contact) {
      // Only the first coincident terminal owns the drawn route.
      const members = [...contact.members].sort(
        (a, b) =>
          Number(hasBodyLead(b)) - Number(hasBodyLead(a)) ||
          compareText(a.instanceId, b.instanceId) ||
          compareText(a.pinName, b.pinName),
      );
      const [first, ...others] = members;
      if (!first) throw new Error("Empty native terminal contact");
      endpoints.set(id, first);
      for (const other of others)
        edits.push({ kind: "connect_endpoints", from: first, to: other });
    } else {
      const p = id.point,
        junctionId = stableId("junction", [netId, [p.x, p.y]]);
      endpoints.set(id, { kind: "junction", junctionId });
      edits.push({ kind: "add_junction", junctionId, netId, position: p });
    }
  }
  const seen = new Set<string>();
  const edge = (a: Vertex, b: Vertex) =>
    [key(a.point), key(b.point)].sort().join(";");
  for (const start of stops)
    for (const neighbor of sorted(start.neighbors)) {
      if (seen.has(edge(start, neighbor))) continue;
      seen.add(edge(start, neighbor));
      let previous = start,
        current = neighbor;
      const path = [start.point];
      while (!endpoints.has(current)) {
        path.push(current.point);
        const following = [...current.neighbors].find((p) => p !== previous);
        if (!following) throw new Error("Missing native wire continuation");
        seen.add(edge(current, following));
        previous = current;
        current = following;
      }
      path.push(current.point);
      const clean = path.filter((p, i) => {
        const a = path[i - 1],
          b = path[i + 1];
        return (
          !a ||
          !b ||
          !((a.x === p.x && p.x === b.x) || (a.y === p.y && p.y === b.y))
        );
      });
      const id = stableId("route", [netId, clean.map((p) => [p.x, p.y])]);
      const legs: RouteBranch["legs"] = clean.slice(1, -1).map((p, i) => ({
        id: stableId("leg", [id, i]),
        mode: "manual",
        to: { kind: "bend", bendId: stableId("bend", [id, i]), position: p },
      }));
      const from = endpoints.get(start),
        to = endpoints.get(current);
      if (!from || !to) throw new Error("Missing native route endpoint");
      legs.push({
        id: stableId("leg", [id, legs.length]),
        mode: "manual",
        to: { kind: "endpoint", endpoint: to },
      });
      edits.push({
        kind: "set_route_path",
        route: {
          id,
          netId,
          start: from,
          legs,
          ...(hasBodyLead(from) || hasBodyLead(to)
            ? { presentation: "bulk-dashed" }
            : {}),
        },
      });
    }
  return edits;
}
