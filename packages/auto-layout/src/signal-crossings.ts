import {
  buildEndpointObjectLookup,
  resolveCommittedDocumentLogicalNets,
  resolveRouteGeometry,
} from "@icm/derived";
import { routeEnd, type SchematicDocument } from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { classifyNets } from "./net-roles.js";
import { planningMemo } from "./planning-reuse.js";

interface Run {
  net: string;
  line: number;
  lo: number;
  hi: number;
}

/** Canonical visible runs: splitting at a bend, tap or Route boundary cannot
 * turn a through-crossing into two endpoint touches. */
function continuous(runs: Run[]): Run[] {
  runs.sort(
    (a, b) =>
      (a.net < b.net ? -1 : a.net > b.net ? 1 : 0) ||
      a.line - b.line ||
      a.lo - b.lo,
  );
  const result: Run[] = [];
  for (const run of runs) {
    const last = result.at(-1);
    if (
      last &&
      last.net === run.net &&
      last.line === run.line &&
      run.lo <= last.hi
    )
      last.hi = Math.max(last.hi, run.hi);
    else result.push(run);
  }
  return result;
}

/** Distinct perpendicular through-crossings between non-rail logical Nets.
 * null means the drawing contains signal geometry outside this scalar,
 * orthogonal measure. The full route audit remains the safety authority. */
export function signalCrossings(
  document: SchematicDocument,
  resolver: SymbolResolver,
): number | null {
  return planningMemo(document, resolver, "orthogonal-signal-crossings", () => {
    const logical = resolveCommittedDocumentLogicalNets(document);
    const netId = (id: string) => logical.byBaseNetId.get(id)?.id ?? id;
    const rails = new Set(
      [...classifyNets(document, resolver).rails.keys()].map(netId),
    );
    const horizontal: Run[] = [];
    const vertical: Run[] = [];
    const lookup = buildEndpointObjectLookup(document);
    for (const route of document.routes) {
      if (route.members?.some((lane) => !rails.has(netId(lane.netId))))
        return null;
      const net = netId(route.netId);
      if (rails.has(net)) continue;
      if (route.start.memberId || routeEnd(route).memberId) return null;
      const geometry = resolveRouteGeometry(
        document,
        resolver,
        route,
        undefined,
        lookup,
      );
      if (!geometry) return null;
      for (const { from, to } of geometry.segments) {
        if (from.x === to.x && from.y === to.y) continue;
        if (from.x === to.x)
          vertical.push({
            net,
            line: from.x,
            lo: Math.min(from.y, to.y),
            hi: Math.max(from.y, to.y),
          });
        else if (from.y === to.y)
          horizontal.push({
            net,
            line: from.y,
            lo: Math.min(from.x, to.x),
            hi: Math.max(from.x, to.x),
          });
        else return null;
      }
    }
    const across = continuous(horizontal);
    const down = continuous(vertical);
    // The same pair of nets can each have a horizontal and vertical run
    // through the same point. Count that visual decision once.
    const crossings = new Set<string>();
    for (const h of across)
      for (const v of down) {
        if (
          h.net !== v.net &&
          h.lo < v.line &&
          v.line < h.hi &&
          v.lo < h.line &&
          h.line < v.hi
        )
          crossings.add(
            JSON.stringify([v.line, h.line, ...[h.net, v.net].sort()]),
          );
      }
    return crossings.size;
  });
}
