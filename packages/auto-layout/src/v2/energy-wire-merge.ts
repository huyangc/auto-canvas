import type { Point } from "@icm/model";

export interface RouteGeometryPair {
  netId: string;
  logicalNet: string;
  startNodeId: string;
  endNodeId: string;
  points: readonly Point[];
  segments: readonly { from: Point; to: Point }[];
}

export interface MergedOrthoSeg {
  logicalNet: string;
  axis: "x" | "y";
  line: number;
  lo: number;
  hi: number;
}

interface MergedDiagSeg {
  logicalNet: string;
  from: Point;
  to: Point;
}

interface MergedNetWires {
  logicalNet: string;
  horiz: MergedOrthoSeg[];
  vert: MergedOrthoSeg[];
  diag: MergedDiagSeg[];
}

export interface CrossingHit {
  pt: Point;
  exactKey: string | undefined;
}

const MAX_DYADIC_NEG_EXP = 20;
const f64Buf = new Float64Array(1);
const u64Buf = new BigUint64Array(f64Buf.buffer);

function decomposeFloat(v: number): { m: bigint; e: number } {
  if (v === 0) return { m: 0n, e: 0 };
  f64Buf[0] = v;
  const bits = u64Buf[0]!;
  const sign = bits >> 63n !== 0n ? -1n : 1n;
  const expBits = Number((bits >> 52n) & 0x7ffn);
  const frac = bits & ((1n << 52n) - 1n);
  let m = expBits === 0 ? frac : (1n << 52n) | frac;
  let e = (expBits === 0 ? 1 : expBits) - 1023 - 52;
  while (m !== 0n && (m & 1n) === 0n) {
    m >>= 1n;
    e++;
  }
  return { m: sign * m, e };
}

function alignFloats(
  values: readonly number[],
  maxSpread: number,
): { scaled: bigint[]; minExp: number } | undefined {
  // Ordinary integer page coordinates already share unit scale.
  // Their nonzero exponents differ by at most 24, within both limits.
  if (
    maxSpread >= 24 &&
    values.every((v) => Number.isInteger(v) && Math.abs(v) < 2 ** 25)
  )
    return { scaled: values.map((v) => BigInt(v)), minExp: 0 };
  const decomp = values.map((v) => {
    if (!Number.isFinite(v)) return undefined;
    return decomposeFloat(v);
  });
  let minExp = Infinity;
  let maxExp = -Infinity;
  for (const d of decomp) {
    if (!d) return undefined;
    if (d.m !== 0n) {
      if (d.e < minExp) minExp = d.e;
      if (d.e > maxExp) maxExp = d.e;
    }
  }
  if (!Number.isFinite(minExp)) {
    return { scaled: values.map(() => 0n), minExp: 0 };
  }
  if (maxExp - minExp > maxSpread) return undefined;
  return {
    minExp,
    scaled: decomp.map((d) =>
      d!.m === 0n ? 0n : d!.m << BigInt(d!.e - minExp),
    ),
  };
}

function isDyadicCoord(v: number): boolean {
  if (!Number.isFinite(v)) return false;
  // Multiplication by 2^k is exact. Only integers can overflow here.
  return Number.isInteger(v) || Number.isInteger(v * 2 ** MAX_DYADIC_NEG_EXP);
}

function isDyadicPoint(p: Point): boolean {
  return isDyadicCoord(p.x) && isDyadicCoord(p.y);
}

// Integer differences below 2^26 yield products below 2^52. Adding
// or subtracting two of these stays in the exact range of binary64.
function smallIntegerPoint(p: Point): boolean {
  return (
    Number.isInteger(p.x) &&
    Number.isInteger(p.y) &&
    Math.abs(p.x) < 2 ** 25 &&
    Math.abs(p.y) < 2 ** 25
  );
}

function orient2dExact(a: Point, b: Point, c: Point): -1 | 0 | 1 | undefined {
  if (smallIntegerPoint(a) && smallIntegerPoint(b) && smallIntegerPoint(c)) {
    const cross = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
    return cross > 0 ? 1 : cross < 0 ? -1 : 0;
  }
  const aligned = alignFloats([a.x, a.y, b.x, b.y, c.x, c.y], 2100);
  if (!aligned) return undefined;
  const [ax, ay, bx, by, cx, cy] = aligned.scaled as [
    bigint,
    bigint,
    bigint,
    bigint,
    bigint,
    bigint,
  ];
  const cross = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  return cross > 0n ? 1 : cross < 0n ? -1 : 0;
}

