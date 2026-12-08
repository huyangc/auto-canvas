import { outerCorridorV2, type OuterCorridorV2 } from "./router-corridors.js";
import {
  hasRoutingSearchTimeV2,
  routeVisualCostV2,
} from "./router-pass-selection.js";
import {
  crossCoupledVertexV2,
  crossCoupledZonesV2,
  crossingNetIdsV2,
  computeSymmetricCrossingCost,
  type CrossingExemptionV2,
} from "./router-crossings.js";
import {
  hasRouteConflictV2,
  polishSettledRoutesV2,
  reduceCrossingsV2,
} from "./router-local-polish.js";
import {
  countHorizontalBreachesV2,
  includeRailY,
  signalLimitsV2,
  type SignalEnvelopeV2,
} from "./energy-envelope.js";
import { crossHalfBridgeNetsV2 } from "./placer-stages.js";
import type { Point } from "@icm/model";
import type { AutoLayoutOptions } from "../types.js";
import {
  addNetToCongestion,
  checkStaticEdgeClear,
  countRoutingMetrics,
  edgesToPolylines,
  removeNetFromCongestion,
  routingEnvelopeV2,
  unitEdgeId,
  type CongestionMap,
  type ObstacleModel,
  type RoutingGrid,
  type StaticEdgeTable,
} from "./router-grid.js";
import type {
  CompiledCircuitIR,
  CompiledNetV2,
  PlacementCandidateV2,
  RoutedLayoutV2,
  RoutedNetResultV2,
} from "./types.js";

export type TerminalSpecV2 = { contact: Point; landing: Point; outward: Point };

export type RoutingNetV2 = CompiledNetV2 & { baseNetId?: string };
export type RoutingPassV2 = "graph" | "outer-trunk" | "rail-first";

type RouteNetFn = (
  netId: string,
  isRail: boolean,
  terminals: TerminalSpecV2[],
  gridGraph: RoutingGrid,
  edgeTable: StaticEdgeTable,
  obstacles: ObstacleModel,
  congestion: CongestionMap,
  gridSize: number,
  presentFactor: number,
  strictLegal: boolean,
  maxExpansionsOverride?: number,
  limits?: SignalEnvelopeV2,
  baseNetId?: string,
  polish?: boolean,
  exempt?: CrossingExemptionV2,
  canContinue?: () => boolean,
  corridor?: OuterCorridorV2,
) => { polylines: Point[][]; failed: boolean };

type StraightenNetFn = (
  netId: string,
  terminals: TerminalSpecV2[],
  polylines: Point[][],
  gridGraph: RoutingGrid,
  edgeTable: StaticEdgeTable,
  obstacles: ObstacleModel,
  congestion: CongestionMap,
) => Point[][];

type UnitEdge = { horiz: boolean; lineIdx: number; stepIdx: number };
type RouteKey = [visualCost: number, crossings: number, wireLength: number];

function cloneRoutesMap(
  src: ReadonlyMap<string, Point[][]>,
): Map<string, Point[][]> {
  const out = new Map<string, Point[][]>();
  for (const [k, polys] of src) {
    out.set(
      k,
      polys.map((pl) => pl.map((pt) => ({ x: pt.x, y: pt.y }))),
    );
  }
  return out;
}

function buildRoutesFromMap(
  netList: readonly RoutingNetV2[],
  netRoutes: ReadonlyMap<string, Point[][]>,
  termsOf: (net: RoutingNetV2) => TerminalSpecV2[],
): RoutedNetResultV2[] {
  const routes: RoutedNetResultV2[] = [];
  for (const net of netList) {
    const polys = netRoutes.get(net.netId) ?? [];
    if (!polys.length) continue;
    const deg = new Map<string, { pt: Point; count: number }>();
    const termKeys = new Set(
      termsOf(net).map((t) => `${t.landing.x},${t.landing.y}`),
    );
    for (const poly of polys) {
      for (const pt of [poly[0]!, poly.at(-1)!]) {
        const k = `${pt.x},${pt.y}`;
        const cur = deg.get(k) ?? { pt, count: 0 };
        cur.count++;
        deg.set(k, cur);
      }
    }
    const junctions = [...deg.entries()]
      .filter(([k, v]) => v.count >= 2 && !termKeys.has(k))
      .map(([, v]) => v.pt);
    routes.push({
      netId: net.baseNetId ?? net.netId,
      ...(net.baseNetId ? { terminals: net.terminals } : {}),
      polylines: polys,
      junctions,
      octilinear: [],
    });
  }
  return routes;
}

