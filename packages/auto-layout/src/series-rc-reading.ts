import {
  buildDocumentDerivedContext,
  endpointKey,
  unitDirection,
  type DocumentDerivedContext,
} from "@icm/derived";
import { routeEnd, type Point, type SchematicDocument } from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { pinExit } from "./geometry.js";
import { planningMemo } from "./planning-reuse.js";
import { seriesRcBranches } from "./series-rc-layout.js";

type Branch = ReturnType<typeof seriesRcBranches>[number];

interface TraceEdge {
  index: number;
  from: string;
  to: string;
  points: readonly Point[] | undefined;
}

function uniqueTrace(
  edges: ReadonlyMap<string, TraceEdge[]>,
  start: string,
  end: string,
) {
  const parents = new Map<string, TraceEdge>();
  const queue = [start];
  for (let i = 0; i < queue.length && !parents.has(end); i++) {
    for (const edge of edges.get(queue[i]!) ?? []) {
      if (edge.to === start || parents.has(edge.to)) continue;
      parents.set(edge.to, edge);
      queue.push(edge.to);
    }
  }
  if (!parents.has(end)) return;
  const path: TraceEdge[] = [];
  for (let here = end; here !== start;) {
    const edge = parents.get(here)!;
    path.push(edge);
    here = edge.from;
  }
  path.reverse();

  // Remove the chosen path's edges. Any remaining component joining two
  // different vertices on the path supplies an alternate route, including
  // parallel edges. Stubs and cycles attached at only one vertex do not.
  const pathEdges = new Set(path.map((edge) => edge.index));
  const frontier = [start, ...path.map((edge) => edge.to)];
  const origin = new Map(frontier.map((node) => [node, node]));
  for (let i = 0; i < frontier.length; i++) {
    const root = origin.get(frontier[i]!)!;
    for (const edge of edges.get(frontier[i]!) ?? []) {
      if (pathEdges.has(edge.index)) continue;
      if (origin.has(edge.to)) {
        if (origin.get(edge.to) !== root) return;
      } else {
        origin.set(edge.to, root);
        frontier.push(edge.to);
      }
    }
  }
  return path;
}

function wireBends(branch: Branch, context: DocumentDerivedContext) {
  const terminal = (p: Branch["r"]) =>
    endpointKey({
      kind: "terminal",
      instanceId: p.instance.id,
      pinName: p.pin.name,
    });
  const start = terminal(branch.r),
    end = terminal(branch.c);
  const routes = context.routesByNetId.get(branch.junction) ?? [];
  if (routes.some((r) => r.members || r.start.memberId || routeEnd(r).memberId))
    return null;
  const contacts = context.contactEvidence.byEndpointKey;
  const startContact = contacts.get(start);
  if (startContact && startContact === contacts.get(end)) {
    const u = pinExit(branch.r.pin, branch.r.pose),
      v = pinExit(branch.c.pin, branch.c.pose);
    return u.x === -v.x && u.y === -v.y ? 0 : null;
  }
  // Every endpoint in a confirmed contact denotes one physical attachment.
  // A loop from that point back to itself cannot provide a second path
  // between two distinct pin positions.
  const attachment = (key: string) => {
    const contact = contacts.get(key);
    return contact ? "contact:" + contact.id : key;
  };
  const edges = new Map<string, TraceEdge[]>();
  let index = 0;
  function add(from: string, to: string, points: readonly Point[] | undefined) {
    const append = (edge: TraceEdge) => {
      const existing = edges.get(edge.from);
      if (existing) existing.push(edge);
      else edges.set(edge.from, [edge]);
    };
    append({ index, from, to, points });
    append({
      index,
      from: to,
      to: from,
      points: points && [...points].reverse(),
    });
    index++;
  }

  for (const route of routes) {
    const from = attachment(endpointKey(route.start));
    const to = attachment(endpointKey(routeEnd(route)));
    if (from !== to)
      add(from, to, context.routingGeometry.routes.get(route.id)?.centerline);
  }
  const path = uniqueTrace(edges, attachment(start), attachment(end));
  if (!path) return null;
  let previous: Point | undefined;
  let bends = 0;
  for (const edge of path) {
    if (!edge.points) return null;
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
  }
  return bends;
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
