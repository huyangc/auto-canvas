import { compareIds } from "../recognize.js";
import type { Point } from "@icm/model";
import type {
  CongestionMap,
  ObstacleModel,
  RoutingGrid,
} from "./router-grid.js";
import type { CompiledCircuitIR } from "./types.js";

type Zone = {
  net: string;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
};
export type CrossingExemptionV2 = { net: string; vertex: number };

export function crossCoupledZonesV2(
  ir: CompiledCircuitIR,
  obstacles: ObstacleModel,
) {
  const zones = new Map<string, Zone[]>();
  const pin = (id: string, name: string) =>
    obstacles.pins.find(
      ({ instanceId, pinName }) => instanceId === id && pinName === name,
    );
  const grid = ir.grid;
  for (const [a, b] of ir.crossCoupledPairs) {
    const ca = ir.instances.get(a)?.channel;
    const cb = ir.instances.get(b)?.channel;
    if (!ca || !cb) continue;
    const ga = pin(a, ca.gate);
    const gb = pin(b, cb.gate);
    const da = pin(a, ca.drain);
    const db = pin(b, cb.drain);
    if (
      !ga ||
      !gb ||
      !da ||
      !db ||
      !ga.netId ||
      !gb.netId ||
      ga.netId !== db.netId ||
      gb.netId !== da.netId ||
      ga.netId === gb.netId ||
      Math.abs(ga.contact.x - gb.contact.x) > 16 * grid ||
      Math.abs(ga.contact.y - gb.contact.y) > 6 * grid
    )
      continue;
    // A two-terminal tree has a unique gate-to-drain path. For a tapped
    // tree the exact evaluator must establish which branch actually crosses.
    const eligible = (net: string) => {
      const compiled = ir.nets.get(net);
      return compiled && !compiled.isRail && compiled.terminals.length === 2;
    };
    if (!eligible(ga.netId) || !eligible(gb.netId)) continue;
    const xs = [ga, gb, da, db].map(({ contact }) => contact.x);
    const ys = [ga, gb, da, db].map(({ contact }) => contact.y);
    for (const [net, peer] of [
      [ga.netId, gb.netId],
      [gb.netId, ga.netId],
    ] as const) {
      const list = zones.get(net) ?? [];
      list.push({
        net: peer,
        minX: Math.min(...xs) - 2 * grid,
        maxX: Math.max(...xs) + 2 * grid,
        minY: Math.min(...ys) - 2 * grid,
        maxY: Math.max(...ys) + 2 * grid,
      });
      zones.set(net, list);
    }
  }
  return zones;
}

const inside = (zone: Zone, x: number, y: number) =>
  x >= zone.minX && x <= zone.maxX && y >= zone.minY && y <= zone.maxY;

export function crossCoupledVertexV2(
  zones: readonly Zone[] | undefined,
  graph: RoutingGrid,
  congestion: CongestionMap,
): CrossingExemptionV2 | undefined {
  let best: CrossingExemptionV2 | undefined;
  let closest = Infinity;
  for (const zone of zones ?? []) {
    const footprint = congestion.footprints.get(zone.net);
    if (!footprint) continue;
    const cx = (zone.minX + zone.maxX) / 2;
    const cy = (zone.minY + zone.maxY) / 2;
    for (const vertex of [...footprint.horiz, ...footprint.vert]) {
      const x = graph.xs[vertex % graph.xs.length]!;
      const y = graph.ys[Math.floor(vertex / graph.xs.length)]!;
      if (!inside(zone, x, y)) continue;
      const distance = Math.abs(x - cx) + Math.abs(y - cy);
      if (distance < closest) {
        best = { net: zone.net, vertex };
        closest = distance;
      }
    }
  }
  return best;
}

/**
 * Symmetric rail-aware crossing charge at vertex `vk` when net `netId` crosses
 * perpendicular foreign nets already present in `otherPass`.
 */