function dot2dExact(o: Point, u: Point, v: Point): -1 | 0 | 1 | undefined {
  if (smallIntegerPoint(o) && smallIntegerPoint(u) && smallIntegerPoint(v)) {
    const dot = (u.x - o.x) * (v.x - o.x) + (u.y - o.y) * (v.y - o.y);
    return dot > 0 ? 1 : dot < 0 ? -1 : 0;
  }
  const aligned = alignFloats([o.x, o.y, u.x, u.y, v.x, v.y], 2100);
  if (!aligned) return undefined;
  const [ox, oy, ux, uy, vx, vy] = aligned.scaled as [
    bigint,
    bigint,
    bigint,
    bigint,
    bigint,
    bigint,
  ];
  const dot = (ux - ox) * (vx - ox) + (uy - oy) * (vy - oy);
  return dot > 0n ? 1 : dot < 0n ? -1 : 0;
}

function gcdBigInt(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const r = x % y;
    x = y;
    y = r;
  }
  return x === 0n ? 1n : x;
}

function reduceFractionKey(num: bigint, den: bigint): string {
  if (den < 0n) {
    num = -num;
    den = -den;
  }
  if (num === 0n) return "0/1";
  const g = gcdBigInt(num, den);
  return `${num / g}/${den / g}`;
}

export function exactPointKey(p: Point): string | undefined {
  if (!isDyadicPoint(p)) return undefined;
  const formatCoord = (v: number): string => {
    if (Number.isSafeInteger(v)) return `${v}/1`;
    const d = decomposeFloat(v);
    if (d.m === 0n) return "0/1";
    if (d.e >= 0) return `${d.m << BigInt(d.e)}/1`;
    return `${d.m}/${1n << BigInt(-d.e)}`;
  };
  return `${formatCoord(p.x)},${formatCoord(p.y)}`;
}

export function shiftExactPointKey(
  exactKey: string | undefined,
  dx: number,
  dy: number,
): string | undefined {
  if (exactKey === undefined) return undefined;
  if (dx === 0 && dy === 0) return exactKey;
  if (!isDyadicCoord(dx) || !isDyadicCoord(dy)) {
    return undefined;
  }
  const parts = exactKey.split(",");
  if (parts.length !== 2) return undefined;
  const shiftCoord = (frac: string, delta: number): string | undefined => {
    if (delta === 0) return frac;
    const slash = frac.indexOf("/");
    if (slash < 0) return undefined;
    const num = BigInt(frac.slice(0, slash));
    const den = BigInt(frac.slice(slash + 1));
    const d = decomposeFloat(delta);
    if (d.e >= 0) {
      return reduceFractionKey(num + (d.m << BigInt(d.e)) * den, den);
    }
    const shiftDen = 1n << BigInt(-d.e);
    return reduceFractionKey(num * shiftDen + d.m * den, den * shiftDen);
  };
  const kx = shiftCoord(parts[0]!, dx);
  const ky = shiftCoord(parts[1]!, dy);
  return kx && ky ? `${kx},${ky}` : undefined;
}

function cross2d(a: Point, b: Point, c: Point): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

