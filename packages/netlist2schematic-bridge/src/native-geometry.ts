import type { Point, RouteEndpoint, Rotation } from "@icm/model";
import { floatField, markFloat } from "./python-json.js";

export type XY = [number, number];
export type Segment = [XY, XY];
export type Line = [Point, Point];
export type Terminal = Extract<RouteEndpoint, { kind: "terminal" }>;

export function position(raw: readonly [number, number]): Point {
  if (raw.length !== 2)
    throw new Error(
      "Native route points must be exactly representable integers",
    );
  const [x, y] = raw;
  return { x, y };
}
export function integerPoint(p: Point) {
  if (!Number.isInteger(p.x) || !Number.isInteger(p.y))
    throw new Error(
      "Native route points must be exactly representable integers",
    );
  return { x: p.x || 0, y: p.y || 0 };
}
export function readPoint(p: XY) {
  const value = position(p);
  for (const [i, k] of (["x", "y"] as const).entries())
    if (floatField(p, String(i), value[k])) markFloat(value, k);
  return value;
}
export function translate(a: Point, b: Point, sign = 1) {
  const result = { x: a.x + sign * b.x, y: a.y + sign * b.y };
  for (const k of ["x", "y"] as const)
    if (floatField(a, k, a[k]) || floatField(b, k, b[k])) markFloat(result, k);
  return result;
}
export function rotate(p: Point, rotation: Rotation) {
  let result = p;
  for (let i = 0; i < Math.floor(rotation / 90); i++) {
    const next = { x: -result.y, y: result.x };
    if (floatField(result, "x", result.x)) markFloat(next, "y");
    if (floatField(result, "y", result.y)) markFloat(next, "x");
    result = next;
  }
  return result;
}

export const key = (p: Point) => p.x + "," + p.y;
export const same = (a: Point, b: Point) => a.x === b.x && a.y === b.y;
export const distance = (a: Point, b: Point) =>
  Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
export const comparePoint = (a: Point, b: Point) => a.x - b.x || a.y - b.y;
export function on(p: Point, a: Point, b: Point) {
  return (
    (a.x === b.x &&
      p.x === a.x &&
      p.y >= Math.min(a.y, b.y) &&
      p.y <= Math.max(a.y, b.y)) ||
    (a.y === b.y &&
      p.y === a.y &&
      p.x >= Math.min(a.x, b.x) &&
      p.x <= Math.max(a.x, b.x))
  );
}
export function meetings(a: Point, b: Point, c: Point, d: Point) {
  const points = [a, b, c, d];
  if ((a.x === b.x) !== (c.x === d.x))
    points.push(a.x === b.x ? { x: a.x, y: c.y } : { x: c.x, y: a.y });
  return points.filter((p) => on(p, a, b) && on(p, c, d));
}

export function pairs<T>(items: readonly T[]): [T, T][] {
  const result: [T, T][] = [];
  for (const [i, b] of items.entries()) {
    const a = items[i - 1];
    if (a !== undefined) result.push([a, b]);
  }
  return result;
}

export interface Vertex {
  point: Point;
  neighbors: Set<Vertex>;
}

// The engine describes a net as unordered orthogonal intervals. Cuts at
// contacts, crossings and overlap ends make its edges independent of slicing.
export function wireGraph(
  lines: Line[],
  contacts: Point[],
  diagonalError: string,
) {
  const cuts: { line: Line; points: Map<string, Point> }[] = [];
  for (const [a, b] of lines) {
    if (a.x !== b.x && a.y !== b.y) throw new Error(diagonalError);
    const points = new Map([
      [key(a), a],
      [key(b), b],
    ]);
    for (const p of contacts) if (on(p, a, b)) points.set(key(p), p);
    for (const previous of cuts) {
      for (const p of meetings(a, b, ...previous.line)) {
        points.set(key(p), p);
        previous.points.set(key(p), p);
      }
    }
    cuts.push({ line: [a, b], points });
  }
  const graph = new Map<string, Vertex>();
  function vertex(point: Point) {
    const id = key(point),
      existing = graph.get(id);
    if (existing) return existing;
    const node: Vertex = { point, neighbors: new Set() };
    graph.set(id, node);
    return node;
  }
  for (const { points } of cuts) {
    for (const [a, b] of pairs([...points.values()].sort(comparePoint))) {
      const start = vertex(a),
        end = vertex(b);
      start.neighbors.add(end);
      end.neighbors.add(start);
    }
  }
  return graph;
}
