import {
  countSegmentCrossingsV2,
  crossCoupledZonesV2,
} from "./router-crossings.js";
import type { DerivedRect, Point } from "@icm/model";
import {
  countHorizontalBreachesV2,
  includeRailY,
  routingPortExteriorsV2,
  signalEnvelopeV2,
  signalLimitsV2,
  type PortExteriorV2,
  type SignalEnvelopeV2,
} from "./energy-envelope.js";
import type { SymbolResolver } from "@icm/symbols";
import { canTurnAtTip, leavesPinInk } from "./router-pin-exits.js";
import { draftingBounds } from "../geometry.js";
import type {
  CompiledCircuitIR,
  PlacementCandidateV2,
  RoutedNetResultV2,
} from "./types.js";

export interface ObstacleModel {
  bodies: {
    instanceId: string;
    ink: DerivedRect;
    hit: DerivedRect;
    strokes: readonly (readonly [Point, Point])[];
  }[];
  pins: {
    instanceId: string;
    pinName: string;
    netId: string | undefined;
    contact: Point;
    landing: Point;
    outward: Point;
  }[];
  labelBoxes: DerivedRect[];
  draftingBoxes: DerivedRect[];
  foreignPortExteriors: (baseNetId: string) => PortExteriorV2[];
}

export function routingEnvelopeV2(
  ir: CompiledCircuitIR,
  obstacles: ObstacleModel,
): SignalEnvelopeV2 {
  const rails = { ceiling: Infinity, floor: -Infinity };
  for (const { instanceId, ink } of obstacles.bodies) {
    const kind = ir.instances.get(instanceId)?.kind;
    includeRailY(
      rails,
      kind === "vdd" ? "supply" : kind === "ground" ? "ground" : undefined,
      ink.y,
      ink.y + ink.height,
    );
  }
  for (const pin of obstacles.pins) {
    const kind = ir.instances.get(pin.instanceId)?.kind;
    const role = pin.netId ? ir.effectiveRails.get(pin.netId) : undefined;
    includeRailY(
      rails,
      role ??
        (kind === "vdd" ? "supply" : kind === "ground" ? "ground" : undefined),
      pin.landing.y,
    );
  }
  return rails;
}

export interface RoutingGrid {
  xs: number[];
  ys: number[];
  xIdx: ReadonlyMap<number, number>;
  yIdx: ReadonlyMap<number, number>;
}

export interface StaticEdgeTable {
  W: number;
  H: number;
  hCount: number;
  totalEdges: number;
  hardInkBlocked: Uint8Array;
  softPenalty: Float32Array;
  hitBodies: (number[] | undefined)[];
  pinHits: (number[] | undefined)[];
}

export function unitEdgeId(
  horiz: boolean,
  lineIdx: number,
  stepIdx: number,
  W: number,
  H: number,
): number {
  return horiz
    ? lineIdx * (W - 1) + stepIdx
    : (W - 1) * H + lineIdx * (H - 1) + stepIdx;
}

function pointOnSegment(p: Point, a: Point, b: Point, eps = 1e-3): boolean {
  const minX = Math.min(a.x, b.x) - eps;
  const maxX = Math.max(a.x, b.x) + eps;
  const minY = Math.min(a.y, b.y) - eps;
  const maxY = Math.max(a.y, b.y) + eps;
  if (p.x < minX || p.x > maxX || p.y < minY || p.y > maxY) return false;
  const cross = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
  return (
    Math.abs(cross) <= eps * (Math.abs(b.x - a.x) + Math.abs(b.y - a.y) + 1)
  );
}

function segmentEntersRect(
  a: Point,
  b: Point,
  rect: DerivedRect,
  inset = 1 + 1e-3,
): boolean {
  const minX = rect.x + inset;
  const maxX = rect.x + rect.width - inset;
  const minY = rect.y + inset;
  const maxY = rect.y + rect.height - inset;
  if (minX >= maxX || minY >= maxY) return false;
  let low = 0;
  let high = 1;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  for (const [p, q] of [
    [-dx, a.x - minX],
    [dx, maxX - a.x],
    [-dy, a.y - minY],
    [dy, maxY - a.y],
  ] as const) {
    if (Math.abs(p) < 1e-9) {
      if (q <= 0) return false;
    } else {
      const t = q / p;
      if (p < 0) low = Math.max(low, t);
      else high = Math.min(high, t);
      if (low >= high) return false;
    }
  }
  return high > low + 1e-6;
}

