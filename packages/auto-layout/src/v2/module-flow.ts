import { alignmentFamily } from "../aligned-moves.js";
import { visibleInstanceBounds } from "@icm/derived";
import type { SchematicEdit } from "@icm/edit-engine";
import {
  routeEndpoints,
  type Point,
  type Rect,
  type RouteBranch,
  type RouteEndpoint,
  type SchematicDocument,
} from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import {
  correctedExits,
  directPaths,
  editableTracks,
  length,
  redraw,
  simple,
} from "../drawing-candidates.js";
import { boxesIntersect, pinPoints } from "../geometry.js";
import { protectedObjects } from "../global-route-order.js";
import { plannedGeometry } from "../planning-reuse.js";
import { crossesInterior } from "../routing-audit.js";
import { simplifyPolyline } from "./router-grid.js";
import type { CompiledCircuitIR } from "./types.js";

type Path = readonly Point[];
type Run = {
  wire: RouteBranch;
  shape: NonNullable<ReturnType<typeof plannedGeometry>>;
  a: string;
  b: string;
  crossings: number;
};
type Segment = { wire: RouteBranch; from: Point; to: Point };
type Patch = { run: Run; path: Path; turns: number; saved: number };
type Proposal = {
  prefix: SchematicEdit[];
  patches: Patch[];
  drop: number;
  turns: number;
  saved: number;
};
const owner = (e: RouteEndpoint) =>
  e.kind === "terminal" ? e.instanceId : e.junctionId;
const maxTrials = 6200;
const maxGroup = 14;

// Combine each driver with its local leaves before trying whole stages,
// columns, feedback networks and adjacent branches across stage boundaries.
// Unit choices overlap. Only complete candidate transactions are committed.
function* groups(ir: CompiledCircuitIR, incident: Map<string, Run[]>) {
  const peers = (id: string) =>
    (incident.get(id) ?? []).map((r) => (r.a === id ? r.b : r.a));
  const leaves = (id: string) =>
    peers(id).filter((p) => incident.get(p)?.length === 1);
  for (const id of incident.keys()) {
    const local = leaves(id);
    for (const peer of local) yield [id, peer];
    if (local.length > 1) yield [id, ...local];
  }
  for (const stage of ir.stages) yield stage.memberIds;
  for (const stage of ir.stages)
    for (const col of stage.columns) yield col.members;
  for (const m of [...ir.feedbackModules, ...ir.bridgeModules])
    yield m.memberIds;
  for (const id of incident.keys()) yield [id];
  function* withLeaves(ids: string[]) {
    yield ids;
    const local = ids.flatMap(leaves);
    if (local.length) yield [...ids, ...local];
  }
  for (const [id, runs] of incident) {
    if (runs.length < 2) continue;
    for (const { a, b } of runs)
      if (a === id && (incident.get(b)?.length ?? 0) > 1)
        yield* withLeaves([a, b]);
  }
  for (const [id, runs] of incident) {
    if (runs.length < 2 || runs.length > 4) continue;
    const ends = peers(id);
    for (const [i, a] of ends.entries())
      for (const b of ends.slice(i + 1)) yield* withLeaves([id, a, b]);
  }
}

// Project the cut pins onto their destination and nearby bends. Combine
// projections from different leads to place a module in both dimensions.
// Crossed leads also get nearby corridors on either side of the old track.
function offsets(runs: Run[], members: Set<string>, grid: number) {
  const xs = new Set<number>(),
    ys = new Set<number>();
  for (const { a, b, shape } of runs) {
    if (members.has(a) === members.has(b)) continue;
    const line = members.has(a)
      ? shape.centerline
      : [...shape.centerline].reverse();
    const start = line[0],
      end = line.at(-1);
    if (!start || !end) continue;
    for (const p of [end, ...line.slice(1, 3)]) {
      if (p.x !== start.x) xs.add(p.x - start.x);
      if (p.y !== start.y) ys.add(p.y - start.y);
    }
  }
  const steps: Point[] = [];
  const seen = new Set<string>();
  const add = (x: number, y: number) => {
    const key = x + "," + y;
    if (seen.has(key) || (!x && !y) || Math.abs(x) + Math.abs(y) > 45 * grid)
      return;
    seen.add(key);
    steps.push({ x, y });
  };
  for (const x of xs) add(x, 0);
  for (const y of ys) add(0, y);
  const nearX = [...xs].slice(0, 4),
    nearY = [...ys].slice(0, 4);
  for (const x of nearX) for (const y of nearY) add(x, y);
  if (runs.some((r) => r.crossings)) {
    for (const n of [2, 3, 4]) {
      for (const x of xs) add(x - Math.sign(x) * n * grid, 0);
      for (const y of ys) add(0, y - Math.sign(y) * n * grid);
    }
    for (const n of [1, -1, 2, -2, 3, -3, 4, -4, 6, -6, 8, -8]) {
      add(n * grid, 0);
      add(0, n * grid);
      if (Math.abs(n) <= 3) {
        for (const x of nearX.slice(0, 3)) add(x, n * grid);
        for (const y of nearY.slice(0, 3)) add(n * grid, y);
      }
    }
  }
  return steps;
}

