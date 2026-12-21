import {
  deriveElectricalTopologyProjection,
  endpointKey,
  isVisibleEndpoint,
  resolveEndpointConnection,
} from "@icm/derived";
import {
  MAX_SCHEMATIC_EDITS_PER_TRANSACTION,
  documentObjectIds,
  planRouteNet,
  planWireBatch,
  type SchematicEdit,
} from "@icm/edit-engine";
import {
  deriveStableId,
  routeEndpoints,
  type Instance,
  type Point,
  type RouteEndpoint,
  type SchematicDocument,
} from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { draftingGroups } from "../drafting-groups.js";
import { preserveDraftingInterfaces } from "../drafting-interface.js";
import { followDraftingGroups } from "../follow-drafting-groups.js";
import { followDraftingLabels } from "../follow-drafting-labels.js";
import { markerOffset } from "../geometry.js";
import { reanchorLabels } from "../labels.js";
import { followNetLabels } from "../net-label-seat.js";
import { isMos } from "../net-roles.js";
import { railMarkerClaim } from "../rail-marker-identity.js";
import { compareIds } from "../recognize.js";
import { routeVisibleBulkConnections, transferPowerClaims } from "../route.js";
import { auditWithPairs, unconnectedNets } from "../routing-audit.js";
import { seatLabels } from "../seat-labels.js";
import { separateLabels } from "../separate-labels.js";
import { preview } from "../transaction.js";
import type { AutoLayoutOptions, AutoLayoutResult } from "../types.js";
import { checkTrialGate0V2 } from "./energy.js";
import { comparable } from "./topology-graph.js";
import type { MarkerAnchorV2 } from "./marker-anchors.js";
import { polishMarkerPositionsV2 } from "./marker-polish.js";
import { repairObjectNetLabelOwnershipV2 } from "./label-repair.js";
import { applyPowerRailPresentationV2 } from "./power-rail-presentation.js";
import type {
  CompiledCircuitIR,
  Gate0Report,
  RoutedLayoutV2,
} from "./types.js";

export interface EmitOutcomeV2 {
  result: AutoLayoutResult;
  gate0: Gate0Report;
  finalDocument: SchematicDocument;
}

const ptKey = (p: Point) => `${p.x},${p.y}`;
const samePoint = (a: Point, b: Point) => a.x === b.x && a.y === b.y;

function sourceBodyLeads(document: SchematicDocument): Set<string> {
  const bodies = new Set<string>();
  const mosIds = new Set(
    document.instances.filter((i) => isMos(i.symbolId)).map((i) => i.id),
  );
  for (const route of document.routes) {
    for (const ep of routeEndpoints(route)) {
      if (
        ep.kind === "terminal" &&
        ep.pinName === "B" &&
        mosIds.has(ep.instanceId)
      ) {
        bodies.add(ep.instanceId);
      }
    }
  }
  for (const j of document.junctions) {
    if (
      j.contactAnchor &&
      j.contactAnchor.pinName === "B" &&
      mosIds.has(j.contactAnchor.instanceId)
    ) {
      bodies.add(j.contactAnchor.instanceId);
    }
  }
  return bodies;
}

export function makeFreshId(docId: string, reserved: Set<string>) {
  let seq = 0;
  return (tag: string, ...parts: string[]): string => {
    while (true) {
      const candidate = deriveStableId(tag, docId, ...parts, String(seq++));
      if (!reserved.has(candidate)) {
        reserved.add(candidate);
        return candidate;
      }
    }
  };
}

function normalizePolylinePoints(raw: Point[]): Point[] {
  const dedup: Point[] = [];
  for (const p of raw) {
    const prev = dedup.at(-1);
    if (!prev || prev.x !== p.x || prev.y !== p.y) dedup.push(p);
  }
  if (dedup.length <= 2) return dedup;
  const simplified: Point[] = [dedup[0]!];
  for (let i = 1; i < dedup.length - 1; i++) {
    const a = simplified.at(-1)!;
    const b = dedup[i]!;
    const c = dedup[i + 1]!;
    const sameLineX = a.x === b.x && b.x === c.x;
    const sameLineY = a.y === b.y && b.y === c.y;
    const forward = (b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y) > 0;
    if ((sameLineX || sameLineY) && forward) continue;
    simplified.push(b);
  }
  const last = dedup.at(-1)!;
  if (!samePoint(simplified.at(-1)!, last)) simplified.push(last);
  return simplified;
}

