import { plannedGeometry } from "./planning-reuse.js";
import { routeEndpoints, type Point, type SchematicDocument } from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { drawnBodyLeads, protectedObjects } from "./global-route-order.js";
import { classifyNets } from "./net-roles.js";
import { crossesInterior } from "./routing-audit.js";
import { sharedTracks } from "./shared-track.js";
import { compareIds } from "./recognize.js";

type Branch = SchematicDocument["routes"][number];
type Segment = { from: Point; to: Point };
const length = (a: Point, b: Point) =>
  Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
const between = (x: number, a: number, b: number) =>
  x > Math.min(a, b) && x < Math.max(a, b);

// Cheap shortlist only. The transaction audit owns touches, coincident
// crossings and the final check against all obstacles.
function estimate(line: readonly Point[], obstacles: readonly Segment[]) {
  let crossings = 0,
    wire = 0;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1]!,
      b = line[i]!;
    wire += length(a, b);
    const x = a.x === b.x ? "y" : "x",
      y = x === "x" ? "y" : "x";
    for (const { from, to } of obstacles)
      if (
        from[x] === to[x]
          ? between(from[x], a[x], b[x]) && between(a[y], from[y], to[y])
          : from[y] !== to[y] && crossesInterior(a, b, from, to)
      )
        crossings++;
  }
  return { crossings, wire };
}

function* tracks(
  line: readonly Point[],
  obstacles: readonly Segment[],
  grid: number,
) {
  const a = line[0]!,
    b = line[1]!,
    c = line[2]!,
    d = line[3];
  if (!d) {
    if (a.x !== c.x && a.y !== c.y)
      yield [a, { x: a.x + c.x - b.x, y: a.y + c.y - b.y }, c];
    return;
  }
  const axis = b.x === c.x ? "x" : "y";
  if (a[axis] === b[axis] || c[axis] === d[axis]) return;
  // A crossing changes when the track passes the end of another wire.
  // Test neighbouring grid lines instead of scanning the entire canvas.
  const levels = new Set<number>();
  const add = (p: Point) => {
    const value = Math.round(p[axis] / grid) * grid;
    levels.add(value - grid);
    levels.add(value + grid);
  };
  add(a);
  add(d);
  for (const { from, to } of obstacles) {
    if (levels.size >= 128) break;
    add(from);
    add(to);
  }
  for (const value of levels) {
    if (value === b[axis] || value === a[axis] || value === d[axis]) continue;
    yield [a, { ...b, [axis]: value }, { ...c, [axis]: value }, d];
  }
}

export function signalTrackCandidates(
  source: SchematicDocument,
  doc: SchematicDocument,
  resolver: SymbolResolver,
  stopped: () => boolean,
) {
  if (stopped()) return [];
  const roles = classifyNets(doc, resolver);
  if (stopped()) return [];
  const protectedIds = protectedObjects(doc);
  if (stopped()) return [];
  const leads = drawnBodyLeads(doc, resolver);
  const paths = [];
  let scan = doc.routes.length;
  for (const route of doc.routes) {
    if (stopped()) return [];
    const geometry = plannedGeometry(doc, resolver, route);
    paths.push({ route, geometry });
    scan += geometry?.segments.length ?? 0;
  }
  const eligible = new Map<Branch, readonly Point[]>();
  const proposals: { route: Branch; drop: number; extra: number }[] = [];
  // Previews are budgeted separately. Bound the work needed to get to
  // the first preview, including scans that yield no useful candidates.
  let remaining = 4_000_000;
  branches: for (const { route, geometry } of paths) {
    if (stopped()) return [];
    if (
      !geometry ||
      route.members ||
      (route.presentation && route.presentation !== "wire") ||
      route.styleOverride ||
      route.documentStyle ||
      routeEndpoints(route).some((e) => e.memberId !== undefined) ||
      route.legs.some((l) => l.mode === "trunk") ||
      route.legs.length < 2 ||
      route.legs.length > 3 ||
      roles.rails.has(route.netId) ||
      ["supply", "ground"].includes(roles.byNet.get(route.netId) ?? "") ||
      protectedIds.has(route.netId) ||
      protectedIds.has(route.id) ||
      route.legs.some(
        (l) =>
          l.mode === "locked" ||
          protectedIds.has(l.id) ||
          (l.to.kind === "bend" && protectedIds.has(l.to.bendId)),
      ) ||
      routeEndpoints(route).some(
        (e) =>
          e.kind === "terminal" && e.pinName === "B" && leads.has(e.instanceId),
      ) ||
      geometry.segments.some((s) => s.from.x !== s.to.x && s.from.y !== s.to.y)
    )
      continue;
    const line = geometry.centerline;
    if (line.length !== route.legs.length + 1) continue;
    // Require real corners. A collinear intermediate point cannot be
    // shifted as if it were a bend without introducing a diagonal.
    if (
      line
        .slice(1, -1)
        .some((p, i) => (line[i]!.x === p.x) === (p.x === line[i + 2]!.x))
    )
      continue;
    eligible.set(route, line);
    if ((remaining -= scan) < 0) break;
    const obstacles = paths.flatMap((p) =>
      p.route.netId !== route.netId ? (p.geometry?.segments ?? []) : [],
    );
    const work = (line.length - 1) * Math.max(1, obstacles.length);
    if ((remaining -= work) < 0) break;
    const prior = estimate(line, obstacles);
    if (!prior.crossings && prior.wire <= length(line[0]!, line.at(-1)!))
      continue;
    for (const next of tracks(line, obstacles, doc.presentation.grid)) {
      if (stopped()) return [];
      // Escape legs have a direction contract at the terminal.
      if (
        route.legs.some(
          (l, i) =>
            l.mode === "escape" &&
            (line[i + 1]!.x - line[i]!.x) * (next[i + 1]!.x - next[i]!.x) +
              (line[i + 1]!.y - line[i]!.y) * (next[i + 1]!.y - next[i]!.y) <=
              0,
        )
      )
        continue;
      if ((remaining -= work) < 0) break branches;
      const score = estimate(next, obstacles);
      // Keep the pair-count guard even though the final audit counts
      // locations. A third wire through a crossing can reduce locations
      // while making more wire pairs intersect.
      const drop = prior.crossings - score.crossings,
        extra = score.wire - prior.wire;
      if (
        drop < 0 ||
        (!drop && extra >= 0) ||
        extra > 12 * doc.presentation.grid * drop
      )
        continue;
      const legs = route.legs.map((l, i) =>
        l.to.kind === "bend"
          ? { ...l, to: { ...l.to, position: next[i + 1]! } }
          : l,
      );
      proposals.push({ route: { ...route, legs }, drop, extra });
    }
  }
  if (stopped()) return [];
  const singles = proposals.sort(
    (a, b) =>
      b.drop - a.drop ||
      a.extra - b.extra ||
      compareIds(a.route.id, b.route.id),
  );
  // Both streams share the same preview and replay budgets. Alternate
  // while both have work so neither can spend every slot on its own.
  if (stopped()) return [];
  const shared = [...sharedTracks(source, doc, eligible, stopped)];
  if (stopped()) return [];
  const ordered: typeof shared = [];
  for (let i = 0; i < Math.max(shared.length, singles.length); i++) {
    const stub = shared[i],
      single = singles[i];
    if (stub) ordered.push(stub);
    if (single) ordered.push({ routes: [single.route], prefix: [] });
  }
  return ordered;
}