function segmentsCollinearOverlap(
  a: Point,
  b: Point,
  c: Point,
  d: Point,
  eps = 1e-3,
): boolean {
  const horizA = Math.abs(a.y - b.y) < eps;
  const horizC = Math.abs(c.y - d.y) < eps;
  if (horizA && horizC) {
    if (Math.abs(a.y - c.y) > eps) return false;
    return (
      Math.min(Math.max(a.x, b.x), Math.max(c.x, d.x)) -
        Math.max(Math.min(a.x, b.x), Math.min(c.x, d.x)) >
      eps
    );
  }
  const vertA = Math.abs(a.x - b.x) < eps;
  const vertC = Math.abs(c.x - d.x) < eps;
  if (vertA && vertC) {
    if (Math.abs(a.x - c.x) > eps) return false;
    return (
      Math.min(Math.max(a.y, b.y), Math.max(c.y, d.y)) -
        Math.max(Math.min(a.y, b.y), Math.min(c.y, d.y)) >
      eps
    );
  }
  return false;
}

function segmentTouchesStroke(
  a: Point,
  b: Point,
  s0: Point,
  s1: Point,
  ownPins: readonly Point[],
): boolean {
  if (segmentsCollinearOverlap(a, b, s0, s1)) return true;
  const horizA = a.y === b.y;
  const horizS = Math.abs(s0.y - s1.y) < 1e-3;
  if (horizA === horizS) {
    if (horizA && Math.abs(a.y - s0.y) < 1e-3) {
      const minA = Math.min(a.x, b.x);
      const maxA = Math.max(a.x, b.x);
      const minS = Math.min(s0.x, s1.x);
      const maxS = Math.max(s0.x, s1.x);
      const touch = Math.max(minA, minS);
      if (Math.abs(Math.min(maxA, maxS) - touch) < 1e-3) {
        const pt = { x: touch, y: a.y };
        if (
          !ownPins.some((op) => Math.hypot(op.x - pt.x, op.y - pt.y) < 1e-2)
        ) {
          return true;
        }
      }
    }
    return false;
  }
  const h = horizA ? [a, b] : [s0, s1];
  const v = horizA ? [s0, s1] : [a, b];
  const ix = v[0]!.x;
  const iy = h[0]!.y;
  const onH =
    ix >= Math.min(h[0]!.x, h[1]!.x) - 1e-3 &&
    ix <= Math.max(h[0]!.x, h[1]!.x) + 1e-3;
  const onV =
    iy >= Math.min(v[0]!.y, v[1]!.y) - 1e-3 &&
    iy <= Math.max(v[0]!.y, v[1]!.y) + 1e-3;
  if (!onH || !onV) return false;
  if (ownPins.some((op) => Math.hypot(op.x - ix, op.y - iy) < 1e-2)) {
    return false;
  }
  return true;
}

export function buildObstacleModel(
  ir: CompiledCircuitIR,
  candidate: PlacementCandidateV2,
  resolver: SymbolResolver,
): ObstacleModel {
  const bodies: ObstacleModel["bodies"] = [];
  const pins: ObstacleModel["pins"] = [];

  for (const [id, placement] of candidate.placements) {
    const inst = ir.instances.get(id);
    if (!inst) continue;
    const pose =
      inst.poses.find(
        (p) =>
          p.rotation === placement.rotation && p.mirror === placement.mirror,
      ) ?? inst.poses[0];
    if (!pose) continue;
    const tx = placement.position.x;
    const ty = placement.position.y;
    bodies.push({
      instanceId: id,
      ink: {
        x: pose.inkBounds.x + tx,
        y: pose.inkBounds.y + ty,
        width: pose.inkBounds.width,
        height: pose.inkBounds.height,
      },
      hit: {
        x: pose.hitBounds.x + tx,
        y: pose.hitBounds.y + ty,
        width: pose.hitBounds.width,
        height: pose.hitBounds.height,
      },
      strokes: pose.strokes.map(([p0, p1]) => [
        { x: p0.x + tx, y: p0.y + ty },
        { x: p1.x + tx, y: p1.y + ty },
      ]),
    });
    for (const [pinName, off] of pose.pinOffsets) {
      if (!off.visible) continue;
      pins.push({
        instanceId: id,
        pinName,
        netId: ir.roles.pinNet(id, pinName),
        contact: { x: off.contact.x + tx, y: off.contact.y + ty },
        landing: { x: off.landing.x + tx, y: off.landing.y + ty },
        outward: off.outward,
      });
    }
  }

  const draftingBoxes = ir.cleaned.drafting?.objects.length
    ? draftingBounds(ir.cleaned, resolver).map((b) => b.bounds)
    : [];

  const portExteriors = routingPortExteriorsV2(ir, pins);

  return {
    bodies,
    pins,
    labelBoxes: candidate.reservedLabelBoxes,
    draftingBoxes,
    foreignPortExteriors: (baseNetId) =>
      portExteriors.filter(
        ({ logicalNet }) =>
          logicalNet !== (ir.nets.get(baseNetId)?.logicalNetId ?? baseNetId),
      ),
  };
}

