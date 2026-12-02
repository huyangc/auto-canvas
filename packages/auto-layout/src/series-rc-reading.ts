import {
  buildDocumentDerivedContext,
  endpointKey,
  unitDirection,
  type DocumentDerivedContext,
} from "@icm/derived";
import {
  routeEnd,
  type Point,
  type RouteEndpoint,
  type SchematicDocument,
} from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { pinExit } from "./geometry.js";
import { planningMemo } from "./planning-reuse.js";
import { seriesRcBranches } from "./series-rc-layout.js";

type Branch = ReturnType<typeof seriesRcBranches>[number];

function wireBends(branch: Branch, context: DocumentDerivedContext) {
  const node = (endpoint: RouteEndpoint) => {
    const key = endpointKey(endpoint);
    const contact = context.contactEvidence.byEndpointKey.get(key);
    return contact ? "contact:" + contact.id : key;
  };
  const terminal = (p: Branch["r"]) =>
    node({
      kind: "terminal",
      instanceId: p.instance.id,
      pinName: p.pin.name,
    });
  const start = terminal(branch.r);
  const end = terminal(branch.c);
  const edges = new Map<
    string,
    { id: string; to: string; points: readonly Point[] }[]
  >();
  for (const route of context.routesByNetId.get(branch.junction) ?? []) {
    if (route.members || route.start.memberId || routeEnd(route).memberId)
      return null;
    const points = context.routingGeometry.routes.get(route.id)?.centerline;
    if (!points) return null;
    const a = node(route.start),
      b = node(routeEnd(route));
    if (
      a === b &&
      points.every((p) => p.x === points[0]!.x && p.y === points[0]!.y)
    )
      continue;
    edges.set(a, [...(edges.get(a) ?? []), { id: route.id, to: b, points }]);
    edges.set(b, [
      ...(edges.get(b) ?? []),
      { id: route.id, to: a, points: [...points].reverse() },
    ]);
  }
  if (start === end) {
    const u = pinExit(branch.r.pin, branch.r.pose),
      v = pinExit(branch.c.pin, branch.c.pose);
    return !edges.has(start) && u.x === -v.x && u.y === -v.y ? 0 : null;
  }
  // Traverse only explicit electrical endpoints or confirmed contacts. A line
  // passing over another line cannot supply a missing connection.
  const used = new Set<string>();
  let here = start;
  let previous: Point | undefined;
  let bends = 0;
  while (here !== end) {
    const onward = (edges.get(here) ?? []).filter((edge) => !used.has(edge.id));
    if (onward.length !== 1) return null;
    const edge = onward[0]!;
    for (let i = 1; i < edge.points.length; i++) {
      const a = edge.points[i - 1]!,
        b = edge.points[i]!;
      const direction = unitDirection(a, b);
      if (!direction) continue;
      // The cross product of unit headings is a sine, independent of wire
      // length. A decimal subdivision can introduce floating-point noise.
      if (
        previous &&
        (Math.abs(previous.x * direction.y - previous.y * direction.x) > 1e-9 ||
          previous.x * direction.x + previous.y * direction.y < 0)
      )
        bends++;
      previous = direction;
    }
    here = edge.to;
    used.add(edge.id);
  }
  return edges.get(end)?.every((edge) => used.has(edge.id)) ? bends : null;
}

/** Two independent observations for each recognized private scalar RC pair.
 * Only a uniquely traceable physical wire supplies a turn count. */
export function seriesRcReading(
  document: SchematicDocument,
  resolver: SymbolResolver,
) {
  return planningMemo(document, resolver, "series-rc-reading", () => {
    const eligible = seriesRcBranches(document, resolver);
    const context = eligible.length
      ? buildDocumentDerivedContext(document, resolver)
      : undefined;
    const branches = eligible.map((branch) => {
      const a = branch.r.pose.position,
        b = branch.c.pose.position;
      return {
        junction: branch.junction,
        resistor: branch.r.instance.id,
        capacitor: branch.c.instance.id,
        bends: wireBends(branch, context!),
        spacingGrid:
          (Math.abs(b.x - a.x) + Math.abs(b.y - a.y)) /
          document.presentation.grid,
      };
    });
    const measured = branches.flatMap((b) =>
      b.bends === null ? [] : [b.bends],
    );
    return {
      opportunities: branches.length,
      measuredTraces: measured.length,
      totalBends: measured.length ? measured.reduce((a, b) => a + b, 0) : null,
      totalSpacingGrid: branches.length
        ? branches.reduce((sum, b) => sum + b.spacingGrid, 0)
        : null,
      branches,
    };
  });
}

/** Preserve each previously traceable branch when comparing consistent
 * drawings; aggregate improvement can hide a new bend on the other side. */
export function retainsRcBends(
  before: ReturnType<typeof seriesRcReading>,
  after: ReturnType<typeof seriesRcReading>,
) {
  if (before.branches.length !== after.branches.length) return false;
  const byNet = new Map(
    after.branches.map((branch) => [branch.junction, branch]),
  );
  return before.branches.every((old) => {
    const next = byNet.get(old.junction);
    return (
      next &&
      next.resistor === old.resistor &&
      next.capacitor === old.capacitor &&
      (old.bends === null || (next.bends !== null && next.bends <= old.bends))
    );
  });
}
