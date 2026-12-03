import {
  resolveDocumentLogicalNets,
  resolveDocumentRoutingGeometry,
  unitDirection,
} from "@icm/derived";
import { routeEnd, type Point, type SchematicDocument } from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { planningMemo } from "./planning-reuse.js";
type Route = SchematicDocument["routes"][number];

interface Span {
  net: string;
  direction: number; // 0 and 1 preserve the exact horizontal and vertical frames.
  track: number;
  lo: number;
  hi: number;
  tolerance: number;
}

interface AngledSegment {
  net: string;
  a: Point;
  b: Point;
  heading: number;
}
const PROJECTION_ROUNDOFF = 32 * Number.EPSILON;

/** A shared orthonormal frame makes normal differences true perpendicular
 * distances and positive along-track overlap the shared conductor length. */
function projectedSpans(pieces: AngledSegment[], grid: number): Span[] {
  pieces.sort((a, b) => a.heading - b.heading);
  const result: Span[] = [];
  for (let i = 0, direction = 2; i < pieces.length; direction++) {
    const first = pieces[i]!;
    const heading = first.heading;
    const unit = unitDirection(first.a, first.b)!;
    const sign = first.b.x > first.a.x ? 1 : -1;
    const ux = unit.x * sign,
      uy = unit.y * sign;
    const along = (p: Point) => (p.x - first.a.x) * ux + (p.y - first.a.y) * uy;
    const normal = (p: Point) =>
      (p.y - first.a.y) * ux - (p.x - first.a.x) * uy;
    const lines: Span[] = [];
    let scale = grid;
    while (
      i < pieces.length &&
      pieces[i]!.heading - heading <= PROJECTION_ROUNDOFF
    ) {
      const { net, a, b } = pieces[i++]!;
      const start = along(a),
        end = along(b),
        track = normal(a);
      scale = Math.max(scale, Math.abs(start), Math.abs(end), Math.abs(track));
      lines.push({
        net,
        direction,
        track,
        lo: Math.min(start, end),
        hi: Math.max(start, end),
        tolerance: 0,
      });
    }
    // The same oblique line or a boundary at exactly two grid steps can differ
    // by a few floating-point ulps after projection.
    const tolerance = scale * PROJECTION_ROUNDOFF;
    lines.sort((a, b) => a.track - b.track);
    let reference = -Infinity;
    for (const line of lines) {
      if (line.track - reference > tolerance) reference = line.track;
      line.track = reference;
      line.tolerance = tolerance;
      result.push(line);
    }
  }
  return result;
}

function scalarWire(route: Route) {
  return (
    !route.members &&
    !route.start.memberId &&
    !routeEnd(route).memberId &&
    (!route.presentation || route.presentation === "wire")
  );
}

function wireSpans(doc: SchematicDocument, res: SymbolResolver) {
  return planningMemo(doc, res, "parallel-wire-spans", () => {
    const logical = resolveDocumentLogicalNets(doc);
    const geometry = resolveDocumentRoutingGeometry(doc, res);
    const spans: Span[] = [];
    const angled: AngledSegment[] = [];
    for (const r of doc.routes) {
      if (!scalarWire(r)) continue;
      const net = logical.byBaseNetId.get(r.netId)?.id ?? r.netId;
      for (const { from, to } of geometry.routes.get(r.id)?.segments ?? []) {
        const dx = to.x - from.x,
          dy = to.y - from.y;
        if (dx === 0 && dy === 0) continue;
        if (dx !== 0 && dy !== 0) {
          // Reversing an edge leaves its undirected slope unchanged.
          angled.push({ net, a: from, b: to, heading: Math.atan(dy / dx) });
          continue;
        }
        const axis = dx === 0 ? "y" : "x",
          cross = dx === 0 ? "x" : "y";
        spans.push({
          net,
          direction: dx === 0 ? 1 : 0,
          track: from[cross],
          lo: Math.min(from[axis], to[axis]),
          hi: Math.max(from[axis], to[axis]),
          tolerance: 0,
        });
      }
    }
    for (const line of projectedSpans(angled, doc.presentation.grid))
      spans.push(line);
    // One physical run can be represented by a chain of routes, or by
    // overlapping collinear pieces of the same logical net.
    spans.sort(
      (a, b) =>
        a.direction - b.direction ||
        a.track - b.track ||
        a.net.localeCompare(b.net) ||
        a.lo - b.lo,
    );
    const merged: Span[] = [];
    for (const s of spans) {
      const prev = merged.at(-1);
      if (
        prev &&
        prev.direction === s.direction &&
        prev.track === s.track &&
        prev.net === s.net &&
        prev.hi + s.tolerance >= s.lo
      )
        prev.hi = Math.max(prev.hi, s.hi);
      else merged.push(s);
    }
    return merged;
  });
}

function overlap(a: Span, b: Span) {
  return Math.min(a.hi, b.hi) - Math.max(a.lo, b.lo);
}

/** Positive separation only. Collinear shorts and crossings have their own
 * routing diagnostics. A run shared by two nearby tracks counts once per
 * foreign net pair. Distances and shared lengths are in grid steps. */
export function parallelWireClearance(
  doc: SchematicDocument,
  res: SymbolResolver,
) {
  return planningMemo(doc, res, "parallel-wire-clearance", () => {
    const spans = wireSpans(doc, res);
    const grid = doc.presentation.grid;
    let minimum = Infinity,
      closeOverlapGrid = 0,
      shortfallGrid2 = 0;
    for (const [i, a] of spans.entries()) {
      for (let j = i + 1; j < spans.length; j++) {
        const b = spans[j]!;
        const distance = b.track - a.track;
        const gap =
          Math.abs(distance - 2 * grid) <= a.tolerance ? 2 : distance / grid;
        if (b.direction !== a.direction || (gap >= 2 && gap >= minimum)) break;
        if (!gap || a.net === b.net) continue;
        const length = overlap(a, b) / grid;
        if (length <= a.tolerance / grid) continue;
        minimum = Math.min(minimum, gap);
        if (gap < 2) {
          closeOverlapGrid += length;
          shortfallGrid2 += length * (2 - gap);
        }
      }
    }
    return {
      closeOverlapGrid,
      shortfallGrid2,
      minimumGapGrid: Number.isFinite(minimum) ? minimum : null,
    };
  });
}

/** A placement may shorten crowded runs while keeping its tightest gap. */
export function retainsParallelWireClearance(
  incumbent: SchematicDocument,
  candidate: SchematicDocument,
  resolver: SymbolResolver,
) {
  const before = parallelWireClearance(incumbent, resolver);
  const after = parallelWireClearance(candidate, resolver);
  return (
    after.closeOverlapGrid <= before.closeOverlapGrid &&
    after.shortfallGrid2 <= before.shortfallGrid2 &&
    (before.minimumGapGrid === null ||
      after.minimumGapGrid === null ||
      after.minimumGapGrid >= before.minimumGapGrid)
  );
}
