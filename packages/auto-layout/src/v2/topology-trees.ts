import type { Point } from "@icm/model";
import { corridorPaths } from "./joint-routing.js";
import { snapToGrid } from "./placer-scoring.js";
import { simplifyPolyline } from "./router-grid.js";
import {
  type Lead,
  type Pin,
  axes,
  key,
  other,
  same,
} from "./topology-graph.js";

export function* paths(
  a: Point,
  b: Point,
  old: Point[],
  grid: number,
  detours: () => boolean,
): Generator<Point[]> {
  if (same(a, b)) return;
  if (a.x === b.x || a.y === b.y) yield [a, b];
  else {
    yield [a, { x: a.x, y: b.y }, b];
    yield [a, { x: b.x, y: a.y }, b];
  }
  // Every fresh corridor has two bends before endpoint and crossing
  // costs. The previous channel can simplify to fewer, so still try it.
  if (detours())
    for (const path of corridorPaths(a, b, old, grid)) yield [...path];
  if (old.length <= 3) return;
  // Keep the intervening channel when moving either end of a long lead.
  const path = [...old],
    last = path.length - 1;
  const [start, first] = old;
  const end = old.at(-1),
    prior = old.at(-2);
  if (!start || !first || !end || !prior) return;
  const firstAxis = start.x === first.x ? "x" : "y";
  const lastAxis = end.x === prior.x ? "x" : "y";
  path[0] = a;
  path[last] = b;
  path[1] = { ...first, [firstAxis]: a[firstAxis] };
  path[last - 1] = { ...prior, [lastAxis]: b[lastAxis] };
  yield simplifyPolyline(path);
}

// For each axis try a trunk through a terminal or halfway between two
// consecutive tracks. Keep the tips as bends and split at branch points.
function* trunks(pins: Pin[], grid: number, taps: boolean) {
  for (const axis of axes) {
    const across = other(axis);
    const distinct = (k: typeof axis) =>
      [...new Set(pins.map((p) => p[k]))].sort((a, b) => a - b);
    const levels = distinct(across);
    if (levels.length < 2) continue;
    const ranks = distinct(axis);
    const tracks = new Set(ranks);
    for (const [i, value] of ranks.entries()) {
      const prev = ranks[i - 1];
      if (prev !== undefined) tracks.add(snapToGrid((prev + value) / 2, grid));
    }
    const groups = levels.map((y) =>
      pins.filter((p) => p[across] === y).sort((a, b) => a[axis] - b[axis]),
    );
    trial: for (const x of tracks) {
      const lines: Point[][] = [],
        path: Point[] = [];
      for (const [i, y] of levels.entries()) {
        const q = axis === "x" ? { x, y } : { x: y, y: x };
        const row = groups[i],
          low = row?.[0],
          high = row?.at(-1);
        // A pin directly on the spine can take the place of a tap.
        // Split the bar at every contact. Do not let a line pass over
        // a terminal without making it an endpoint.
        if (taps && row && row.length > 1 && row.some((p) => p[axis] === x)) {
          for (let j = 1; j < row.length; j++) {
            const a = row[j - 1],
              b = row[j];
            if (a && b) lines.push([a, b]);
          }
          path.push(q);
          if (path.length > 1) {
            lines.push([...path]);
            path.length = 0;
            path.push(q);
          }
          continue;
        }
        if (
          !row ||
          !low ||
          !high ||
          row.length > 2 ||
          (row.length === 2 && !(low[axis] < x && x < high[axis]))
        )
          continue trial;
        if (
          (!i || i === levels.length - 1) &&
          row.length === 1 &&
          low[axis] !== x
        ) {
          if (!i) path.push(low, q);
          else path.push(q, low);
        } else {
          if (low[axis] < x) lines.push([low, q]);
          if (high[axis] > x) lines.push([high, q]);
          path.push(q);
          if (path.length > 1) {
            lines.push([...path]);
            path.length = 0;
            path.push(q);
          }
        }
      }
      if (path.length > 1) lines.push(path);
      yield lines;
    }
  }
}

// Cut a leaf and suppress the degree-two vertex that it leaves behind.
// Reattaching it anywhere on the remaining tree can change terminal order
// without moving the other pins or discarding their channels.
function* reattach(
  leads: Lead[],
  pin: Pin,
  to: Pin,
  contacts: Map<string, Pin>,
) {
  const incident = leads.filter((e) => e.a === pin || e.b === pin);
  const [leaf] = incident;
  if (!leaf || incident.length !== 1) return;
  const tap = leaf.a === pin ? leaf.b : leaf.a;
  if (tap.outward) return;
  const rest = leads.filter((e) => e !== leaf);
  const arms = rest.filter((e) => e.a === tap || e.b === tap);
  if (arms.length < 2 || arms.length > 3) return;
  let lines = rest.map((e) => e.line);
  if (arms.length === 2) {
    const away = (e: Lead) => (e.a === tap ? e.line : [...e.line].reverse());
    const [left, right] = arms;
    if (!left || !right) return;
    const joined = simplifyPolyline(
      [...away(left)].reverse().concat(away(right).slice(1)),
    );
    lines = [
      joined,
      ...rest.filter((e) => !arms.includes(e)).map((e) => e.line),
    ];
  }
  for (const line of lines) {
    const start = line[0],
      end = line.at(-1);
    if (!start || !end) continue;
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1],
        b = line[i];
      if (!a || !b) continue;
      const axis = a.x === b.x ? "y" : "x";
      for (const value of new Set([a[axis], b[axis], to[axis]])) {
        if (
          value < Math.min(a[axis], b[axis]) ||
          value > Math.max(a[axis], b[axis])
        )
          continue;
        const join = { ...a, [axis]: value };
        if (contacts.has(key(join))) continue;
        let kept = lines;
        if (!same(join, start) && !same(join, end)) {
          const pre = line.slice(0, i),
            post = line.slice(i);
          if (!same(join, a)) pre.push(join);
          if (!same(join, b)) post.unshift(join);
          kept = [pre, post, ...lines.filter((l) => l !== line)];
        }
        if (to.x === join.x || to.y === join.y) yield [...kept, [to, join]];
        else {
          yield [...kept, [to, { x: to.x, y: join.y }, join]];
          yield [...kept, [to, { x: join.x, y: to.y }, join]];
        }
      }
    }
  }
}

export function* trees(
  leads: Lead[],
  pins: Pin[],
  contacts: Map<string, Pin>,
  grid: number,
  taps = false,
) {
  const next = pins.map((p) => contacts.get(key(p)));
  const changed = pins.filter((p, i) => next[i] !== p);
  const [pin] = changed;
  if (pin && changed.length === 1) {
    const target = [...contacts.values()].find(
      (p) => p.id === pin.id && p.name === pin.name,
    );
    if (target) yield* reattach(leads, pin, target, contacts);
  }
  if (!changed.length)
    for (const p of pins) yield* reattach(leads, p, p, contacts);
  yield* trunks([...contacts.values()], grid, taps);
}
