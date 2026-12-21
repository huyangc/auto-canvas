import {
  isVisibleEndpoint,
  resolveDocumentLogicalNets,
  resolveDocumentRoutingGeometry,
  resolveEndpointConnection,
} from "@icm/derived";
import {
  MAX_SCHEMATIC_EDITS_PER_TRANSACTION,
  type SchematicEdit,
} from "@icm/edit-engine";
import {
  createRoutePath,
  routeEndpoints,
  type Point,
  type RouteEndpoint,
  type SchematicDocument,
} from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { drawingEnergy } from "../drawing-guards.js";
import { auditWithPairs } from "../routing-audit.js";
import { preview } from "../transaction.js";

type Route = SchematicDocument["routes"][number];

const ptKey = (p: Point) => `${p.x},${p.y}`;

interface ResolvedNetRoute {
  route: Route;
  points: readonly Point[];
}

/**
 * Determine which VDD Base Nets in `doc` should render their top horizontal
 * supply bar with `presentation: "power-rail"` (Razavi textbook bold supply bar):
 * either the source document already drew `power-rail` routes on that net, or
 * the net carries a `power-label` in the `vdd` power domain without any placed
 * `vdd-port` marker symbol on `netId`.
 */
function eligibleVddPowerRailNets(
  sourceDoc: SchematicDocument,
  doc: SchematicDocument,
): Set<string> {
  const logicalNets = resolveDocumentLogicalNets(doc);
  const sourceRailNets = new Set(
    sourceDoc.routes
      .filter((r) => r.presentation === "power-rail")
      .map((r) => r.netId),
  );
  const vddMarkerNets = new Set<string>();
  const vddMarkerIds = new Set(
    doc.instances
      .filter((i) => i.symbolId === "vdd-port" && i.placement)
      .map((i) => i.id),
  );
  for (const net of doc.nets) {
    if (net.terminals.some((t) => vddMarkerIds.has(t.instanceId))) {
      vddMarkerNets.add(net.id);
    }
  }
  const routeNetById = new Map<string, string>();
  for (const r of sourceDoc.routes) routeNetById.set(r.id, r.netId);
  for (const r of doc.routes) routeNetById.set(r.id, r.netId);

  const powerLabelNets = new Set(
    [...sourceDoc.annotations, ...doc.annotations]
      .filter((a) => a.kind === "power-label" && a.visible !== false)
      .flatMap((a) => {
        if (a.netId) return [a.netId];
        if (a.binding?.kind === "net-name") return [a.binding.netId];
        if (a.anchor.kind === "route") {
          const netId = routeNetById.get(a.anchor.routeId);
          return netId ? [netId] : [];
        }
        return [];
      }),
  );

  const eligible = new Set<string>();
  for (const net of doc.nets) {
    const info = logicalNets.byBaseNetId.get(net.id);
    if (info?.powerDomain !== "vdd" || !info.name) continue;
    if (
      doc.routes.some(
        (r) => r.netId === net.id && r.presentation === "power-rail",
      )
    ) {
      continue;
    }
    if (
      sourceRailNets.has(net.id) ||
      (powerLabelNets.has(net.id) && !vddMarkerNets.has(net.id))
    ) {
      eligible.add(net.id);
    }
  }
  return eligible;
}

function endpointAtPoint(
  doc: SchematicDocument,
  netId: string,
  pt: Point,
  routeInfos: readonly ResolvedNetRoute[],
): RouteEndpoint | undefined {
  for (const j of doc.junctions) {
    if (j.netId === netId && j.position.x === pt.x && j.position.y === pt.y) {
      return { kind: "junction", junctionId: j.id };
    }
  }
  for (const info of routeInfos) {
    const first = info.points[0];
    const last = info.points.at(-1);
    const ends = routeEndpoints(info.route);
    const startEp = ends[0];
    const endEp = ends[1];
    if (first && startEp && first.x === pt.x && first.y === pt.y)
      return startEp;
    if (last && endEp && last.x === pt.x && last.y === pt.y) return endEp;
  }
  return undefined;
}