function cross2dScaledBig(
  ax: bigint,
  ay: bigint,
  bx: bigint,
  by: bigint,
  cx: bigint,
  cy: bigint,
): bigint {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

export function properCrossingHit(
  a: Point,
  b: Point,
  c: Point,
  d: Point,
): CrossingHit | undefined {
  if (
    isDyadicPoint(a) &&
    isDyadicPoint(b) &&
    isDyadicPoint(c) &&
    isDyadicPoint(d)
  ) {
    const aligned = alignFloats([a.x, a.y, b.x, b.y, c.x, c.y, d.x, d.y], 120);
    if (aligned) {
      const [ax, ay, bx, by, cx, cy, dx2, dy2] = aligned.scaled as [
        bigint,
        bigint,
        bigint,
        bigint,
        bigint,
        bigint,
        bigint,
        bigint,
      ];
      const c1 = cross2dScaledBig(ax, ay, bx, by, cx, cy);
      const c2 = cross2dScaledBig(ax, ay, bx, by, dx2, dy2);
      const c3 = cross2dScaledBig(cx, cy, dx2, dy2, ax, ay);
      const c4 = cross2dScaledBig(cx, cy, dx2, dy2, bx, by);
      if (
        !((c1 > 0n && c2 < 0n) || (c1 < 0n && c2 > 0n)) ||
        !((c3 > 0n && c4 < 0n) || (c3 < 0n && c4 > 0n))
      ) {
        return undefined;
      }
      const dx = bx - ax;
      const dy = by - ay;
      const ex = dx2 - cx;
      const ey = dy2 - cy;
      const denom = dx * ey - dy * ex;
      if (denom === 0n) return undefined;
      const tNum = (cx - ax) * ey - (cy - ay) * ex;
      const nx = ax * denom + tNum * dx;
      const ny = ay * denom + tNum * dy;
      const scaleDen =
        aligned.minExp >= 0 ? denom : denom * (1n << BigInt(-aligned.minExp));
      const scaleNumX = aligned.minExp > 0 ? nx << BigInt(aligned.minExp) : nx;
      const scaleNumY = aligned.minExp > 0 ? ny << BigInt(aligned.minExp) : ny;
      const t = Number(tNum) / Number(denom);
      return {
        pt: { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) },
        exactKey: `${reduceFractionKey(scaleNumX, scaleDen)},${reduceFractionKey(scaleNumY, scaleDen)}`,
      };
    }
  }
  const ox = a.x;
  const oy = a.y;
  const bx = b.x - ox;
  const by = b.y - oy;
  const cx = c.x - ox;
  const cy = c.y - oy;
  const dx = d.x - ox;
  const dy = d.y - oy;
  const zero: Point = { x: 0, y: 0 };
  const bLoc: Point = { x: bx, y: by };
  const cLoc: Point = { x: cx, y: cy };
  const dLoc: Point = { x: dx, y: dy };
  if (
    cross2d(zero, bLoc, cLoc) * cross2d(zero, bLoc, dLoc) >= 0 ||
    cross2d(cLoc, dLoc, zero) * cross2d(cLoc, dLoc, bLoc) >= 0
  ) {
    return undefined;
  }
  const ex = dx - cx;
  const ey = dy - cy;
  const denom = bx * ey - by * ex;
  if (denom === 0) return undefined;
  const t = (cx * ey - cy * ex) / denom;
  return {
    pt: { x: ox + t * bx, y: oy + t * by },
    exactKey: undefined,
  };
}

function twoProd(a: number, b: number): [number, number] {
  const p = a * b;
  const c = 134217729;
  const ca = c * a;
  const ah = ca - (ca - a);
  const al = a - ah;
  const cb = c * b;
  const bh = cb - (cb - b);
  const bl = b - bh;
  const err = ah * bh - p + ah * bl + al * bh + al * bl;
  return [p, err];
}

function pointToInfiniteLineDistance(pt: Point, a: Point, b: Point): number {
  if (smallIntegerPoint(pt) && smallIntegerPoint(a) && smallIntegerPoint(b)) {
    const dx = b.x - a.x,
      dy = b.y - a.y;
    if (dx === 0 && dy === 0) return Math.hypot(pt.x - a.x, pt.y - a.y);
    return Math.abs(dx * (pt.y - a.y) - dy * (pt.x - a.x)) / Math.hypot(dx, dy);
  }
  if (isDyadicPoint(pt) && isDyadicPoint(a) && isDyadicPoint(b)) {
    const aligned = alignFloats([a.x, a.y, b.x, b.y, pt.x, pt.y], 120);
    if (aligned) {
      const [ax, ay, bx, by, px, py] = aligned.scaled as [
        bigint,
        bigint,
        bigint,
        bigint,
        bigint,
        bigint,
      ];
      const dx = bx - ax;
      const dy = by - ay;
      if (dx === 0n && dy === 0n) {
        return Math.hypot(pt.x - a.x, pt.y - a.y);
      }
      const crossBig = cross2dScaledBig(ax, ay, bx, by, px, py);
      const absCross = crossBig < 0n ? -crossBig : crossBig;
      const unitScale = Math.pow(2, aligned.minExp);
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      return ((Number(absCross) * unitScale) / len) * unitScale;
    }
  }
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len <= 0) return Math.hypot(pt.x - a.x, pt.y - a.y);
  const ref =
    Math.hypot(pt.x - b.x, pt.y - b.y) < Math.hypot(pt.x - a.x, pt.y - a.y)
      ? b
      : a;
  const px = pt.x - ref.x;
  const py = pt.y - ref.y;
  const [p1, e1] = twoProd(dx, py);
  const [p2, e2] = twoProd(dy, px);
  return Math.abs(p1 - p2 + (e1 - e2)) / len;
}

