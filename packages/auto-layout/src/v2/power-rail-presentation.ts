import {
  isVisibleEndpoint,
  netLabelSideOffset,
  resolveDocumentLogicalNets,
  resolveDocumentRoutingGeometry,
  resolveEndpointConnection,
  resolveRouteAttachment,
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
import { preview, terminalPartition } from "../transaction.js";

type Route = SchematicDocument["routes"][number];

const ptKey = (p: Point) => `${p.x},${p.y}`;
const snapToGrid = (value: number, grid: number): number =>
  Math.round(value / grid) * grid;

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

interface ReplacementBarSegment {
  route: Route;
  x0: number;
  x1: number;
  y: number;
  isWing?: boolean;
}

/**
 * Re-anchor or free unlocked annotations referencing removed routes/junctions so
 * `remove_route_geometry` / `remove_junction` never violates referential integrity,
 * projecting route-anchored captions onto the nearest replacement horizontal bar
 * segment at their resolved horizontal position so captions do not jump across the rail.
 * Returns `undefined` when a locked annotation references a removed object (R5).
 */
function migrateAnnotationsOffRemovedGeometry(
  doc: SchematicDocument,
  routing: ReturnType<typeof resolveDocumentRoutingGeometry>,
  removedRouteIds: ReadonlySet<string>,
  removedJunctionIds: ReadonlySet<string>,
  barSegments: readonly ReplacementBarSegment[],
): SchematicEdit[] | undefined {
  const edits: SchematicEdit[] = [];
  for (const ann of doc.annotations) {
    if (ann.anchor.kind === "free") continue;
    const onRemovedRoute =
      ann.anchor.kind === "route" && removedRouteIds.has(ann.anchor.routeId);
    const onRemovedJunction =
      ann.anchor.kind === "object" &&
      removedJunctionIds.has(ann.anchor.objectId);
    if (!onRemovedRoute && !onRemovedJunction) continue;
    if (ann.locked) return undefined;

    let origPt: Point = ann.anchor.fallbackPosition;
    if (ann.anchor.kind === "route") {
      const geom = routing.routes.get(ann.anchor.routeId);
      const resolved = geom
        ? resolveRouteAttachment(geom, ann.anchor)
        : undefined;
      if (resolved) {
        origPt = {
          x: Math.round(resolved.labelPoint.x),
          y: Math.round(resolved.labelPoint.y),
        };
      }
    } else if (ann.anchor.kind === "object") {
      const targetObjId = ann.anchor.objectId;
      const localOff = ann.anchor.localOffset;
      const junc = doc.junctions.find((j) => j.id === targetObjId);
      if (junc) {
        origPt = {
          x: Math.round(junc.position.x + localOff.x),
          y: Math.round(junc.position.y + localOff.y),
        };
      }
    }

    if (onRemovedRoute && ann.anchor.kind === "route" && barSegments.length) {
      const coreSegs = barSegments.filter((s) => !s.isWing);
      const pool = coreSegs.length ? coreSegs : barSegments;
      let bestSeg: ReplacementBarSegment | undefined;
      let bestDist = Infinity;
      for (const seg of pool) {
        const lo = Math.min(seg.x0, seg.x1);
        const hi = Math.max(seg.x0, seg.x1);
        const d =
          origPt.x < lo ? lo - origPt.x : origPt.x > hi ? origPt.x - hi : 0;
        if (d < bestDist) {
          bestDist = d;
          bestSeg = seg;
        }
      }
      const firstLegId = bestSeg?.route.legs[0]?.id;
      if (bestSeg && firstLegId) {
        const lo = Math.min(bestSeg.x0, bestSeg.x1);
        const hi = Math.max(bestSeg.x0, bestSeg.x1);
        const span = Math.max(1, hi - lo);
        const clampedX = Math.min(hi, Math.max(lo, origPt.x));
        const rawT =
          bestSeg.x1 >= bestSeg.x0
            ? (clampedX - bestSeg.x0) / span
            : (bestSeg.x0 - clampedX) / span;
        const t = Math.min(0.9, Math.max(0.1, rawT));
        const dist = Math.max(4, Math.abs(ann.anchor.normalOffset));
        const normalOffset = netLabelSideOffset(
          { x: bestSeg.x0, y: bestSeg.y },
          { x: bestSeg.x1, y: bestSeg.y },
          dist,
        );
        const projX = Math.round(bestSeg.x0 + (bestSeg.x1 - bestSeg.x0) * t);
        edits.push({
          kind: "upsert_schematic_annotation",
          annotation: {
            ...ann,
            anchor: {
              ...ann.anchor,
              routeId: bestSeg.route.id,
              legId: firstLegId,
              t,
              normalOffset,
              fallbackPosition: {
                x: projX,
                y: Math.round(bestSeg.y - dist),
              },
            },
          },
        });
        continue;
      }
    }

    edits.push({
      kind: "upsert_schematic_annotation",
      annotation: {
        ...ann,
        anchor: {
          kind: "free",
          position: origPt,
        },
      },
    });
  }
  return edits;
}

/**
 * When a multi-drop `VDD` `power-rail` net has stepped or partial existing top
 * routes (so the highest horizontal segment does not span all visible supply
 * drop columns), synthesize one continuous Razavi horizontal `power-rail` bar
 * across `[minColX, maxColX]` (plus `±2 * grid` overhangs when `withOverhangs`
 * is true) with vertical T-drops to each terminal column and local `B -> S`
 * ties on transistors whose source and bulk share `netId`.
 */
function buildFullSpanPowerRailEdits(
  doc: SchematicDocument,
  resolver: SymbolResolver,
  netId: string,
  fresh: (tag: string, ...parts: string[]) => string,
  withOverhangs: boolean,
): SchematicEdit[] {
  const grid = Math.max(1, doc.presentation.grid);
  const net = doc.nets.find((n) => n.id === netId);
  if (!net) return [];
  const netRoutes = doc.routes.filter((r) => r.netId === netId);
  if (netRoutes.some((r) => r.legs.some((leg) => leg.mode === "locked")))
    return [];

  const visibleTerms = net.terminals.filter((t) =>
    isVisibleEndpoint(doc, resolver, { kind: "terminal", ...t }),
  );
  if (visibleTerms.length < 2) return [];

  interface ResolvedTerm {
    instanceId: string;
    pinName: string;
    endpoint: RouteEndpoint;
    contact: Point;
    landing: Point;
  }
  const resolvedTerms: ResolvedTerm[] = [];
  for (const t of visibleTerms) {
    const endpoint: RouteEndpoint = { kind: "terminal", ...t };
    const conn = resolveEndpointConnection(doc, resolver, endpoint);
    if (!conn) return [];
    resolvedTerms.push({
      instanceId: t.instanceId,
      pinName: t.pinName,
      endpoint,
      contact: conn.contactPoint,
      landing: conn.gridLanding,
    });
  }

  // Group by instance so a transistor's bulk pin (`B`) ties locally to its
  // north-facing source stem rather than adding a second parallel bar drop.
  const byInst = new Map<string, ResolvedTerm[]>();
  for (const rt of resolvedTerms) {
    const list = byInst.get(rt.instanceId) ?? [];
    list.push(rt);
    byInst.set(rt.instanceId, list);
  }

  interface ColumnDrop {
    colX: number;
    primary: ResolvedTerm;
    localTies: ResolvedTerm[];
  }
  const drops: ColumnDrop[] = [];
  for (const terms of byInst.values()) {
    const northPrimary = terms.find((t) => t.landing.y < t.contact.y);
    const bulkTies = northPrimary
      ? terms.filter(
          (t) =>
            t !== northPrimary &&
            t.pinName === "B" &&
            t.landing.y === t.contact.y,
        )
      : [];
    if (
      northPrimary &&
      bulkTies.length > 0 &&
      bulkTies.length + 1 === terms.length
    ) {
      drops.push({
        colX: snapToGrid(northPrimary.landing.x, grid),
        primary: northPrimary,
        localTies: bulkTies,
      });
    } else {
      for (const t of terms) {
        drops.push({
          colX: snapToGrid(t.landing.x, grid),
          primary: t,
          localTies: [],
        });
      }
    }
  }

  const colXs = [...new Set(drops.map((d) => d.colX))].sort((a, b) => a - b);
  const firstColX = colXs[0];
  const lastColX = colXs.at(-1);
  if (colXs.length < 2 || firstColX === undefined || lastColX === undefined) {
    return [];
  }

  const routing = resolveDocumentRoutingGeometry(doc, resolver);
  let existingTopY = Infinity;
  const topSpans: { minX: number; maxX: number }[] = [];
  for (const route of netRoutes) {
    const geom = routing.routes.get(route.id);
    if (!geom || geom.centerline.length < 2) continue;
    for (const p of geom.centerline) {
      if (p.y < existingTopY) existingTopY = p.y;
    }
  }
  if (Number.isFinite(existingTopY)) {
    for (const route of netRoutes) {
      const geom = routing.routes.get(route.id);
      if (!geom || geom.centerline.length < 2) continue;
      for (let i = 1; i < geom.centerline.length; i++) {
        const a = geom.centerline[i - 1];
        const b = geom.centerline[i];
        if (
          a &&
          b &&
          a.y === existingTopY &&
          b.y === existingTopY &&
          a.x !== b.x
        ) {
          topSpans.push({
            minX: Math.min(a.x, b.x),
            maxX: Math.max(a.x, b.x),
          });
        }
      }
    }
  }

  const minLandingY = Math.min(...drops.map((d) => d.primary.landing.y));
  // Check if an existing single topY horizontal cluster already spans [firstColX, lastColX]
  if (topSpans.length > 0 && existingTopY <= minLandingY - grid) {
    const sorted = [...topSpans].sort(
      (a, b) => a.minX - b.minX || a.maxX - b.maxX,
    );
    let curMin = sorted[0]?.minX ?? Infinity;
    let curMax = sorted[0]?.maxX ?? -Infinity;
    let coversAll = curMin <= firstColX && curMax >= lastColX;
    for (const sp of sorted.slice(1)) {
      if (sp.minX <= curMax) {
        curMax = Math.max(curMax, sp.maxX);
      } else {
        curMin = sp.minX;
        curMax = sp.maxX;
      }
      if (curMin <= firstColX && curMax >= lastColX) coversAll = true;
    }
    if (coversAll) return [];
  }

  const barY = snapToGrid(
    Math.min(
      Number.isFinite(existingTopY) ? existingTopY : Infinity,
      minLandingY - 2 * grid,
    ),
    grid,
  );
  if (barY >= minLandingY) return [];

  const removedRouteIds = new Set(netRoutes.map((r) => r.id));
  const netJunctions = doc.junctions.filter((j) => j.netId === netId);
  const removedJunctionIds = new Set(netJunctions.map((j) => j.id));

  const barXs: number[] = [];
  if (withOverhangs) barXs.push(firstColX - 2 * grid);
  barXs.push(...colXs);
  if (withOverhangs) barXs.push(lastColX + 2 * grid);

  const edits: SchematicEdit[] = [];
  const barEndpoints = new Map<number, RouteEndpoint>();
  for (let i = 0; i < barXs.length; i++) {
    const x = barXs[i];
    if (x === undefined) continue;
    const isOuterWing = withOverhangs && (i === 0 || i === barXs.length - 1);
    const jId = fresh("v2-prail-junc", netId, `full_${x}_${barY}`);
    edits.push({
      kind: "add_junction",
      junctionId: jId,
      netId,
      position: { x, y: barY },
      role: isOuterWing ? "route-anchor" : "branch",
    });
    barEndpoints.set(x, { kind: "junction", junctionId: jId });
  }

  let firstBarRoute: Route | undefined;
  const barSegments: ReplacementBarSegment[] = [];
  for (let i = 1; i < barXs.length; i++) {
    const x0 = barXs[i - 1];
    const x1 = barXs[i];
    if (x0 === undefined || x1 === undefined) continue;
    const ep0 = barEndpoints.get(x0);
    const ep1 = barEndpoints.get(x1);
    if (!ep0 || !ep1) return [];
    const barId = fresh("v2-prail-bar", netId, `fullseg_${i}`);
    const barRoute = createRoutePath({
      id: barId,
      netId,
      start: ep0,
      end: ep1,
      bends: [],
      modes: ["manual"],
      presentation: "power-rail",
    });
    const isWing = withOverhangs && (i === 1 || i === barXs.length - 1);
    if (!isWing) firstBarRoute ??= barRoute;
    barSegments.push({ route: barRoute, x0, x1, y: barY, isWing });
    edits.push({
      kind: "set_route_path",
      route: barRoute,
    });
  }
  firstBarRoute ??= barSegments[0]?.route;

  // Group drops sharing the same colX so stacked vertical drops chain cleanly
  const dropsByCol = new Map<number, ColumnDrop[]>();
  for (const d of drops) {
    const list = dropsByCol.get(d.colX) ?? [];
    list.push(d);
    dropsByCol.set(d.colX, list);
  }

  for (const [colX, colDrops] of dropsByCol) {
    const barEp = barEndpoints.get(colX);
    if (!barEp) return [];
    const sortedDrops = [...colDrops].sort(
      (a, b) => a.primary.landing.y - b.primary.landing.y,
    );
    let upperEp: RouteEndpoint = barEp;
    for (let idx = 0; idx < sortedDrops.length; idx++) {
      const d = sortedDrops[idx];
      if (!d) continue;
      const needsBranch =
        d.localTies.length > 0 || idx < sortedDrops.length - 1;
      if (needsBranch) {
        const branchPt = { x: colX, y: d.primary.landing.y };
        const branchId = fresh(
          "v2-prail-junc",
          netId,
          `stem_${colX}_${branchPt.y}_${idx}`,
        );
        edits.push({
          kind: "add_junction",
          junctionId: branchId,
          netId,
          position: branchPt,
          role: "branch",
        });
        const branchEp: RouteEndpoint = {
          kind: "junction",
          junctionId: branchId,
        };
        edits.push({
          kind: "set_route_path",
          route: createRoutePath({
            id: fresh("v2-prail-drop", netId, `up_${colX}_${idx}`),
            netId,
            start: branchEp,
            end: upperEp,
            bends: [],
            modes: ["auto"],
          }),
        });
        const primBends: Point[] = [];
        if (d.primary.contact.x !== d.primary.landing.x) {
          primBends.push(d.primary.landing);
        }
        edits.push({
          kind: "set_route_path",
          route: createRoutePath({
            id: fresh(
              "v2-prail-drop",
              netId,
              `prim_${d.primary.instanceId}_${d.primary.pinName}`,
            ),
            netId,
            start: d.primary.endpoint,
            end: branchEp,
            bends: primBends,
            modes: Array.from(
              { length: primBends.length + 1 },
              () => "auto" as const,
            ),
          }),
        });
        for (const tie of d.localTies) {
          const tieBends: Point[] = [];
          if (
            tie.contact.x !== tie.landing.x ||
            tie.contact.y !== tie.landing.y
          ) {
            tieBends.push(tie.landing);
          }
          if (tie.landing.x !== branchPt.x && tie.landing.y !== branchPt.y) {
            tieBends.push({ x: tie.landing.x, y: branchPt.y });
          }
          edits.push({
            kind: "set_route_path",
            route: createRoutePath({
              id: fresh(
                "v2-prail-tie",
                netId,
                `${tie.instanceId}_${tie.pinName}`,
              ),
              netId,
              start: tie.endpoint,
              end: branchEp,
              bends: tieBends,
              modes: Array.from(
                { length: tieBends.length + 1 },
                () => "auto" as const,
              ),
            }),
          });
        }
        upperEp = branchEp;
      } else {
        const dropBends: Point[] = [];
        if (d.primary.contact.x !== colX) {
          dropBends.push(d.primary.landing);
          if (d.primary.landing.x !== colX) {
            dropBends.push({ x: colX, y: d.primary.landing.y });
          }
        }
        edits.push({
          kind: "set_route_path",
          route: createRoutePath({
            id: fresh(
              "v2-prail-drop",
              netId,
              `direct_${d.primary.instanceId}_${d.primary.pinName}`,
            ),
            netId,
            start: d.primary.endpoint,
            end: upperEp,
            bends: dropBends,
            modes: Array.from(
              { length: dropBends.length + 1 },
              () => "auto" as const,
            ),
          }),
        });
      }
    }
  }

  if (firstBarRoute) {
    for (const ev of doc.connectivityEvidence) {
      if (
        ev.kind === "name-claim" &&
        ev.owner.kind === "power-marker" &&
        (removedRouteIds.has(ev.owner.objectId) ||
          removedJunctionIds.has(ev.owner.objectId))
      ) {
        edits.push({
          kind: "upsert_connectivity_evidence",
          evidence: {
            ...ev,
            owner: { kind: "power-marker", objectId: firstBarRoute.id },
          },
        });
      }
    }
  }

  const annEdits = migrateAnnotationsOffRemovedGeometry(
    doc,
    routing,
    removedRouteIds,
    removedJunctionIds,
    barSegments,
  );
  if (!annEdits) return [];
  edits.push(...annEdits);

  for (const r of netRoutes) {
    edits.push({ kind: "remove_route_geometry", routeId: r.id });
  }
  for (const j of netJunctions) {
    edits.push({ kind: "remove_junction", junctionId: j.id });
  }
  return edits;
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
    let firstBarRoute: Route | undefined;
    const splitBarSegments: ReplacementBarSegment[] = [];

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
      const barRoute = createRoutePath({
        id: barRouteId,
        netId,
        start: segStartEp,
        end: barEndEp,
        bends: [],
        modes: ["manual"],
        presentation: "power-rail",
      });
      firstBarRoute ??= barRoute;
      splitBarSegments.push({
        route: barRoute,
        x0: a.x,
        x1: b.x,
        y: topY,
      });
      edits.push({
        kind: "set_route_path",
        route: barRoute,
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

    if (firstBarRoute) {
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
              owner: { kind: "power-marker", objectId: firstBarRoute.id },
            },
          });
        }
      }
    }
    const annEdits = migrateAnnotationsOffRemovedGeometry(
      doc,
      routing,
      new Set([info.route.id]),
      new Set(),
      splitBarSegments,
    );
    if (!annEdits) return [];
    edits.push(...annEdits);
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

