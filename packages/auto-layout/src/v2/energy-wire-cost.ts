import { plannedGeometry } from "../planning-reuse.js";
import {
  resolveEndpointConnection,
  type visibleInstanceBounds,
} from "@icm/derived";
import {
  routeEnd,
  type RouteEndpoint,
  type SchematicDocument,
} from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { pinExit, pinPoints } from "../geometry.js";
import { devicePins } from "../placement-connectivity.js";
import type { Point } from "@icm/model";
import {
  buildMergedNetWires,
  deduplicatedBaseNetWireLengths,
  type RouteGeometryPair,
} from "./energy-wire-merge.js";

const pointDistance = (a: Point, b: Point) =>
  Math.abs(a.x - b.x) + Math.abs(a.y - b.y);

function manhattanMstLength(points: Point[]): number {
  if (points.length < 2) return 0;
  const best = points.map(() => Infinity);
  best[0] = 0;
  const used = new Set<number>();
  let total = 0;
  while (used.size < points.length) {
    let next = -1;
    for (let i = 0; i < points.length; i++) {
      if (!used.has(i) && (next < 0 || best[i]! < best[next]!)) next = i;
    }
    if (next < 0) break;
    total += best[next]!;
    used.add(next);
    for (let i = 0; i < points.length; i++) {
      if (!used.has(i)) {
        best[i] = Math.min(best[i]!, pointDistance(points[next]!, points[i]!));
      }
    }
  }
  return total;
}

export function normalizedWireDetourV2(
  routePairs: RouteGeometryPair[],
  baseNetPinPoints: ReadonlyMap<string, Point[]>,
  grid: number,
): number {
  const netLengths = deduplicatedBaseNetWireLengths(routePairs);
  let normalizedDetour = 0;
  for (const [net, actualLen] of netLengths) {
    const pts = baseNetPinPoints.get(net) ?? [];
    if (pts.length >= 2) {
      const mst = manhattanMstLength(pts);
      const denom = Math.max(2 * grid, mst);
      normalizedDetour += Math.max(0, actualLen / denom - 1);
    } else if (actualLen > 0) {
      normalizedDetour += Math.max(0, actualLen / (4 * grid) - 1);
    }
  }
  return normalizedDetour;
}

function segmentLengthOutsideBox(
  from: Point,
  to: Point,
  bx0: number,
  bx1: number,
  by0: number,
  by1: number,
): number {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const segLen = Math.hypot(dx, dy);
  if (segLen <= 1e-9) return 0;
  let enter = 0;
  let exit = 1;
  for (const [slope, offset] of [
    [-dx, from.x - bx0],
    [dx, bx1 - from.x],
    [-dy, from.y - by0],
    [dy, by1 - from.y],
  ] as const) {
    if (slope === 0) {
      if (offset < -1e-9) return segLen;
    } else if (slope < 0) {
      enter = Math.max(enter, offset / slope);
    } else {
      exit = Math.min(exit, offset / slope);
    }
    if (enter > exit) return segLen;
  }
  return segLen * (1 - Math.max(0, exit - enter));
}

/**
 * Total deduplicated non-rail signal wire length (in grid units) lying outside
 * the terminal corridor, with body clearance for local feedback detours.
 */
export function outOfCorridorGridsV2(
  routePairs: readonly RouteGeometryPair[],
  baseNetPinPoints: ReadonlyMap<string, Point[]>,
  effectiveRails: ReadonlyMap<string, "supply" | "ground">,
  grid: number,
  baseNetPinOwners: ReadonlyMap<string, readonly string[]>,
  boxes: ReturnType<typeof visibleInstanceBounds>,
  feedbackNets: ReadonlySet<string>,
): number {
  const g = Math.max(1, grid);
  const railBaseNets = new Set<string>();
  const feedbackBaseNets = new Set<string>();
  for (const rp of routePairs) {
    if (feedbackNets.has(rp.logicalNet)) feedbackBaseNets.add(rp.netId);
    if (effectiveRails.has(rp.logicalNet) || effectiveRails.has(rp.netId)) {
      railBaseNets.add(rp.netId);
    }
  }
  const merged = buildMergedNetWires(routePairs, "base");
  const bodyBounds = new Map(boxes.map(({ id, bounds }) => [id, bounds]));
  let outGrids = 0;
  for (const [baseNet, wires] of merged) {
    if (railBaseNets.has(baseNet)) continue;
    const pts = baseNetPinPoints.get(baseNet);
    if (!pts || pts.length < 2) continue;
    let bx0 = Infinity;
    let bx1 = -Infinity;
    let by0 = Infinity;
    let by1 = -Infinity;
    for (const p of pts) {
      if (p.x < bx0) bx0 = p.x;
      if (p.x > bx1) bx1 = p.x;
      if (p.y < by0) by0 = p.y;
      if (p.y > by1) by1 = p.y;
    }
    const padX = (bx1 - bx0 < 2 * g ? 4 : 2) * g;
    const padY = (by1 - by0 < 2 * g ? 5 : 2) * g;
    bx0 -= padX;
    bx1 += padX;
    by0 -= padY;
    by1 += padY;
    const owners = baseNetPinOwners.get(baseNet);
    const deviceIds = new Set(owners);
    if (
      (owners && owners.length >= 2 && deviceIds.size === 1) ||
      feedbackBaseNets.has(baseNet)
    ) {
      for (const id of deviceIds) {
        const body = bodyBounds.get(id);
        if (!body) continue;
        bx0 = Math.min(bx0, body.x - 2 * g);
        bx1 = Math.max(bx1, body.x + body.width + 2 * g);
        by0 = Math.min(by0, body.y - 2 * g);
        by1 = Math.max(by1, body.y + body.height + 2 * g);
      }
    }
    let outsideLen = 0;
    for (const h of wires.horiz) {
      outsideLen += segmentLengthOutsideBox(
        { x: h.lo, y: h.line },
        { x: h.hi, y: h.line },
        bx0,
        bx1,
        by0,
        by1,
      );
    }
    for (const v of wires.vert) {
      outsideLen += segmentLengthOutsideBox(
        { x: v.line, y: v.lo },
        { x: v.line, y: v.hi },
        bx0,
        bx1,
        by0,
        by1,
      );
    }
    for (const d of wires.diag) {
      outsideLen += segmentLengthOutsideBox(d.from, d.to, bx0, bx1, by0, by1);
    }
    outGrids += outsideLen / g;
  }
  return outGrids;
}