function pointToSegmentDistance(pt: Point, a: Point, b: Point): number {
  const dotStart = dot2dExact(a, b, pt);
  if (dotStart !== undefined) {
    if (dotStart <= 0) return Math.hypot(pt.x - a.x, pt.y - a.y);
    const dotEnd = dot2dExact(b, a, pt);
    if (dotEnd !== undefined && dotEnd <= 0) {
      return Math.hypot(pt.x - b.x, pt.y - b.y);
    }
    return pointToInfiniteLineDistance(pt, a, b);
  }
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 0) return Math.hypot(pt.x - a.x, pt.y - a.y);
  const dot = (pt.x - a.x) * dx + (pt.y - a.y) * dy;
  if (dot <= 0) return Math.hypot(pt.x - a.x, pt.y - a.y);
  if (dot >= lenSq) return Math.hypot(pt.x - b.x, pt.y - b.y);
  return pointToInfiniteLineDistance(pt, a, b);
}

function pointOnMergedSeg(pt: Point, a: Point, b: Point): boolean {
  if (Math.hypot(b.x - a.x, b.y - a.y) < 1e-9) return false;
  return pointToSegmentDistance(pt, a, b) <= 1e-9;
}

function sameGeometricPoint(
  a: Point,
  keyA: string | undefined,
  b: Point,
  keyB: string | undefined,
  tol = 1e-9,
): boolean {
  if (keyA !== undefined && keyB !== undefined) return keyA === keyB;
  return Math.hypot(a.x - b.x, a.y - b.y) <= tol;
}

export function mergedNetSegments(wires: MergedNetWires): [Point, Point][] {
  return [
    ...wires.horiz.map((h): [Point, Point] => [
      { x: h.lo, y: h.line },
      { x: h.hi, y: h.line },
    ]),
    ...wires.vert.map((v): [Point, Point] => [
      { x: v.line, y: v.lo },
      { x: v.line, y: v.hi },
    ]),
    ...wires.diag.map((d): [Point, Point] => [d.from, d.to]),
  ];
}

function isPointStrictlyInsideSegment(
  pt: Point,
  ptKey: string | undefined,
  a: Point,
  b: Point,
): boolean {
  if (ptKey !== undefined && isDyadicPoint(a) && isDyadicPoint(b)) {
    const o = orient2dExact(a, b, pt);
    const d1 = dot2dExact(a, b, pt);
    const d2 = dot2dExact(b, a, pt);
    if (o !== undefined && d1 !== undefined && d2 !== undefined) {
      return o === 0 && d1 > 0 && d2 > 0;
    }
  }
  return (
    Math.hypot(pt.x - a.x, pt.y - a.y) > 1e-9 &&
    Math.hypot(pt.x - b.x, pt.y - b.y) > 1e-9 &&
    pointToSegmentDistance(pt, a, b) <= 1e-9
  );
}

function sideOfDirectedSegment(pt: Point, a: Point, b: Point): -1 | 0 | 1 {
  const exact = orient2dExact(a, b, pt);
  if (exact !== undefined) return exact;
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  const c = cross2d(a, b, pt);
  if (c > 1e-9 * len) return 1;
  if (c < -1e-9 * len) return -1;
  return 0;
}

