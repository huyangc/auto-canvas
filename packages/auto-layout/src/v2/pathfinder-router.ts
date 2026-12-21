import { hasRoutingSearchTimeV2 } from "./router-pass-selection.js";
import type { Point } from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { canTurnAtTip, type RoutingPin } from "./router-pin-exits.js";
import {
  portExteriorDepthV2,
  type SignalEnvelopeV2,
} from "./energy-envelope.js";
import { compareIds } from "../recognize.js";
import type { AutoLayoutOptions } from "../types.js";
import {
  MinHeap,
  buildObstacleModel,
  buildRoutingGrid,
  buildStaticEdgeTable,
  checkStaticEdgeClear,
  edgesToPolylines,
  simplifyPolyline,
  unitEdgeId,
  type CongestionMap,
  type ObstacleModel,
  type RoutingGrid,
  type StaticEdgeTable,
} from "./router-grid.js";
import type { CrossingExemptionV2 } from "./router-crossings.js";
import {
  computeSymmetricCrossingCost,
  pickBetterRoutedLayoutV2,
  type RoutingNetV2,
  type RoutingPassV2,
  runNegotiatedRoutingPass,
  tryAlternateNetOrderV2,
} from "./router-rails.js";
import type {
  CompiledCircuitIR,
  PlacementCandidateV2,
  RoutedLayoutV2,
} from "./types.js";

type Visit = {
  h: number;
  s: number;
  g: number;
  f: number;
  previous: number | undefined;
};

// The same grid is searched once per new terminal and again during
// negotiation. Index visits by vertex and arrival axis. Only reset
// entries reached in the previous search. Keep scratch local to the
// placement and avoid a dense allocation on unusually large pin grids.
function pathSearches(grid: RoutingGrid) {
  const size = 3 * grid.xs.length * grid.ys.length;
  const visits =
    size <= 3 * 400 * 400 ? new Array<Visit | undefined>(size) : [];
  const touched: number[] = [];
  return () => {
    for (const s of touched) visits[s] = undefined;
    touched.length = 0;
    return { visits, touched };
  };
}

// A placement has one fixed terminal list for each physical net. The
// negotiated passes only change congestion, costs and routing order.
// Keep pin escape, keep-out and static clearance data local to this grid.
function pinGeometry(
  netId: string,
  isRail: boolean,
  terminals: RoutingPin[],
  gridGraph: RoutingGrid,
  edgeTable: StaticEdgeTable,
  obstacles: ObstacleModel,
  gridSize: number,
  baseNetId?: string,
) {
  const { xs, ys, xIdx, yIdx } = gridGraph;
  const W = xs.length;
  const H = ys.length;
  const vKey = (ix: number, iy: number) => iy * W + ix;
  const foreignPortExteriors = obstacles.foreignPortExteriors(
    baseNetId ?? netId,
  );
  const portClearance = 2 * gridSize;
  const keepOutCache = foreignPortExteriors.length
    ? new Uint8Array(W * H)
    : undefined;
  const exteriorPenalty = (vertex: number, x: number, y: number): number => {
    if (!keepOutCache) return 0;
    if (keepOutCache[vertex] === 0) {
      const inStrip = foreignPortExteriors.some(
        ({ contact, axis, direction }) =>
          axis === "x"
            ? (x - contact.x) * direction > 0 &&
              Math.abs(y - contact.y) <= portClearance
            : (y - contact.y) * direction > 0 &&
              Math.abs(x - contact.x) <= portClearance,
      );
      keepOutCache[vertex] = inStrip ? 2 : 1;
    }
    return keepOutCache[vertex] === 2 ? 600 : 0;
  };

  const ownPinPts: Point[] = [];
  const termNodes: { ix: number; iy: number; outward: Point }[] = [];
  const ownLandingMap = new Map<number, RoutingPin[]>();
  for (const t of terminals) {
    ownPinPts.push(t.contact, t.landing);
    const ix = xIdx.get(t.landing.x);
    const iy = yIdx.get(t.landing.y);
    if (ix === undefined || iy === undefined) continue;
    const vk = vKey(ix, iy);
    const list = ownLandingMap.get(vk);
    if (list) list.push(t);
    else {
      ownLandingMap.set(vk, [t]);
      termNodes.push({ ix, iy, outward: t.outward });
    }
  }
  if (termNodes.length < 2) return;

  // Seed Steiner root at terminal nearest bounding-box centroid
  const cx = termNodes.reduce((s, t) => s + xs[t.ix]!, 0) / termNodes.length;
  const cy = termNodes.reduce((s, t) => s + ys[t.iy]!, 0) / termNodes.length;
  termNodes.sort(
    (a, b) =>
      Math.abs(xs[a.ix]! - cx) +
      Math.abs(ys[a.iy]! - cy) -
      (Math.abs(xs[b.ix]! - cx) + Math.abs(ys[b.iy]! - cy)),
  );

  const edgeClearCache = new Uint8Array(edgeTable.totalEdges);
  const unitClear = (
    horiz: boolean,
    lineIdx: number,
    stepIdx: number,
    eId: number,
  ): boolean => {
    // Unoccupied edges do not require a pin-escape or stroke test.
    if (!edgeTable.pinHits[eId] && !edgeTable.hitBodies[eId])
      return !edgeTable.hardInkBlocked[eId];
    const c = edgeClearCache[eId]!;
    if (c !== 0) return c === 1;
    const p0 = horiz
      ? { x: xs[stepIdx]!, y: ys[lineIdx]! }
      : { x: xs[lineIdx]!, y: ys[stepIdx]! };
    const p1 = horiz
      ? { x: xs[stepIdx + 1]!, y: ys[lineIdx]! }
      : { x: xs[lineIdx]!, y: ys[stepIdx + 1]! };
    // Match the edge table's increasing coordinate order in both traversals.
    const aVk = horiz ? vKey(stepIdx, lineIdx) : vKey(lineIdx, stepIdx);
    const bVk = horiz ? vKey(stepIdx + 1, lineIdx) : vKey(lineIdx, stepIdx + 1);
    const outA = ownLandingMap.get(aVk);
    const outB = ownLandingMap.get(bVk);
    const dx = p1.x - p0.x;
    const dy = p1.y - p0.y;
    const isEsc =
      Boolean(
        outA?.some(
          ({ outward: o }) => Math.sign(dx) === o.x && Math.sign(dy) === o.y,
        ),
      ) ||
      Boolean(
        outB?.some(
          ({ outward: o }) => Math.sign(-dx) === o.x && Math.sign(-dy) === o.y,
        ),
      );
    const ok = checkStaticEdgeClear(
      edgeTable,
      obstacles,
      baseNetId ?? netId,
      eId,
      p0,
      p1,
      ownPinPts,
      isEsc,
      baseNetId !== undefined,
    );
    edgeClearCache[eId] = ok ? 1 : 2;
    return ok;
  };

  const termBox =
    !isRail && terminals.length >= 2
      ? {
          minX: Math.min(...terminals.map((t) => t.landing.x)),
          maxX: Math.max(...terminals.map((t) => t.landing.x)),
          minY: Math.min(...terminals.map((t) => t.landing.y)),
          maxY: Math.max(...terminals.map((t) => t.landing.y)),
        }
      : undefined;

  return { termNodes, ownLandingMap, exteriorPenalty, unitClear, termBox };
}

