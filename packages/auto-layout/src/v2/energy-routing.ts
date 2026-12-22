import { plannedContacts, plannedGeometry } from "../planning-reuse.js";
import {
  contactRequiresJunctionDot,
  deriveElectricalTopologyProjection,
  endpointKey,
  isSchematicAnnotationVisible,
  resolveEndpointConnection,
  resolveRouteGeometry,
  resolveVisualAnchor,
  visibleInstanceBounds,
} from "@icm/derived";
import {
  routeEnd,
  type CircuitProject,
  type DerivedRect,
  type Instance,
  type Point,
  type Rect,
  type RouteEndpoint,
  type SchematicDocument,
} from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { enclosingBox } from "../geometry.js";
import type { NetRoles } from "../net-roles.js";
import { devicePins } from "../placement-connectivity.js";
import { compareIds, recognizeSubstructures } from "../recognize.js";
import {
  channelPinsV2,
  isMarkerV2,
  toRecognizerProxyDoc,
} from "./energy-device-roles.js";
import { existsSimplePathThrough } from "./energy-feedback-path.js";
import {
  buildMergedNetWires,
  buildSubdividedWireGraph,
  collectNetPairCrossings,
  exactPointKey,
  mergedNetSegments,
  properCrossingHit,
  shiftExactPointKey,
  type CrossingHit,
  type MergedOrthoSeg,
  type RouteGeometryPair,
} from "./energy-wire-merge.js";

export type { RouteGeometryPair } from "./energy-wire-merge.js";

export function routeEndpointNodeId(
  contactByEndpointKey: ReadonlyMap<string, { id: string; netId: string }>,
  baseNetId: string,
  endpoint: RouteEndpoint,
): string {
  const key = endpointKey(endpoint);
  const contact = contactByEndpointKey.get(key);
  return contact && contact.netId === baseNetId
    ? `C:${baseNetId}:${contact.id}`
    : `E:${baseNetId}:${key}`;
}

function createEndpointLookup(document: SchematicDocument) {
  return {
    instancesById: new Map(document.instances.map((i) => [i.id, i])),
    junctionsById: new Map(document.junctions.map((j) => [j.id, j])),
  };
}

function resolveInstancePinPoint(
  document: SchematicDocument,
  resolver: SymbolResolver,
  instance: Instance,
  pinName: string,
  lookup: ReturnType<typeof createEndpointLookup>,
): Point | undefined {
  return resolveEndpointConnection(
    document,
    resolver,
    { kind: "terminal", instanceId: instance.id, pinName },
    lookup,
  )?.contactPoint;
}

function pointInRect(p: Point, r: Rect): boolean {
  return (
    p.x >= r.x && p.x <= r.x + r.width && p.y >= r.y && p.y <= r.y + r.height
  );
}

export function extractRouteGeometryPairs(
  document: SchematicDocument,
  resolver: SymbolResolver,
): RouteGeometryPair[] {
  const proj = deriveElectricalTopologyProjection(document, resolver);
  const contactEvidence = plannedContacts(document, resolver);
  return document.routes.map((r) => {
    const geom = plannedGeometry(document, resolver, r);
    const logicalNet = proj.logicalNetByBaseNet.get(r.netId) ?? r.netId;
    const lastLeg = r.legs[r.legs.length - 1];
    return {
      netId: r.netId,
      logicalNet,
      startNodeId: routeEndpointNodeId(
        contactEvidence.byEndpointKey,
        r.netId,
        r.start,
      ),
      endNodeId:
        lastLeg?.to.kind === "endpoint"
          ? routeEndpointNodeId(
              contactEvidence.byEndpointKey,
              r.netId,
              routeEnd(r),
            )
          : `U:${r.id}`,
      points: geom?.centerline ?? [],
      segments: geom?.segments ?? [],
    };
  });
}

export interface SignalCrossingV2 {
  id: number;
  anchorX: number;
  anchorY: number;
  localPt: Point;
  nets: readonly [string, string];
}

/**
 * Crossing classifier built on maximal merged per-logical-net segments so
 * collinear vertex insertion or splitting routes across junctions cannot hide a
 * real crossing. Cross-coupled pair exemption covers only the two gate-drain
 * cross-feedback nets inside a tight bounding box with a max budget of 1 crossing.
 */