interface EndpointInfo {
  endpoint: RouteEndpoint;
  contact: Point;
  landing: Point;
  outward?: Point;
}

function splitAndPrunePolylines(
  rawPolylines: Point[][],
  byLanding: ReadonlyMap<string, EndpointInfo[]>,
): Point[][] {
  let polys = rawPolylines
    .map((p) => normalizePolylinePoints(p))
    .filter(
      (p) => p.length >= 2 && !(p.length === 2 && samePoint(p[0]!, p[1]!)),
    );
  if (!polys.length) return [];

  // Collect all polyline endpoints and terminal grid landings as T-split points
  const splitKeys = new Map<string, Point>();
  for (const k of byLanding.keys()) {
    const [x, y] = k.split(",");
    splitKeys.set(k, { x: Number(x), y: Number(y) });
  }
  for (const poly of polys) {
    splitKeys.set(ptKey(poly[0]!), poly[0]!);
    splitKeys.set(ptKey(poly.at(-1)!), poly.at(-1)!);
  }
  const splitPts = [...splitKeys.values()];

  const expandedPolys: Point[][] = [];
  for (const poly of polys) {
    const withMids: Point[] = [poly[0]!];
    for (let i = 1; i < poly.length; i++) {
      const a = poly[i - 1]!;
      const b = poly[i]!;
      if (a.y === b.y && a.x !== b.x) {
        const lo = Math.min(a.x, b.x);
        const hi = Math.max(a.x, b.x);
        const mids = splitPts
          .filter((q) => q.y === a.y && q.x > lo && q.x < hi)
          .sort((u, v) => (b.x > a.x ? u.x - v.x : v.x - u.x));
        for (const m of mids) withMids.push(m);
      } else if (a.x === b.x && a.y !== b.y) {
        const lo = Math.min(a.y, b.y);
        const hi = Math.max(a.y, b.y);
        const mids = splitPts
          .filter((q) => q.x === a.x && q.y > lo && q.y < hi)
          .sort((u, v) => (b.y > a.y ? u.y - v.y : v.y - u.y));
        for (const m of mids) withMids.push(m);
      }
      withMids.push(b);
    }

    let start = 0;
    for (let i = 1; i < withMids.length - 1; i++) {
      if (splitKeys.has(ptKey(withMids[i]!))) {
        const sub = normalizePolylinePoints(withMids.slice(start, i + 1));
        if (sub.length >= 2) expandedPolys.push(sub);
        start = i;
      }
    }
    const tail = normalizePolylinePoints(withMids.slice(start));
    if (tail.length >= 2) expandedPolys.push(tail);
  }

  polys = expandedPolys.filter(
    (p) => p.length >= 2 && !(p.length === 2 && samePoint(p[0]!, p[1]!)),
  );

  // Iteratively prune dead-end Steiner leaf segments whose degree-1 endpoint has no terminal
  let changed = true;
  while (changed) {
    changed = false;
    const epDeg = new Map<string, number>();
    for (const poly of polys) {
      const sk = ptKey(poly[0]!);
      const ek = ptKey(poly.at(-1)!);
      epDeg.set(sk, (epDeg.get(sk) ?? 0) + 1);
      epDeg.set(ek, (epDeg.get(ek) ?? 0) + 1);
    }
    const kept: Point[][] = [];
    for (const poly of polys) {
      const sk = ptKey(poly[0]!);
      const ek = ptKey(poly.at(-1)!);
      const deadStart = epDeg.get(sk) === 1 && !byLanding.has(sk);
      const deadEnd = epDeg.get(ek) === 1 && !byLanding.has(ek);
      if (deadStart || deadEnd) {
        changed = true;
      } else {
        kept.push(poly);
      }
    }
    polys = kept;
  }

  return polys;
}