function hasAlternatingRayCross(
  center: Point,
  nbrsA: readonly Point[],
  nbrsB: readonly Point[],
): boolean {
  if (nbrsA.length < 2 || nbrsB.length < 2) return false;
  interface Ray {
    owner: "A" | "B";
    pt: Point;
    dx: number;
    dy: number;
    half: 0 | 1;
  }
  const toRay = (owner: "A" | "B", p: Point): Ray | null => {
    const dx = p.x - center.x;
    const dy = p.y - center.y;
    if (dx === 0 && dy === 0) return null;
    const half: 0 | 1 =
      p.y > center.y || (p.y === center.y && p.x > center.x) ? 0 : 1;
    return { owner, pt: p, dx, dy, half };
  };
  const rays: Ray[] = [];
  for (const p of nbrsA) {
    const r = toRay("A", p);
    if (r) rays.push(r);
  }
  for (const p of nbrsB) {
    const r = toRay("B", p);
    if (r) rays.push(r);
  }
  const angleCmp = (u: Ray, v: Ray): number => {
    if (u.half !== v.half) return u.half - v.half;
    const exactOrient = orient2dExact(center, u.pt, v.pt);
    if (exactOrient !== undefined) {
      if (exactOrient === 0) {
        const dotSign = dot2dExact(center, u.pt, v.pt);
        if (dotSign !== undefined && dotSign > 0) return 0;
      }
      return exactOrient > 0 ? -1 : 1;
    }
    const c = u.dx * v.dy - u.dy * v.dx;
    const scale = Math.hypot(u.dx, u.dy) * Math.hypot(v.dx, v.dy);
    if (
      Math.abs(c) <= 32 * Number.EPSILON * scale &&
      u.dx * v.dx + u.dy * v.dy > 0
    ) {
      return 0;
    }
    return c > 0 ? -1 : 1;
  };
  rays.sort(angleCmp);
  const buckets: { hasA: boolean; hasB: boolean }[] = [];
  let i = 0;
  while (i < rays.length) {
    let hasA = false;
    let hasB = false;
    const rep = rays[i]!;
    while (i < rays.length && angleCmp(rep, rays[i]!) === 0) {
      if (rays[i]!.owner === "A") hasA = true;
      else hasB = true;
      i++;
    }
    buckets.push({ hasA, hasB });
  }
  const hasAlternationStartingWith = (firstA: boolean): boolean => {
    for (let i0 = 0; i0 < buckets.length; i0++) {
      if (!(firstA ? buckets[i0]!.hasA : buckets[i0]!.hasB)) continue;
      for (let i1 = i0 + 1; i1 < buckets.length; i1++) {
        if (!(firstA ? buckets[i1]!.hasB : buckets[i1]!.hasA)) continue;
        for (let i2 = i1 + 1; i2 < buckets.length; i2++) {
          if (!(firstA ? buckets[i2]!.hasA : buckets[i2]!.hasB)) continue;
          for (let i3 = i2 + 1; i3 < buckets.length; i3++) {
            if (firstA ? buckets[i3]!.hasB : buckets[i3]!.hasA) return true;
          }
        }
      }
    }
    return false;
  };
  return hasAlternationStartingWith(true) || hasAlternationStartingWith(false);
}

export function collectNetPairCrossings(
  nodesA: readonly { id: number; point: Point; nbrs: Point[] }[],
  segsA: readonly [Point, Point][],
  nodesB: readonly { id: number; point: Point; nbrs: Point[] }[],
  segsB: readonly [Point, Point][],
  emit: (hit: CrossingHit) => void,
): void {
  const keyA = nodesA.map((n) => exactPointKey(n.point));
  const keyB = nodesB.map((n) => exactPointKey(n.point));
  const nodeIndexA = new Map(nodesA.map((n, idx) => [n.point, idx]));
  const nodeIndexB = new Map(nodesB.map((n, idx) => [n.point, idx]));

  const checkVertexTouchesSegs = (
    nodes: readonly { id: number; point: Point; nbrs: Point[] }[],
    nodeKeys: readonly (string | undefined)[],
    nodeIndex: ReadonlyMap<Point, number>,
    segs: readonly [Point, Point][],
  ) => {
    for (const [s0, s1] of segs) {
      const visited = new Set<number>();
      for (let idx = 0; idx < nodes.length; idx++) {
        if (visited.has(idx)) continue;
        const n = nodes[idx]!;
        if (
          n.nbrs.length < 2 ||
          !isPointStrictlyInsideSegment(n.point, nodeKeys[idx], s0, s1)
        ) {
          continue;
        }
        const stack = [idx];
        visited.add(idx);
        let hasPlus = false;
        let hasMinus = false;
        while (stack.length > 0) {
          const curIdx = stack.pop()!;
          const cur = nodes[curIdx]!;
          for (const nbr of cur.nbrs) {
            const side = sideOfDirectedSegment(nbr, s0, s1);
            if (side === 1) {
              hasPlus = true;
            } else if (side === -1) {
              hasMinus = true;
            } else {
              const nextIdx = nodeIndex.get(nbr);
              if (
                nextIdx !== undefined &&
                !visited.has(nextIdx) &&
                pointToSegmentDistance(nbr, s0, s1) <= 1e-9
              ) {
                visited.add(nextIdx);
                stack.push(nextIdx);
              }
            }
          }
        }
        if (hasPlus && hasMinus) {
          emit({ pt: n.point, exactKey: nodeKeys[idx] });
        }
      }
    }
  };

  checkVertexTouchesSegs(nodesA, keyA, nodeIndexA, segsB);
  checkVertexTouchesSegs(nodesB, keyB, nodeIndexB, segsA);

  for (let i = 0; i < nodesA.length; i++) {
    const na = nodesA[i]!;
    if (na.nbrs.length < 2) continue;
    for (let j = 0; j < nodesB.length; j++) {
      const nb = nodesB[j]!;
      if (nb.nbrs.length < 2) continue;
      if (!sameGeometricPoint(na.point, keyA[i], nb.point, keyB[j])) continue;
      if (hasAlternatingRayCross(na.point, na.nbrs, nb.nbrs)) {
        emit({ pt: na.point, exactKey: keyA[i] ?? keyB[j] });
      }
    }
  }
}