// A span can merge same-name Base Nets or join disjoint trees on one
// Base Net. Comparing memberships tolerates renamed nets and components.
function preservesSupplyTrees(
  staged: SchematicDocument,
  trial: SchematicDocument,
  resolver: SymbolResolver,
  stop?: () => boolean,
): boolean {
  for (const level of ["base", "physical"] as const) {
    if (stop?.()) return false;
    const before = terminalPartition(staged, resolver, level);
    if (stop?.() || before !== terminalPartition(trial, resolver, level))
      return false;
  }
  return true;
}

/**
 * Synthesize or upgrade top horizontal VDD supply trunks on `power-label` /
 * authored `power-rail` nets to continuous `presentation: "power-rail"` bars
 * (with `±2 * grid` Razavi horizontal overhangs when clear of obstacles,
 * falling back cleanly to exact-span or partial-span upgrade if blocked).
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
    const beforeEnergy = drawingEnergy(accDoc, resolver);
    const beforeCrossings = beforeEnergy.details.crossings;
    const netTermCount =
      accDoc.nets.find((n) => n.id === netId)?.terminals.length ?? 2;
    const builders = [
      { fn: buildFullSpanPowerRailEdits, withOverhangs: true, isFull: true },
      { fn: buildFullSpanPowerRailEdits, withOverhangs: false, isFull: true },
      { fn: buildSingleNetPowerRailEdits, withOverhangs: true, isFull: false },
      { fn: buildSingleNetPowerRailEdits, withOverhangs: false, isFull: false },
    ] as const;

    for (const { fn, withOverhangs, isFull } of builders) {
      if (stop?.()) break;
      const extra = fn(accDoc, resolver, netId, fresh, withOverhangs);
      if (
        !extra.length ||
        accEdits.length + extra.length > MAX_SCHEMATIC_EDITS_PER_TRANSACTION
      ) {
        continue;
      }
      if (stop?.()) break;
      const trial = preview(source, resolver, [...accEdits, ...extra]);
      if (!trial.ok) continue;
      if (!preservesSupplyTrees(current, trial.document, resolver, stop))
        continue;
      if (stop?.()) break;
      if (
        auditWithPairs(trial.document, resolver, undefined, stop)
          ?.unsafeProblems.length !== 0
      ) {
        continue;
      }
      const afterEnergy = drawingEnergy(trial.document, resolver);
      const afterDetails = afterEnergy.details;
      if (afterDetails.crossings > beforeCrossings) continue;
      if (
        isFull &&
        (afterEnergy.total > beforeEnergy.total + 12 ||
          afterDetails.sidewaysDepartures >
            beforeEnergy.details.sidewaysDepartures ||
          afterDetails.outOfCorridorGrids >
            beforeEnergy.details.outOfCorridorGrids ||
          afterDetails.visibleCorners >
            beforeEnergy.details.visibleCorners + Math.max(2, netTermCount))
      ) {
        continue;
      }
      accEdits = [...accEdits, ...extra];
      accDoc = trial.document;
      break;
    }
  }

  return { edits: accEdits, document: accDoc };
}