export function buildRouteEditsForNet(
  workingDoc: SchematicDocument,
  resolver: SymbolResolver,
  netId: string,
  terminals: { instanceId: string; pinName: string }[],
  rawPolylines: Point[][],
  fresh: (tag: string, ...parts: string[]) => string,
): SchematicEdit[] {
  const edits: SchematicEdit[] = [];
  if (!rawPolylines.length) return edits;

  const resolvedTerms: EndpointInfo[] = [];
  const byLanding = new Map<string, EndpointInfo[]>();
  for (const t of terminals) {
    const ep: RouteEndpoint = {
      kind: "terminal",
      instanceId: t.instanceId,
      pinName: t.pinName,
    };
    const conn = resolveEndpointConnection(workingDoc, resolver, ep);
    if (!conn) continue;
    const info: EndpointInfo = {
      endpoint: ep,
      contact: conn.contactPoint,
      landing: conn.gridLanding,
      ...(conn.outward ? { outward: conn.outward } : {}),
    };
    resolvedTerms.push(info);
    const k = ptKey(conn.gridLanding);
    const list = byLanding.get(k) ?? [];
    list.push(info);
    byLanding.set(k, list);
  }

  const polylines = splitAndPrunePolylines(rawPolylines, byLanding);
  if (!polylines.length) return edits;

  // Count how many polylines start/end at each coordinate key
  const epCount = new Map<string, number>();
  for (const poly of polylines) {
    if (poly.length < 2) continue;
    for (const pt of [poly[0]!, poly.at(-1)!]) {
      const k = ptKey(pt);
      epCount.set(k, (epCount.get(k) ?? 0) + 1);
    }
  }

  // Create junctions for branch points or shared/fine-pitch hubs
  const hubJunction = new Map<string, { id: string; point: Point }>();
  const ensureJunction = (pt: Point): { id: string; point: Point } => {
    const k = ptKey(pt);
    const existing = hubJunction.get(k);
    if (existing) return existing;
    const junctionId = fresh("v2-junc", netId, k);
    edits.push({
      kind: "add_junction",
      junctionId,
      netId,
      position: pt,
      role: "branch",
    });
    const entry = { id: junctionId, point: pt };
    hubJunction.set(k, entry);
    return entry;
  };

  for (const [k, count] of epCount) {
    const termsAtK = byLanding.get(k) ?? [];
    const coordParts = k.split(",");
    const pt = { x: Number(coordParts[0]), y: Number(coordParts[1]) };
    const needJunction =
      termsAtK.length === 0 ||
      termsAtK.length >= 2 ||
      (termsAtK.length === 1 &&
        count >= 2 &&
        !samePoint(termsAtK[0]!.contact, termsAtK[0]!.landing));
    if (needJunction) {
      const j = ensureJunction(pt);
      for (const t of termsAtK) {
        if (!samePoint(t.contact, pt)) {
          const legPts = normalizePolylinePoints([t.contact, pt]);
          if (legPts.length >= 2) {
            emitRouteFromPoints(
              edits,
              fresh,
              netId,
              t.endpoint,
              { kind: "junction", junctionId: j.id },
              t.outward,
              undefined,
              legPts,
            );
          }
        }
      }
    }
  }

  for (let pIdx = 0; pIdx < polylines.length; pIdx++) {
    const poly = polylines[pIdx]!;
    if (poly.length < 2) continue;
    const startPt = poly[0]!;
    const endPt = poly.at(-1)!;
    if (samePoint(startPt, endPt) && poly.length === 2) continue;

    const resolveHub = (pt: Point): EndpointInfo => {
      const k = ptKey(pt);
      const j = hubJunction.get(k);
      if (j) {
        return {
          endpoint: { kind: "junction", junctionId: j.id },
          contact: j.point,
          landing: j.point,
        };
      }
      const termsAtK = byLanding.get(k);
      if (termsAtK && termsAtK.length === 1) {
        return termsAtK[0]!;
      }
      const created = ensureJunction(pt);
      return {
        endpoint: { kind: "junction", junctionId: created.id },
        contact: created.point,
        landing: created.point,
      };
    };

    const startInfo = resolveHub(startPt);
    const endInfo = resolveHub(endPt);
    if (
      startInfo.endpoint.kind === "junction" &&
      endInfo.endpoint.kind === "junction" &&
      startInfo.endpoint.junctionId === endInfo.endpoint.junctionId
    ) {
      continue;
    }

    const fullPts = normalizePolylinePoints([
      startInfo.contact,
      ...poly,
      endInfo.contact,
    ]);
    if (fullPts.length < 2) continue;

    emitRouteFromPoints(
      edits,
      fresh,
      netId,
      startInfo.endpoint,
      endInfo.endpoint,
      startInfo.outward,
      endInfo.outward,
      fullPts,
      `${pIdx}`,
    );
  }

  return edits;
}