function isBetterKey(a: RouteKey, b: RouteKey): boolean {
  for (let i = 0; i < a.length; i++) {
    if (a[i]! !== b[i]!) return a[i]! < b[i]!;
  }
  return false;
}

/**
 * Build an outer-envelope horizontal supply/ground trunk with negotiable vertical/L
 * drops for each terminal, preserving existing rail markers without synthesizing new ones.
 */
function routeOuterRailTrunk(
  ir: CompiledCircuitIR,
  net: CompiledNetV2,
  terminals: TerminalSpecV2[],
  gridGraph: RoutingGrid,
  edgeTable: StaticEdgeTable,
  obstacles: ObstacleModel,
  congestion: CongestionMap,
  gridSize: number,
  presentFactor: number,
  strictLegal: boolean,
): Point[][] | null {
  const railRole =
    ir.effectiveRails.get(net.netId) ?? ir.roles.byNet.get(net.netId);
  if (railRole !== "supply" && railRole !== "ground") return null;

  const { xs, ys, xIdx, yIdx } = gridGraph;
  const W = xs.length;
  const H = ys.length;
  if (W < 2 || H < 2) return null;
  const vKey = (ix: number, iy: number) => iy * W + ix;
  const ownPinPts = terminals.flatMap((t) => [t.contact, t.landing]);
  const ownLandingMap = new Map<number, Point[]>();
  const termNodes: { ix: number; iy: number; outward: Point }[] = [];
  const termVerts = new Set<number>();
  for (const t of terminals) {
    const ix = xIdx.get(t.landing.x);
    const iy = yIdx.get(t.landing.y);
    if (ix === undefined || iy === undefined) continue;
    const vk = vKey(ix, iy);
    const list = ownLandingMap.get(vk) ?? [];
    list.push(t.outward);
    ownLandingMap.set(vk, list);
    if (!termVerts.has(vk)) {
      termVerts.add(vk);
      termNodes.push({ ix, iy, outward: t.outward });
    }
  }
  if (termNodes.length < 2) return null;

  let minBodyY = Infinity;
  let maxBodyY = -Infinity;
  for (const b of obstacles.bodies) {
    minBodyY = Math.min(minBodyY, b.hit.y);
    maxBodyY = Math.max(maxBodyY, b.hit.y + b.hit.height);
  }
  if (!Number.isFinite(minBodyY)) return null;

  const verticalPinRows = new Set(
    termNodes.filter((t) => t.outward.y !== 0).map((t) => t.iy),
  );
  const ysWithScore = ys
    .map((y, iy) => ({ y, iy }))
    .filter(({ y }) =>
      railRole === "supply"
        ? y <= minBodyY + gridSize
        : y >= maxBodyY - gridSize,
    )
    .sort((a, b) => {
      const clearA = obstacles.labelBoxes.some(
        (lb) => a.y >= lb.y && a.y <= lb.y + lb.height,
      )
        ? 1
        : 0;
      const clearB = obstacles.labelBoxes.some(
        (lb) => b.y >= lb.y && b.y <= lb.y + lb.height,
      )
        ? 1
        : 0;
      if (clearA !== clearB) return clearA - clearB;
      return (
        Number(verticalPinRows.has(a.iy)) - Number(verticalPinRows.has(b.iy)) ||
        (railRole === "supply" ? b.y - a.y : a.y - b.y)
      );
    })
    .slice(0, 5);

  const unitEval = (
    horiz: boolean,
    lineIdx: number,
    stepIdx: number,
    isStartNode: boolean,
    isEndNode: boolean,
  ): { ok: boolean; cost: number; cross: number } => {
    const eId = unitEdgeId(horiz, lineIdx, stepIdx, W, H);
    const p0 = horiz
      ? { x: xs[stepIdx]!, y: ys[lineIdx]! }
      : { x: xs[lineIdx]!, y: ys[stepIdx]! };
    const p1 = horiz
      ? { x: xs[stepIdx + 1]!, y: ys[lineIdx]! }
      : { x: xs[lineIdx]!, y: ys[stepIdx + 1]! };
    const vkA = horiz ? vKey(stepIdx, lineIdx) : vKey(lineIdx, stepIdx);
    const vkB = horiz ? vKey(stepIdx + 1, lineIdx) : vKey(lineIdx, stepIdx + 1);
    const outA = ownLandingMap.get(vkA);
    const outB = ownLandingMap.get(vkB);
    const dx = p1.x - p0.x;
    const dy = p1.y - p0.y;
    const isEsc =
      Boolean(
        outA?.some((o) => Math.sign(dx) === o.x && Math.sign(dy) === o.y),
      ) ||
      Boolean(
        outB?.some((o) => Math.sign(-dx) === o.x && Math.sign(-dy) === o.y),
      );
    if (
      !checkStaticEdgeClear(
        edgeTable,
        obstacles,
        net.netId,
        eId,
        p0,
        p1,
        ownPinPts,
        isEsc,
      )
    ) {
      return { ok: false, cost: Infinity, cross: 0 };
    }
    const owners = congestion.edges[eId];
    const fEdges = owners ? owners.size - (owners.has(net.netId) ? 1 : 0) : 0;
    if (strictLegal && fEdges > 0) {
      return { ok: false, cost: Infinity, cross: 0 };
    }

    const checkNode = (vk: number, checkPass: boolean) => {
      const nt = congestion.nodeTouch.get(vk);
      if (nt && nt.size > (nt.has(net.netId) ? 1 : 0)) return true;
      if (!checkPass) return false;
      const same = horiz
        ? congestion.horizPass.get(vk)
        : congestion.vertPass.get(vk);
      return Boolean(same && same.size > (same.has(net.netId) ? 1 : 0));
    };
    if (
      strictLegal &&
      ((!isStartNode && !termVerts.has(vkA) && checkNode(vkA, true)) ||
        (!isEndNode && !termVerts.has(vkB) && checkNode(vkB, true)))
    ) {
      return { ok: false, cost: Infinity, cross: 0 };
    }

    let cross = 0;
    let crossCost = 0;
    if (!isEndNode) {
      const cSet = horiz
        ? congestion.vertPass.get(vkB)
        : congestion.horizPass.get(vkB);
      if (cSet) {
        for (const o of cSet) if (o !== net.netId) cross++;
        crossCost = computeSymmetricCrossingCost(
          net.netId,
          true,
          vkB,
          cSet,
          congestion,
          gridSize,
          presentFactor,
          false,
          undefined,
          1.4,
        );
      }
    }
    const len = Math.abs(dx) + Math.abs(dy);
    const soft = isEsc ? 0 : edgeTable.softPenalty[eId]!;
    const depPen =
      (isStartNode && outA?.length && !isEsc ? 24 * gridSize : 0) +
      (isEndNode && outB?.length && !isEsc ? 24 * gridSize : 0);
    return {
      ok: true,
      cost: len + soft + depPen + crossCost + fEdges * 200 * gridSize,
      cross,
    };
  };

  let bestResult: {
    polylines: Point[][];
    score: [number, number, number];
  } | null = null;

  for (const { iy: iyTrunk } of ysWithScore) {
    const dropIxs: number[] = [];
    const allEdges: UnitEdge[] = [];
    let totalCross = 0;
    let totalCost = 0;
    let validTrunk = true;

    for (const t of termNodes) {
      if (t.iy === iyTrunk) {
        dropIxs.push(t.ix);
        continue;
      }
      const dirY = iyTrunk > t.iy ? 1 : -1;
      const offsets = [0, 1, -1, 2, -2, 3, -3, 4, -4].sort((a, b) => {
        const alignA =
          t.outward.x !== 0 && Math.sign(a) === t.outward.x ? 0 : 1;
        const alignB =
          t.outward.x !== 0 && Math.sign(b) === t.outward.x ? 0 : 1;
        return alignA - alignB || Math.abs(a) - Math.abs(b);
      });
      let bestDrop: {
        dropIx: number;
        edges: UnitEdge[];
        cost: number;
        cross: number;
      } | null = null;

      for (const dCol of offsets) {
        const dropIx = t.ix + dCol;
        if (dropIx < 0 || dropIx >= W) continue;
        if (dCol !== 0 && Math.abs(xs[dropIx]! - xs[t.ix]!) > 6 * gridSize) {
          continue;
        }
        const edges: UnitEdge[] = [];
        let ok = true;
        let cSum = 0;
        let xSum = 0;
        if (dCol !== 0) {
          const dirX = dCol > 0 ? 1 : -1;
          for (let ix = t.ix; ix !== dropIx; ix += dirX) {
            const stepIx = dirX > 0 ? ix : ix - 1;
            const r = unitEval(true, t.iy, stepIx, ix === t.ix, false);
            if (!r.ok) {
              ok = false;
              break;
            }
            cSum += r.cost;
            xSum += r.cross;
            edges.push({ horiz: true, lineIdx: t.iy, stepIdx: stepIx });
          }
          cSum += 6 * gridSize;
        }
        if (!ok) continue;
        for (let iy = t.iy; iy !== iyTrunk; iy += dirY) {
          const stepIy = dirY > 0 ? iy : iy - 1;
          const r = unitEval(
            false,
            dropIx,
            stepIy,
            dCol === 0 && iy === t.iy,
            iy + dirY === iyTrunk,
          );
          if (!r.ok) {
            ok = false;
            break;
          }
          cSum += r.cost;
          xSum += r.cross;
          edges.push({ horiz: false, lineIdx: dropIx, stepIdx: stepIy });
        }
        if (!ok) continue;
        if (
          !bestDrop ||
          xSum < bestDrop.cross ||
          (xSum === bestDrop.cross && cSum < bestDrop.cost)
        ) {
          bestDrop = { dropIx, edges, cost: cSum, cross: xSum };
          if (xSum === 0 && dCol === 0) break;
        }
      }
      if (!bestDrop) {
        validTrunk = false;
        break;
      }
      dropIxs.push(bestDrop.dropIx);
      allEdges.push(...bestDrop.edges);
      totalCross += bestDrop.cross;
      totalCost += bestDrop.cost;
    }
    if (!validTrunk || !dropIxs.length) continue;

    const minIx = Math.min(...dropIxs);
    const maxIx = Math.max(...dropIxs);
    for (const t of termNodes) {
      if (t.iy === iyTrunk && t.outward.y !== 0) {
        totalCost +=
          24 * gridSize * (Number(t.ix > minIx) + Number(t.ix < maxIx));
      }
    }
    for (let ix = minIx; ix < maxIx; ix++) {
      const r = unitEval(true, iyTrunk, ix, ix === minIx, ix + 1 === maxIx);
      if (!r.ok) {
        validTrunk = false;
        break;
      }
      totalCross += r.cross;
      totalCost += r.cost;
      allEdges.push({ horiz: true, lineIdx: iyTrunk, stepIdx: ix });
    }
    if (!validTrunk) continue;

    const dedup = new Map<number, UnitEdge>();
    for (const e of allEdges) {
      dedup.set(unitEdgeId(e.horiz, e.lineIdx, e.stepIdx, W, H), e);
    }
    const polys = edgesToPolylines([...dedup.values()], termVerts, gridGraph);
    if (!polys.length) continue;
    const bends = polys.reduce((s, p) => s + Math.max(0, p.length - 2), 0);
    const sc: [number, number, number] = [totalCross, bends, totalCost];
    if (
      !bestResult ||
      sc[0] < bestResult.score[0] ||
      (sc[0] === bestResult.score[0] &&
        (sc[1] < bestResult.score[1] ||
          (sc[1] === bestResult.score[1] && sc[2] < bestResult.score[2])))
    ) {
      bestResult = { polylines: polys, score: sc };
    }
  }

  return bestResult?.polylines ?? null;
}