export type SteinerTreeOrderV2 =
  "centroid" | "spine" | { readonly rootIndex: number };

export interface RouteTreePolishOptionsV2 {
  readonly treeOrder?: SteinerTreeOrderV2 | undefined;
  readonly avoidVertices?: ReadonlyMap<number, number> | undefined;
  readonly dotClearance?: boolean | undefined;
  readonly avoidFourWay?: boolean | undefined;
  readonly stayInCorridor?: boolean | undefined;
  readonly perimeterBypass?: boolean | undefined;
}

type Workspace = {
  beginSearch: ReturnType<typeof pathSearches>;
  geometry: Map<string, NonNullable<ReturnType<typeof pinGeometry>>>;
};

/** Single-tree grid Steiner router shared by tests and post-topology Steiner polish. */
export const routeNetOnGraph = routeTree.bind(undefined, undefined);

function routeTree(
  workspace: Workspace | undefined,
  netId: string,
  isRail: boolean,
  terminals: RoutingPin[],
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
  polish = false,
  exempt?: CrossingExemptionV2,
  canContinue?: () => boolean,
  polishOptions?: RouteTreePolishOptionsV2,
): { polylines: Point[][]; failed: boolean } {
  const { xs, ys } = gridGraph;
  const W = xs.length;
  const H = ys.length;
  const vKey = (ix: number, iy: number) => iy * W + ix;
  let pins = workspace?.geometry.get(netId);
  if (!pins) {
    pins = pinGeometry(
      netId,
      isRail,
      terminals,
      gridGraph,
      edgeTable,
      obstacles,
      gridSize,
      baseNetId,
    );
    if (!pins) return { polylines: [], failed: false };
    // Per grid point, at most two edge bytes and one port-clearance
    // byte. Bound the retained lookup tables to three MiB per placement.
    if (workspace && (workspace.geometry.size + 1) * W * H <= 1024 * 1024)
      workspace.geometry.set(netId, pins);
  }
  const { termNodes, ownLandingMap, exteriorPenalty, unitClear, termBox } =
    pins;

  // Congestion is fixed while the tree grows. Read each reached vertex
  // once. A short search should not scan unrelated tracks on the grid.
  const flags = new Uint8Array(W * H);
  const touch = 1,
    horizontal = 2,
    vertical = 4,
    pass = 8,
    inTree = 16,
    known = 32;
  const foreign = (owners: Set<string> | undefined) =>
    owners && owners.size > 0 && (owners.size > 1 || !owners.has(netId));
  const occupancy = (vk: number) => {
    let state = flags[vk]!;
    if (state & known) return state;
    const h = congestion.horizPass.get(vk);
    const v = congestion.vertPass.get(vk);
    if (foreign(congestion.nodeTouch.get(vk))) state |= touch;
    // Even a track owned only by this net blocks a strict bend.
    if (h?.size || v?.size) state |= pass;
    if (foreign(h)) state |= horizontal;
    if (foreign(v)) state |= vertical;
    flags[vk] = state | known;
    return state;
  };
  const treeList: Point[] = [];
  const join = (vk: number) => {
    const cur = flags[vk] ?? 0;
    if (cur & inTree) return;
    flags[vk] = cur | inTree;
    const x = xs[vk % W];
    const y = ys[Math.floor(vk / W)];
    if (x !== undefined && y !== undefined) treeList.push({ x, y });
  };
  const trackOwnDots = Boolean(
    polish && (polishOptions?.dotClearance || polishOptions?.avoidFourWay),
  );
  const ownDegree = trackOwnDots ? new Uint8Array(W * H) : undefined;
  const ownDotNear = trackOwnDots ? new Set<number>() : undefined;
  const ownCrossPts: Point[] = [];
  const markOwnDot = (vk: number) => {
    if (!ownDotNear) return;
    const x0 = xs[vk % W];
    const y0 = ys[Math.floor(vk / W)];
    if (x0 === undefined || y0 === undefined) return;
    const r2 = gridSize * gridSize;
    for (let iy = 0; iy < H; iy++) {
      const y = ys[iy];
      if (y === undefined || Math.abs(y - y0) > gridSize) continue;
      for (let ix = 0; ix < W; ix++) {
        const x = xs[ix];
        if (x === undefined || Math.abs(x - x0) > gridSize) continue;
        if ((x - x0) * (x - x0) + (y - y0) * (y - y0) <= r2) {
          ownDotNear.add(vKey(ix, iy));
        }
      }
    }
  };
  const treeEdges: { horiz: boolean; lineIdx: number; stepIdx: number }[] = [];
  let remaining: (typeof termNodes)[number][];
  let spineTarget: (typeof termNodes)[number] | undefined;
  const treeOrder = polishOptions?.treeOrder;
  if (treeOrder === "spine" && termNodes.length >= 3) {
    let bestI = 0;
    let bestJ = 1;
    let bestScore = -1;
    for (let i = 0; i < termNodes.length; i++) {
      const a = termNodes[i];
      if (!a) continue;
      const ax = xs[a.ix] ?? 0;
      const ay = ys[a.iy] ?? 0;
      for (let j = i + 1; j < termNodes.length; j++) {
        const b = termNodes[j];
        if (!b) continue;
        const bx = xs[b.ix] ?? 0;
        const by = ys[b.iy] ?? 0;
        const span = Math.abs(ax - bx) + Math.abs(ay - by);
        const aligned = ax === bx || ay === by ? 2 * gridSize : 0;
        const facing =
          Math.sign(bx - ax) === a.outward.x &&
          Math.sign(ax - bx) === b.outward.x &&
          a.outward.x !== 0
            ? gridSize
            : Math.sign(by - ay) === a.outward.y &&
                Math.sign(ay - by) === b.outward.y &&
                a.outward.y !== 0
              ? gridSize
              : 0;
        const score = span + aligned + facing;
        if (score > bestScore) {
          bestScore = score;
          bestI = i;
          bestJ = j;
        }
      }
    }
    const seedNode = termNodes[bestI];
    if (seedNode) join(vKey(seedNode.ix, seedNode.iy));
    spineTarget = termNodes[bestJ];
    remaining = termNodes.filter((_, idx) => idx !== bestI && idx !== bestJ);
  } else if (typeof treeOrder === "object") {
    const idx =
      ((treeOrder.rootIndex % termNodes.length) + termNodes.length) %
      termNodes.length;
    const seedNode = termNodes[idx];
    if (seedNode) join(vKey(seedNode.ix, seedNode.iy));
    remaining = termNodes.filter((_, k) => k !== idx);
  } else {
    const firstTerm = termNodes[0];
    if (firstTerm) join(vKey(firstTerm.ix, firstTerm.iy));
    remaining = termNodes.slice(1);
  }
  let failed = false;

  const beginSearch = workspace?.beginSearch ?? pathSearches(gridGraph);
  const findPathToTree = (src: (typeof termNodes)[number]) => {
    const hDist = (ix: number, iy: number) => {
      let best = Infinity;
      const x = xs[ix]!;
      const y = ys[iy]!;
      for (const t of treeList) {
        const d = Math.abs(x - t.x) + Math.abs(y - t.y);
        if (d < best) best = d;
      }
      return best;
    };

    const heap = new MinHeap<Visit>();
    const { visits, touched } = beginSearch();
    const startVk = vKey(src.ix, src.iy);
    const s0 = startVk * 3;
    const initialDistance = hDist(src.ix, src.iy);
    const first = {
      s: s0,
      g: 0,
      f: initialDistance,
      h: initialDistance,
      previous: undefined,
    };
    visits[s0] = first;
    touched.push(s0);
    heap.push(first);

    let goalState: number | undefined;
    let expansions = 0;
    const maxExpansions =
      maxExpansionsOverride ?? (obstacles.pins.length > 80 ? 22_000 : 18_000);
    const bendCost = (polish ? 300 / 2.5 : isRail ? 14 : 26) * gridSize;

    while (heap.size > 0 && expansions < maxExpansions) {
      if (canContinue && expansions % 128 === 0 && !canContinue()) return false;
      const cur = heap.pop()!;
      expansions++;
      const curDist = visits[cur.s]?.g;
      if (curDist === undefined || cur.g > curDist + 1e-6) continue;

      const dir = cur.s % 3;
      const vk = (cur.s - dir) / 3;
      if (dir !== 0 && flags[vk]! & inTree) {
        goalState = cur.s;
        break;
      }

      const ix = vk % W;
      const iy = Math.floor(vk / W);
      const p0x = xs[ix]!;
      const p0y = ys[iy]!;

      // Preserve the previous left/right/up/down insertion order for ties.
      for (let direction = 0; direction < 4; direction++) {
        const horiz = direction < 2;
        const step = direction % 2 === 0 ? -1 : 1;
        const nix = horiz ? ix + step : ix;
        const niy = horiz ? iy : iy + step;
        if (nix < 0 || nix >= W || niy < 0 || niy >= H) continue;
        const nVk = vKey(nix, niy);
        // Re-entering the start would bypass the pin-exit cost.
        if (nVk === startVk) continue;
        const p1x = xs[nix]!,
          p1y = ys[niy]!;
        const len = horiz ? Math.abs(p1x - p0x) : Math.abs(p1y - p0y);
        const ndir = horiz ? 1 : 2;
        const isBend = dir !== 0 && dir !== ndir;
        const ns = nVk * 3 + ndir;
        const prior = visits[ns];
        // Every other penalty is nonnegative. A known visit that already
        // beats this lower bound cannot be improved by testing obstacles.
        if (
          prior &&
          presentFactor >= 0 &&
          cur.g + (len + (isBend ? bendCost : 0)) >= prior.g - 1e-6
        )
          continue;
        const lineIdx = horiz ? iy : ix;
        const stepIdx = horiz ? Math.min(ix, nix) : Math.min(iy, niy);
        const eId = unitEdgeId(horiz, lineIdx, stepIdx, W, H);
        if (!unitClear(horiz, lineIdx, stepIdx, eId)) continue;
        const edgeOwners = congestion.edges[eId];
        const foreignEdgeCount = edgeOwners
          ? edgeOwners.size - (edgeOwners.has(netId) ? 1 : 0)
          : 0;
        if (strictLegal && foreignEdgeCount > 0) continue;

        const occupied = occupancy(nVk);
        const nForeignTouch = (occupied & touch) !== 0;
        const nForeignSameAxis =
          (occupied & (horiz ? horizontal : vertical)) !== 0;
        const nPassCross = !(occupied & (horiz ? vertical : horizontal))
          ? undefined
          : horiz
            ? congestion.vertPass.get(nVk)
            : congestion.horizPass.get(nVk);

        if (
          baseNetId &&
          nPassCross &&
          [...nPassCross].some(
            (owner) =>
              owner !== netId &&
              congestion.localRailBases.get(owner) === baseNetId,
          )
        )
          continue;

        const isOwnTreeGoal = (occupied & inTree) !== 0;
        if (
          strictLegal &&
          !isOwnTreeGoal &&
          (nForeignTouch || nForeignSameAxis)
        ) {
          continue;
        }

        if (isBend && strictLegal && flags[vk]! & pass) continue;

        const sdx = Math.sign(p1x - p0x);
        const sdy = Math.sign(p1y - p0y);
        const isFirstEsc =
          dir === 0 &&
          (ownLandingMap
            .get(vk)
            ?.some(({ outward: o }) => sdx === o.x && sdy === o.y) ??
            false);
        const targetOuts = isOwnTreeGoal ? ownLandingMap.get(nVk) : undefined;
        const isLastEsc = Boolean(
          targetOuts?.some(({ outward: o }) => -sdx === o.x && -sdy === o.y),
        );

        const sidewaysStart = dir === 0 && !isFirstEsc;
        const sidewaysEnd = Boolean(targetOuts?.length && !isLastEsc);
        let cost =
          len +
          (isFirstEsc || isLastEsc ? 0 : edgeTable.softPenalty[eId]!) +
          exteriorPenalty(nVk, p1x, p1y);
        if (horiz && limits && (p0y < limits.ceiling || p0y > limits.floor)) {
          cost += 5000 * len;
        }
        if (termBox) {
          const mx = (p0x + p1x) / 2;
          const my = (p0y + p1y) / 2;
          if (polishOptions?.stayInCorridor) {
            const padX =
              (termBox.maxX - termBox.minX < 2 * gridSize ? 4 : 2) * gridSize;
            const padY =
              (termBox.maxY - termBox.minY < 2 * gridSize ? 5 : 2) * gridSize;
            const outCorr = Math.max(
              0,
              termBox.minX - padX - mx,
              mx - (termBox.maxX + padX),
              termBox.minY - padY - my,
              my - (termBox.maxY + padY),
            );
            if (outCorr > 0) cost += 800 * len;
          } else if (polishOptions?.perimeterBypass) {
            const exc = Math.max(
              0,
              termBox.minX - mx,
              mx - termBox.maxX,
              termBox.minY - my,
              my - termBox.maxY,
            );
            if (exc > 2 * gridSize) cost += 2 * len;
          } else {
            const exc = Math.max(
              0,
              termBox.minX - mx,
              mx - termBox.maxX,
              termBox.minY - my,
              my - termBox.maxY,
            );
            if (exc > 5 * gridSize) cost += 45 * len;
            else if (exc > 2 * gridSize) cost += 7 * len;
          }
        }
        if (isBend) cost += bendCost;
        if (sidewaysStart) {
          cost += ownLandingMap
            .get(vk)
            ?.some((pin) => canTurnAtTip(pin, sdx, sdy))
            ? bendCost
            : 38 * gridSize;
        }
        if (sidewaysEnd) {
          cost += targetOuts?.some((pin) => canTurnAtTip(pin, -sdx, -sdy))
            ? bendCost
            : 38 * gridSize;
        }
        if (nPassCross) {
          cost += computeSymmetricCrossingCost(
            netId,
            isRail,
            nVk,
            nPassCross,
            congestion,
            gridSize,
            presentFactor,
            polish,
            exempt,
            1.4,
          );
          if (ownDotNear?.has(nVk)) {
            cost += (300 / 2.5) * gridSize;
          }
        }
        if (
          trackOwnDots &&
          isOwnTreeGoal &&
          ownDegree &&
          !ownLandingMap.has(nVk)
        ) {
          if (polishOptions?.avoidFourWay && (ownDegree[nVk] ?? 0) >= 3) {
            cost += (240 / 2.5) * gridSize;
          } else if (
            polishOptions?.dotClearance &&
            ownDegree[nVk] === 2 &&
            ownCrossPts.some(
              (cp) =>
                (cp.x - p1x) * (cp.x - p1x) + (cp.y - p1y) * (cp.y - p1y) <=
                gridSize * gridSize,
            )
          ) {
            cost += (300 / 2.5) * gridSize;
          }
        }
        if (polishOptions?.avoidVertices) {
          cost += polishOptions.avoidVertices.get(nVk) ?? 0;
        }
        if (
          polish &&
          !isFirstEsc &&
          !isLastEsc &&
          congestion.parallelNear &&
          foreign(congestion.parallelNear.get(eId))
        ) {
          cost += 1.5 * len;
        }
        const hist = congestion.history[eId]!;
        if (foreignEdgeCount > 0 || nForeignTouch || nForeignSameAxis) {
          cost +=
            len *
            presentFactor *
            (1 + foreignEdgeCount + (nForeignTouch ? 2 : 0)) *
            hist;
        } else if (hist > 1) {
          cost += len * 0.15 * (hist - 1);
        }

        const ng = cur.g + cost;
        if (prior === undefined || ng < prior.g - 1e-6) {
          if (!prior) touched.push(ns);
          // Both arrival axes target the same tree for this search only.
          const h =
            prior?.h ?? visits[ns + (horiz ? 1 : -1)]?.h ?? hDist(nix, niy);
          const node = { s: ns, g: ng, f: ng + h, h, previous: cur.s };
          visits[ns] = node;
          heap.push(node);
        }
      }
    }

    if (goalState === undefined) return false;
    const pathStates: number[] = [];
    let s: number | undefined = goalState;
    while (s !== undefined) {
      pathStates.push(s);
      s = visits[s]?.previous;
    }
    pathStates.reverse();
    for (let i = 1; i < pathStates.length; i++) {
      const sA = pathStates[i - 1]!;
      const sB = pathStates[i]!;
      const vA = (sA - (sA % 3)) / 3;
      const vB = (sB - (sB % 3)) / 3;
      const ixA = vA % W;
      const iyA = Math.floor(vA / W);
      const ixB = vB % W;
      const iyB = Math.floor(vB / W);
      const horiz = iyA === iyB;
      const lineIdx = horiz ? iyA : ixA;
      const stepIdx = horiz ? Math.min(ixA, ixB) : Math.min(iyA, iyB);
      join(vA);
      join(vB);
      treeEdges.push({ horiz, lineIdx, stepIdx });
      if (trackOwnDots && ownDegree) {
        const degA = (ownDegree[vA] ?? 0) + 1;
        const degB = (ownDegree[vB] ?? 0) + 1;
        ownDegree[vA] = degA;
        ownDegree[vB] = degB;
        if (degA === 3) markOwnDot(vA);
        if (degB === 3) markOwnDot(vB);
        if (i < pathStates.length - 1) {
          const crossOwners = horiz
            ? congestion.vertPass.get(vB)
            : congestion.horizPass.get(vB);
          if (foreign(crossOwners)) {
            const cx = xs[ixB];
            const cy = ys[iyB];
            if (cx !== undefined && cy !== undefined) {
              ownCrossPts.push({ x: cx, y: cy });
            }
          }
        }
      }
    }
    return true;
  };

  if (spineTarget && !findPathToTree(spineTarget)) {
    failed = true;
  }

  const pending = [...remaining];
  while (!failed && pending.length > 0) {
    const priority = ({ ix, iy, outward }: (typeof pending)[number]) => {
      let distance = Infinity;
      let collinear = false;
      for (const point of treeList) {
        const dx = point.x - xs[ix]!;
        const dy = point.y - ys[iy]!;
        distance = Math.min(distance, Math.abs(dx) + Math.abs(dy));
        if (
          (dx === 0 || dy === 0) &&
          (dx !== 0 || dy !== 0) &&
          Math.sign(dx) === outward.x &&
          Math.sign(dy) === outward.y
        ) {
          collinear = true;
        }
      }
      return distance - (collinear ? 8 * gridSize : 0);
    };
    pending.sort((a, b) => priority(a) - priority(b));
    const next = pending.shift()!;
    if (!findPathToTree(next)) {
      failed = true;
      break;
    }
  }

  const termVerts = new Set(termNodes.map((t) => vKey(t.ix, t.iy)));
  const polylines = edgesToPolylines(treeEdges, termVerts, gridGraph);
  return { polylines, failed };
}

