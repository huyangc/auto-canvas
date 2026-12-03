import {
  buildDocumentDerivedContext,
  endpointKey,
  unitDirection,
} from "@icm/derived";
import {
  routeEndpoints,
  type Point,
  type RouteEndpoint,
  type SchematicDocument,
} from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";

/** Follow the drawn port lead to its first host pin or branch. Degree-two
 * junctions subdivide a lead without ending it. Contacts join only nodes
 * for which the editor has physical contact evidence. */
export function portLeadReading(
  doc: SchematicDocument,
  resolver: SymbolResolver,
  net: string,
  port: string,
) {
  const ctx = buildDocumentDerivedContext(doc, resolver);
  const portPins = ctx.netsById
    .get(net)
    ?.terminals.filter((t) => t.instanceId === port);
  if (portPins?.length !== 1) return;
  const start = endpointKey({ kind: "terminal", ...portPins[0]! });
  const contacts = ctx.contactEvidence.byEndpointKey;
  const node = (e: RouteEndpoint) => {
    const key = endpointKey(e);
    return contacts.get(key)?.id ?? key;
  };
  const hosts = new Set(
    ctx.netsById
      .get(net)!
      .terminals.filter((t) => t.instanceId !== port)
      .map((t) => node({ kind: "terminal", ...t })),
  );
  const edges = new Map<
    string,
    Array<{ id: string; next: string; reverse: boolean }>
  >();
  for (const r of ctx.routesByNetId.get(net) ?? []) {
    if ((r.presentation && r.presentation !== "wire") || r.members) return;
    const [start, end] = routeEndpoints(r);
    const a = node(start),
      b = node(end);
    if (a === b) continue;
    for (const [from, to, reverse] of [
      [a, b, false],
      [b, a, true],
    ] as const) {
      const exits = edges.get(from) ?? [];
      exits.push({ id: r.id, next: to, reverse });
      edges.set(from, exits);
    }
  }
  let here = contacts.get(start)?.id ?? start;
  let first: Point | undefined, last: Point | undefined;
  let length = 0,
    bends = 0;
  const seen = new Set<string>();
  while (!hosts.has(here)) {
    const exits = edges.get(here) ?? [];
    if (seen.size && exits.length >= 3) break;
    const choices = exits.filter((e) => !seen.has(e.id));
    if (choices.length !== 1) return;
    const edge = choices[0]!,
      points = ctx.routingGeometry.routes.get(edge.id)?.centerline;
    if (!points) return;
    seen.add(edge.id);
    const path = edge.reverse ? [...points].reverse() : points;
    for (let j = 1; j < path.length; j++) {
      const a = path[j - 1]!,
        b = path[j]!;
      const dir = unitDirection(a, b);
      if (!dir) continue;
      if (
        last &&
        (Math.abs(dir.x * last.y - dir.y * last.x) > 1e-9 ||
          dir.x * last.x + dir.y * last.y < 0)
      )
        bends++;
      first ??= dir;
      last = dir;
      length += Math.hypot(b.x - a.x, b.y - a.y);
    }
    here = edge.next;
  }
  const outward = ctx.endpointConnections.get(start)?.outward;
  const facing =
    !!first &&
    !!outward &&
    (first.x === 0 || first.y === 0) &&
    first.x * outward.x + first.y * outward.y > 0;
  return { length, bends, facing };
}