// Reject blocked corridors before they can crowd out feasible proposals.
// All paths here are orthogonal, so a pair of interval tests suffices.
function intrudes(a: Point, b: Point, q: Rect) {
  return (
    Math.min(a.x, b.x) < q.x + q.width &&
    Math.max(a.x, b.x) > q.x &&
    Math.min(a.y, b.y) < q.y + q.height &&
    Math.max(a.y, b.y) > q.y
  );
}

type Bodies = ReturnType<typeof visibleInstanceBounds>;

function blocked(run: Run, path: Path, stationary: Bodies) {
  return path.some((b, i) => {
    const a = path[i - 1];
    return (
      a &&
      stationary.some(
        ({ id, bounds }) =>
          id !== run.a && id !== run.b && intrudes(a, b, bounds),
      )
    );
  });
}

function reconnect(
  run: Run,
  members: Set<string>,
  move: (p: Point) => Point,
  grid: number,
  stationary: Bodies,
  fixed: Segment[],
): Patch | undefined {
  const { wire, shape, a, b } = run;
  const line = shape.centerline;
  const first = line[0],
    last = line.at(-1);
  if (!first || !last) return;
  if (members.has(a) && members.has(b)) {
    const path = line.map(move);
    if (blocked(run, path, stationary)) return;
    return { run, path, turns: 0, saved: 0 };
  }
  const from = members.has(a);
  const paths: Path[] = directPaths(
    from ? move(first) : first,
    from ? last : move(last),
  );
  // Leave the remote route untouched if a short splice suffices.
  const old = from ? line : [...line].reverse();
  for (let j = 1; j < Math.min(4, line.length - 1); j++) {
    const at = old[j];
    if (!at) break;
    for (const way of directPaths(move(from ? first : last), at)) {
      const path = simplifyPolyline([...way, ...old.slice(j + 1)]);
      paths.push(from ? path : [...path].reverse());
    }
  }
  let best: Patch | undefined;
  let score = -Infinity;
  let bestCrossings = Infinity;
  for (const path of paths) {
    if (path.length < 2 || path.length > line.length + 1 || !simple(path))
      continue;
    const corrected = correctedExits(wire, shape, path);
    if (corrected === undefined) continue;
    const turns = line.length - path.length + corrected;
    const saved = length(line) - length(path);
    const value = turns * grid * 5 + saved;
    // An equally short elbow on the other side may still be clear.
    // Reject contacts outright and break geometric ties by crossings.
    if (value < score || blocked(run, path, stationary)) continue;
    const cost = projectedCrossings(path, wire, fixed, true);
    if (Number.isFinite(cost) && (value > score || cost < bestCrossings)) {
      bestCrossings = cost;
      score = value;
      best = { run, path, turns, saved };
    }
  }
  return best;
}

// Count each affected pair once, including crossings between two
// boundary wires that are both reconnected by the same translation.
function crossings(
  paths: { run: Run; path: Path }[],
  fixed: Segment[],
  rejectTouches = false,
) {
  const prior: Segment[] = [];
  let count = 0;
  for (const {
    run: { wire },
    path,
  } of paths) {
    count +=
      projectedCrossings(path, wire, fixed, rejectTouches) +
      projectedCrossings(path, wire, prior, rejectTouches);
    if (!Number.isFinite(count)) return Infinity;
    for (let i = 1; i < path.length; i++) {
      const from = path[i - 1],
        to = path[i];
      if (from && to) prior.push({ wire, from, to });
    }
  }
  return count;
}