function segmentDistance2d(a0: Point, a1: Point, b0: Point, b1: Point): number {
  if (properCrossingHit(a0, a1, b0, b1)) return 0;
  return Math.min(
    pointToSegmentDistance(a0, b0, b1),
    pointToSegmentDistance(a1, b0, b1),
    pointToSegmentDistance(b0, a0, a1),
    pointToSegmentDistance(b1, a0, a1),
  );
}

function mergeAllNetSegments(
  logicalNet: string,
  rawSegs: readonly { from: Point; to: Point }[],
): MergedNetWires {
  interface OrientedSeg {
    a: Point;
    b: Point;
    vx: number;
    vy: number;
    len: number;
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
  }
  interface Cluster {
    ref: OrientedSeg;
    loPt: Point;
    hiPt: Point;
    spanLen: number;
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
    members: OrientedSeg[];
    pts: Point[];
    allDyadic: boolean;
  }

  const segs: OrientedSeg[] = [];
  for (const s of rawSegs) {
    let a = s.from;
    let b = s.to;
    let vx = b.x - a.x;
    let vy = b.y - a.y;
    const len = Math.hypot(vx, vy);
    if (len <= 0) continue;
    if (vx < 0 || (vx === 0 && vy < 0)) {
      vx = -vx;
      vy = -vy;
      a = s.to;
      b = s.from;
    }
    segs.push({
      a,
      b,
      vx,
      vy,
      len,
      minX: Math.min(a.x, b.x),
      maxX: Math.max(a.x, b.x),
      minY: Math.min(a.y, b.y),
      maxY: Math.max(a.y, b.y),
    });
  }
  if (segs.length === 0) {
    return { logicalNet, horiz: [], vert: [], diag: [] };
  }
  segs.sort((x, y) => y.len - x.len);

  const clusters: Cluster[] = segs.map((s) => ({
    ref: s,
    loPt: s.a,
    hiPt: s.b,
    spanLen: s.len,
    minX: s.minX,
    maxX: s.maxX,
    minY: s.minY,
    maxY: s.maxY,
    members: [s],
    pts: [s.a, s.b],
    allDyadic: isDyadicPoint(s.a) && isDyadicPoint(s.b),
  }));

  const segDistFast = (mA: OrientedSeg, mB: OrientedSeg): number => {
    if (mA.vy === 0 && mB.vy === 0) {
      const dx = Math.max(
        0,
        Math.max(mA.minX, mB.minX) - Math.min(mA.maxX, mB.maxX),
      );
      return Math.hypot(dx, Math.abs(mA.a.y - mB.a.y));
    }
    if (mA.vx === 0 && mB.vx === 0) {
      const dy = Math.max(
        0,
        Math.max(mA.minY, mB.minY) - Math.min(mA.maxY, mB.maxY),
      );
      return Math.hypot(Math.abs(mA.a.x - mB.a.x), dy);
    }
    return segmentDistance2d(mA.a, mA.b, mB.a, mB.b);
  };

  const tryMerge = (cA: Cluster, cB: Cluster): Cluster | undefined => {
    if (
      cA.maxX + 1e-7 < cB.minX ||
      cB.maxX + 1e-7 < cA.minX ||
      cA.maxY + 1e-7 < cB.minY ||
      cB.maxY + 1e-7 < cA.minY
    ) {
      return undefined;
    }
    let touchesParallel = false;
    for (const mA of cA.members) {
      for (const mB of cB.members) {
        if (
          mA.maxX + 1e-7 < mB.minX ||
          mB.maxX + 1e-7 < mA.minX ||
          mA.maxY + 1e-7 < mB.minY ||
          mB.maxY + 1e-7 < mA.minY
        ) {
          continue;
        }
        const cosAbs =
          Math.abs(mA.vx * mB.vx + mA.vy * mB.vy) / (mA.len * mB.len);
        if (cosAbs >= 0.999999 && segDistFast(mA, mB) <= 1e-9) {
          touchesParallel = true;
          break;
        }
      }
      if (touchesParallel) break;
    }
    if (!touchesParallel) return undefined;

    const ref = cA.ref.len >= cB.ref.len ? cA.ref : cB.ref;
    const ux = ref.vx / ref.len;
    const uy = ref.vy / ref.len;
    const allPts = [...cA.pts, ...cB.pts];
    let minT = Infinity;
    let maxT = -Infinity;
    let candLo = ref.a;
    let candHi = ref.b;
    for (const pt of allPts) {
      const t = (pt.x - ref.a.x) * ux + (pt.y - ref.a.y) * uy;
      if (t < minT) {
        minT = t;
        candLo = pt;
      }
      if (t > maxT) {
        maxT = t;
        candHi = pt;
      }
    }
    const spanLen = Math.hypot(candHi.x - candLo.x, candHi.y - candLo.y);
    if (spanLen <= 0) return undefined;

    const allDyadic = cA.allDyadic && cB.allDyadic;
    const exactHoriz =
      candLo.y === candHi.y && allPts.every((pt) => pt.y === candLo.y);
    const exactVert =
      candLo.x === candHi.x && allPts.every((pt) => pt.x === candLo.x);
    if (!exactHoriz && !exactVert) {
      if (allDyadic) {
        for (const pt of allPts) {
          if (orient2dExact(candLo, candHi, pt) !== 0) return undefined;
        }
      } else {
        for (const pt of allPts) {
          if (pointToInfiniteLineDistance(pt, candLo, candHi) > 1e-9) {
            return undefined;
          }
        }
      }
    }
    return {
      ref,
      loPt: candLo,
      hiPt: candHi,
      spanLen,
      minX: Math.min(cA.minX, cB.minX),
      maxX: Math.max(cA.maxX, cB.maxX),
      minY: Math.min(cA.minY, cB.minY),
      maxY: Math.max(cA.maxY, cB.maxY),
      members: [...cA.members, ...cB.members],
      pts: allPts,
      allDyadic,
    };
  };

  let mergedAny = true;
  while (mergedAny) {
    mergedAny = false;
    clusters.sort((x, y) => y.spanLen - x.spanLen);
    for (let i = 0; i < clusters.length; i++) {
      let grewI = true;
      while (grewI) {
        grewI = false;
        for (let j = i + 1; j < clusters.length; j++) {
          const merged = tryMerge(clusters[i]!, clusters[j]!);
          if (merged) {
            clusters[i] = merged;
            clusters.splice(j, 1);
            mergedAny = true;
            grewI = true;
            j--;
          }
        }
      }
    }
  }

  const horiz: MergedOrthoSeg[] = [];
  const vert: MergedOrthoSeg[] = [];
  const diag: MergedDiagSeg[] = [];
  for (const comp of clusters) {
    const { loPt, hiPt } = comp;
    if (Math.abs(loPt.y - hiPt.y) <= 1e-11) {
      horiz.push({
        logicalNet,
        axis: "x",
        line: (loPt.y + hiPt.y) * 0.5,
        lo: Math.min(loPt.x, hiPt.x),
        hi: Math.max(loPt.x, hiPt.x),
      });
    } else if (Math.abs(loPt.x - hiPt.x) <= 1e-11) {
      vert.push({
        logicalNet,
        axis: "y",
        line: (loPt.x + hiPt.x) * 0.5,
        lo: Math.min(loPt.y, hiPt.y),
        hi: Math.max(loPt.y, hiPt.y),
      });
    } else {
      diag.push({ logicalNet, from: loPt, to: hiPt });
    }
  }
  return { logicalNet, horiz, vert, diag };
}