export function buildRoutingGrid(
  ir: CompiledCircuitIR,
  obstacles: ObstacleModel,
  maxTracksPerAxis = 400,
  extraPoints?: readonly Point[],
): RoutingGrid {
  const grid = ir.grid;
  const snap = (v: number) => Math.round(v / grid) * grid;
  const xsSet = new Set<number>();
  const ysSet = new Set<number>();

  for (const pt of extraPoints ?? []) {
    xsSet.add(pt.x);
    ysSet.add(pt.y);
  }

  for (const p of obstacles.pins) {
    xsSet.add(p.landing.x);
    ysSet.add(p.landing.y);
    xsSet.add(snap(p.landing.x + p.outward.x * grid));
    ysSet.add(snap(p.landing.y + p.outward.y * grid));
    xsSet.add(snap(p.landing.x + p.outward.x * 2 * grid));
    ysSet.add(snap(p.landing.y + p.outward.y * 2 * grid));
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const b of obstacles.bodies) {
    const x0 = snap(b.hit.x) - grid;
    const x1 = snap(b.hit.x + b.hit.width) + grid;
    const y0 = snap(b.hit.y) - grid;
    const y1 = snap(b.hit.y + b.hit.height) + grid;
    xsSet.add(x0);
    xsSet.add(x1);
    ysSet.add(y0);
    ysSet.add(y1);
    minX = Math.min(minX, x0);
    maxX = Math.max(maxX, x1);
    minY = Math.min(minY, y0);
    maxY = Math.max(maxY, y1);
  }
  let outerMinY = minY;
  let outerMaxY = maxY;
  for (const lb of obstacles.labelBoxes) {
    outerMinY = Math.min(outerMinY, snap(lb.y) - grid);
    outerMaxY = Math.max(outerMaxY, snap(lb.y + lb.height) + grid);
  }
  if (!Number.isFinite(minX)) {
    minX = 0;
    maxX = 100;
    minY = 0;
    maxY = 100;
    outerMinY = 0;
    outerMaxY = 100;
  }

  for (let k = 1; k <= 6; k++) {
    xsSet.add(minX - k * grid);
    xsSet.add(maxX + k * grid);
    ysSet.add(minY - k * grid);
    ysSet.add(maxY + k * grid);
  }
  const outerPinYs = new Set<number>();
  for (let k = 2; k <= 5; k++) {
    const topY = outerMinY - k * grid;
    const botY = outerMaxY + k * grid;
    ysSet.add(topY);
    ysSet.add(botY);
    outerPinYs.add(topY);
    outerPinYs.add(botY);
  }

  const fillCorridors = (set: Set<number>) => {
    const sorted = [...set].sort((a, b) => a - b);
    for (let i = 1; i < sorted.length; i++) {
      const span = sorted[i]! - sorted[i - 1]!;
      if (span <= grid) continue;
      const steps = Math.floor(span / grid);
      const stride = steps > 10 ? Math.ceil(steps / 8) : 1;
      for (let s = stride; s < steps; s += stride) {
        set.add(sorted[i - 1]! + s * grid);
      }
    }
  };
  fillCorridors(xsSet);
  fillCorridors(ysSet);

  const compress = (set: Set<number>, pinVals: Set<number>) => {
    const arr = [...set].sort((a, b) => a - b);
    if (arr.length <= maxTracksPerAxis) return arr;
    const kept = new Set<number>(pinVals);
    const step = arr.length / maxTracksPerAxis;
    for (let i = 0; i < arr.length; i++) {
      if (kept.size >= maxTracksPerAxis) break;
      const idx = Math.min(arr.length - 1, Math.floor(i * step));
      kept.add(arr[idx]!);
    }
    return [...kept].sort((a, b) => a - b);
  };

  const pinXs = new Set([
    ...obstacles.pins.map((p) => p.landing.x),
    ...(extraPoints ?? []).map((p) => p.x),
  ]);
  const pinYs = new Set([
    ...obstacles.pins.map((p) => p.landing.y),
    ...outerPinYs,
    ...(extraPoints ?? []).map((p) => p.y),
  ]);
  const xs = compress(xsSet, pinXs);
  const ys = compress(ysSet, pinYs);
  const xIdx = new Map(xs.map((x, i) => [x, i]));
  const yIdx = new Map(ys.map((y, i) => [y, i]));
  return { xs, ys, xIdx, yIdx };
}

function lowerBound(arr: readonly number[], target: number): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid]! < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Precompute static body ink blocks, body/stroke hit candidates, pin touches,
 * and soft label/drafting penalties per routing grid unit edge for O(1) A* clearance.
 */