export function computeSymmetricCrossingCost(
  netId: string,
  isRail: boolean,
  vk: number,
  otherPass: ReadonlySet<string> | undefined,
  congestion: CongestionMap,
  gridSize: number,
  presentFactor: number,
  polish = false,
  exempt?: CrossingExemptionV2,
  railToSignalFactor = 1,
): number {
  if (!otherPass || otherPass.size === 0) return 0;
  const hist = congestion.crossHistory.get(vk) ?? 1;
  let total = 0;
  for (const otherNetId of otherPass) {
    if (
      otherNetId === netId ||
      (exempt?.vertex === vk && exempt.net === otherNetId)
    )
      continue;
    const otherIsRail = congestion.railNets.has(otherNetId);
    const pairHasRail = isRail || otherIsRail;
    const factor = isRail && !otherIsRail ? railToSignalFactor : 1;
    if (polish) {
      total += ((pairHasRail ? 1_440 : 840) / 2.5) * gridSize * factor;
      if (congestion.dotNear?.get(vk)?.has(otherNetId)) {
        total += (300 / 2.5) * gridSize;
      }
      continue;
    }
    if (!pairHasRail) {
      total += 72 * gridSize * (presentFactor <= 0.5 ? 1 : 1.35);
      continue;
    }
    total +=
      Math.max(50, congestion.railCrossingCost) *
      gridSize *
      (presentFactor <= 0.5 ? 1 : 1.45) *
      hist *
      factor;
  }
  return total;
}

type CrossingSegment = {
  netId: string;
  routeId?: string;
  a: Point;
  b: Point;
  isRail: boolean;
};

export function countSegmentCrossingsV2(
  segments: readonly CrossingSegment[],
  zones: ReturnType<typeof crossCoupledZonesV2>,
  record?: (a: string, b: string, point: string) => void,
) {
  const side = (p: Point, q: Point, r: Point) =>
    (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const seenCross = new Set<string>();
  const seenRailCross = new Set<string>();
  const used = new Set<Zone>();
  for (let i = 0; i < segments.length; i++) {
    const s1 = segments[i]!;
    for (let j = i + 1; j < segments.length; j++) {
      const s2 = segments[j]!;
      if (
        s1.netId === s2.netId ||
        side(s1.a, s1.b, s2.a) * side(s1.a, s1.b, s2.b) >= 0 ||
        side(s2.a, s2.b, s1.a) * side(s2.a, s2.b, s1.b) >= 0
      )
        continue;
      const dx = s1.b.x - s1.a.x;
      const dy = s1.b.y - s1.a.y;
      const ex = s2.b.x - s2.a.x;
      const ey = s2.b.y - s2.a.y;
      const t =
        ((s2.a.x - s1.a.x) * ey - (s2.a.y - s1.a.y) * ex) / (dx * ey - dy * ex);
      const x = s1.a.x + t * dx;
      const y = s1.a.y + t * dy;
      const rail = s1.isRail || s2.isRail;
      const zone =
        !rail &&
        zones
          .get(s1.netId)
          ?.find(
            (entry) =>
              entry.net === s2.netId && !used.has(entry) && inside(entry, x, y),
          );
      if (zone) {
        used.add(zone);
        const reflected = zones
          .get(s2.netId)
          ?.find(({ net }) => net === s1.netId);
        if (reflected) used.add(reflected);
        continue;
      }
      const key = `${x.toFixed(3)},${y.toFixed(3)}`;
      seenCross.add(key);
      if (rail) seenRailCross.add(key);
      record?.(s1.routeId ?? s1.netId, s2.routeId ?? s2.netId, key);
    }
  }
  return { crossings: seenCross.size, railCrossings: seenRailCross.size };
}

export function crossingNetIdsV2(
  routes: ReadonlyMap<string, Point[][]>,
  congestion: CongestionMap,
  zones: ReturnType<typeof crossCoupledZonesV2>,
): string[] {
  const segments: CrossingSegment[] = [];
  for (const [routeId, paths] of routes) {
    const netId = congestion.localRailBases.get(routeId) ?? routeId;
    const isRail = congestion.railNets.has(routeId);
    for (const path of paths) {
      for (let i = 1; i < path.length; i++) {
        segments.push({ netId, routeId, isRail, a: path[i - 1]!, b: path[i]! });
      }
    }
  }
  const counts = new Map<string, Set<string>>();
  countSegmentCrossingsV2(segments, zones, (a, b, point) => {
    for (const id of [a, b]) {
      const hits = counts.get(id) ?? new Set<string>();
      hits.add(point);
      counts.set(id, hits);
    }
  });
  return [...counts]
    .sort(([a, x], [b, y]) => y.size - x.size || compareIds(a, b))
    .slice(0, 16)
    .map(([id]) => id);
}
