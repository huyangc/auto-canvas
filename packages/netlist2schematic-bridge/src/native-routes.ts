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

export type MosBodyLead = { authored: boolean; split?: Point };

export type Contacts = Map<
  string,
  { point: Point; members: { endpoint: Terminal; position: Point }[] }
>;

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
    mosBodyLeads,
  }: {
    allowIsolated?: boolean;
    mosBodyLeads?: ReadonlyMap<string, MosBodyLead>;
  } = {},
): SchematicEdit[] {
  const bodyLead = (endpoint: RouteEndpoint) =>
    endpoint.kind === "terminal" && endpoint.pinName === "B"
      ? mosBodyLeads?.get(endpoint.instanceId)?.authored
      : undefined;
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

  // A net can consist solely of escapes to one shared landing.
  for (const [id, contact] of contacts)
    if (
      !graph.has(id) &&
      new Set(contact.members.map((m) => key(m.position))).size > 1
    )
      graph.set(id, { point: contact.point, neighbors: new Set() });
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
  function junction(p: Point, contact?: Terminal): RouteEndpoint {
    const junctionId = stableId("junction", [
      netId,
      [p.x, p.y],
      ...(contact ? [contact] : []),
    ]);
    edits.push({
      kind: "add_junction",
      junctionId,
      netId,
      position: p,
      ...(contact && {
        contactAnchor: {
          instanceId: contact.instanceId,
          pinName: contact.pinName,
        },
      }),
    });
    return { kind: "junction", junctionId };
  }
  function route(
    from: RouteEndpoint,
    to: RouteEndpoint,
    path: Point[],
    id = stableId("route", [netId, path.map((p) => [p.x, p.y])]),
  ) {
    // A one-unit body-to-body span has no interior lattice point. Its
    // ordinary end may already touch the separating junction exactly.
    const [a, b] = path;
    if (a && b && path.length === 2 && same(a, b)) {
      const members = contacts.get(key(a))?.members;
      if (
        members?.some(
          (m) =>
            (m.endpoint === from || m.endpoint === to) && same(m.position, a),
        )
      ) {
        edits.push({ kind: "connect_endpoints", from, to });
        return;
      }
    }
    const legs: RouteBranch["legs"] = path.slice(1, -1).map((p, i) => ({
      id: stableId("leg", [id, i]),
      mode: "manual",
      to: { kind: "bend", bendId: stableId("bend", [id, i]), position: p },
    }));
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
        ...(bodyLead(from) || bodyLead(to)
          ? { presentation: "bulk-dashed" }
          : {}),
      },
    });
  }
  for (const vertex of stops) {
    const contact = contacts.get(key(vertex.point));
    if (!contact) {
      endpoints.set(vertex, junction(vertex.point));
      continue;
    }
    // One terminal owns the drawn escape for each distinct artwork contact.
    const groups = Map.groupBy(contact.members, (m) => key(m.position));
    // With no trunk, the authored body at the landing owns the other pins'
    // escapes. A logical join at this position alone would hide its lead.
    const landing = key(vertex.point);
    const bodiesAtLanding =
      vertex.neighbors.size === 0
        ? (groups.get(landing) ?? [])
            .map((m) => m.endpoint)
            .filter((endpoint) => bodyLead(endpoint))
            .sort((a, b) => compareText(a.instanceId, b.instanceId))
        : [];
    const [bodyAtLanding, ...otherBodies] = bodiesAtLanding;
    let peerEnd: RouteEndpoint | undefined;
    const shared =
      groups.size > 1 ? (bodyAtLanding ?? junction(vertex.point)) : undefined;
    if (shared) endpoints.set(vertex, shared);
    for (const [at, members] of groups) {
      const [first, ...others] = members
        .map((m) => m.endpoint)
        .sort(
          (a, b) =>
            Number(bodyLead(b) === true) - Number(bodyLead(a) === true) ||
            compareText(a.instanceId, b.instanceId) ||
            compareText(a.pinName, b.pinName),
        );
      if (!first) throw new Error("Empty native terminal contact");
      if (!shared) endpoints.set(vertex, first);
      else if (at === key(vertex.point)) {
        if (first !== shared)
          edits.push({ kind: "connect_endpoints", from: first, to: shared });
        // The contact is already at the junction. Its incident tree branch
        // carries an authored body lead without drawing a zero-length escape.
        if (bodyLead(first)) endpoints.set(vertex, first);
      } else if (bodyAtLanding && bodyLead(first) === false) {
        // An inset peer owns the part of its escape inside the symbol. Where
        // there is room, meet its ordinary route at an exterior junction.
        const split = mosBodyLeads?.get(first.instanceId)?.split;
        const anchor = split ? junction(split) : junction(vertex.point, first);
        peerEnd ??= anchor;
        route(
          bodyAtLanding,
          anchor,
          [],
          stableId("route", [netId, bodyAtLanding, anchor]),
        );
        if (split)
          route(first, anchor, [], stableId("route", [netId, first, anchor]));
        else edits.push({ kind: "connect_endpoints", from: first, to: anchor });
      } else {
        peerEnd ??= first;
        route(first, shared, [], stableId("route", [netId, first, shared]));
      }
      for (const other of others) {
        if (vertex.neighbors.size === 0 && shared && bodyLead(other)) {
          if (at !== landing)
            route(other, shared, [], stableId("route", [netId, other, shared]));
        } else
          edits.push({ kind: "connect_endpoints", from: first, to: other });
      }
    }
    // Each coincident authored terminal owns a visible lead on the same span.
    if (peerEnd)
      for (const body of otherBodies)
        route(body, peerEnd, [], stableId("route", [netId, body, peerEnd]));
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
      const from = endpoints.get(start),
        to = endpoints.get(current);
      if (!from || !to) throw new Error("Missing native route endpoint");
      const firstBody = bodyLead(from),
        lastBody = bodyLead(to);
      if (
        firstBody !== undefined &&
        lastBody !== undefined &&
        firstBody !== lastBody
      ) {
        // A dashed route makes every incident MOS body an explicit override.
        // End it at a bend, or divide a straight span at an integer midpoint.
        if (clean.length === 2) {
          const a = start.point,
            b = current.point;
          const midpoint =
            distance(a, b) === 1
              ? firstBody
                ? b
                : a
              : {
                  x: Math.round((a.x + b.x) / 2),
                  y: Math.round((a.y + b.y) / 2),
                };
          clean.splice(1, 0, midpoint);
        }
        const split = firstBody ? 1 : clean.length - 2;
        const joint = junction(clean[split]!);
        route(from, joint, clean.slice(0, split + 1));
        route(joint, to, clean.slice(split));
      } else route(from, to, clean);
    }
  return edits;
}