/** Post-route zero-cost dogleg/Z-bend straightener when 100% obstacle- & foreign-disjoint. */
export function straightenNetPolylines(
  netId: string,
  terminals: RoutingPin[],
  polylines: Point[][],
  gridGraph: RoutingGrid,
  edgeTable: StaticEdgeTable,
  obstacles: ObstacleModel,
  congestion: CongestionMap,
  grid: number,
): Point[][] {
  if (!polylines.some((p) => p.length >= 3)) return polylines;
  const { xs, ys, xIdx, yIdx } = gridGraph;
  const W = xs.length;
  const H = ys.length;
  const vKey = (ix: number, iy: number) => iy * W + ix;
  const ownPinPts = terminals.flatMap((t) => [t.contact, t.landing]);
  const foreignPortExteriors = obstacles.foreignPortExteriors(netId);
  const encloses = (
    port: (typeof foreignPortExteriors)[number],
    path: Point[],
  ) =>
    path.some((from, i) => {
      const to = path[i + 1];
      return to && portExteriorDepthV2(port, { from, to }, 1.5 * grid) > 1;
    });
  const keepsPortClearance = (candidate: Point[], original: Point[]) =>
    foreignPortExteriors.every(
      (port) => !encloses(port, candidate) || encloses(port, original),
    );
  const ownLandingMap = new Map<number, RoutingPin[]>();
  for (const t of terminals) {
    const ix = xIdx.get(t.landing.x);
    const iy = yIdx.get(t.landing.y);
    if (ix === undefined || iy === undefined) continue;
    const vk = vKey(ix, iy);
    const list = ownLandingMap.get(vk) ?? [];
    list.push(t);
    ownLandingMap.set(vk, list);
  }

  const foreignPinVerts = new Set<number>();
  for (const p of obstacles.pins) {
    if (p.netId === netId) continue;
    for (const pt of [p.contact, p.landing]) {
      const ix = xIdx.get(pt.x);
      const iy = yIdx.get(pt.y);
      if (ix !== undefined && iy !== undefined) {
        foreignPinVerts.add(vKey(ix, iy));
      }
    }
  }

  const collectPathFootprint = (
    pathList: readonly Point[][],
    outVerts: Set<number>,
    outEdges: Set<number>,
  ) => {
    for (const pl of pathList) {
      for (let k = 1; k < pl.length; k++) {
        const a = pl[k - 1]!;
        const b = pl[k]!;
        const ax = xIdx.get(a.x);
        const ay = yIdx.get(a.y);
        const bx = xIdx.get(b.x);
        const by = yIdx.get(b.y);
        if (
          ax === undefined ||
          ay === undefined ||
          bx === undefined ||
          by === undefined
        ) {
          continue;
        }
        outVerts.add(vKey(ax, ay));
        outVerts.add(vKey(bx, by));
        if (ay === by) {
          const d = Math.sign(bx - ax);
          for (let ix = ax; ix !== bx; ix += d) {
            outVerts.add(vKey(ix, ay));
            outEdges.add(unitEdgeId(true, ay, d > 0 ? ix : ix - 1, W, H));
          }
        } else if (ax === bx) {
          const d = Math.sign(by - ay);
          for (let iy = ay; iy !== by; iy += d) {
            outVerts.add(vKey(ax, iy));
            outEdges.add(unitEdgeId(false, ax, d > 0 ? iy : iy - 1, W, H));
          }
        }
      }
    }
  };

  const vertexAt = (p: Point) => vKey(xIdx.get(p.x) ?? -1, yIdx.get(p.y) ?? -1);
  const hasUnsafeExit = (pin: Point, next: Point) => {
    const outs = ownLandingMap.get(vertexAt(pin));
    if (!outs?.length) return false;
    const dx = Math.sign(next.x - pin.x);
    const dy = Math.sign(next.y - pin.y);
    return !outs.some(
      (pin) =>
        (pin.outward.x === dx && pin.outward.y === dy) ||
        canTurnAtTip(pin, dx, dy),
    );
  };

  const isOrthoClearNoCross = (
    cand: Point[],
    sameNetVerts: ReadonlySet<number>,
    sameNetEdges: ReadonlySet<number>,
  ): boolean => {
    if (
      hasUnsafeExit(cand[0]!, cand[1]!) ||
      hasUnsafeExit(cand.at(-1)!, cand.at(-2)!)
    )
      return false;
    const isForeignOccupied = (vk: number) =>
      foreignPinVerts.has(vk) ||
      sameNetVerts.has(vk) ||
      (congestion.nodeTouch.get(vk)?.size ?? 0) > 0 ||
      (congestion.vertPass.get(vk)?.size ?? 0) > 0 ||
      (congestion.horizPass.get(vk)?.size ?? 0) > 0;

    for (let s = 1; s < cand.length; s++) {
      const a = cand[s - 1]!;
      const b = cand[s]!;
      const ax = xIdx.get(a.x);
      const ay = yIdx.get(a.y);
      const bx = xIdx.get(b.x);
      const by = yIdx.get(b.y);
      if (
        ax === undefined ||
        ay === undefined ||
        bx === undefined ||
        by === undefined ||
        (ax !== bx && ay !== by) ||
        (ax === bx && ay === by)
      ) {
        return false;
      }
      if (s < cand.length - 1 && isForeignOccupied(vKey(bx, by))) {
        return false;
      }
      if (ay === by) {
        const dirX = Math.sign(bx - ax);
        for (let ix = ax; ix !== bx; ix += dirX) {
          const stepIx = dirX > 0 ? ix : ix - 1;
          const vkA = vKey(ix, ay);
          const vkB = vKey(ix + dirX, ay);
          const eId = unitEdgeId(true, ay, stepIx, W, H);
          if ((congestion.edges[eId]?.size ?? 0) > 0 || sameNetEdges.has(eId)) {
            return false;
          }
          if (ix !== ax && isForeignOccupied(vkA)) {
            return false;
          }
          if (
            !checkStaticEdgeClear(
              edgeTable,
              obstacles,
              netId,
              eId,
              { x: xs[ix]!, y: ys[ay]! },
              { x: xs[ix + dirX]!, y: ys[ay]! },
              ownPinPts,
              Boolean(
                ownLandingMap
                  .get(vkA)
                  ?.some(({ outward: o }) => o.x === dirX && o.y === 0),
              ) ||
                Boolean(
                  ownLandingMap
                    .get(vkB)
                    ?.some(({ outward: o }) => o.x === -dirX && o.y === 0),
                ),
            )
          ) {
            return false;
          }
        }
      } else {
        const dirY = Math.sign(by - ay);
        for (let iy = ay; iy !== by; iy += dirY) {
          const stepIy = dirY > 0 ? iy : iy - 1;
          const vkA = vKey(ax, iy);
          const vkB = vKey(ax, iy + dirY);
          const eId = unitEdgeId(false, ax, stepIy, W, H);
          if ((congestion.edges[eId]?.size ?? 0) > 0 || sameNetEdges.has(eId)) {
            return false;
          }
          if (iy !== ay && isForeignOccupied(vkA)) {
            return false;
          }
          if (
            !checkStaticEdgeClear(
              edgeTable,
              obstacles,
              netId,
              eId,
              { x: xs[ax]!, y: ys[iy]! },
              { x: xs[ax]!, y: ys[iy + dirY]! },
              ownPinPts,
              Boolean(
                ownLandingMap
                  .get(vkA)
                  ?.some(({ outward: o }) => o.x === 0 && o.y === dirY),
              ) ||
                Boolean(
                  ownLandingMap
                    .get(vkB)
                    ?.some(({ outward: o }) => o.x === 0 && o.y === -dirY),
                ),
            )
          ) {
            return false;
          }
        }
      }
    }
    return true;
  };

  const updated = [...polylines];
  for (let pIdx = 0; pIdx < updated.length; pIdx++) {
    let cur = [...updated[pIdx]!];
    if (cur.length === 3) {
      const start = cur[0]!;
      const corner = cur[1]!;
      const end = cur[2]!;
      if (hasUnsafeExit(start, corner) || hasUnsafeExit(end, corner)) {
        const alt =
          corner.x === start.x
            ? { x: end.x, y: start.y }
            : { x: start.x, y: end.y };
        const sameNetVerts = new Set<number>();
        const sameNetEdges = new Set<number>();
        collectPathFootprint(
          updated.filter((_, idx) => idx !== pIdx),
          sameNetVerts,
          sameNetEdges,
        );
        sameNetVerts.delete(vertexAt(start));
        sameNetVerts.delete(vertexAt(end));
        const flipped = [start, alt, end];
        if (
          keepsPortClearance(flipped, cur) &&
          isOrthoClearNoCross(flipped, sameNetVerts, sameNetEdges)
        ) {
          updated[pIdx] = flipped;
          cur = flipped;
        }
      }
    }
    if (cur.length < 4) continue;
    let changed = true;
    while (changed && cur.length >= 4) {
      changed = false;
      for (let i = 0; i + 3 < cur.length; i++) {
        const p0 = cur[i]!;
        const p3 = cur[i + 3]!;
        const sameNetVerts = new Set<number>();
        const sameNetEdges = new Set<number>();
        collectPathFootprint(
          [
            ...updated.filter((_, idx) => idx !== pIdx),
            cur.slice(0, i + 1),
            cur.slice(i + 3),
          ],
          sameNetVerts,
          sameNetEdges,
        );
        sameNetVerts.delete(vertexAt(p0));
        sameNetVerts.delete(vertexAt(p3));

        const cands: Point[][] =
          p0.x === p3.x || p0.y === p3.y
            ? [[p0, p3]]
            : [
                [p0, { x: p3.x, y: p0.y }, p3],
                [p0, { x: p0.x, y: p3.y }, p3],
              ];
        for (const c of cands) {
          if (
            keepsPortClearance(c, cur.slice(i, i + 4)) &&
            isOrthoClearNoCross(c, sameNetVerts, sameNetEdges)
          ) {
            cur = simplifyPolyline([
              ...cur.slice(0, i),
              ...c,
              ...cur.slice(i + 4),
            ]);
            changed = true;
            break;
          }
        }
        if (changed) break;
      }
    }
    updated[pIdx] = cur;
  }
  return updated;
}