// A touch or overlap with a different net is never a crossing reduction.
function projectedCrossings(
  line: Path,
  wire: RouteBranch,
  segments: Segment[],
  rejectTouches = false,
) {
  let count = 0;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1],
      b = line[i];
    if (!a || !b) continue;
    const left = Math.min(a.x, b.x),
      right = Math.max(a.x, b.x),
      top = Math.min(a.y, b.y),
      bottom = Math.max(a.y, b.y);
    for (const { wire: other, from, to } of segments) {
      if (
        wire.netId === other.netId ||
        right < Math.min(from.x, to.x) ||
        left > Math.max(from.x, to.x) ||
        bottom < Math.min(from.y, to.y) ||
        top > Math.max(from.y, to.y)
      )
        continue;
      if (crossesInterior(a, b, from, to)) count++;
      else if (rejectTouches) return Infinity;
    }
  }
  return count;
}

// A straight shortcut can pull a load off its driver's pin column, or
// break the common baseline across repeated stages. Allow the aligned
// objects to travel together or to move along the existing alignment.
function alignments(
  doc: SchematicDocument,
  points: ReturnType<typeof pinPoints>,
) {
  const columns = new Map<string, string[]>(),
    rows = new Map<string, string[]>();
  const add = (sets: Map<string, string[]>, key: string, id: string) => {
    const group = sets.get(key) ?? [];
    group.push(id);
    sets.set(key, group);
  };
  for (const i of doc.instances) {
    if (i.placement)
      add(
        rows,
        JSON.stringify([alignmentFamily(i.symbolId), i.placement.position.y]),
        i.id,
      );
  }
  const terminals = new Map(
    points.map((p) => [JSON.stringify([p.instanceId, p.pinName]), p.point]),
  );
  for (const net of doc.nets) {
    for (const { instanceId, pinName } of net.terminals) {
      const pin = terminals.get(JSON.stringify([instanceId, pinName]));
      if (pin) add(columns, JSON.stringify([net.id, pin.x]), instanceId);
    }
  }
  return {
    x: [...columns.values()].filter((col) => col.length >= 2),
    y: [...rows.values()].filter((row) => row.length >= 3),
  };
}

function split(groups: string[][], members: Set<string>) {
  return groups.some(
    (ids) =>
      ids.some((id) => members.has(id)) && ids.some((id) => !members.has(id)),
  );
}