export function buildStaticEdgeTable(
  gridGraph: RoutingGrid,
  obstacles: ObstacleModel,
  gridSize: number,
): StaticEdgeTable {
  const { xs, ys } = gridGraph;
  const W = xs.length;
  const H = ys.length;
  const hCount = Math.max(0, (W - 1) * H);
  const vCount = Math.max(0, W * (H - 1));
  const totalEdges = hCount + vCount;
  const hardInkBlocked = new Uint8Array(totalEdges);
  const softPenalty = new Float32Array(totalEdges);
  const hitBodies: (number[] | undefined)[] = new Array(totalEdges);
  const pinHits: (number[] | undefined)[] = new Array(totalEdges);

  const rangeIndices = (
    arr: readonly number[],
    minVal: number,
    maxVal: number,
  ) => {
    const start = Math.max(0, lowerBound(arr, minVal) - 1);
    const end = Math.min(arr.length - 1, lowerBound(arr, maxVal) + 1);
    return [start, end] as const;
  };

  const visitBoxEdges = (
    box: DerivedRect,
    pad: number,
    onEdge: (eId: number, p0: Point, p1: Point) => void,
  ) => {
    const [ix0, ix1] = rangeIndices(xs, box.x - pad, box.x + box.width + pad);
    const [iy0, iy1] = rangeIndices(ys, box.y - pad, box.y + box.height + pad);
    for (let iy = iy0; iy <= iy1; iy++) {
      const y = ys[iy]!;
      for (let ix = ix0; ix < Math.min(W - 1, ix1 + 1); ix++) {
        onEdge(
          unitEdgeId(true, iy, ix, W, H),
          { x: xs[ix]!, y },
          { x: xs[ix + 1]!, y },
        );
      }
    }
    for (let ix = ix0; ix <= ix1; ix++) {
      const x = xs[ix]!;
      for (let iy = iy0; iy < Math.min(H - 1, iy1 + 1); iy++) {
        onEdge(
          unitEdgeId(false, ix, iy, W, H),
          { x, y: ys[iy]! },
          { x, y: ys[iy + 1]! },
        );
      }
    }
  };

  const pinsByBody = new Map<string, ObstacleModel["pins"]>();
  for (const pin of obstacles.pins) {
    const bodyPins = pinsByBody.get(pin.instanceId) ?? [];
    bodyPins.push(pin);
    pinsByBody.set(pin.instanceId, bodyPins);
  }

  obstacles.bodies.forEach((body, bIdx) => {
    const bBox: DerivedRect = {
      x: Math.min(body.ink.x, body.hit.x),
      y: Math.min(body.ink.y, body.hit.y),
      width:
        Math.max(body.ink.x + body.ink.width, body.hit.x + body.hit.width) -
        Math.min(body.ink.x, body.hit.x),
      height:
        Math.max(body.ink.y + body.ink.height, body.hit.y + body.hit.height) -
        Math.min(body.ink.y, body.hit.y),
    };
    visitBoxEdges(bBox, 2, (eId, p0, p1) => {
      if (hardInkBlocked[eId]) return;
      // Curved artwork can project past the contact elsewhere in its bounding
      // box. Permit the terminal's own short outward escape, with stroke and
      // foreign-body clearance still checked independently.
      if (
        segmentEntersRect(p0, p1, body.ink, 1e-3) &&
        !leavesPinInk(
          body.ink,
          pinsByBody.get(body.instanceId),
          p0,
          p1,
          gridSize,
        ) &&
        !leavesPinInk(
          body.ink,
          pinsByBody.get(body.instanceId),
          p1,
          p0,
          gridSize,
        )
      ) {
        hardInkBlocked[eId] = 1;
        return;
      }
      if (
        segmentEntersRect(p0, p1, body.hit, 1 + 1e-3) ||
        body.strokes.some(
          ([s0, s1]) =>
            Math.max(p0.x, p1.x) >= Math.min(s0.x, s1.x) - 1 &&
            Math.min(p0.x, p1.x) <= Math.max(s0.x, s1.x) + 1 &&
            Math.max(p0.y, p1.y) >= Math.min(s0.y, s1.y) - 1 &&
            Math.min(p0.y, p1.y) <= Math.max(s0.y, s1.y) + 1,
        )
      ) {
        let list = hitBodies[eId];
        if (!list) {
          list = [];
          hitBodies[eId] = list;
        }
        list.push(bIdx);
      }
    });
  });

  obstacles.pins.forEach((pin, pIdx) => {
    for (const pt of [pin.contact, pin.landing]) {
      const box: DerivedRect = { x: pt.x, y: pt.y, width: 0, height: 0 };
      visitBoxEdges(box, 1, (eId, p0, p1) => {
        if (pointOnSegment(pt, p0, p1)) {
          let list = pinHits[eId];
          if (!list) {
            list = [];
            pinHits[eId] = list;
          }
          if (!list.includes(pIdx)) list.push(pIdx);
        }
      });
    }
  });

  for (const lb of obstacles.labelBoxes) {
    visitBoxEdges(lb, 1, (eId, p0, p1) => {
      if (segmentEntersRect(p0, p1, lb, 0)) softPenalty[eId]! += 6 * gridSize;
    });
  }
  for (const db of obstacles.draftingBoxes) {
    visitBoxEdges(db, 1, (eId, p0, p1) => {
      if (segmentEntersRect(p0, p1, db, 0)) softPenalty[eId]! += 20 * gridSize;
    });
  }

  return {
    W,
    H,
    hCount,
    totalEdges,
    hardInkBlocked,
    softPenalty,
    hitBodies,
    pinHits,
  };
}

