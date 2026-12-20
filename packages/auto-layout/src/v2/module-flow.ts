import { orientationTrials } from "./congestion.js";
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

import {
  type Path,
  type Run,
  type Segment,
  type Patch,
  type Bundle,
  originalCrossings,
  projectedCrossings,
  corridorPaths,
  slidingSplices,
  combinePaths,
  bySavings,
} from "./joint-routing.js";
import { fixedRoutingCandidates } from "./fixed-routing.js";
type Proposal = Bundle & { prefix: SchematicEdit[] };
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
function offsets(
  runs: Run[],
  members: Set<string>,
  grid: number,
  joint: boolean,
) {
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
  // A neighbouring track can preserve the pin direction when exact
  // alignment would pull another lead across a conductor.
  if (joint)
    for (const n of [1, -1, 2, -2, 3, -3]) {
      const d = n * grid;
      add(d, 0);
      add(0, d);
      for (const x of nearX) add(x + d, 0);
      for (const y of nearY) add(0, y + d);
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
  mode: "single" | "joint",
  reserveReplay: () => boolean,
  exit?: { outward: Point; correction: number },
): Patch[] {
  if (reserveReplay()) return [];
  const joint = mode === "joint";
  const { wire, shape, a, b } = run;
  const line = shape.centerline;
  const first = line[0],
    last = line.at(-1);
  if (!first || !last) return [];
  if (members.has(a) && members.has(b)) {
    const path = line.map(move);
    if (blocked(run, path, stationary)) return [];
    const cost = projectedCrossings(path, wire, fixed, mode);
    return Number.isFinite(cost)
      ? [{ run, path, turns: 0, saved: 0, cost }]
      : [];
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
  if (joint) {
    paths.push(
      ...corridorPaths(
        from ? move(first) : first,
        from ? last : move(last),
        line,
        grid,
      ),
    );
    for (const splice of slidingSplices(old, move))
      paths.push(from ? splice : splice.reverse());
  }
  const options: Patch[] = [];
  let best: Patch | undefined;
  let score = -Infinity;
  let bestCrossings = Infinity;
  for (const path of paths) {
    if (reserveReplay()) return [];
    if (
      path.length < 2 ||
      path.length > line.length + (joint ? 2 : 1) ||
      !simple(path)
    )
      continue;
    // After a turn, retaining the old heading can point into the body.
    if (exit) {
      const start = path.at(from ? 0 : -1),
        next = path.at(from ? 1 : -2);
      if (
        !start ||
        !next ||
        Math.sign(next.x - start.x) !== exit.outward.x ||
        Math.sign(next.y - start.y) !== exit.outward.y
      )
        continue;
    }
    const corrected = correctedExits(wire, shape, path);
    if (corrected === undefined) continue;
    const turns =
      line.length - path.length + corrected + (exit?.correction ?? 0);
    const saved = length(line) - length(path);
    const value = turns * grid * 5 + saved;
    // An equally short elbow on the other side may still be clear.
    // Reject contacts outright and break geometric ties by crossings.
    if ((!joint && value < score) || blocked(run, path, stationary)) continue;
    if (
      joint &&
      options.some(
        (o) =>
          o.path.length === path.length &&
          o.path.every((p, i) => p.x === path[i]?.x && p.y === path[i]?.y),
      )
    )
      continue;
    const cost = projectedCrossings(path, wire, fixed, mode);
    if (!Number.isFinite(cost)) continue;
    if (joint) options.push({ run, path, turns, saved, cost });
    else if (value > score || cost < bestCrossings) {
      bestCrossings = cost;
      score = value;
      best = { run, path, turns, saved, cost };
    }
  }
  if (!joint) return best ? [best] : [];
  return options
    .sort((a, b) => a.cost - b.cost || b.turns - a.turns || b.saved - a.saved)
    .slice(0, 5);
}

// A straight shortcut can pull a load off its driver's pin column, or
// break the common baseline across repeated stages. Allow the aligned
// objects to travel together or to move along the existing alignment.
function alignments(
  doc: SchematicDocument,
  points: ReturnType<typeof pinPoints>,
) {
  const columns = new Map<string, { instanceId: string; pinName: string }[]>(),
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
      if (!pin) continue;
      const key = JSON.stringify([net.id, pin.x]);
      const group = columns.get(key) ?? [];
      group.push({ instanceId, pinName });
      columns.set(key, group);
    }
  }
  const shared = [...columns.values()].filter((col) => col.length >= 2);
  const pins = new Map<string, Set<string>>();
  for (const col of shared) {
    for (const { instanceId, pinName } of col) {
      const names = pins.get(instanceId) ?? new Set<string>();
      names.add(pinName);
      pins.set(instanceId, names);
    }
  }
  return {
    pins,
    x: shared.map((col) => col.map((p) => p.instanceId)),
    y: [...rows.values()].filter((row) => row.length >= 3),
  };
}