export function buildSubdividedWireGraph(
  wires: MergedNetWires,
  extraPts: readonly Point[] = [],
): { id: number; point: Point; nbrs: Point[] }[] {
  const segs: [Point, Point][] = [
    ...wires.horiz.map((h): [Point, Point] => [
      { x: h.lo, y: h.line },
      { x: h.hi, y: h.line },
    ]),
    ...wires.vert.map((v): [Point, Point] => [
      { x: v.line, y: v.lo },
      { x: v.line, y: v.hi },
    ]),
    ...wires.diag.map((d): [Point, Point] => [d.from, d.to]),
  ];
  const splits: Point[][] = segs.map((s) => [s[0], s[1]]);
  for (let i = 0; i < segs.length; i++) {
    const sa = segs[i]!;
    for (let j = i + 1; j < segs.length; j++) {
      const sb = segs[j]!;
      const ip = properCrossingHit(sa[0], sa[1], sb[0], sb[1])?.pt;
      if (ip) {
        splits[i]!.push(ip);
        splits[j]!.push(ip);
      }
      if (pointOnMergedSeg(sb[0], sa[0], sa[1])) splits[i]!.push(sb[0]);
      if (pointOnMergedSeg(sb[1], sa[0], sa[1])) splits[i]!.push(sb[1]);
      if (pointOnMergedSeg(sa[0], sb[0], sb[1])) splits[j]!.push(sa[0]);
      if (pointOnMergedSeg(sa[1], sb[0], sb[1])) splits[j]!.push(sa[1]);
    }
    for (const ep of extraPts) {
      if (pointOnMergedSeg(ep, sa[0], sa[1])) splits[i]!.push(ep);
    }
  }

  const nodes: {
    id: number;
    point: Point;
    exactKey: string | undefined;
    nbrs: Point[];
  }[] = [];
  const edgeSet = new Set<string>();
  const ensureNode = (p: Point) => {
    const k = exactPointKey(p);
    const existing = nodes.find((n) =>
      sameGeometricPoint(n.point, n.exactKey, p, k),
    );
    if (existing) return existing;
    const node = {
      id: nodes.length,
      point: p,
      exactKey: k,
      nbrs: [] as Point[],
    };
    nodes.push(node);
    return node;
  };
  const addEdge = (a: Point, b: Point) => {
    if (Math.hypot(a.x - b.x, a.y - b.y) <= 1e-9) return;
    const na = ensureNode(a);
    const nb = ensureNode(b);
    if (na.id === nb.id) return;
    const ek = na.id < nb.id ? `${na.id}->${nb.id}` : `${nb.id}->${na.id}`;
    if (edgeSet.has(ek)) return;
    edgeSet.add(ek);
    na.nbrs.push(nb.point);
    nb.nbrs.push(na.point);
  };

  for (let i = 0; i < segs.length; i++) {
    const [s0, s1] = segs[i]!;
    const dx = s1.x - s0.x;
    const dy = s1.y - s0.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-9) continue;
    const sorted = [...splits[i]!]
      .map((pt) => ({
        pt,
        t: ((pt.x - s0.x) * dx + (pt.y - s0.y) * dy) / len,
      }))
      .sort((a, b) => a.t - b.t);
    const dedup: Point[] = [];
    for (const item of sorted) {
      if (
        dedup.length === 0 ||
        Math.hypot(
          item.pt.x - dedup[dedup.length - 1]!.x,
          item.pt.y - dedup[dedup.length - 1]!.y,
        ) > 1e-9
      ) {
        dedup.push(item.pt);
      }
    }
    for (let m = 1; m < dedup.length; m++) {
      addEdge(dedup[m - 1]!, dedup[m]!);
    }
  }
  return nodes;
}