export function classifyCrossingsV2(
  document: SchematicDocument,
  resolver: SymbolResolver,
  roles: NetRoles,
  effectiveRails: ReadonlyMap<string, "supply" | "ground">,
  routePairs: readonly RouteGeometryPair[],
  project?: Pick<CircuitProject, "componentDefinitions">,
  crowded?: Set<number>,
  signals?: SignalCrossingV2[],
) {
  const proj = deriveElectricalTopologyProjection(document, resolver);
  const contactEvidence = plannedContacts(document, resolver);
  const logicalOf = (netId: string) =>
    proj.logicalNetByBaseNet.get(netId) ?? netId;

  const logicalRails = new Set<string>();
  for (const [base, role] of effectiveRails) {
    if (role === "supply" || role === "ground") {
      logicalRails.add(logicalOf(base));
    }
  }

  const grid = document.presentation.grid;
  const shiftGrid = Math.max(1, grid);
  const endpointLookup = createEndpointLookup(document);
  const instById = endpointLookup.instancesById;
  const pinPtByTerm = new Map<string, Point>();
  for (const inst of document.instances) {
    if (!inst.placement) continue;
    for (const p of devicePins(inst, resolver)) {
      const pt = resolveInstancePinPoint(
        document,
        resolver,
        inst,
        p.name,
        endpointLookup,
      );
      if (pt) pinPtByTerm.set(`${inst.id}:${p.name}`, pt);
    }
  }
  const baseNetByTerm = new Map<string, string>();
  for (const net of document.nets) {
    for (const t of net.terminals) {
      baseNetByTerm.set(`${t.instanceId}:${t.pinName}`, net.id);
    }
  }
  const proxy = toRecognizerProxyDoc(document, resolver, project);
  const { structures } = recognizeSubstructures(proxy.doc, roles);
  const crossExemptZones: {
    baseNetA: string;
    logicalNetA: string;
    netANodes: readonly [string, string];
    baseNetB: string;
    logicalNetB: string;
    netBNodes: readonly [string, string];
    rect: Rect;
    remaining: number;
  }[] = [];

  for (const s of structures) {
    if (s.kind !== "cross-coupled-pair") continue;
    const ids = s.members.flatMap((m) => m.instanceIds);
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const ia = instById.get(ids[i]!);
        const ib = instById.get(ids[j]!);
        const cha = ia && channelPinsV2(ia, resolver, project);
        const chb = ib && channelPinsV2(ib, resolver, project);
        if (!cha || !chb || !ia?.placement || !ib?.placement) continue;
        const ga = baseNetByTerm.get(`${ia.id}:${cha.gate}`);
        const da = baseNetByTerm.get(`${ia.id}:${cha.drain}`);
        const gb = baseNetByTerm.get(`${ib.id}:${chb.gate}`);
        const db = baseNetByTerm.get(`${ib.id}:${chb.drain}`);
        if (!ga || !da || !gb || !db) continue;
        const lGa = logicalOf(ga);
        const lGb = logicalOf(gb);
        const pGa = pinPtByTerm.get(`${ia.id}:${cha.gate}`);
        const pDb = pinPtByTerm.get(`${ib.id}:${chb.drain}`);
        const pGb = pinPtByTerm.get(`${ib.id}:${chb.gate}`);
        const pDa = pinPtByTerm.get(`${ia.id}:${cha.drain}`);
        if (
          pGa &&
          pDb &&
          pGb &&
          pDa &&
          ga === db &&
          gb === da &&
          ga !== gb &&
          lGa !== lGb &&
          !logicalRails.has(lGa) &&
          !logicalRails.has(lGb) &&
          Math.abs(pGa.x - pGb.x) <= 16 * grid &&
          Math.abs(pGa.y - pGb.y) <= 6 * grid
        ) {
          const xs = [pGa.x, pDb.x, pGb.x, pDa.x];
          const ys = [pGa.y, pDb.y, pGb.y, pDa.y];
          const tightRect: Rect = {
            x: Math.min(...xs) - 2 * grid,
            y: Math.min(...ys) - 2 * grid,
            width: Math.max(...xs) - Math.min(...xs) + 4 * grid,
            height: Math.max(...ys) - Math.min(...ys) + 4 * grid,
          };
          crossExemptZones.push({
            baseNetA: ga,
            logicalNetA: lGa,
            netANodes: [
              routeEndpointNodeId(contactEvidence.byEndpointKey, ga, {
                kind: "terminal",
                instanceId: ia.id,
                pinName: cha.gate,
              }),
              routeEndpointNodeId(contactEvidence.byEndpointKey, ga, {
                kind: "terminal",
                instanceId: ib.id,
                pinName: chb.drain,
              }),
            ],
            baseNetB: gb,
            logicalNetB: lGb,
            netBNodes: [
              routeEndpointNodeId(contactEvidence.byEndpointKey, gb, {
                kind: "terminal",
                instanceId: ib.id,
                pinName: chb.gate,
              }),
              routeEndpointNodeId(contactEvidence.byEndpointKey, gb, {
                kind: "terminal",
                instanceId: ia.id,
                pinName: cha.drain,
              }),
            ],
            rect: tightRect,
            remaining: 1,
          });
        }
      }
    }
  }

  const routesByBaseNet = new Map<string, RouteGeometryPair[]>();
  const pairsByNet = new Map<
    string,
    { pair: RouteGeometryPair; docRouteIdx: number }[]
  >();
  const bboxByNet = new Map<
    string,
    { minX: number; minY: number; maxX: number; maxY: number }
  >();
  routePairs.forEach((pair, idx) => {
    const baseList = routesByBaseNet.get(pair.netId) ?? [];
    baseList.push(pair);
    routesByBaseNet.set(pair.netId, baseList);

    const netList = pairsByNet.get(pair.logicalNet) ?? [];
    netList.push({ pair, docRouteIdx: idx });
    pairsByNet.set(pair.logicalNet, netList);

    let box = bboxByNet.get(pair.logicalNet);
    if (!box) {
      box = {
        minX: Infinity,
        minY: Infinity,
        maxX: -Infinity,
        maxY: -Infinity,
      };
      bboxByNet.set(pair.logicalNet, box);
    }
    const expandBox = (p: Point) => {
      if (p.x < box!.minX) box!.minX = p.x;
      if (p.y < box!.minY) box!.minY = p.y;
      if (p.x > box!.maxX) box!.maxX = p.x;
      if (p.y > box!.maxY) box!.maxY = p.y;
    };
    for (const pt of pair.points) expandBox(pt);
    for (const seg of pair.segments) {
      expandBox(seg.from);
      expandBox(seg.to);
    }
  });

  let matchesDocRoutes =
    document.routes.length > 0 && document.routes.length === routePairs.length;
  if (matchesDocRoutes) {
    for (let i = 0; i < document.routes.length; i++) {
      const g = plannedGeometry(
        document,
        resolver,
        document.routes[i]!,
        endpointLookup,
      );
      const rp = routePairs[i]!;
      const w0 = g?.centerline[0];
      const p0 = rp.points[0];
      if (
        Boolean(w0) !== Boolean(p0) ||
        (w0 && p0 && Math.hypot(w0.x - p0.x, w0.y - p0.y) > 1e-6)
      ) {
        matchesDocRoutes = false;
        break;
      }
    }
  }

  type MergedWiresType =
    ReturnType<typeof buildMergedNetWires> extends Map<string, infer W>
      ? W
      : never;
  const netGeomCache = new Map<
    string,
    {
      wire: MergedWiresType;
      nodes: ReturnType<typeof buildSubdividedWireGraph>;
      segs: [Point, Point][];
    }
  >();

  const getNetGeomAtAnchor = (
    net: string,
    anchorX: number,
    anchorY: number,
  ) => {
    const cacheKey = `${net}\u0000${anchorX}\u0000${anchorY}`;
    const cached = netGeomCache.get(cacheKey);
    if (cached) return cached;
    const entries = pairsByNet.get(net) ?? [];
    const shiftPt = (p: Point): Point => ({
      x: p.x - anchorX,
      y: p.y - anchorY,
    });
    let localPairs: RouteGeometryPair[];
    if (anchorX === 0 && anchorY === 0) {
      localPairs = entries.map((e) => e.pair);
    } else if (matchesDocRoutes) {
      const touchedInsts = new Map<string, Instance>();
      const touchedJuncs = new Map<
        string,
        SchematicDocument["junctions"][number]
      >();
      const addEndpoint = (ep: RouteEndpoint) => {
        if (ep.kind === "terminal") {
          const orig = endpointLookup.instancesById.get(ep.instanceId);
          if (orig && !touchedInsts.has(orig.id)) {
            touchedInsts.set(
              orig.id,
              orig.placement
                ? {
                    ...orig,
                    placement: {
                      ...orig.placement,
                      position: shiftPt(orig.placement.position),
                    },
                  }
                : orig,
            );
          }
        } else {
          const jOrig = endpointLookup.junctionsById.get(ep.junctionId);
          if (jOrig && !touchedJuncs.has(jOrig.id)) {
            touchedJuncs.set(jOrig.id, {
              ...jOrig,
              position: shiftPt(jOrig.position),
            });
            if (jOrig.contactAnchor) {
              addEndpoint({ kind: "terminal", ...jOrig.contactAnchor });
            }
          }
        }
      };
      const localDocRoutes = entries.map(({ docRouteIdx }) => {
        const origR = document.routes[docRouteIdx]!;
        addEndpoint(origR.start);
        addEndpoint(routeEnd(origR));
        return {
          ...origR,
          legs: origR.legs.map((leg) =>
            leg.to.kind === "bend"
              ? {
                  ...leg,
                  to: { ...leg.to, position: shiftPt(leg.to.position) },
                }
              : leg,
          ),
        };
      });
      const localMiniDoc: SchematicDocument = {
        ...document,
        instances: [...touchedInsts.values()],
        junctions: [...touchedJuncs.values()],
        routes: localDocRoutes,
      };
      const localLookup = {
        instancesById: touchedInsts,
        junctionsById: touchedJuncs,
      };
      localPairs = localDocRoutes.map((lr, k) => {
        const origPair = entries[k]!.pair;
        const g = resolveRouteGeometry(
          localMiniDoc,
          resolver,
          lr,
          undefined,
          localLookup,
        );
        return {
          ...origPair,
          points: g?.centerline ?? [],
          segments: g?.segments ?? [],
        };
      });
    } else {
      localPairs = entries.map(({ pair }) => ({
        ...pair,
        points: pair.points.map(shiftPt),
        segments: pair.segments.map((s) => ({
          from: shiftPt(s.from),
          to: shiftPt(s.to),
        })),
      }));
    }
    const wire: MergedWiresType = buildMergedNetWires(
      localPairs,
      "logical",
    ).get(net) ?? {
      logicalNet: net,
      horiz: [],
      vert: [],
      diag: [],
    };
    const built = {
      wire,
      nodes: buildSubdividedWireGraph(wire),
      segs: mergedNetSegments(wire),
    };
    netGeomCache.set(cacheKey, built);
    return built;
  };

  const nets = [...pairsByNet.keys()].sort(compareIds);
  const crossPts: {
    anchorX: number;
    anchorY: number;
    localPt: Point;
    exactKey: string | undefined;
  }[] = [];
  const seenSignal = new Set<number>();
  const seenRail = new Set<number>();
  const seenExempt = new Set<number>();
  const seenPairPts = new Set<string>();

  const crossPtId = (hit: {
    anchorX: number;
    anchorY: number;
    localPt: Point;
    exactKey: string | undefined;
  }): number => {
    const idx = crossPts.findIndex((q) => {
      if (hit.exactKey !== undefined && q.exactKey !== undefined) {
        return q.exactKey === hit.exactKey;
      }
      const dx = q.anchorX - hit.anchorX + (q.localPt.x - hit.localPt.x);
      const dy = q.anchorY - hit.anchorY + (q.localPt.y - hit.localPt.y);
      const tolX = Math.max(
        1e-11,
        32 *
          Number.EPSILON *
          Math.max(Math.abs(hit.localPt.x), Math.abs(q.localPt.x)),
      );
      const tolY = Math.max(
        1e-11,
        32 *
          Number.EPSILON *
          Math.max(Math.abs(hit.localPt.y), Math.abs(q.localPt.y)),
      );
      return Math.abs(dx) <= tolX && Math.abs(dy) <= tolY;
    });
    if (idx >= 0) return idx;
    crossPts.push(hit);
    return crossPts.length - 1;
  };

  // A nearby junction dot can make a crossing look like a connection.
  // Inspect only dots drawn on either participating signal. Splitting
  // a wire at a straight vertex must not change this count.
  let dots: Map<string, Point[]> | undefined;
  function closeToDot(k: number, p: Point, a: string, b: string) {
    if (!crowded || crowded.has(k)) return;
    if (!dots) {
      dots = new Map();
      for (const contact of contactEvidence.contacts) {
        if (!contactRequiresJunctionDot(contact)) continue;
        const net = logicalOf(contact.netId);
        const items = dots.get(net) ?? [];
        items.push(contact.point);
        dots.set(net, items);
      }
    }
    for (const id of [a, b]) {
      if (
        dots
          .get(id)
          ?.some((q) => (q.x - p.x) ** 2 + (q.y - p.y) ** 2 <= grid * grid)
      ) {
        crowded.add(k);
        return;
      }
    }
  }

  const recordCrossing = (
    netA: string,
    netB: string,
    anchorX: number,
    anchorY: number,
    hit: CrossingHit,
  ) => {
    const worldPt = { x: anchorX + hit.pt.x, y: anchorY + hit.pt.y };
    const ptId = crossPtId({
      anchorX,
      anchorY,
      localPt: hit.pt,
      exactKey: shiftExactPointKey(hit.exactKey, anchorX, anchorY),
    });
    const pairKey =
      netA < netB
        ? `${netA}\u0000${netB}@${ptId}`
        : `${netB}\u0000${netA}@${ptId}`;
    if (seenPairPts.has(pairKey)) return;
    seenPairPts.add(pairKey);
    if (logicalRails.has(netA) || logicalRails.has(netB)) {
      closeToDot(ptId, worldPt, netA, netB);
      seenRail.add(ptId);
      return;
    }
    const exemptZone = crossExemptZones.find((z) => {
      if (z.remaining <= 0 || !pointInRect(worldPt, z.rect)) return false;
      const forward = z.logicalNetA === netA && z.logicalNetB === netB;
      const reverse = z.logicalNetA === netB && z.logicalNetB === netA;
      if (!forward && !reverse) return false;
      const baseA = forward ? z.baseNetA : z.baseNetB;
      const nodesA = forward ? z.netANodes : z.netBNodes;
      const baseB = forward ? z.baseNetB : z.baseNetA;
      const nodesB = forward ? z.netBNodes : z.netANodes;
      return (
        existsSimplePathThrough(
          routesByBaseNet.get(baseA) ?? [],
          nodesA[0],
          worldPt,
          nodesA[1],
        ) &&
        existsSimplePathThrough(
          routesByBaseNet.get(baseB) ?? [],
          nodesB[0],
          worldPt,
          nodesB[1],
        )
      );
    });
    if (exemptZone) {
      exemptZone.remaining--;
      seenExempt.add(ptId);
      return;
    }
    closeToDot(ptId, worldPt, netA, netB);
    seenSignal.add(ptId);
    signals?.push({
      id: ptId,
      anchorX,
      anchorY,
      localPt: hit.pt,
      nets: [netA, netB],
    });
  };

  for (let i = 0; i < nets.length; i++) {
    const netA = nets[i]!;
    const ba = bboxByNet.get(netA)!;
    if (!Number.isFinite(ba.minX)) continue;
    for (let j = i + 1; j < nets.length; j++) {
      const netB = nets[j]!;
      const bb = bboxByNet.get(netB)!;
      if (!Number.isFinite(bb.minX)) continue;
      if (
        ba.maxX + 1 < bb.minX ||
        bb.maxX + 1 < ba.minX ||
        ba.maxY + 1 < bb.minY ||
        bb.maxY + 1 < ba.minY
      ) {
        continue;
      }
      const ovMinX = Math.max(ba.minX, bb.minX);
      const ovMinY = Math.max(ba.minY, bb.minY);
      const anchorX =
        Math.abs(ovMinX) > shiftGrid
          ? Math.floor(ovMinX / shiftGrid) * shiftGrid
          : 0;
      const anchorY =
        Math.abs(ovMinY) > shiftGrid
          ? Math.floor(ovMinY / shiftGrid) * shiftGrid
          : 0;

      const {
        wire: wa,
        nodes: nodesA,
        segs: segsA,
      } = getNetGeomAtAnchor(netA, anchorX, anchorY);
      const {
        wire: wb,
        nodes: nodesB,
        segs: segsB,
      } = getNetGeomAtAnchor(netB, anchorX, anchorY);
      const checkOrtho = (horiz: typeof wa.horiz, vert: typeof wa.vert) => {
        for (const h of horiz) {
          for (const v of vert) {
            if (
              v.line > h.lo &&
              v.line < h.hi &&
              h.line > v.lo &&
              h.line < v.hi
            ) {
              const pt = { x: v.line, y: h.line };
              recordCrossing(wa.logicalNet, wb.logicalNet, anchorX, anchorY, {
                pt,
                exactKey: exactPointKey(pt),
              });
            }
          }
        }
      };
      checkOrtho(wa.horiz, wb.vert);
      checkOrtho(wb.horiz, wa.vert);
      if (wa.diag.length > 0 || wb.diag.length > 0) {
        const toOrtho = (w: MergedWiresType): [Point, Point][] => [
          ...w.horiz.map((h): [Point, Point] => [
            { x: h.lo, y: h.line },
            { x: h.hi, y: h.line },
          ]),
          ...w.vert.map((v): [Point, Point] => [
            { x: v.line, y: v.lo },
            { x: v.line, y: v.hi },
          ]),
        ];
        const toDiag = (w: MergedWiresType): [Point, Point][] =>
          w.diag.map((d) => [d.from, d.to]);
        const diagA = toDiag(wa);
        const diagB = toDiag(wb);
        const checkSegLists = (
          aList: [Point, Point][],
          bList: [Point, Point][],
        ) => {
          for (const sa of aList) {
            for (const sb of bList) {
              const hit = properCrossingHit(sa[0], sa[1], sb[0], sb[1]);
              if (hit) {
                recordCrossing(
                  wa.logicalNet,
                  wb.logicalNet,
                  anchorX,
                  anchorY,
                  hit,
                );
              }
            }
          }
        };
        checkSegLists(diagA, [...toOrtho(wb), ...diagB]);
        checkSegLists(toOrtho(wa), diagB);
      }
      collectNetPairCrossings(nodesA, segsA, nodesB, segsB, (hit) =>
        recordCrossing(wa.logicalNet, wb.logicalNet, anchorX, anchorY, hit),
      );
    }
  }

  return {
    totalCrossings: seenSignal.size + seenRail.size + seenExempt.size,
    signalCrossings: seenSignal.size,
    railCrossings: seenRail.size,
    crossCoupledExemptCrossings: seenExempt.size,
  };
}