function buildSingleNetPowerRailEdits(
  doc: SchematicDocument,
  resolver: SymbolResolver,
  netId: string,
  fresh: (tag: string, ...parts: string[]) => string,
  withOverhangs: boolean,
): SchematicEdit[] {
  const grid = Math.max(1, doc.presentation.grid);
  const edits: SchematicEdit[] = [];
  const createdJunctions = new Map<string, string>();

  const ensureJunction = (
    pt: Point,
    role: "branch" | "route-anchor",
  ): RouteEndpoint => {
    const existing = doc.junctions.find(
      (j) =>
        j.netId === netId && j.position.x === pt.x && j.position.y === pt.y,
    );
    if (existing) return { kind: "junction", junctionId: existing.id };
    const key = ptKey(pt);
    const cached = createdJunctions.get(key);
    if (cached) return { kind: "junction", junctionId: cached };
    const id = fresh("v2-prail-junc", netId, `${pt.x}_${pt.y}`);
    createdJunctions.set(key, id);
    edits.push({
      kind: "add_junction",
      junctionId: id,
      netId,
      position: pt,
      role,
    });
    return { kind: "junction", junctionId: id };
  };

  const netRoutes = doc.routes.filter((r) => r.netId === netId);
  if (!netRoutes.length) {
    if (!withOverhangs) return [];
    const net = doc.nets.find((n) => n.id === netId);
    const visibleTerms = (net?.terminals ?? []).filter((t) =>
      isVisibleEndpoint(doc, resolver, { kind: "terminal", ...t }),
    );
    if (visibleTerms.length !== 1 || !visibleTerms[0]) return [];
    const termEp: RouteEndpoint = { kind: "terminal", ...visibleTerms[0] };
    const conn = resolveEndpointConnection(doc, resolver, termEp);
    if (!conn) return [];
    const topAnchorPt = {
      x: conn.gridLanding.x,
      y: conn.gridLanding.y - 2 * grid,
    };
    const centerEp = ensureJunction(topAnchorPt, "branch");
    const leftEp = ensureJunction(
      { x: topAnchorPt.x - 2 * grid, y: topAnchorPt.y },
      "route-anchor",
    );
    const rightEp = ensureJunction(
      { x: topAnchorPt.x + 2 * grid, y: topAnchorPt.y },
      "route-anchor",
    );
    const dropBends =
      conn.contactPoint.x !== conn.gridLanding.x ? [conn.gridLanding] : [];
    edits.push(
      {
        kind: "set_route_path",
        route: createRoutePath({
          id: fresh("v2-prail-drop", netId, "single"),
          netId,
          start: termEp,
          end: centerEp,
          bends: dropBends,
          modes: Array.from(
            { length: dropBends.length + 1 },
            () => "auto" as const,
          ),
        }),
      },
      {
        kind: "set_route_path",
        route: createRoutePath({
          id: fresh("v2-prail", netId, "left"),
          netId,
          start: leftEp,
          end: centerEp,
          bends: [],
          modes: ["manual"],
          presentation: "power-rail",
        }),
      },
      {
        kind: "set_route_path",
        route: createRoutePath({
          id: fresh("v2-prail", netId, "right"),
          netId,
          start: centerEp,
          end: rightEp,
          bends: [],
          modes: ["manual"],
          presentation: "power-rail",
        }),
      },
    );
    return edits;
  }

  const routing = resolveDocumentRoutingGeometry(doc, resolver);
  const routeInfos: ResolvedNetRoute[] = [];
  let topY = Infinity;
  for (const route of netRoutes) {
    const geom = routing.routes.get(route.id);
    if (!geom || geom.centerline.length < 2) continue;
    routeInfos.push({ route, points: geom.centerline });
    for (const p of geom.centerline) {
      if (p.y < topY) topY = p.y;
    }
  }
  if (!Number.isFinite(topY) || !routeInfos.length) return [];

  // Collect all horizontal spans lying on `topY`
  interface TopSpan {
    minX: number;
    maxX: number;
    routeInfo: ResolvedNetRoute;
    segIndex: number;
  }
  const topSpans: TopSpan[] = [];
  for (const info of routeInfos) {
    for (let i = 1; i < info.points.length; i++) {
      const a = info.points[i - 1];
      const b = info.points[i];
      if (!a || !b) continue;
      if (a.y === topY && b.y === topY && a.x !== b.x) {
        topSpans.push({
          minX: Math.min(a.x, b.x),
          maxX: Math.max(a.x, b.x),
          routeInfo: info,
          segIndex: i - 1,
        });
      }
    }
  }

  // Case 2: Singleton vertical VDD drop reaching `topY` with no horizontal bar yet
  if (topSpans.length === 0) {
    if (!withOverhangs) return [];
    let topAnchorPt: Point | undefined;
    for (const info of routeInfos) {
      for (const p of info.points) {
        if (p.y === topY) {
          topAnchorPt = p;
          break;
        }
      }
      if (topAnchorPt) break;
    }
    if (!topAnchorPt) return [];
    const existingEp = endpointAtPoint(doc, netId, topAnchorPt, routeInfos);
    if (!existingEp) return [];
    const centerEp = existingEp;
    const leftPt = { x: topAnchorPt.x - 2 * grid, y: topY };
    const rightPt = { x: topAnchorPt.x + 2 * grid, y: topY };
    const leftEp = ensureJunction(leftPt, "route-anchor");
    const rightEp = ensureJunction(rightPt, "route-anchor");
    edits.push(
      {
        kind: "set_route_path",
        route: createRoutePath({
          id: fresh("v2-prail", netId, "left"),
          netId,
          start: leftEp,
          end: centerEp,
          bends: [],
          modes: ["manual"],
          presentation: "power-rail",
        }),
      },
      {
        kind: "set_route_path",
        route: createRoutePath({
          id: fresh("v2-prail", netId, "right"),
          netId,
          start: centerEp,
          end: rightEp,
          bends: [],
          modes: ["manual"],
          presentation: "power-rail",
        }),
      },
    );
    return edits;
  }

  // Group contiguous horizontal spans on `topY` and pick the widest connected component
  const sortedSpans = [...topSpans].sort(
    (a, b) => a.minX - b.minX || a.maxX - b.maxX,
  );
  const clusters: { minX: number; maxX: number; spans: TopSpan[] }[] = [];
  for (const sp of sortedSpans) {
    const last = clusters.at(-1);
    if (last && sp.minX <= last.maxX) {
      last.maxX = Math.max(last.maxX, sp.maxX);
      last.spans.push(sp);
    } else {
      clusters.push({ minX: sp.minX, maxX: sp.maxX, spans: [sp] });
    }
  }
  clusters.sort((a, b) => b.maxX - b.minX - (a.maxX - a.minX));
  const chosen = clusters[0];
  if (!chosen) return [];

  const affectedRouteIds = new Set(
    chosen.spans.map((s) => s.routeInfo.route.id),
  );
  for (const info of routeInfos) {
    if (!affectedRouteIds.has(info.route.id)) continue;
    const pts = info.points;
    if (pts.length === 2) {
      // Pure 2-point horizontal route at topY: upgrade directly in place
      edits.push({
        kind: "set_route_path",
        route: {
          ...info.route,
          presentation: "power-rail",
        },
      });
      continue;
    }

    // Multi-leg L/U/Z route containing a topY horizontal crossbar: split at topY corners
    const ends = routeEndpoints(info.route);
    const startEp = ends[0];
    const endEp = ends[1];
    if (!startEp || !endEp) continue;

    let segStartIdx = 0;
    let segStartEp: RouteEndpoint = startEp;
    let firstBarRouteId: string | undefined;

    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1];
      const b = pts[i];
      if (!a || !b) continue;
      const isTopHoriz =
        a.y === topY &&
        b.y === topY &&
        a.x !== b.x &&
        Math.min(a.x, b.x) >= chosen.minX &&
        Math.max(a.x, b.x) <= chosen.maxX;
      if (!isTopHoriz) continue;

      if (i - 1 > segStartIdx) {
        const prefixPts = pts.slice(segStartIdx, i);
        const cornerEp = ensureJunction(a, "branch");
        edits.push({
          kind: "set_route_path",
          route: createRoutePath({
            id: fresh("v2-prail-drop", netId, info.route.id, `pre${i}`),
            netId,
            start: segStartEp,
            end: cornerEp,
            bends: prefixPts.slice(1, -1),
            modes: Array.from(
              { length: prefixPts.length - 1 },
              () => "auto" as const,
            ),
          }),
        });
        segStartEp = cornerEp;
      }

      const barEndEp =
        i === pts.length - 1 ? endEp : ensureJunction(b, "branch");
      const barRouteId = fresh("v2-prail-bar", netId, info.route.id, `bar${i}`);
      firstBarRouteId ??= barRouteId;
      edits.push({
        kind: "set_route_path",
        route: createRoutePath({
          id: barRouteId,
          netId,
          start: segStartEp,
          end: barEndEp,
          bends: [],
          modes: ["manual"],
          presentation: "power-rail",
        }),
      });
      segStartIdx = i;
      segStartEp = barEndEp;
    }

    if (segStartIdx < pts.length - 1) {
      const suffixPts = pts.slice(segStartIdx);
      edits.push({
        kind: "set_route_path",
        route: createRoutePath({
          id: fresh("v2-prail-drop", netId, info.route.id, "post"),
          netId,
          start: segStartEp,
          end: endEp,
          bends: suffixPts.slice(1, -1),
          modes: Array.from(
            { length: suffixPts.length - 1 },
            () => "auto" as const,
          ),
        }),
      });
    }

    if (firstBarRouteId) {
      for (const ev of doc.connectivityEvidence) {
        if (
          ev.kind === "name-claim" &&
          ev.owner.kind === "power-marker" &&
          ev.owner.objectId === info.route.id
        ) {
          edits.push({
            kind: "upsert_connectivity_evidence",
            evidence: {
              ...ev,
              owner: { kind: "power-marker", objectId: firstBarRouteId },
            },
          });
        }
      }
    }
    edits.push({ kind: "remove_route_geometry", routeId: info.route.id });
  }

  if (withOverhangs) {
    const leftCorner = { x: chosen.minX, y: topY };
    const rightCorner = { x: chosen.maxX, y: topY };
    const leftBaseEp = createdJunctions.has(ptKey(leftCorner))
      ? ({
          kind: "junction",
          junctionId: createdJunctions.get(ptKey(leftCorner)) ?? "",
        } as const)
      : endpointAtPoint(doc, netId, leftCorner, routeInfos);
    const rightBaseEp = createdJunctions.has(ptKey(rightCorner))
      ? ({
          kind: "junction",
          junctionId: createdJunctions.get(ptKey(rightCorner)) ?? "",
        } as const)
      : endpointAtPoint(doc, netId, rightCorner, routeInfos);

    if (leftBaseEp?.kind === "junction" && leftBaseEp.junctionId) {
      const wingLeft = ensureJunction(
        { x: chosen.minX - 2 * grid, y: topY },
        "route-anchor",
      );
      edits.push({
        kind: "set_route_path",
        route: createRoutePath({
          id: fresh("v2-prail-wing", netId, "L"),
          netId,
          start: wingLeft,
          end: leftBaseEp,
          bends: [],
          modes: ["manual"],
          presentation: "power-rail",
        }),
      });
    }
    if (rightBaseEp?.kind === "junction" && rightBaseEp.junctionId) {
      const wingRight = ensureJunction(
        { x: chosen.maxX + 2 * grid, y: topY },
        "route-anchor",
      );
      edits.push({
        kind: "set_route_path",
        route: createRoutePath({
          id: fresh("v2-prail-wing", netId, "R"),
          netId,
          start: rightBaseEp,
          end: wingRight,
          bends: [],
          modes: ["manual"],
          presentation: "power-rail",
        }),
      });
    }
  }

  return edits;
}

