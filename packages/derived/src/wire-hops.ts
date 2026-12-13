import type { Point } from "@icm/model";

/** The semicircle a horizontal wire draws over a vertical one it crosses. */
export const WIRE_HOP_RADIUS = 4;

interface VerticalRun {
  readonly x: number;
  readonly top: number;
  readonly bottom: number;
}

/**
 * Hop centres in drawing order, keyed by route and zero-based segment.
 * An eligible horizontal run hops when it crosses a vertical run of
 * any drawn route at least two radii from the horizontal run's ends,
 * one radius inside the vertical run's ends and clear of every contact point. The arc
 * rises above the wire; a hop that would overlap the one before it on the
 * same run stays a plain crossing. Display only: connectivity never reads
 * it.
 */
export function wireHopRuns(
  centerlines: ReadonlyMap<string, readonly Point[]>,
  hopping: ReadonlySet<string>,
  contacts: readonly Point[],
): ReadonlyMap<string, ReadonlyMap<number, readonly number[]>> {
  const r = WIRE_HOP_RADIUS;
  const verticals: VerticalRun[] = [];
  for (const points of centerlines.values())
    for (let index = 1; index < points.length; index += 1) {
      const from = points[index - 1]!,
        to = points[index]!;
      if (from.x === to.x && from.y !== to.y)
        verticals.push({
          x: from.x,
          top: Math.min(from.y, to.y),
          bottom: Math.max(from.y, to.y),
        });
    }
  if (verticals.length === 0) return new Map();
  verticals.sort((left, right) => left.x - right.x);
  const firstAtOrAfter = (x: number): number => {
    let low = 0,
      high = verticals.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (verticals[middle]!.x < x) low = middle + 1;
      else high = middle;
    }
    return low;
  };
  const nearContact = (x: number, y: number): boolean =>
    contacts.some(
      (contact) => Math.abs(contact.x - x) < r && Math.abs(contact.y - y) < r,
    );
  const crossingsOf = (from: Point, to: Point): number[] => {
    const y = from.y,
      left = Math.min(from.x, to.x),
      right = Math.max(from.x, to.x),
      direction = Math.sign(to.x - from.x);
    const xs = new Set<number>();
    for (
      let index = firstAtOrAfter(left + 2 * r);
      index < verticals.length && verticals[index]!.x <= right - 2 * r;
      index += 1
    ) {
      const run = verticals[index]!;
      if (run.top + r <= y && y <= run.bottom - r && !nearContact(run.x, y))
        xs.add(run.x);
    }
    const kept: number[] = [];
    for (const x of [...xs].sort((a, b) => (a - b) * direction)) {
      const previous = kept.at(-1);
      if (previous === undefined || Math.abs(x - previous) >= 2 * r)
        kept.push(x);
    }
    return kept;
  };
  const routes = new Map<string, Map<number, readonly number[]>>();
  for (const routeId of hopping) {
    const points = centerlines.get(routeId);
    if (!points) continue;
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1]!,
        b = points[i]!;
      if (a.y !== b.y || a.x === b.x) continue;
      const xs = crossingsOf(a, b);
      if (!xs.length) continue;
      const segments =
        routes.get(routeId) ?? new Map<number, readonly number[]>();
      segments.set(i - 1, xs);
      routes.set(routeId, segments);
    }
  }
  return routes;
}

// The line between the ends of an arch is not part of the displayed path.
type Piece =
  { from: Point; to: Point } | { from: Point; to: Point; centre: number };
export function wireHopSegments(
  from: Point,
  to: Point,
  xs: readonly number[],
): Piece[] {
  const pieces: Piece[] = [];
  const step = Math.sign(to.x - from.x) * WIRE_HOP_RADIUS;
  let at = from;
  for (const centre of xs) {
    const a = { x: centre - step, y: from.y },
      b = { x: centre + step, y: from.y };
    pieces.push({ from: at, to: a }, { from: a, to: b, centre });
    at = b;
  }
  pieces.push({ from: at, to });
  return pieces;
}