/**
 * Encoding-invariant bend counter built per logical net on split elementary
 * edges so breaking a single route corner across a degree-2 junction preserves
 * identical bend counts.
 */
export function countGeometricBendsV2(
  document: SchematicDocument,
  resolver: SymbolResolver,
  routePairs: readonly RouteGeometryPair[],
): number {
  const endpointLookup = createEndpointLookup(document);
  const terminalPts: Point[] = [];
  for (const inst of document.instances) {
    if (!inst.placement) continue;
    for (const p of devicePins(inst, resolver)) {
      const pt = resolveInstancePinPoint(
        document,
        resolver,
        inst,
        p.name,
        endpointLookup,
      );
      if (pt) terminalPts.push(pt);
    }
  }

  const mergedByNet = buildMergedNetWires(routePairs, "logical");
  let bends = 0;

  for (const wires of mergedByNet.values()) {
    const nodes = buildSubdividedWireGraph(wires);
    for (const node of nodes) {
      if (
        node.nbrs.length !== 2 ||
        terminalPts.some(
          (tp) => Math.hypot(tp.x - node.point.x, tp.y - node.point.y) <= 1e-9,
        )
      ) {
        continue;
      }
      const center = node.point;
      const u = node.nbrs[0]!;
      const v = node.nbrs[1]!;
      const lu = Math.hypot(u.x - center.x, u.y - center.y);
      const lv = Math.hypot(v.x - center.x, v.y - center.y);
      if (lu < 1e-9 || lv < 1e-9) continue;
      const ux = (u.x - center.x) / lu;
      const uy = (u.y - center.y) / lu;
      const vx = (v.x - center.x) / lv;
      const vy = (v.y - center.y) / lv;
      if (Math.abs(ux + vx) > 1e-3 || Math.abs(uy + vy) > 1e-3) {
        bends++;
      }
    }
  }
  return bends;
}