/**
 * Stage 3: Pure-memory PathFinder negotiated congestion router with static-edge clearance
 * table, symmetric crossing negotiation, outer rail trunks, and best-incumbent retention.
 */
export function routeLayoutV2(
  ir: CompiledCircuitIR,
  candidate: PlacementCandidateV2,
  resolver: SymbolResolver,
  options: AutoLayoutOptions,
): RoutedLayoutV2 {
  const obstacles = buildObstacleModel(ir, candidate, resolver);
  const gridGraph = buildRoutingGrid(ir, obstacles);
  const edgeTable = buildStaticEdgeTable(gridGraph, obstacles, ir.grid);

  const routeHere = routeTree.bind(undefined, {
    beginSearch: pathSearches(gridGraph),
    geometry: new Map(),
  });
  const routeKeys = new Set(ir.nets.keys());
  const netList: RoutingNetV2[] = [...ir.nets.values()]
    .flatMap((net): RoutingNetV2[] => {
      const clusters = candidate.localRailClusters?.get(net.netId);
      if (!clusters) return [net];
      return clusters.map((terminals, index) => {
        let netId = `${net.netId}:marker:${index}`;
        while (routeKeys.has(netId)) netId += ":";
        routeKeys.add(netId);
        return { ...net, netId, baseNetId: net.netId, terminals };
      });
    })
    .filter((n) => n.terminals.length >= 2)
    .sort((a, b) => {
      const span = (n: typeof a) => {
        const pts = n.terminals.flatMap(
          (t) =>
            obstacles.pins.find(
              (p) => p.instanceId === t.instanceId && p.pinName === t.pinName,
            )?.landing ?? [],
        );
        if (pts.length < 2) return 0;
        return (
          Math.max(...pts.map((p) => p.x)) -
          Math.min(...pts.map((p) => p.x)) +
          (Math.max(...pts.map((p) => p.y)) - Math.min(...pts.map((p) => p.y)))
        );
      };
      return (
        Number(Boolean(b.baseNetId)) - Number(Boolean(a.baseNetId)) ||
        Number(a.isRail) - Number(b.isRail) ||
        span(a) - span(b) ||
        compareIds(a.netId, b.netId)
      );
    });

  const termsOf = (net: RoutingNetV2) => {
    return net.terminals.flatMap((t) => {
      const p = obstacles.pins.find(
        (x) => x.instanceId === t.instanceId && x.pinName === t.pinName,
      );
      return p
        ? [{ contact: p.contact, landing: p.landing, outward: p.outward }]
        : [];
    });
  };

  const routePass = (
    mode: RoutingPassV2,
    reverseSignals = false,
    crossingLast?: Set<string>,
  ) =>
    runNegotiatedRoutingPass(
      ir,
      candidate,
      obstacles,
      gridGraph,
      edgeTable,
      netList,
      termsOf,
      crossingLast
        ? {
            ...options,
            search: {
              seed: 1,
              evaluations: 24,
              ...options.search,
              ...(options.search?.deadline !== undefined
                ? {
                    deadline: Math.min(
                      options.search.deadline,
                      Date.now() + 40,
                    ),
                  }
                : {}),
            },
          }
        : options,
      mode,
      routeHere,
      (...args) => straightenNetPolylines(...args, ir.grid),
      reverseSignals,
      crossingLast,
    );
  const base = tryAlternateNetOrderV2(
    routePass("graph"),
    () => routePass("graph", true),
    netList.filter((net) => !net.isRail).length,
    ir.grid,
    options,
    (best) => {
      const crossingLast = new Set(best.crossingNetIds());
      return crossingLast.size && crossingLast.size < netList.length
        ? routePass("graph", false, crossingLast)
        : best;
    },
  );
  const finish = (pass: typeof base) => pass.reduceCrossings(pass.polish());
  if (
    base.layout.unroutedNets.length === 0 &&
    base.layout.envelopeBreaches === 0 &&
    base.layout.crossings === 0
  ) {
    return finish(base);
  }

  if (!hasRoutingSearchTimeV2(options)) return base.layout;

  const hasMultiTermRail = netList.some((n) => n.isRail && !n.baseNetId);
  if (!hasMultiTermRail || ir.instances.size > 35) return finish(base);

  const betterPass = (a: typeof base, b: typeof base) =>
    pickBetterRoutedLayoutV2(a.layout, b.layout, ir.grid) === a.layout ? a : b;
  const best = betterPass(base, routePass("outer-trunk"));
  return finish(
    best.layout.railCrossings > 0 &&
      hasRoutingSearchTimeV2(options) &&
      !netList.some((n) => n.baseNetId)
      ? betterPass(best, routePass("rail-first"))
      : best,
  );
}