export class MinHeap<T extends { f: number }> {
  private data: T[] = [];
  get size() {
    return this.data.length;
  }
  push(item: T) {
    const d = this.data;
    d.push(item);
    let i = d.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      const parent = d[p]!;
      if (parent.f <= item.f) break;
      d[i] = parent;
      i = p;
    }
    d[i] = item;
  }
  pop(): T | undefined {
    const d = this.data;
    if (!d.length) return undefined;
    const top = d[0]!;
    const last = d.pop()!;
    if (d.length) {
      // Lift children into the hole. Keep the left child on equal costs
      // and stop at a tie with the replacement, preserving route order.
      let i = 0;
      for (;;) {
        const left = i * 2 + 1;
        if (left >= d.length) break;
        const right = left + 1;
        let child = d[left]!.f < last.f ? left : i;
        const cost = child === i ? last.f : d[left]!.f;
        if (right < d.length && d[right]!.f < cost) child = right;
        if (child === i) break;
        d[i] = d[child]!;
        i = child;
      }
      d[i] = last;
    }
    return top;
  }
}

export function simplifyPolyline(pts: Point[]): Point[] {
  if (pts.length <= 2) return pts;
  const out: Point[] = [pts[0]!];
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i]!;
    const prev = out.at(-1)!;
    if (p.x === prev.x && p.y === prev.y) continue;
    if (out.length >= 2) {
      const pp = out.at(-2)!;
      if (
        (pp.x === prev.x && prev.x === p.x) ||
        (pp.y === prev.y && prev.y === p.y)
      ) {
        out[out.length - 1] = p;
        continue;
      }
    }
    out.push(p);
  }
  return out;
}

/** Convert a set of unit grid edges into simplified junction-split polylines. */
export function edgesToPolylines(
  edges: readonly { horiz: boolean; lineIdx: number; stepIdx: number }[],
  termVertKeys: ReadonlySet<number>,
  gridGraph: RoutingGrid,
): Point[][] {
  const { xs, ys } = gridGraph;
  const W = xs.length;
  const vKey = (ix: number, iy: number) => iy * W + ix;
  const adj = new Map<number, number[]>();
  const addAdj = (u: number, v: number) => {
    const list = adj.get(u) ?? [];
    if (!list.includes(v)) list.push(v);
    adj.set(u, list);
  };
  for (const e of edges) {
    const u = e.horiz ? vKey(e.stepIdx, e.lineIdx) : vKey(e.lineIdx, e.stepIdx);
    const v = e.horiz
      ? vKey(e.stepIdx + 1, e.lineIdx)
      : vKey(e.lineIdx, e.stepIdx + 1);
    addAdj(u, v);
    addAdj(v, u);
  }
  const graphNodes = new Set<number>(termVertKeys);
  for (const [vk, nbs] of adj) {
    if (nbs.length !== 2) graphNodes.add(vk);
  }
  const visitedEdges = new Set<string>();
  const uKey = (a: number, b: number) => (a < b ? `${a}-${b}` : `${b}-${a}`);
  const polylines: Point[][] = [];
  for (const startVk of [...graphNodes].sort((a, b) => a - b)) {
    for (const firstNb of adj.get(startVk) ?? []) {
      const ek0 = uKey(startVk, firstNb);
      if (visitedEdges.has(ek0)) continue;
      visitedEdges.add(ek0);
      const chain: Point[] = [
        { x: xs[startVk % W]!, y: ys[Math.floor(startVk / W)]! },
        { x: xs[firstNb % W]!, y: ys[Math.floor(firstNb / W)]! },
      ];
      let prevVk = startVk;
      let curVk = firstNb;
      while (!graphNodes.has(curVk)) {
        const nextVk = (adj.get(curVk) ?? []).find((n) => n !== prevVk);
        if (nextVk === undefined) break;
        const ek = uKey(curVk, nextVk);
        if (visitedEdges.has(ek)) break;
        visitedEdges.add(ek);
        chain.push({ x: xs[nextVk % W]!, y: ys[Math.floor(nextVk / W)]! });
        prevVk = curVk;
        curVk = nextVk;
      }
      polylines.push(simplifyPolyline(chain));
    }
  }
  return polylines;
}