function split(groups: string[][], members: Set<string>) {
  return groups.some(
    (ids) =>
      ids.some((id) => members.has(id)) && ids.some((id) => !members.has(id)),
  );
}

// Legacy pre-topology crossed-lead swap preserved so pre-topology wire
// trims do not tighten topology's wire-length floor before polishFixed.
function crossedPairs(
  incident: Map<string, Run[]>,
  segments: Segment[],
  boxes: Bodies,
  grid: number,
  stopped: () => boolean,
  reserveReplay: () => boolean,
) {
  const changes: Proposal[] = [];
  let pairsLeft = 32;
  const runs = [...new Set([...incident.values()].flat())].filter(
    (r) => r.crossings && r.shape.centerline.length >= 3,
  );
  const empty = new Set<string>();
  for (const [i, a] of runs.entries()) {
    for (const b of runs.slice(i + 1)) {
      if (stopped()) return;
      if (!pairsLeft || reserveReplay()) return changes;
      if (
        a.wire.netId === b.wire.netId ||
        !a.shape.segments.some((s) =>
          b.shape.segments.some((t) =>
            crossesInterior(s.from, s.to, t.from, t.to),
          ),
        )
      )
        continue;
      const fixed = segments.filter(
        (s) => s.wire !== a.wire && s.wire !== b.wire,
      );
      pairsLeft--;
      const pair = [a, b];
      const choices: Patch[][] = [];
      for (const run of pair) {
        if (reserveReplay()) return changes;
        choices.push(
          reconnect(
            run,
            empty,
            (p) => p,
            grid,
            boxes,
            fixed,
            "joint",
            reserveReplay,
          ),
        );
      }
      const accepted = combinePaths(
        choices,
        originalCrossings(pair, fixed),
        "joint",
        () => reserveReplay() || stopped(),
      );
      if (!accepted) return reserveReplay() ? changes : undefined;
      const prefix: SchematicEdit[] = [];
      for (const { patches, drop, turns, saved } of accepted)
        changes.push({ prefix, patches, drop, turns, saved });
    }
  }
  return changes;
}

