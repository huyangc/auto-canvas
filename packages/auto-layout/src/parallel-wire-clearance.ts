import {
  resolveDocumentLogicalNets,
  resolveDocumentRoutingGeometry,
} from "@icm/derived";
import { routeEnd, type Point, type SchematicDocument } from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { planningMemo } from "./planning-reuse.js";
type Route = SchematicDocument["routes"][number];

interface Span {
  net: string;
  axis: "x" | "y"; // Direction of travel along the conductor.
  track: number;
  lo: number;
  hi: number;
}

function span(net: string, a: Point, b: Point): Span | undefined {
  const axis = a.x === b.x ? "y" : a.y === b.y ? "x" : undefined;
  if (!axis || a[axis] === b[axis]) return;
  return {
    net,
    axis,
    track: axis === "x" ? a.y : a.x,
    lo: Math.min(a[axis], b[axis]),
    hi: Math.max(a[axis], b[axis]),
  };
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
    for (const r of doc.routes) {
      if (!scalarWire(r)) continue;
      const net = logical.byBaseNetId.get(r.netId)?.id ?? r.netId;
      for (const { from, to } of geometry.routes.get(r.id)?.segments ?? []) {
        const piece = span(net, from, to);
        if (piece) spans.push(piece);
      }
    }
    // One physical run can be represented by a chain of routes, or by
    // overlapping collinear pieces of the same logical net.
    spans.sort(
      (a, b) =>
        a.axis.localeCompare(b.axis) ||
        a.track - b.track ||
        a.net.localeCompare(b.net) ||
        a.lo - b.lo,
    );
    const merged: Span[] = [];
    for (const s of spans) {
      const prev = merged.at(-1);
      if (
        prev &&
        prev.axis === s.axis &&
        prev.track === s.track &&
        prev.net === s.net &&
        prev.hi >= s.lo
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
        const gap = (b.track - a.track) / grid;
        if (b.axis !== a.axis || (gap >= 2 && gap >= minimum)) break;
        if (!gap || a.net === b.net) continue;
        const length = overlap(a, b) / grid;
        if (length <= 0) continue;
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