export interface CongestionFootprint {
  edges: number[];
  horiz: number[];
  vert: number[];
  touch: number[];
  dotNear?: number[];
  parallelNear?: number[];
}

export interface CongestionMap {
  edges: (Set<string> | undefined)[];
  history: Float64Array;
  horizPass: Map<number, Set<string>>;
  vertPass: Map<number, Set<string>>;
  nodeTouch: Map<number, Set<string>>;
  footprints: Map<string, CongestionFootprint>;
  localRailBases: ReadonlyMap<string, string>;
  railCrossingCost: number;
  railNets: ReadonlySet<string>;
  crossHistory: Map<number, number>;
  dotNear?: Map<number, Set<string>>;
  parallelNear?: Map<number, Set<string>>;
}

function addSet<K>(map: Map<K, Set<string>>, k: K, id: string): boolean {
  let s = map.get(k);
  if (!s) {
    s = new Set<string>();
    map.set(k, s);
  }
  const prev = s.size;
  s.add(id);
  return s.size > prev;
}

export function checkStaticEdgeClear(
  edgeTable: StaticEdgeTable,
  obstacles: ObstacleModel,
  netId: string,
  eId: number,
  p0: Point,
  p1: Point,
  ownPinPts: readonly Point[],
  isEsc: boolean,
  isolatedTerminals = false,
): boolean {
  if (edgeTable.hardInkBlocked[eId]) return false;
  const pHits = edgeTable.pinHits[eId];
  if (pHits) {
    for (const pIdx of pHits) {
      const pin = obstacles.pins[pIdx]!;
      if (
        pin.netId !== netId ||
        (isolatedTerminals &&
          !ownPinPts.some(
            (p) => p.x === pin.landing.x && p.y === pin.landing.y,
          ))
      )
        return false;
    }
  }
  const bHits = edgeTable.hitBodies[eId];
  if (bHits) {
    for (const bIdx of bHits) {
      const body = obstacles.bodies[bIdx]!;
      if (!isEsc && segmentEntersRect(p0, p1, body.hit, 1 + 1e-3)) return false;
      for (const [s0, s1] of body.strokes) {
        if (segmentTouchesStroke(p0, p1, s0, s1, ownPinPts)) return false;
      }
    }
  }
  return true;
}