export function countPinDeparturesV2(
  document: SchematicDocument,
  resolver: SymbolResolver,
) {
  const byId = new Map(document.instances.map((i) => [i.id, i]));
  const pinPointSet = new Map<string, number>();
  for (const p of pinPoints(document, resolver)) {
    const key = `${p.point.x},${p.point.y}`;
    pinPointSet.set(key, (pinPointSet.get(key) ?? 0) + 1);
  }
  let sideways = 0;
  const tangential = new Set<string>();
  const checkEndpoint = (
    endpoint: RouteEndpoint,
    centerline: readonly Point[],
    fromStart: boolean,
  ) => {
    if (endpoint.kind !== "terminal" || centerline.length < 2) return;
    const instance = byId.get(endpoint.instanceId);
    if (!instance?.placement) return;
    const pin = devicePins(instance, resolver).find(
      (p) => p.name === endpoint.pinName,
    );
    if (!pin) return;
    const resolved = resolveEndpointConnection(document, resolver, endpoint);
    if (!resolved) return;
    const contactKey = `${Math.round(resolved.contactPoint.x)},${Math.round(resolved.contactPoint.y)}`;
    if ((pinPointSet.get(contactKey) ?? 0) > 1) return;
    const outward = pinExit(pin, instance.placement);
    const ordered = fromStart ? centerline : [...centerline].reverse();
    const hasNeck =
      resolved.contactPoint.x !== resolved.gridLanding.x ||
      resolved.contactPoint.y !== resolved.gridLanding.y;
    const startIdx =
      ordered.length > 2 &&
      Math.hypot(
        ordered[0]!.x - resolved.contactPoint.x,
        ordered[0]!.y - resolved.contactPoint.y,
      ) < 1e-3 &&
      Math.hypot(
        ordered[1]!.x - resolved.gridLanding.x,
        ordered[1]!.y - resolved.gridLanding.y,
      ) < 1e-3 &&
      hasNeck
        ? 1
        : 0;
    const origin = ordered[startIdx];
    const next = ordered[startIdx + 1];
    if (!origin || !next) return;
    const dx = next.x - origin.x;
    const dy = next.y - origin.y;
    if (dx === 0 && dy === 0) return;
    const backward = dx * outward.x + dy * outward.y < 0;
    if (
      backward ||
      (hasNeck && (Math.sign(dx) !== outward.x || Math.sign(dy) !== outward.y))
    ) {
      sideways++;
    } else if (!hasNeck && dx * outward.x + dy * outward.y === 0) {
      tangential.add(`${endpoint.instanceId}:${endpoint.pinName}`);
    }
  };
  for (const route of document.routes) {
    const centerline = plannedGeometry(document, resolver, route)?.centerline;
    if (!centerline || centerline.length < 2) continue;
    checkEndpoint(route.start, centerline, true);
    checkEndpoint(routeEnd(route), centerline, false);
  }
  return { sideways, tangential: tangential.size };
}

/** Canonical documents represent authored open ends as leaf junctions. */
export function addOpenLeadPointsV2(
  document: SchematicDocument,
  pointsByBaseNet: Map<string, Point[]>,
  routes: readonly RouteGeometryPair[],
) {
  const degrees = new Map<string, number>();
  const add = (net: string, point: Point) => {
    const points = pointsByBaseNet.get(net) ?? [];
    points.push(point);
    pointsByBaseNet.set(net, points);
  };
  for (const route of document.routes) {
    for (const endpoint of [route.start, routeEnd(route)] as (
      RouteEndpoint | { kind: "point"; position: Point }
    )[]) {
      if (endpoint.kind === "junction") {
        degrees.set(
          endpoint.junctionId,
          (degrees.get(endpoint.junctionId) ?? 0) + 1,
        );
      } else if (endpoint.kind === "point") {
        add(route.netId, endpoint.position);
      }
    }
  }
  // A canonical leaf endpoint can also lie on the interior of continuous
  // wire geometry (for example a redundant overlaid route). That is not an
  // open lead and must not enlarge the corridor.
  const byNet = buildMergedNetWires(routes, "base");
  for (const junction of document.junctions) {
    if (degrees.get(junction.id) !== 1) continue;
    const { x, y } = junction.position;
    const wires = byNet.get(junction.netId);
    if (
      wires?.horiz.some((seg) => seg.line === y && seg.lo < x && x < seg.hi) ||
      wires?.vert.some((seg) => seg.line === x && seg.lo < y && y < seg.hi)
    )
      continue;
    add(junction.netId, junction.position);
  }
}