function emitRouteFromPoints(
  edits: SchematicEdit[],
  fresh: (tag: string, ...parts: string[]) => string,
  netId: string,
  startEp: RouteEndpoint,
  endEp: RouteEndpoint,
  startOutward: Point | undefined,
  endOutward: Point | undefined,
  pts: Point[],
  salt = "0",
) {
  if (pts.length < 2) return;
  const routeId = fresh(
    "v2-route",
    netId,
    endpointKey(startEp),
    endpointKey(endEp),
    salt,
  );
  const startDep = { x: pts[1]!.x - pts[0]!.x, y: pts[1]!.y - pts[0]!.y };
  const endDep = {
    x: pts.at(-2)!.x - pts.at(-1)!.x,
    y: pts.at(-2)!.y - pts.at(-1)!.y,
  };
  const firstOutward =
    startEp.kind === "terminal" &&
    startOutward !== undefined &&
    startDep.x * startOutward.x + startDep.y * startOutward.y > 0;
  const lastOutward =
    endEp.kind === "terminal" &&
    endOutward !== undefined &&
    endDep.x * endOutward.x + endDep.y * endOutward.y > 0;

  const legs = pts.slice(1).map((pt, idx) => {
    const isFirst = idx === 0;
    const isLast = idx === pts.length - 2;
    const mode =
      isFirst && firstOutward && !samePoint(pts[0]!, pts[1]!) && pts.length > 2
        ? ("escape" as const)
        : isLast && lastOutward && pts.length > 2
          ? ("escape" as const)
          : ("auto" as const);
    return {
      id: fresh("v2-leg", routeId, String(idx)),
      to: isLast
        ? ({ kind: "endpoint", endpoint: endEp } as const)
        : ({
            kind: "bend",
            bendId: fresh("v2-bend", routeId, String(idx)),
            position: pt,
          } as const),
      mode,
    };
  });

  edits.push({
    kind: "set_route_path",
    route: {
      id: routeId,
      netId,
      start: startEp,
      legs,
    },
  });
}

function emitAddedMarkers(
  ir: CompiledCircuitIR,
  routed: RoutedLayoutV2,
  placedDoc: SchematicDocument,
  resolver: SymbolResolver,
  fresh: (tag: string, ...parts: string[]) => string,
): {
  edits: SchematicEdit[];
  extraTerminalsByNet: Map<string, { instanceId: string; pinName: string }[]>;
} {
  const edits: SchematicEdit[] = [];
  const extraTerminalsByNet = new Map<
    string,
    { instanceId: string; pinName: string }[]
  >();
  if (!routed.candidate.addedMarkers.length) {
    return { edits, extraTerminalsByNet };
  }

  for (const m of routed.candidate.addedMarkers) {
    const template = ir.cleaned.instances.find(
      (i) => i.symbolId === m.symbolId,
    );
    const claim = railMarkerClaim(ir.cleaned, m.netId);
    if (!template || !claim) continue;
    const resolvedMarker = resolver.resolve(
      template.symbolId,
      template.symbolVariantId,
    );
    const markerPinName =
      resolvedMarker?.definition.pins[0]?.name ??
      (m.symbolId === "ground" ? "0" : "P");
    const markerId = fresh(
      "v2-local-marker",
      m.netId,
      m.hostInstanceId,
      m.hostPinName,
    );
    const marker: Instance = {
      id: markerId,
      symbolId: template.symbolId,
      ...(template.symbolVariantId
        ? { symbolVariantId: template.symbolVariantId }
        : {}),
      ...(template.styleOverride
        ? { styleOverride: template.styleOverride }
        : {}),
      ...(template.documentStyle
        ? { documentStyle: template.documentStyle }
        : {}),
      placement: m.placement,
    };
    const hostConn = resolveEndpointConnection(placedDoc, resolver, {
      kind: "terminal",
      instanceId: m.hostInstanceId,
      pinName: m.hostPinName,
    });
    if (!hostConn) continue;

    edits.push(
      { kind: "add_instance", instance: marker },
      {
        kind: "connect_endpoints",
        from: {
          kind: "terminal",
          instanceId: m.hostInstanceId,
          pinName: m.hostPinName,
        },
        to: { kind: "terminal", instanceId: markerId, pinName: markerPinName },
        newNetId: m.netId,
      },
      {
        kind: "upsert_connectivity_evidence",
        evidence: {
          ...claim,
          id: fresh("v2-claim", markerId),
          owner: { kind: "power-marker", objectId: markerId },
        },
      },
    );
    const list = extraTerminalsByNet.get(m.netId) ?? [];
    list.push({ instanceId: markerId, pinName: markerPinName });
    extraTerminalsByNet.set(m.netId, list);
  }
  return { edits, extraTerminalsByNet };
}