/**
 * Upgrade top horizontal VDD supply trunks on `power-label` / authored `power-rail`
 * nets to `presentation: "power-rail"` (with `±2 * grid` Razavi horizontal overhangs
 * when clear of obstacles, falling back to exact-span upgrade if overhangs collide).
 */
export function applyPowerRailPresentationV2(params: {
  source: SchematicDocument;
  current: SchematicDocument;
  edits: readonly SchematicEdit[];
  resolver: SymbolResolver;
  fresh: (tag: string, ...parts: string[]) => string;
  stop?: (() => boolean) | undefined;
}): { edits: SchematicEdit[]; document: SchematicDocument } {
  const { source, current, edits, resolver, fresh, stop } = params;
  const eligible = eligibleVddPowerRailNets(source, current);
  if (!eligible.size || stop?.()) {
    return { edits: [...edits], document: current };
  }

  let accEdits = [...edits];
  let accDoc = current;

  for (const netId of eligible) {
    if (stop?.()) break;
    const beforeCrossings = drawingEnergy(accDoc, resolver).details.crossings;
    for (const withOverhangs of [true, false]) {
      const extra = buildSingleNetPowerRailEdits(
        accDoc,
        resolver,
        netId,
        fresh,
        withOverhangs,
      );
      if (
        !extra.length ||
        accEdits.length + extra.length > MAX_SCHEMATIC_EDITS_PER_TRANSACTION
      ) {
        continue;
      }
      const trial = preview(source, resolver, [...accEdits, ...extra]);
      if (
        trial.ok &&
        auditWithPairs(trial.document, resolver, undefined, stop)
          ?.unsafeProblems.length === 0 &&
        drawingEnergy(trial.document, resolver).details.crossings <=
          beforeCrossings
      ) {
        accEdits = [...accEdits, ...extra];
        accDoc = trial.document;
        break;
      }
    }
  }

  return { edits: accEdits, document: accDoc };
}