/**
 * Normalize all orthogonal route segments per key (`baseNet` or `logicalNet`) into
 * maximal merged intervals so splitting a route or inserting collinear vertices
 * yields the exact same geometry representation.
 */
export function buildMergedNetWires(
  routePairs: readonly RouteGeometryPair[],
  groupBy: "base" | "logical" = "logical",
): Map<string, MergedNetWires> {
  const raw = new Map<string, { from: Point; to: Point }[]>();
  for (const r of routePairs) {
    const key = groupBy === "logical" ? r.logicalNet : r.netId;
    const entry = raw.get(key) ?? [];
    for (const seg of r.segments) {
      if (seg.from.x === seg.to.x && seg.from.y === seg.to.y) continue;
      entry.push({ from: seg.from, to: seg.to });
    }
    raw.set(key, entry);
  }

  const out = new Map<string, MergedNetWires>();
  for (const [netKey, segs] of raw) {
    out.set(netKey, mergeAllNetSegments(netKey, segs));
  }
  return out;
}

export function deduplicatedBaseNetWireLengths(
  routePairs: readonly RouteGeometryPair[],
): Map<string, number> {
  const merged = buildMergedNetWires(routePairs, "base");
  const lengths = new Map<string, number>();
  for (const [netId, w] of merged) {
    let total = 0;
    for (const h of w.horiz) total += h.hi - h.lo;
    for (const v of w.vert) total += v.hi - v.lo;
    for (const d of w.diag) {
      total += Math.hypot(d.to.x - d.from.x, d.to.y - d.from.y);
    }
    lengths.set(netId, total);
  }
  return lengths;
}