export function addNetToCongestion(
  netId: string,
  polylines: Point[][],
  gridGraph: RoutingGrid,
  congestion: CongestionMap,
  gridSize?: number,
) {
  const { xIdx, yIdx, xs, ys } = gridGraph;
  const W = xs.length;
  const H = ys.length;
  const vKey = (ix: number, iy: number) => iy * W + ix;
  const fp: CongestionFootprint = congestion.footprints.get(netId) ?? {
    edges: [],
    horiz: [],
    vert: [],
    touch: [],
  };
  congestion.footprints.set(netId, fp);

  for (const poly of polylines) {
    if (poly.length < 2) continue;
    const first = poly[0]!;
    const last = poly.at(-1)!;
    const ix0 = xIdx.get(first.x);
    const iy0 = yIdx.get(first.y);
    if (ix0 !== undefined && iy0 !== undefined) {
      const k = vKey(ix0, iy0);
      if (addSet(congestion.nodeTouch, k, netId)) fp.touch.push(k);
    }
    const ix1 = xIdx.get(last.x);
    const iy1 = yIdx.get(last.y);
    if (ix1 !== undefined && iy1 !== undefined) {
      const k = vKey(ix1, iy1);
      if (addSet(congestion.nodeTouch, k, netId)) fp.touch.push(k);
    }
    for (let i = 1; i < poly.length; i++) {
      const a = poly[i - 1]!;
      const b = poly[i]!;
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
      if (i > 1 && i < poly.length) {
        const k = vKey(ax, ay);
        if (addSet(congestion.nodeTouch, k, netId)) fp.touch.push(k);
      }
      if (ay === by) {
        const lo = Math.min(ax, bx);
        const hi = Math.max(ax, bx);
        for (let ix = lo; ix < hi; ix++) {
          const eId = unitEdgeId(true, ay, ix, W, H);
          let set = congestion.edges[eId];
          if (!set) {
            set = new Set<string>();
            congestion.edges[eId] = set;
          }
          if (!set.has(netId)) {
            set.add(netId);
            fp.edges.push(eId);
          }
          if (ix > lo) {
            const vk = vKey(ix, ay);
            if (addSet(congestion.horizPass, vk, netId)) fp.horiz.push(vk);
          }
        }
      } else if (ax === bx) {
        const lo = Math.min(ay, by);
        const hi = Math.max(ay, by);
        for (let iy = lo; iy < hi; iy++) {
          const eId = unitEdgeId(false, ax, iy, W, H);
          let set = congestion.edges[eId];
          if (!set) {
            set = new Set<string>();
            congestion.edges[eId] = set;
          }
          if (!set.has(netId)) {
            set.add(netId);
            fp.edges.push(eId);
          }
          if (iy > lo) {
            const vk = vKey(ax, iy);
            if (addSet(congestion.vertPass, vk, netId)) fp.vert.push(vk);
          }
        }
      }
    }
  }

  if (congestion.dotNear && gridSize !== undefined && gridSize > 0) {
    const hCount = Math.max(0, (W - 1) * H);
    const deg = new Map<number, number>();
    const bump = (vk: number) => deg.set(vk, (deg.get(vk) ?? 0) + 1);
    for (const eId of fp.edges) {
      if (eId < hCount) {
        const iy = Math.floor(eId / (W - 1));
        const ix = eId - iy * (W - 1);
        bump(vKey(ix, iy));
        bump(vKey(ix + 1, iy));
      } else {
        const rem = eId - hCount;
        const ix = Math.floor(rem / (H - 1));
        const iy = rem - ix * (H - 1);
        bump(vKey(ix, iy));
        bump(vKey(ix, iy + 1));
      }
    }
    const r2 = gridSize * gridSize;
    for (const [vk, count] of deg) {
      if (count < 3) continue;
      const ix0 = vk % W;
      const iy0 = Math.floor(vk / W);
      const x0 = xs[ix0];
      const y0 = ys[iy0];
      if (x0 === undefined || y0 === undefined) continue;
      const ixLo = Math.max(0, lowerBound(xs, x0 - gridSize));
      const iyLo = Math.max(0, lowerBound(ys, y0 - gridSize));
      for (let iy = iyLo; iy < H; iy++) {
        const y = ys[iy];
        if (y === undefined || y > y0 + gridSize) break;
        const dy = y - y0;
        for (let ix = ixLo; ix < W; ix++) {
          const x = xs[ix];
          if (x === undefined || x > x0 + gridSize) break;
          const dx = x - x0;
          if (dx * dx + dy * dy <= r2) {
            const nearVk = vKey(ix, iy);
            if (addSet(congestion.dotNear, nearVk, netId)) {
              fp.dotNear ??= [];
              fp.dotNear.push(nearVk);
            }
          }
        }
      }
    }
  }

  if (congestion.parallelNear && gridSize !== undefined && gridSize > 0) {
    const hCount = Math.max(0, (W - 1) * H);
    const minClear = 2 * gridSize - 1e-6;
    for (const eId of fp.edges) {
      if (eId < hCount) {
        const iy0 = Math.floor(eId / (W - 1));
        const ix = eId - iy0 * (W - 1);
        const y0 = ys[iy0];
        if (y0 === undefined) continue;
        for (let dir = -1; dir <= 1; dir += 2) {
          for (let iy = iy0 + dir; iy >= 0 && iy < H; iy += dir) {
            const y = ys[iy];
            if (y === undefined || Math.abs(y - y0) >= minClear) break;
            const nearEdge = unitEdgeId(true, iy, ix, W, H);
            if (addSet(congestion.parallelNear, nearEdge, netId)) {
              fp.parallelNear ??= [];
              fp.parallelNear.push(nearEdge);
            }
          }
        }
      } else {
        const rem = eId - hCount;
        const ix0 = Math.floor(rem / (H - 1));
        const iy = rem - ix0 * (H - 1);
        const x0 = xs[ix0];
        if (x0 === undefined) continue;
        for (let dir = -1; dir <= 1; dir += 2) {
          for (let ix = ix0 + dir; ix >= 0 && ix < W; ix += dir) {
            const x = xs[ix];
            if (x === undefined || Math.abs(x - x0) >= minClear) break;
            const nearEdge = unitEdgeId(false, ix, iy, W, H);
            if (addSet(congestion.parallelNear, nearEdge, netId)) {
              fp.parallelNear ??= [];
              fp.parallelNear.push(nearEdge);
            }
          }
        }
      }
    }
  }
}