export function moduleFlowCandidatesV2(
  ir: CompiledCircuitIR,
  doc: SchematicDocument,
  resolver: SymbolResolver,
  stopped: () => boolean,
  mode: "single" | "joint" | "joint-groups" | "orient" | "fixed" = "single",
  deadline?: number,
) {
  const joint = mode === "joint" || mode === "joint-groups" || mode === "fixed";
  // Stop expanding early enough to replay the best completed bundles.
  // Hard cancellation still discards unfinished work immediately.
  const reserveReplay = () =>
    mode !== "single" && deadline !== undefined && Date.now() + 120 >= deadline;
  const empty: { routes: RouteBranch[]; prefix: SchematicEdit[] }[] = [];
  if (
    stopped() ||
    reserveReplay() ||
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
  const grid = doc.presentation.grid;
  const boxes = visibleInstanceBounds(doc, resolver);
  if (mode === "orient") {
    const changes: Proposal[] = [];
    const stop = () => stopped() || reserveReplay();
    const paired = new Set(
      ir.stages.flatMap((s) => s.symmetry?.pairs.flat() ?? []),
    );
    let remaining = 256;
    search: for (const { id, placement } of doc.instances) {
      if (stop()) break;
      const instance = ir.instances.get(id),
        runs = incident.get(id);
      if (
        !instance ||
        !placement ||
        held.has(id) ||
        paired.has(id) ||
        !runs ||
        runs.length > 16 ||
        (!instance.channel && instance.kind !== "passive")
      )
        continue;
      const members = new Set([id]);
      const keepY = split(aligned.y, members);
      const moving = new Set(runs.map((r) => r.wire));
      const fixed = segments.filter((s) => !moving.has(s.wire));
      const before = originalCrossings(runs, fixed);
      const stationary = boxes.filter((b) => b.id !== id);
      trial: for (const { prefix, leads } of orientationTrials(
        instance,
        placement,
        runs,
        grid,
        keepY,
        aligned.pins.get(id) ?? new Set(),
        stop,
      )) {
        if (!remaining--) break search;
        const choices: Patch[][] = [];
        for (const { run, move, exit } of leads) {
          const options = reconnect(
            run,
            members,
            move,
            grid,
            stationary,
            fixed,
            "joint",
            stop,
            exit,
          );
          if (!options.length) continue trial;
          choices.push(options);
        }
        const accepted = combinePaths(choices, before, "joint", stop);
        if (!accepted) break search;
        for (const { patches, drop, turns, saved } of accepted)
          changes.push({ prefix, patches, drop, turns, saved });
      }
    }
    return stopped() ? empty : rankedRoutes(changes, stopped);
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
  const changes =
    mode === "joint" || mode === "fixed"
      ? fixedRoutingCandidates(
          ir,
          doc,
          resolver,
          editable,
          held,
          incident,
          boxes,
          points,
          stopped,
          reserveReplay,
        )
      : mode === "joint-groups"
        ? crossedPairs(incident, segments, boxes, grid, stopped, reserveReplay)
        : [];
  if (!changes) return empty;
  if (mode === "fixed") return rankedRoutes(changes, stopped);
  const patchMode = joint ? "joint" : "single";
  const instances = new Set(doc.instances.map((i) => i.id));
  let trials = 0;
  search: for (const ids of groups(ir, incident)) {
    if (stopped()) return empty;
    if (reserveReplay()) break;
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
    const before = originalCrossings(runs, fixed);
    const bodies = boxes.filter((b) => members.has(b.id));
    const stationary = boxes.filter((b) => !members.has(b.id));
    const maxLength = runs.reduce(
      (sum, r) => sum + length(r.shape.centerline),
      0,
    );
    for (const { x, y } of offsets(runs, members, grid, joint)) {
      if (stopped()) return empty;
      if (reserveReplay()) break search;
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
      // Even unobstructed orthogonal paths cannot beat Manhattan distance.
      if (joint) {
        let lower = 0;
        for (const run of runs) {
          const line = run.shape.centerline;
          const a = line[0],
            b = line.at(-1);
          if (!a || !b) continue;
          const sign = Number(members.has(run.a)) - Number(members.has(run.b));
          lower +=
            Math.abs(a.x - b.x + x * sign) + Math.abs(a.y - b.y + y * sign);
        }
        if (lower > maxLength) continue;
      }
      const choices: Patch[][] = [];
      for (const run of runs) {
        const options = reconnect(
          run,
          members,
          move,
          grid,
          stationary,
          fixed,
          patchMode,
          reserveReplay,
        );
        if (reserveReplay()) break search;
        if (!options.length) break;
        choices.push(options);
      }
      if (choices.length !== runs.length) continue;
      const accepted = combinePaths(
        choices,
        before,
        patchMode,
        () => reserveReplay() || stopped(),
      );
      if (!accepted) {
        if (reserveReplay()) break search;
        return empty;
      }
      if (!accepted.length) continue;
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
      for (const { patches, drop, turns, saved } of accepted)
        changes.push({ prefix, patches, drop, turns, saved });
    }
  }
  return rankedRoutes(changes, stopped);
}

function rankedRoutes(changes: Proposal[], stopped: () => boolean) {
  // Keep high-value crossings first but reserve probes for independent
  // shortcuts. A crowded track can generate many blocked proposals.
  changes.sort(bySavings);
  type BuiltProposal = Proposal & { routes: RouteBranch[] };
  // Many corridors can share a displacement. Probe the best one at
  // each position before spending more replays on the same move.
  const seenMoves = new Set<SchematicEdit[] | string>();
  const first: BuiltProposal[] = [],
    rest: BuiltProposal[] = [];
  for (const change of changes) {
    const routes: RouteBranch[] = [];
    let ok = true;
    for (const { run, path } of change.patches) {
      const patch = redraw(run.wire, run.shape, path);
      if (!patch) {
        ok = false;
        break;
      }
      routes.push(patch.route);
    }
    if (!ok || !routes.length) continue;
    const built: BuiltProposal = { ...change, routes };
    const key = change.prefix.length
      ? JSON.stringify(change.prefix)
      : change.prefix;
    if (seenMoves.has(key)) rest.push(built);
    else {
      seenMoves.add(key);
      first.push(built);
    }
  }
  const proposals: { routes: RouteBranch[]; prefix: SchematicEdit[] }[] = [];
  const take = (c?: BuiltProposal) => {
    if (!c) return;
    proposals.push({ prefix: c.prefix, routes: c.routes });
  };
  for (const tier of [first, rest]) {
    const crossings = tier.filter((c) => c.drop > 0),
      corners = tier.filter((c) => !c.drop);
    for (
      let i = 0;
      i < Math.max(crossings.length, corners.length) && proposals.length < 112;
      i++
    ) {
      if (stopped()) return [];
      take(crossings[i]);
      if (proposals.length < 112) take(corners[i]);
    }
  }
  return proposals;
}