/**
 * Stage 4: Translate pure-memory routed layout into valid atomic SchematicEdits,
 * run label polishers, and verify Gate 0 electrical/ERC/visual integrity.
 */
export function emitAndPolishLayoutV2(
  ir: CompiledCircuitIR,
  routed: RoutedLayoutV2,
  resolver: SymbolResolver,
  options: AutoLayoutOptions,
  probes: readonly MarkerAnchorV2[] = [],
  // Optional topology trials must be able to stop between stages. A
  // partial replay never replaces the planner's verified incumbent.
  stop?: () => boolean,
): EmitOutcomeV2 | null {
  if (stop?.()) return null;
  const reserved = new Set<string>([
    ...documentObjectIds(ir.source),
    ...documentObjectIds(ir.cleaned),
  ]);
  const fresh = makeFreshId(ir.source.id, reserved);

  const edits: SchematicEdit[] = [...ir.cleanupEdits];
  for (const group of ir.groups) {
    edits.push({
      kind: "set_layout_group",
      group: {
        id: group.id,
        kind: group.kind,
        objectIds: [...group.members, ...(group.extraMemberIds ?? [])],
        locked: false,
      },
    });
  }

  for (const instance of [...ir.cleaned.instances].sort((a, b) =>
    compareIds(a.id, b.id),
  )) {
    const target = routed.candidate.placements.get(instance.id);
    if (!target) continue;
    const old = instance.placement;
    if (!old) {
      edits.push({
        kind: "place_instance",
        instanceId: instance.id,
        placement: target,
      });
    } else {
      if (old.rotation !== target.rotation) {
        edits.push({
          kind: "rotate_instance",
          instanceId: instance.id,
          rotation: target.rotation,
        });
      }
      if (old.mirror !== target.mirror) {
        edits.push({
          kind: "mirror_instance",
          instanceId: instance.id,
          mirror: target.mirror,
        });
      }
      if (
        old.position.x !== target.position.x ||
        old.position.y !== target.position.y
      ) {
        edits.push({
          kind: "move_instance",
          instanceId: instance.id,
          position: target.position,
        });
      }
    }
  }

  if (edits.length > MAX_SCHEMATIC_EDITS_PER_TRANSACTION || stop?.())
    return null;
  const placedPreview = preview(ir.source, resolver, edits);
  if (!placedPreview.ok || stop?.()) return null;

  const { edits: markerEdits, extraTerminalsByNet } = emitAddedMarkers(
    ir,
    routed,
    placedPreview.document,
    resolver,
    fresh,
  );
  if (markerEdits.length) {
    edits.push(...markerEdits);
    if (edits.length > MAX_SCHEMATIC_EDITS_PER_TRANSACTION) return null;
  }
  if (stop?.()) return null;
  const afterMarkerPreview = markerEdits.length
    ? preview(ir.source, resolver, edits)
    : placedPreview;
  if (!afterMarkerPreview.ok || stop?.()) return null;

  // Strip transform-materialized contact routes from the transient routing base doc only
  // (not from `edits` — whole-list replay replaces them when routed wires connect endpoints).
  const transientContactClear = afterMarkerPreview.document.routes.map(
    (r): SchematicEdit => ({ kind: "remove_route_geometry", routeId: r.id }),
  );
  if (stop?.()) return null;
  const routingBase = transientContactClear.length
    ? preview(afterMarkerPreview.document, resolver, transientContactClear)
    : afterMarkerPreview;
  if (!routingBase.ok || stop?.()) return null;

  // Map extra markers as explicit routes to their hosts if not covered in routed.routes
  for (const r of routed.routes) {
    if (stop?.()) return null;
    const netInfo = ir.nets.get(r.netId);
    if (!netInfo) continue;
    const allTerms = [
      ...(r.terminals ?? netInfo.terminals).map(({ instanceId, pinName }) => ({
        instanceId,
        pinName,
      })),
      ...(extraTerminalsByNet.get(r.netId) ?? []),
    ];
    const netEdits = buildRouteEditsForNet(
      routingBase.document,
      resolver,
      r.netId,
      allTerms,
      r.polylines,
      fresh,
    );
    edits.push(...netEdits);
  }
  if (edits.length > MAX_SCHEMATIC_EDITS_PER_TRANSACTION || stop?.())
    return null;

  // Only the optional topology emitter supplies a stop predicate. Check the
  // routed replay, not the input routes that placement is about to replace.
  const discard = (tx: ReturnType<typeof preview>) =>
    stop && (stop() || (tx.ok && !comparable(tx.document)));
  let replay = preview(ir.source, resolver, edits);
  if (!replay.ok || discard(replay)) return null;

  // Targeted planRouteNet rescue only for any still-disconnected nets
  const missing = unconnectedNets(replay.document, resolver);
  if (missing.length > 0) {
    const missingNetIds = [...new Set(missing.map((m) => m.netId))].sort(
      compareIds,
    );
    for (const netId of missingNetIds) {
      if (stop?.()) return null;
      const group = ir.frozenPinGroups.find((g) => g.netId === netId);
      if (
        !group ||
        group.pins.length < 2 ||
        routed.candidate.localRailClusters?.has(netId)
      )
        continue;
      const visiblePins = group.pins.filter((p) =>
        isVisibleEndpoint(replay.document, resolver, {
          kind: "terminal",
          ...p,
        }),
      );
      if (visiblePins.length < 2) continue;
      try {
        if (stop?.()) return null;
        const rescue = planRouteNet(
          replay.document,
          resolver,
          { target: { kind: "pins", pins: visiblePins } },
          Math.max(16, MAX_SCHEMATIC_EDITS_PER_TRANSACTION - edits.length),
          { netScope: "base", pathSearch: "hanan-fallback", crossingCost: 1 },
        );
        if (
          rescue.edits.length &&
          edits.length + rescue.edits.length <=
            MAX_SCHEMATIC_EDITS_PER_TRANSACTION
        ) {
          if (stop?.()) return null;
          const next = preview(ir.source, resolver, [
            ...edits,
            ...rescue.edits,
          ]);
          if (discard(next)) return null;
          if (
            next.ok &&
            auditWithPairs(next.document, resolver, undefined, stop)
              ?.unsafeProblems.length === 0
          ) {
            edits.push(...rescue.edits);
            replay = next;
          }
        }
      } catch {
        // Rescue best-effort; Gate 0 below catches any remaining disconnect
      }
    }
  }

  // The V1 implicit-contact diff requires two different drawings.
  // V2 has only this replay, so comparing its route ids with themselves
  // cannot discover a repair. Explicit body leads are restored below.

  // Synthesize singleton power stubs (`needsPowerStub`) so power claims & labels retain a route host
  if (stop?.()) return null;
  const stubGroups = ir.frozenPinGroups.filter(
    (g) =>
      g.needsPowerStub &&
      !replay.document.routes.some((r) => r.netId === g.netId),
  );
  const stubNets = new Set<string>();
  for (const sg of stubGroups) {
    if (stop?.()) return null;
    const pin = sg.pins[0];
    if (!pin) continue;
    const conn = resolveEndpointConnection(replay.document, resolver, {
      kind: "terminal",
      ...pin,
    });
    if (!conn) continue;
    const role = ir.roles.byNet.get(sg.netId);
    const dy =
      role === "ground"
        ? markerOffset(replay.document)
        : -markerOffset(replay.document);
    const candidates: Point[] = [
      { x: conn.gridLanding.x, y: conn.gridLanding.y + dy },
      {
        x: conn.gridLanding.x + markerOffset(replay.document),
        y: conn.gridLanding.y,
      },
      {
        x: conn.gridLanding.x - markerOffset(replay.document),
        y: conn.gridLanding.y,
      },
      { x: conn.gridLanding.x, y: conn.gridLanding.y - dy },
    ];
    for (const freeEnd of candidates) {
      try {
        if (stop?.()) return null;
        const stub = planWireBatch(
          replay.document,
          resolver,
          {
            id: fresh("v2-power-stub", sg.netId),
            from: { kind: "endpoint", endpoint: { kind: "terminal", ...pin } },
            to: { kind: "free", point: freeEnd },
          },
          Math.max(8, MAX_SCHEMATIC_EDITS_PER_TRANSACTION - edits.length),
          { keepClear: true, netScope: "base" },
        );
        if (typeof stub === "string") continue;
        if (stop?.()) return null;
        const next = preview(ir.source, resolver, [...edits, ...stub.edits]);
        if (discard(next)) return null;
        if (
          next.ok &&
          auditWithPairs(next.document, resolver, undefined, stop)
            ?.unsafeProblems.length === 0
        ) {
          edits.push(...stub.edits);
          stubNets.add(sg.netId);
          replay = next;
          break;
        }
      } catch {
        // try next free end
      }
    }
  }

  // R162: restore drawn MOS bulk leads if the source explicitly drew them
  if (stop?.()) return null;
  const drawnBodies = sourceBodyLeads(ir.source);
  if (drawnBodies.size > 0) {
    if (stop?.()) return null;
    const leads = routeVisibleBulkConnections(
      ir.source,
      replay.document,
      resolver,
      drawnBodies,
      stop,
      stop ? comparable : undefined,
    );
    if (!leads || stop?.()) return null;
    if (
      leads.edits.length &&
      edits.length + leads.edits.length <= MAX_SCHEMATIC_EDITS_PER_TRANSACTION
    ) {
      if (stop?.()) return null;
      const next = preview(ir.source, resolver, [...edits, ...leads.edits]);
      if (discard(next)) return null;
      if (
        next.ok &&
        auditWithPairs(next.document, resolver, undefined, stop)?.unsafeProblems
          .length === 0
      ) {
        edits.push(...leads.edits);
        replay = next;
      }
    }
  }

  if (stop?.()) return null;
  const claims = transferPowerClaims(
    ir.source,
    replay.document,
    resolver,
    ir.frozenPinGroups,
  );
  if (
    claims.length &&
    edits.length + claims.length <= MAX_SCHEMATIC_EDITS_PER_TRANSACTION
  ) {
    if (stop?.()) return null;
    const next = preview(ir.source, resolver, [...edits, ...claims]);
    if (discard(next)) return null;
    if (next.ok) {
      edits.push(...claims);
      replay = next;
    }
  }

  if (stop?.()) return null;
  const powerRails = applyPowerRailPresentationV2({
    source: ir.source,
    current: replay.document,
    edits,
    resolver,
    fresh,
    stop,
  });
  if (powerRails.document !== replay.document) {
    const next = preview(ir.source, resolver, powerRails.edits);
    if (discard(next)) return null;
    if (next.ok) {
      edits.length = 0;
      edits.push(...powerRails.edits);
      replay = next;
    }
  }

  if (stop?.()) return null;
  const anchors = reanchorLabels(
    replay.document,
    resolver,
    [...ir.freedAnnotations],
    ir.frozenPinGroups,
  );
  if (
    anchors.length &&
    edits.length + anchors.length <= MAX_SCHEMATIC_EDITS_PER_TRANSACTION
  ) {
    if (stop?.()) return null;
    const next = preview(ir.source, resolver, [...edits, ...anchors]);
    if (discard(next)) return null;
    if (next.ok) {
      edits.push(...anchors);
      replay = next;
    }
  }

  if (stop?.()) return null;
  const fixedLabels = new Set(options.fixedInstanceIds ?? []);
  for (const owner of [...ir.source.layoutGroups, ...ir.source.constraints]) {
    if (owner.locked) for (const id of owner.objectIds) fixedLabels.add(id);
  }
  const seated = seatLabels(
    replay.document,
    resolver,
    new Set(
      [...routed.candidate.placements.keys()].filter(
        (id) => !fixedLabels.has(id),
      ),
    ),
    undefined,
    stop,
  );
  if (
    seated.length &&
    edits.length + seated.length <= MAX_SCHEMATIC_EDITS_PER_TRANSACTION
  ) {
    if (stop?.()) return null;
    const next = preview(ir.source, resolver, [...edits, ...seated]);
    if (discard(next)) return null;
    if (next.ok) {
      edits.push(...seated);
      replay = next;
    }
  }

  let result: AutoLayoutResult = {
    edits,
    groups: ir.groups,
    diagnostics: [...ir.earlyDiagnostics],
  };

  if (stop?.()) return null;
  result = separateLabels(
    ir.source,
    resolver,
    result,
    options,
    true,
    true,
    stop,
  );
  if (stop?.()) return null;
  result = followNetLabels(ir.source, resolver, result, options, stop);
  if (stop?.()) return null;
  result = repairObjectNetLabelOwnershipV2(
    ir.presentedSource,
    ir.source,
    resolver,
    result,
    stubNets,
    stop,
  );
  if (stop?.()) return null;
  result = followDraftingLabels(
    ir.source,
    resolver,
    result,
    options.partition,
    stop,
  );
  if (stop?.()) return null;
  const dGroups = draftingGroups(ir.source, resolver, undefined, stop);
  if (dGroups.length) {
    if (stop?.()) return null;
    result = followDraftingGroups(
      ir.source,
      resolver,
      result,
      result,
      dGroups,
      undefined,
      stop,
    );
  }
  if (stop?.()) return null;
  result = preserveDraftingInterfaces(ir.source, resolver, result, stop);
  if (stop?.()) return null;

  if (
    result.diagnostics.some((d) => d.severity === "error") &&
    result.edits.length === 0
  ) {
    const refusalReasons = result.diagnostics
      .filter((d) => d.severity === "error")
      .map((d) => `refused:${d.code}`);
    return {
      result,
      gate0: {
        ok: false,
        missingConnections: 0,
        floatingPins: 0,
        unplacedInstances: 0,
        unsafeProblems: 0,
        terminalEquivalent: true,
        logicalTerminalEquivalent: true,
        electricalDefinitionEquivalent: true,
        lostNameClaim: undefined,
        criticalVisualViolations: {},
        introducedLabelOwnership: 0,
        introducedErcCount: 0,
        reasons: refusalReasons,
      },
      finalDocument: ir.source,
    };
  }

  if (result.edits.length > MAX_SCHEMATIC_EDITS_PER_TRANSACTION || stop?.())
    return null;
  const finalPreview = preview(ir.source, resolver, result.edits);
  if (!finalPreview.ok || discard(finalPreview)) return null;

  const polished = polishMarkerPositionsV2(
    ir.source,
    ir.presentedSource,
    finalPreview.document,
    resolver,
    result.edits,
    probes,
    fixedLabels,
    routed.candidate.localRailClusters,
    stop,
  );
  if (stop && (stop() || !comparable(polished.document))) return null;
  if (polished.edits.length)
    result = { ...result, edits: [...result.edits, ...polished.edits] };

  // Ensure topology projection stays valid & verify Gate 0
  deriveElectricalTopologyProjection(polished.document, resolver);
  if (stop?.()) return null;
  const gate0 = checkTrialGate0V2(
    ir.presentedSource,
    polished.document,
    resolver,
    stop,
  );
  return !gate0 || stop?.()
    ? null
    : { result, gate0, finalDocument: polished.document };
}