/** Run one negotiated PathFinder routing pass with symmetric crossing history & snapshot rollback. */
export function runNegotiatedRoutingPass(
  ir: CompiledCircuitIR,
  candidate: PlacementCandidateV2,
  obstacles: ObstacleModel,
  gridGraph: RoutingGrid,
  edgeTable: StaticEdgeTable,
  baseNets: readonly RoutingNetV2[],
  termsOf: (net: RoutingNetV2) => TerminalSpecV2[],
  options: AutoLayoutOptions,
  mode: RoutingPassV2,
  routeNetFn: RouteNetFn,
  straightenFn: StraightenNetFn,
  reverseSignals = false,
  crossingLast?: ReadonlySet<string>,
) {
  const grid = ir.grid;
  const bridges = new Set(
    ir.stages.flatMap((stage) => crossHalfBridgeNetsV2(ir, stage)),
  );
  const dense = ir.instances.size > 20;
  const signals = baseNets.filter((n) => !n.isRail);
  // Give long signal trunks first choice of the remaining tracks in the
  // rail-first pass. The ordinary pass seeds the shorter local trees first.
  let signalIndex = signals.length;
  const netList = reverseSignals
    ? baseNets.map((net) => (net.isRail ? net : signals[--signalIndex]!))
    : mode !== "graph"
      ? [
          ...baseNets.filter((n) => n.isRail),
          ...(dense && !bridges.size ? signals.reverse() : signals),
        ]
      : crossingLast
        ? [...baseNets].sort(
            (a, b) =>
              Number(crossingLast.has(a.netId)) -
              Number(crossingLast.has(b.netId)),
          )
        : [...baseNets];
  const optionalOrder = reverseSignals || crossingLast !== undefined;
  const railNets = new Set(netList.filter((n) => n.isRail).map((n) => n.netId));

  const congestion: CongestionMap = {
    edges: new Array(edgeTable.totalEdges),
    history: new Float64Array(edgeTable.totalEdges).fill(1),
    horizPass: new Map(),
    vertPass: new Map(),
    nodeTouch: new Map(),
    footprints: new Map(),
    railNets,
    localRailBases: new Map(
      netList.flatMap((net) =>
        net.baseNetId ? [[net.netId, net.baseNetId]] : [],
      ),
    ),
    railCrossingCost: mode === "rail-first" ? 140 : 96,
    crossHistory: new Map(),
  };

  const zones = crossCoupledZonesV2(ir, obstacles);
  const envelope = routingEnvelopeV2(ir, obstacles);
  const terminalMap = new Map(netList.map((net) => [net.netId, termsOf(net)]));
  termsOf = (net) => terminalMap.get(net.netId)!;
  const netRoutes = new Map<string, Point[][]>();
  const limitsFor = (net: RoutingNetV2): SignalEnvelopeV2 | undefined => {
    if (net.isRail) return undefined;
    const rails = { ...envelope };
    if (
      (mode !== "graph" && (dense || bridges.size > 0)) ||
      (ir.instances.size <= 35 &&
        Number.isFinite(envelope.ceiling) !== Number.isFinite(envelope.floor))
    ) {
      for (const rail of netList) {
        if (!rail.isRail) continue;
        const role = ir.effectiveRails.get(rail.baseNetId ?? rail.netId);
        for (const path of netRoutes.get(rail.netId) ?? []) {
          for (const point of path) includeRailY(rails, role, point.y);
        }
      }
    }
    const ys = termsOf(net).map((t) => t.landing.y);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const bound = signalLimitsV2(rails, { minY, maxY });
    // A bridge between opposite rows has an interior corridor. Budget one
    // track beyond either landing for pin escape.
    if (bridges.has(net.netId)) {
      bound.ceiling = Math.max(bound.ceiling, minY - grid);
      bound.floor = Math.min(bound.floor, maxY + grid);
    }
    return bound;
  };
  const unroutedNets = new Set(netList.map(({ netId }) => netId));
  const canContinue = () => hasRoutingSearchTimeV2(options);
  const optionalBudget =
    optionalOrder && options.search?.deadline !== undefined
      ? canContinue
      : undefined;
  const maxRounds = optionalOrder
    ? 3
    : (options.search?.evaluations ?? 24) === 0
      ? 3
      : ir.instances.size > 35
        ? 4
        : 8;
  let bestSnapshot: { routes: Map<string, Point[][]>; key: RouteKey } | null =
    null;
  // A snapshot is eligible only once every net is routed legally.
  const routeKey = (st: ReturnType<typeof countRoutingMetrics>): RouteKey => [
    routeVisualCostV2(st, grid),
    st.crossings,
    st.wireLength,
  ];

  const routeSingle = (
    net: RoutingNetV2,
    presentFactor: number,
    strictLegal: boolean,
    maxExpOverride?: number,
    polish = false,
    canContinue?: () => boolean,
    corridor?: OuterCorridorV2,
  ) => {
    const terms = termsOf(net);
    if (!polish && mode === "outer-trunk" && net.isRail && !net.baseNetId) {
      const trunk = routeOuterRailTrunk(
        ir,
        net,
        terms,
        gridGraph,
        edgeTable,
        obstacles,
        congestion,
        grid,
        presentFactor,
        strictLegal,
      );
      if (trunk?.length) return { polylines: trunk, failed: false };
    }
    return routeNetFn(
      net.netId,
      net.isRail,
      terms,
      gridGraph,
      edgeTable,
      obstacles,
      congestion,
      grid,
      presentFactor,
      strictLegal || net.baseNetId !== undefined,
      maxExpOverride,
      limitsFor(net),
      net.baseNetId,
      polish,
      crossCoupledVertexV2(zones.get(net.netId), gridGraph, congestion),
      canContinue,
      corridor,
    );
  };

  const hasIllegalTouchAt = (vk: number, netId: string): boolean => {
    const nt = congestion.nodeTouch.get(vk);
    if (nt && nt.size > (nt.has(netId) ? 1 : 0)) return true;
    const hp = congestion.horizPass.get(vk);
    if (hp && hp.size > (hp.has(netId) ? 1 : 0)) return true;
    const vp = congestion.vertPass.get(vk);
    if (vp && vp.size > (vp.has(netId) ? 1 : 0)) return true;
    return false;
  };

  for (let round = 0; round < maxRounds; round++) {
    if ((optionalOrder || round > 0) && !hasRoutingSearchTimeV2(options)) break;
    const strictLegal = round === maxRounds - 1;
    const presentFactor = round === 0 ? 0.5 : Math.min(12, Math.pow(2, round));

    const toRoute =
      round === 0
        ? netList
        : netList.filter((n) => {
            if (unroutedNets.has(n.netId)) return true;
            const fp = congestion.footprints.get(n.netId);
            if (!fp) return true;
            for (const eId of fp.edges) {
              if ((congestion.edges[eId]?.size ?? 0) > 1) return true;
            }
            for (const vk of fp.horiz) {
              if ((congestion.vertPass.get(vk)?.size ?? 0) > 0) return true;
              const nt = congestion.nodeTouch.get(vk);
              if (nt && nt.size > (nt.has(n.netId) ? 1 : 0)) return true;
            }
            for (const vk of fp.vert) {
              if ((congestion.horizPass.get(vk)?.size ?? 0) > 0) return true;
              const nt = congestion.nodeTouch.get(vk);
              if (nt && nt.size > (nt.has(n.netId) ? 1 : 0)) return true;
            }
            for (const vk of fp.touch) {
              if (hasIllegalTouchAt(vk, n.netId)) return true;
            }
            return false;
          });

    if (round > 0 && toRoute.length === 0) break;

    for (const net of toRoute) {
      if (
        options.search?.signal?.aborted ||
        ((optionalOrder || round > 0) && !hasRoutingSearchTimeV2(options))
      )
        break;
      const prevPolys = netRoutes.get(net.netId);
      removeNetFromCongestion(net.netId, congestion);
      const res = routeSingle(
        net,
        presentFactor,
        strictLegal,
        undefined,
        false,
        optionalBudget,
      );
      if (res.failed || !res.polylines.length) {
        if (prevPolys?.length && !strictLegal) {
          netRoutes.set(net.netId, prevPolys);
          addNetToCongestion(net.netId, prevPolys, gridGraph, congestion);
          unroutedNets.delete(net.netId);
        } else {
          netRoutes.delete(net.netId);
          unroutedNets.add(net.netId);
        }
      } else {
        unroutedNets.delete(net.netId);
        netRoutes.set(net.netId, res.polylines);
        addNetToCongestion(net.netId, res.polylines, gridGraph, congestion);
      }
    }

    let hasSharedEdge = false;
    for (let eId = 0; eId < edgeTable.totalEdges; eId++) {
      const owners = congestion.edges[eId];
      if (owners && owners.size > 1) {
        hasSharedEdge = true;
        congestion.history[eId]! += 0.8 * (owners.size - 1);
      }
    }

    let hasIllegalTouch = false;
    for (const [vk, tSet] of congestion.nodeTouch) {
      if (tSet.size > 1) {
        hasIllegalTouch = true;
        break;
      }
      if (tSet.size === 1) {
        const onlyNet = tSet.values().next().value!;
        const hp = congestion.horizPass.get(vk);
        const vp = congestion.vertPass.get(vk);
        if (
          (hp && hp.size > (hp.has(onlyNet) ? 1 : 0)) ||
          (vp && vp.size > (vp.has(onlyNet) ? 1 : 0))
        ) {
          hasIllegalTouch = true;
          break;
        }
      }
    }

    let crossingVertices = 0;
    for (const [vk, hSet] of congestion.horizPass) {
      const vSet = congestion.vertPass.get(vk);
      if (!vSet || vSet.size === 0) continue;
      let crosses = false;
      let pairHasRail = false;
      for (const hNet of hSet) {
        for (const vNet of vSet) {
          if (hNet !== vNet) {
            crosses = true;
            if (railNets.has(hNet) || railNets.has(vNet)) pairHasRail = true;
          }
        }
      }
      if (crosses) crossingVertices++;
      if (pairHasRail) {
        congestion.crossHistory.set(
          vk,
          Math.min(2.2, (congestion.crossHistory.get(vk) ?? 1) + 0.4),
        );
      }
    }

    if (unroutedNets.size === 0 && !hasSharedEdge && !hasIllegalTouch) {
      const st = countRoutingMetrics(
        buildRoutesFromMap(netList, netRoutes, termsOf),
        ir,
        obstacles,
        zones,
      );
      const key = routeKey(st);
      if (!bestSnapshot || isBetterKey(key, bestSnapshot.key)) {
        bestSnapshot = { routes: cloneRoutesMap(netRoutes), key };
      }
    }

    if (
      round >= 1 &&
      unroutedNets.size === 0 &&
      !hasSharedEdge &&
      !hasIllegalTouch &&
      (crossingVertices === 0 || (ir.instances.size > 35 && round >= 2))
    ) {
      break;
    }
  }

  for (const net of netList) {
    if (!hasRoutingSearchTimeV2(options)) break;
    if (!unroutedNets.has(net.netId)) continue;
    removeNetFromCongestion(net.netId, congestion);
    let res = routeSingle(net, 4, true, 30_000, false, optionalBudget);
    if (res.failed && hasRoutingSearchTimeV2(options)) {
      const corridor = outerCorridorV2(
        ir,
        candidate,
        obstacles,
        gridGraph,
        net,
        termsOf(net),
        limitsFor(net),
        false,
      );
      if (corridor)
        res = routeSingle(net, 4, true, 30_000, false, canContinue, corridor);
    }
    if (!res.failed && res.polylines.length) {
      unroutedNets.delete(net.netId);
      netRoutes.set(net.netId, res.polylines);
      addNetToCongestion(net.netId, res.polylines, gridGraph, congestion);
    }
  }

  if (bestSnapshot) {
    const curStats = countRoutingMetrics(
      buildRoutesFromMap(netList, netRoutes, termsOf),
      ir,
      obstacles,
      zones,
    );
    const curKey = routeKey(curStats);
    if (
      unroutedNets.size > 0 ||
      isBetterKey(bestSnapshot.key, curKey) ||
      netList.some(({ netId }) => hasRouteConflictV2(netId, congestion))
    ) {
      for (const n of netList) removeNetFromCongestion(n.netId, congestion);
      netRoutes.clear();
      unroutedNets.clear();
      for (const [k, polys] of bestSnapshot.routes) {
        netRoutes.set(k, polys);
        addNetToCongestion(k, polys, gridGraph, congestion);
      }
    }
  }

  for (const net of netList) {
    if (!hasRoutingSearchTimeV2(options)) break;
    if (net.baseNetId || unroutedNets.has(net.netId)) continue;
    const polys = netRoutes.get(net.netId);
    if (!polys?.length) continue;
    removeNetFromCongestion(net.netId, congestion);
    const updated = straightenFn(
      net.netId,
      termsOf(net),
      polys,
      gridGraph,
      edgeTable,
      obstacles,
      congestion,
    );
    const guard = limitsFor(net);
    const breaches = (paths: Point[][]) =>
      guard
        ? countHorizontalBreachesV2(
            paths.flatMap((path) =>
              path.slice(1).map((to, i) => ({ from: path[i]!, to })),
            ),
            guard,
            grid,
          )
        : 0;
    const kept = breaches(updated) > breaches(polys) ? polys : updated;
    netRoutes.set(net.netId, kept);
    addNetToCongestion(net.netId, kept, gridGraph, congestion);
  }

  const summarize = (): RoutedLayoutV2 => {
    const routes = buildRoutesFromMap(netList, netRoutes, termsOf);
    const stats = countRoutingMetrics(routes, ir, obstacles, zones);
    return {
      candidate,
      routes,
      ...stats,
      unroutedNets: [
        ...new Set(
          netList
            .filter((n) => unroutedNets.has(n.netId))
            .map((n) => n.baseNetId ?? n.netId),
        ),
      ],
      routedEnergy:
        unroutedNets.size * 1e8 +
        candidate.proxyEnergy +
        routeVisualCostV2(stats, grid),
    };
  };

  const layout = summarize();
  const settled =
    unroutedNets.size === 0 &&
    netList.every(
      ({ netId }) =>
        netRoutes.has(netId) && !hasRouteConflictV2(netId, congestion),
    );
  const crossingNetIds = () => crossingNetIdsV2(netRoutes, congestion, zones);
  return {
    layout,
    settled,
    crossingNetIds,
    reduceCrossings: (initial: RoutedLayoutV2) => {
      if (!settled || !initial.crossings || !hasRoutingSearchTimeV2(options))
        return initial;
      const netById = new Map(netList.map((net) => [net.netId, net]));
      const callerDeadline = options.search?.deadline;
      const deadline =
        callerDeadline !== undefined
          ? Math.min(callerDeadline, Date.now() + 40)
          : undefined;
      const guides = new Map(
        crossingNetIds().flatMap((id) => {
          const net = netById.get(id)!;
          const guide = outerCorridorV2(
            ir,
            candidate,
            obstacles,
            gridGraph,
            net,
            termsOf(net),
            limitsFor(net),
            true,
          );
          return guide ? [[id, guide] as const] : [];
        }),
      );
      let attempts = 0;
      const maxAttempts = 4;
      const withinBudget = () =>
        attempts < maxAttempts &&
        (deadline === undefined || Date.now() < deadline) &&
        canContinue();
      const reduce = (layout: RoutedLayoutV2, guided: boolean) =>
        reduceCrossingsV2(
          layout,
          netRoutes,
          gridGraph,
          congestion,
          guided
            ? () => crossingNetIds().filter((id) => guides.has(id))
            : crossingNetIds,
          (id) => {
            attempts++;
            return routeSingle(
              netById.get(id)!,
              1,
              true,
              4_000,
              true,
              withinBudget,
              guided ? guides.get(id) : undefined,
            );
          },
          summarize,
          withinBudget,
        );
      const ordinary = reduce(initial, false);
      if (!ordinary.crossings || !guides.size) return ordinary;
      attempts = 0;
      return reduce(ordinary, true);
    },
    polish: () => {
      if (
        unroutedNets.size ||
        (!layout.bends && !layout.crossings) ||
        options.search?.signal?.aborted ||
        (options.search?.deadline !== undefined &&
          Date.now() >= options.search.deadline)
      )
        return layout;
      const netById = new Map(netList.map((net) => [net.netId, net]));
      const changed = polishSettledRoutesV2(
        netRoutes,
        gridGraph,
        congestion,
        grid,
        (id) => terminalMap.get(id)!,
        (id) => routeSingle(netById.get(id)!, 1, true, undefined, true),
        () => hasRoutingSearchTimeV2(options),
      );
      return changed ? summarize() : layout;
    },
  };
}

export {
  pickBetterRoutedLayoutV2,
  routeVisualCostV2,
  tryAlternateNetOrderV2,
} from "./router-pass-selection.js";

export { computeSymmetricCrossingCost } from "./router-crossings.js";