export function removeNetFromCongestion(
  netId: string,
  congestion: CongestionMap,
) {
  const fp = congestion.footprints.get(netId);
  if (!fp) return;
  for (const eId of fp.edges) {
    const s = congestion.edges[eId];
    if (s) {
      s.delete(netId);
      if (s.size === 0) congestion.edges[eId] = undefined;
    }
  }
  for (const k of fp.horiz) {
    const s = congestion.horizPass.get(k);
    if (s) {
      s.delete(netId);
      if (s.size === 0) congestion.horizPass.delete(k);
    }
  }
  for (const k of fp.vert) {
    const s = congestion.vertPass.get(k);
    if (s) {
      s.delete(netId);
      if (s.size === 0) congestion.vertPass.delete(k);
    }
  }
  for (const k of fp.touch) {
    const s = congestion.nodeTouch.get(k);
    if (s) {
      s.delete(netId);
      if (s.size === 0) congestion.nodeTouch.delete(k);
    }
  }
  if (congestion.dotNear && fp.dotNear) {
    for (const k of fp.dotNear) {
      const s = congestion.dotNear.get(k);
      if (s) {
        s.delete(netId);
        if (s.size === 0) congestion.dotNear.delete(k);
      }
    }
  }
  if (congestion.parallelNear && fp.parallelNear) {
    for (const k of fp.parallelNear) {
      const s = congestion.parallelNear.get(k);
      if (s) {
        s.delete(netId);
        if (s.size === 0) congestion.parallelNear.delete(k);
      }
    }
  }
  congestion.footprints.delete(netId);
}

export function countRoutingMetrics(
  routes: RoutedNetResultV2[],
  ir: CompiledCircuitIR,
  obstacles: ObstacleModel,
  zones = crossCoupledZonesV2(ir, obstacles),
) {
  let bends = 0;
  let wireLength = 0;
  let sidewaysDepartures = 0;
  const segs: { netId: string; a: Point; b: Point; isRail: boolean }[] = [];

  for (const r of routes) {
    const isRail =
      ir.effectiveRails.has(r.netId) || ir.nets.get(r.netId)?.isRail === true;
    for (const poly of [...r.polylines, ...r.octilinear]) {
      bends += Math.max(0, poly.length - 2);
      for (let i = 1; i < poly.length; i++) {
        const a = poly[i - 1]!;
        const b = poly[i]!;
        wireLength += Math.hypot(b.x - a.x, b.y - a.y);
        segs.push({ netId: r.netId, a, b, isRail });
      }
      if (poly.length >= 2) {
        for (const [pt, next] of [
          [poly[0]!, poly[1]!],
          [poly.at(-1)!, poly.at(-2)!],
        ] as const) {
          const pin = obstacles.pins.find(
            (p) =>
              p.netId === r.netId &&
              p.landing.x === pt.x &&
              p.landing.y === pt.y,
          );
          if (pin) {
            const dx = Math.sign(next.x - pt.x);
            const dy = Math.sign(next.y - pt.y);
            if (dx !== pin.outward.x || dy !== pin.outward.y) {
              if (canTurnAtTip(pin, dx, dy)) bends++;
              else sidewaysDepartures++;
            }
          }
        }
      }
    }
  }

  const rails = routingEnvelopeV2(ir, obstacles);
  const core = { minY: Infinity, maxY: -Infinity };
  for (const { instanceId, ink } of obstacles.bodies) {
    const kind = ir.instances.get(instanceId)?.kind;
    if (kind === "port" || kind === "ground" || kind === "vdd") continue;
    core.minY = Math.min(core.minY, ink.y);
    core.maxY = Math.max(core.maxY, ink.y + ink.height);
  }
  const signalByNet = new Map<string, { from: Point; to: Point }[]>();
  for (const { netId, a, b } of segs) {
    const rail = ir.effectiveRails.get(netId);
    if (rail) includeRailY(rails, rail, Math.min(a.y, b.y), Math.max(a.y, b.y));
    else {
      const segments = signalByNet.get(netId) ?? [];
      segments.push({ from: a, to: b });
      signalByNet.set(netId, segments);
    }
  }
  const envelope = signalEnvelopeV2(rails, core, ir.grid);
  let envelopeBreaches = 0;
  for (const [netId, segments] of signalByNet) {
    const ys = obstacles.pins
      .filter((p) => p.netId === netId)
      .map((p) => p.contact.y);
    envelopeBreaches += countHorizontalBreachesV2(
      segments,
      signalLimitsV2(envelope, {
        minY: Math.min(...ys),
        maxY: Math.max(...ys),
      }),
      ir.grid,
    );
  }

  return {
    envelopeBreaches,
    ...countSegmentCrossingsV2(segs, zones),
    bends,
    sidewaysDepartures,
    wireLength,
  };
}
