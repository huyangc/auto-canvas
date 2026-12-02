import {
  buildDocumentDerivedContext,
  diagnoseVisualQuality,
  endpointKey,
  intersectSegments,
  pointOnSegment,
  resolveEndpointPoint,
  visibleInstanceBounds,
} from "@icm/derived";
import { rebuildRoutePath } from "@icm/edit-engine";
import {
  routeEnd,
  type Point,
  type RouteEndpoint,
  type SchematicDocument,
} from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { boxesIntersect } from "./geometry.js";
import {
  draftingTranslation,
  withDraftingTranslation,
} from "./drafting-search.js";
import type { AutoLayoutResult } from "./types.js";

const samePoint = (a: Point, b: Point) => a.x === b.x && a.y === b.y;
const box = (a: Point, b: Point) => ({
  x: Math.min(a.x, b.x),
  y: Math.min(a.y, b.y),
  width: Math.abs(a.x - b.x),
  height: Math.abs(a.y - b.y),
});

function onlySharedTip(a: Point, b: Point, c: Point, d: Point, join: Point) {
  const otherA = samePoint(a, join) ? b : samePoint(b, join) ? a : undefined;
  const otherB = samePoint(c, join) ? d : samePoint(d, join) ? c : undefined;
  return (
    otherA &&
    otherB &&
    (samePoint(c, d) ||
      (!pointOnSegment(otherA, c, d) && !pointOnSegment(otherB, a, b)))
  );
}

/** Repair a single sideways cell-port departure on an exact mixed RC trial.
 * Move its first elbow one grid step outward and retain every other bend.
 * Rewrite the pending route edit: after normalization a port branch can have
 * a different ID and can terminate at a junction absent from the source. */
export function repairSeriesRcPortLead(
  final: SchematicDocument,
  resolver: SymbolResolver,
  candidate: AutoLayoutResult,
): AutoLayoutResult | undefined {
  const issues = diagnoseVisualQuality(final, resolver).filter(
    (d) => d.code === "VISUAL_TERMINAL_DEPARTURE",
  );
  const [issue] = issues;
  if (!issue || issues.length !== 1) return;
  const route = final.routes.find((r) => r.id === issue.objectIds[0]);
  const at = issue.point;
  if (!route || !at || route.members) return;
  const context = buildDocumentDerivedContext(final, resolver);
  const points = context.routingGeometry.routes.get(route.id)?.centerline;
  if (!points?.[0]) return;
  const forward = samePoint(points[0], at);
  const [, corner, beyond] = forward ? points : [...points].reverse();
  if (!corner || !beyond) return;
  const port = forward ? route.start : routeEnd(route);
  if (
    port.kind !== "terminal" ||
    !final.netlist?.terminals.some((t) =>
      t.interfaceInstanceIds.includes(port.instanceId),
    )
  )
    return;
  const samePort = (e: RouteEndpoint) =>
    e.kind === "terminal" &&
    e.instanceId === port.instanceId &&
    e.pinName === port.pinName;
  const ux = issue.parameters?.outwardX,
    uy = issue.parameters?.outwardY;
  if (
    typeof ux !== "number" ||
    typeof uy !== "number" ||
    (ux !== 0 && uy !== 0) ||
    Math.abs(ux) + Math.abs(uy) !== 1
  )
    return;
  // The edited elbow-to-next segment must extend the old return leg through
  // its original corner. Only then is elbow-to-corner the whole new corridor.
  const returnsInward = (next: Point) =>
    (next.x - corner.x) * uy === (next.y - corner.y) * ux &&
    (next.x - corner.x) * ux + (next.y - corner.y) * uy < 0;
  if (
    (corner.x - at.x) * ux + (corner.y - at.y) * uy !== 0 ||
    !returnsInward(beyond)
  )
    return;
  const grid = final.presentation.grid;
  const shift = (p: Point) => ({ x: p.x + grid * ux, y: p.y + grid * uy });
  const lead = shift(at),
    elbow = shift(corner);
  const corridor: [Point, Point][] = [
    [at, lead],
    [lead, elbow],
    [elbow, corner],
  ];
  if (
    visibleInstanceBounds(final, resolver).some(
      (part) =>
        part.id !== port.instanceId &&
        corridor.some(([a, b]) => boxesIntersect(box(a, b), part.bounds)),
    )
  )
    return;
  const contact = context.contactEvidence.byEndpointKey.get(endpointKey(port));
  const joinsPort = (endpoint: RouteEndpoint) =>
    samePort(endpoint) ||
    (!!contact &&
      context.contactEvidence.byEndpointKey.get(endpointKey(endpoint)) ===
        contact);
  for (const other of final.routes) {
    const geometry = context.routingGeometry.routes.get(other.id);
    if (!geometry) return;
    const last = geometry.segments.length - 1;
    for (const [i, segment] of geometry.segments.entries()) {
      if (other === route && i === (forward ? 0 : last)) continue;
      const { from, to } = segment;
      for (const [a, b] of corridor) {
        if (other.netId !== route.netId) {
          if (boxesIntersect(box(a, b), box(from, to))) return;
          continue;
        }
        if (!intersectSegments(a, b, from, to)) continue;
        const join =
          other === route && i === (forward ? 1 : last - 1)
            ? corner
            : (i === 0 && joinsPort(other.start)) ||
                (i === last && joinsPort(routeEnd(other)))
              ? at
              : undefined;
        // Only an endpoint touch at an existing electrical join is safe.
        // Positive-length collinear overlap also has a shared endpoint.
        if (!join || !onlySharedTip(a, b, from, to, join)) return;
      }
    }
  }
  const edits = candidate.edits.filter(
    (e) =>
      e.kind === "set_route_path" &&
      e.route.netId === route.netId &&
      (samePort(e.route.start) || samePort(routeEnd(e.route))),
  );
  const edit = edits[0];
  if (edits.length !== 1 || edit?.kind !== "set_route_path") return;
  const raw = edit.route;
  if (
    raw.members ||
    raw.legs.some((l) => l.mode === "locked" || l.mode === "trunk") ||
    (raw.presentation && raw.presentation !== "wire")
  )
    return;
  const bends = raw.legs.flatMap((l) =>
    l.to.kind === "bend" ? [l.to.position] : [],
  );
  const modes = raw.legs.map((l) => l.mode);
  const starts = samePort(raw.start);
  const index = starts ? 0 : bends.length - 1;
  if (!bends[index] || !samePoint(bends[index], corner)) return;
  const rawBeyond =
    bends[index + (starts ? 1 : -1)] ??
    resolveEndpointPoint(final, resolver, starts ? routeEnd(raw) : raw.start);
  if (!rawBeyond || !returnsInward(rawBeyond)) return;
  bends.splice(index, 1, ...(starts ? [lead, elbow] : [elbow, lead]));
  const adjoining = starts ? modes[0] : modes.at(-1);
  if (!adjoining) return;
  modes.splice(starts ? 0 : modes.length - 1, 0, adjoining);
  const updated = rebuildRoutePath(
    raw,
    raw.start,
    routeEnd(raw),
    bends,
    modes,
    "rc-port-lead",
  );
  return withDraftingTranslation(
    {
      ...candidate,
      edits: candidate.edits.map((e) =>
        e === edit ? { ...edit, route: updated } : e,
      ),
    },
    draftingTranslation(candidate),
  );
}