/**
 * Collinear abutments across distinct logical nets built on maximal merged
 * H/V segments, including unmarked degree-1 open wire ends and verifying that
 * protecting labels visually sit close to the attachment point.
 */
export function countCollinearAbutmentsV2(
  document: SchematicDocument,
  resolver: SymbolResolver,
  boxes: ReturnType<typeof visibleInstanceBounds>,
  routePairs: readonly RouteGeometryPair[],
  maxGap: number,
  project?: Pick<CircuitProject, "componentDefinitions">,
  precomputedContacts?: readonly {
    instanceId: string;
    pinName: string;
    point: Point;
  }[],
): number {
  const endpointLookup = createEndpointLookup(document);
  const byId = endpointLookup.instancesById;
  const grid = document.presentation.grid;
  const proj = deriveElectricalTopologyProjection(document, resolver);
  const logicalOf = (netId: string) =>
    proj.logicalNetByBaseNet.get(netId) ?? netId;

  const markedByNet = new Map<string, Point[]>();
  const addMarked = (net: string, pt: Point) => {
    const list = markedByNet.get(net) ?? [];
    list.push(pt);
    markedByNet.set(net, list);
  };
  const isMarkedPt = (net: string, pt: Point) =>
    (markedByNet.get(net) ?? []).some(
      (m) => Math.hypot(m.x - pt.x, m.y - pt.y) <= 1e-6,
    );

  for (let i = 0; i < document.routes.length; i++) {
    const route = document.routes[i]!;
    const pts = routePairs[i]?.points ?? [];
    if (!pts.length) continue;
    const lNet = logicalOf(route.netId);
    for (const [ep, pt] of [
      [route.start, pts[0]!],
      [routeEnd(route), pts.at(-1)!],
    ] as const) {
      if (ep.kind !== "terminal") continue;
      const inst = byId.get(ep.instanceId);
      if (inst && isMarkerV2(inst, resolver, project)) addMarked(lNet, pt);
    }
  }

  for (const annotation of document.annotations) {
    if (
      annotation.kind !== "net-label" &&
      annotation.kind !== "power-label" &&
      annotation.kind !== "route-marker"
    ) {
      continue;
    }
    if (
      !isSchematicAnnotationVisible(
        document,
        annotation,
        undefined,
        undefined,
        resolver,
      )
    ) {
      continue;
    }
    const anchor = annotation.anchor;
    const net =
      annotation.binding?.kind === "net-name"
        ? annotation.binding.netId
        : (annotation.netId ??
          (anchor.kind === "route"
            ? document.routes.find((r) => r.id === anchor.routeId)?.netId
            : undefined));
    if (!net) continue;
    const renderedPos = resolveVisualAnchor(
      document,
      resolver,
      anchor,
    ).position;
    const attachment =
      anchor.kind === "object"
        ? { ...anchor, localOffset: { x: 0, y: 0 } }
        : anchor.kind === "route"
          ? { ...anchor, normalOffset: 0 }
          : anchor;
    const attachPos = resolveVisualAnchor(
      document,
      resolver,
      attachment,
    ).position;
    if (
      Math.hypot(renderedPos.x - attachPos.x, renderedPos.y - attachPos.y) <=
      3 * grid
    ) {
      addMarked(logicalOf(net), attachPos);
    }
  }

  let terminalPtsByOwner: Map<string, Point[]> | undefined;
  const getTerminalPtsByOwner = (): Map<string, Point[]> => {
    if (terminalPtsByOwner) return terminalPtsByOwner;
    terminalPtsByOwner = new Map<string, Point[]>();
    if (precomputedContacts) {
      for (const c of precomputedContacts) {
        const inst = byId.get(c.instanceId);
        if (!inst?.placement || isMarkerV2(inst, resolver, project)) continue;
        const list = terminalPtsByOwner.get(c.instanceId);
        if (list) list.push(c.point);
        else terminalPtsByOwner.set(c.instanceId, [c.point]);
      }
      return terminalPtsByOwner;
    }
    for (const inst of document.instances) {
      if (isMarkerV2(inst, resolver, project) || !inst.placement) continue;
      const pts: Point[] = [];
      for (const p of devicePins(inst, resolver)) {
        const pt = resolveInstancePinPoint(
          document,
          resolver,
          inst,
          p.name,
          endpointLookup,
        );
        if (pt) pts.push(pt);
      }
      if (pts.length > 0) terminalPtsByOwner.set(inst.id, pts);
    }
    return terminalPtsByOwner;
  };

  const mergedByNet = buildMergedNetWires(routePairs, "logical");
  const allByAxis = {
    x: [] as MergedOrthoSeg[],
    y: [] as MergedOrthoSeg[],
  };
  const segsByNet = new Map<string, MergedOrthoSeg[]>();
  for (const w of mergedByNet.values()) {
    const all = [...w.horiz, ...w.vert];
    segsByNet.set(w.logicalNet, all);
    allByAxis.x.push(...w.horiz);
    allByAxis.y.push(...w.vert);
  }
  const lineGroups: MergedOrthoSeg[][] = [];
  for (const axisList of [allByAxis.x, allByAxis.y]) {
    axisList.sort((a, b) => a.line - b.line || a.lo - b.lo);
    let cur: MergedOrthoSeg[] = [];
    for (const seg of axisList) {
      if (cur.length > 0 && Math.abs(seg.line - cur[0]!.line) <= 1e-9) {
        cur.push(seg);
      } else {
        if (cur.length > 0) lineGroups.push(cur);
        cur = [seg];
      }
    }
    if (cur.length > 0) lineGroups.push(cur);
  }

  const facing = (s: MergedOrthoSeg, along: number) => {
    const pt =
      s.axis === "x" ? { x: along, y: s.line } : { x: s.line, y: along };
    if (isMarkedPt(s.logicalNet, pt)) return false;
    const dirs = new Set<string>();
    for (const o of segsByNet.get(s.logicalNet) ?? []) {
      if (Math.abs(pt[o.axis === "x" ? "y" : "x"] - o.line) > 1e-9) continue;
      const at = pt[o.axis];
      if (at < o.lo - 1e-9 || at > o.hi + 1e-9) continue;
      if (at > o.lo + 1e-9) dirs.add(`${o.axis}-`);
      if (at < o.hi - 1e-9) dirs.add(`${o.axis}+`);
    }
    if (dirs.has(`${s.axis}${along === s.hi ? "+" : "-"}`)) return false;
    // Degree-1 endpoints (whether at device pins or unmarked wire stubs) and 90-degree corners face into gaps
    return dirs.size === 1 || dirs.size === 2;
  };

  const boxById = new Map(boxes.map((b) => [b.id, b.bounds]));
  let violations = 0;
  for (const group of lineGroups) {
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        const a = group[i]!;
        const b = group[j]!;
        if (a.logicalNet === b.logicalNet) continue;
        const [left, right] = a.lo < b.lo ? [a, b] : [b, a];
        const lo = left.hi;
        const hi = right.lo;
        if (
          hi < lo - 1e-9 ||
          hi - lo > maxGap ||
          !facing(left, lo) ||
          !facing(right, hi)
        ) {
          continue;
        }
        const horiz = a.axis === "x";
        const loPt = horiz ? { x: lo, y: left.line } : { x: left.line, y: lo };
        const hiPt = horiz
          ? { x: hi, y: right.line }
          : { x: right.line, y: hi };
        const reachesPinPerp = (
          net: string,
          elbow: Point,
          pinPt: Point,
        ): boolean => {
          if (Math.hypot(pinPt.x - elbow.x, pinPt.y - elbow.y) <= 1e-6) {
            return true;
          }
          if (horiz) {
            if (
              Math.abs(pinPt.x - elbow.x) > 1e-6 ||
              Math.abs(pinPt.y - elbow.y) > 4 * grid + 1e-6
            ) {
              return false;
            }
            const segLo = Math.min(pinPt.y, elbow.y);
            const segHi = Math.max(pinPt.y, elbow.y);
            return (segsByNet.get(net) ?? []).some(
              (s) =>
                s.axis === "y" &&
                Math.abs(s.line - elbow.x) <= 1e-6 &&
                s.lo <= segLo + 1e-6 &&
                s.hi >= segHi - 1e-6,
            );
          }
          if (
            Math.abs(pinPt.y - elbow.y) > 1e-6 ||
            Math.abs(pinPt.x - elbow.x) > 4 * grid + 1e-6
          ) {
            return false;
          }
          const segLo = Math.min(pinPt.x, elbow.x);
          const segHi = Math.max(pinPt.x, elbow.x);
          return (segsByNet.get(net) ?? []).some(
            (s) =>
              s.axis === "x" &&
              Math.abs(s.line - elbow.y) <= 1e-6 &&
              s.lo <= segLo + 1e-6 &&
              s.hi >= segHi - 1e-6,
          );
        };
        let sameBodyBridge = false;
        for (const [owner, pts] of getTerminalPtsByOwner()) {
          const hitsLo = pts.some((tp) =>
            reachesPinPerp(left.logicalNet, loPt, tp),
          );
          if (!hitsLo) continue;
          const hitsHi = pts.some((tp) =>
            reachesPinPerp(right.logicalNet, hiPt, tp),
          );
          if (!hitsHi) continue;
          const box = boxById.get(owner);
          if (!box) continue;
          const start = horiz ? box.x : box.y;
          const length = horiz ? box.width : box.height;
          if (start < hi && start + length > lo) {
            sameBodyBridge = true;
            break;
          }
        }
        if (sameBodyBridge) continue;

        const interrupted = boxes.some(({ bounds: box }) => {
          const across = (horiz ? box.y : box.x) + 1.5;
          const depth = Math.max(0, (horiz ? box.height : box.width) - 3);
          const start = (horiz ? box.x : box.y) + 1.5;
          const length = Math.max(0, (horiz ? box.width : box.height) - 3);
          return (
            a.line > across &&
            a.line < across + depth &&
            start < hi &&
            start + length > lo
          );
        });
        if (!interrupted) violations++;
      }
    }
  }
  return violations;
}

/**
 * Spatial bounding box combining instances/annotations and all resolved route geometry
 * so long dangling rail excursions are reflected in both aspectRatio and voidRatio.
 */
export function enclosingBoxWithRoutes(
  document: SchematicDocument,
  resolver: SymbolResolver,
  routePairs: readonly RouteGeometryPair[],
): DerivedRect {
  const base = enclosingBox(document, resolver);
  let minX = base.width > 0 || base.height > 0 ? base.x : Infinity;
  let minY = base.width > 0 || base.height > 0 ? base.y : Infinity;
  let maxX =
    base.width > 0 || base.height > 0 ? base.x + base.width : -Infinity;
  let maxY =
    base.width > 0 || base.height > 0 ? base.y + base.height : -Infinity;

  for (const r of routePairs) {
    for (const pt of r.points) {
      if (pt.x < minX) minX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y > maxY) maxY = pt.y;
    }
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) {
    return { x: 0, y: 0, width: 0, height: 0 };
  }
  return {
    x: minX,
    y: minY,
    width: Math.max(0, maxX - minX),
    height: Math.max(0, maxY - minY),
  };
}