export function moduleFlowCandidatesV2(
  ir: CompiledCircuitIR,
  doc: SchematicDocument,
  resolver: SymbolResolver,
  stopped: () => boolean,
) {
  const empty: { routes: RouteBranch[]; prefix: SchematicEdit[] }[] = [];
  if (
    stopped() ||
    doc.routes.length > 128 ||
    doc.junctions.length > 128 ||
    doc.instances.length > 96
  )
    return empty;
  const editable = editableTracks(doc, resolver, stopped);
  if (!editable) return empty;
  const positions = new Map(
    doc.instances.map((i) => [i.id, i.placement?.position]),
  );
  const held = protectedObjects(doc, true);
  for (const j of doc.junctions) {
    positions.set(j.id, j.position);
    if (j.contactAnchor) held.add(j.contactAnchor.instanceId);
    if (
      j.contactAnchor ||
      j.members ||
      j.styleOverride ||
      j.documentStyle ||
      (j.role && j.role !== "branch")
    )
      held.add(j.id);
  }
  // Don't split coincident instance contacts that have no route of their own.
  const pins = new Map<string, string>();
  const points = pinPoints(doc, resolver);
  const aligned = alignments(doc, points);
  for (const { point, instanceId } of points) {
    const key = point.x + "," + point.y;
    const other = pins.get(key);
    if (other && other !== instanceId) {
      held.add(other);
      held.add(instanceId);
    }
    pins.set(key, instanceId);
  }
  const segments: Segment[] = [];
  const incident = new Map<string, Run[]>();
  for (const wire of doc.routes) {
    if (stopped()) return empty;
    const shape = plannedGeometry(doc, resolver, wire);
    if (!shape || segments.length + shape.segments.length > 320) return empty;
    for (const { from, to } of shape.segments)
      segments.push({ wire, from, to });
    const [first, last] = routeEndpoints(wire);
    const a = owner(first),
      b = owner(last);
    if (!editable.paths.has(wire)) {
      held.add(a);
      held.add(b);
      continue;
    }
    const run: Run = { wire, a, b, shape, crossings: 0 };
    for (const id of [a, b]) {
      const entries = incident.get(id) ?? [];
      entries.push(run);
      incident.set(id, entries);
    }
  }
  for (const [id, runs] of incident)
    for (const run of runs)
      if (run.a === id)
        run.crossings = projectedCrossings(
          run.shape.centerline,
          run.wire,
          segments,
        );
  const seen = new Set<string>();
  const changes: Proposal[] = [];
  const grid = doc.presentation.grid;
  const boxes = visibleInstanceBounds(doc, resolver);
  const instances = new Set(doc.instances.map((i) => i.id));
  let trials = 0;
  search: for (const ids of groups(ir, incident)) {
    if (stopped()) return empty;
    const members = new Set(ids);
    if (
      !members.size ||
      members.size > maxGroup ||
      ids.some((id) => held.has(id) || !incident.has(id) || !positions.get(id))
    )
      continue;
    const key = JSON.stringify([...members].sort());
    if (seen.has(key)) continue;
    seen.add(key);
    const runs = [...new Set(ids.flatMap((id) => incident.get(id) ?? []))];
    if (!runs.length || runs.length > 20) continue;
    const keepX = split(aligned.x, members),
      keepY = split(aligned.y, members);
    if (keepX && keepY) continue;
    const moving = new Set(runs.map((r) => r.wire));
    const fixed = segments.filter((s) => !moving.has(s.wire));
    const before = crossings(
      runs.map((run) => ({ run, path: run.shape.centerline })),
      fixed,
    );
    const bodies = boxes.filter((b) => members.has(b.id));
    const stationary = boxes.filter((b) => !members.has(b.id));
    for (const { x, y } of offsets(runs, members, grid)) {
      if (stopped()) return empty;
      if ((x && keepX) || (y && keepY)) continue;
      if (++trials > maxTrials) break search;
      const move = (p: Point) => ({ x: p.x + x, y: p.y + y });
      if (
        bodies.some(({ bounds }) => {
          const at = { ...bounds, ...move(bounds) };
          return (
            stationary.some((b) => boxesIntersect(at, b.bounds)) ||
            fixed.some(({ from, to }) => intrudes(from, to, at))
          );
        })
      )
        continue;
      const patches: Patch[] = [];
      let turns = 0,
        saved = 0;
      for (const run of runs) {
        const patch = reconnect(run, members, move, grid, stationary, fixed);
        if (!patch) break;
        turns += patch.turns;
        saved += patch.saved;
        patches.push(patch);
      }
      if (patches.length !== runs.length || saved < 0 || turns < 0) continue;
      const drop = before - crossings(patches, fixed, true);
      if (drop < 0 || (!drop && !turns)) continue;
      const prefix: SchematicEdit[] = [];
      for (const id of members) {
        const point = positions.get(id);
        if (!point) continue;
        const position = move(point);
        prefix.push(
          instances.has(id)
            ? { kind: "move_instance", instanceId: id, position }
            : { kind: "move_junction", junctionId: id, position },
        );
      }
      changes.push({ prefix, patches, drop, turns, saved });
    }
  }
  return rankedRoutes(changes, stopped);
}

function rankedRoutes(changes: Proposal[], stopped: () => boolean) {
  // Keep high-value crossings first but reserve probes for independent
  // shortcuts. A crowded track can generate many blocked proposals.
  changes.sort(
    (a, b) => b.drop - a.drop || b.turns - a.turns || b.saved - a.saved,
  );
  const crossings = changes.filter((c) => c.drop > 0),
    corners = changes.filter((c) => !c.drop);
  const proposals: { routes: RouteBranch[]; prefix: SchematicEdit[] }[] = [];
  const take = (c?: Proposal) => {
    if (!c) return;
    const routes: RouteBranch[] = [];
    for (const { run, path } of c.patches) {
      const patch = redraw(run.wire, run.shape, path);
      if (!patch) return;
      routes.push(patch.route);
    }
    proposals.push({ prefix: c.prefix, routes });
  };
  for (
    let i = 0;
    i < Math.max(crossings.length, corners.length) && proposals.length < 112;
    i++
  ) {
    if (stopped()) return [];
    take(crossings[i]);
    take(corners[i]);
  }
  return proposals;
}
