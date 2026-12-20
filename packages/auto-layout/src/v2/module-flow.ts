import {
  type DualRetarget,
  orientationTrials,
  pairOrientationTrials,
} from "./congestion.js";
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
function* groups(
  ir: CompiledCircuitIR,
  incident: Map<string, Run[]>,
  includeSymmetricPairs = true,
) {
  const peers = (id: string) =>
    (incident.get(id) ?? []).map((r) => (r.a === id ? r.b : r.a));
  const leaves = (id: string) =>
    peers(id).filter((p) => incident.get(p)?.length === 1);
  for (const id of incident.keys()) {
    const local = leaves(id);
    for (const peer of local) yield [id, peer];
    if (local.length > 1) yield [id, ...local];
  }
  function* withLeaves(ids: string[]) {
    yield ids;
    const local = ids.flatMap(leaves);
    if (local.length) yield [...ids, ...local];
  }
  for (const stage of ir.stages) yield stage.memberIds;
  for (const stage of ir.stages)
    for (const col of stage.columns) yield col.members;
  if (includeSymmetricPairs) {
    for (const stage of ir.stages) {
      const pairs = stage.symmetry?.pairs ?? [];
      const mateOf = new Map<string, string>();
      for (const [leftId, rightId] of pairs) {
        if (leftId !== rightId) {
          mateOf.set(leftId, rightId);
          mateOf.set(rightId, leftId);
          yield* withLeaves([leftId, rightId]);
        }
      }
      for (const [i, colA] of stage.columns.entries()) {
        if (!colA.members.length) continue;
        const mates = colA.members.map((id) => mateOf.get(id));
        if (mates.some((m) => !m)) continue;
        const mateSet = new Set(mates);
        for (const colB of stage.columns.slice(i + 1)) {
          if (
            colB.members.length === mateSet.size &&
            colB.members.every((id) => mateSet.has(id))
          ) {
            yield* withLeaves([...colA.members, ...colB.members]);
          }
        }
      }
    }
  }
  for (const m of [...ir.feedbackModules, ...ir.bridgeModules])
    yield m.memberIds;
  for (const id of incident.keys()) yield [id];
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
function intrudes(a: Point, b: Point, q: Rect, pad = 0) {
  return (
    Math.min(a.x, b.x) < q.x + q.width + pad &&
    Math.max(a.x, b.x) > q.x - pad &&
    Math.min(a.y, b.y) < q.y + q.height + pad &&
    Math.max(a.y, b.y) > q.y - pad
  );
}

function rectGap(a: Rect, b: Rect) {
  return Math.max(
    0,
    a.x - b.x - b.width,
    b.x - a.x - a.width,
    a.y - b.y - b.height,
    b.y - a.y - a.height,
  );
}

function parallelOverlapUnder2Grid(
  a: Point,
  b: Point,
  from: Point,
  to: Point,
  grid: number,
) {
  const horizA = a.y === b.y && a.x !== b.x;
  const vertA = a.x === b.x && a.y !== b.y;
  const horizB = from.y === to.y && from.x !== to.x;
  const vertB = from.x === to.x && from.y !== to.y;
  if (horizA && horizB) {
    const gap = Math.abs(a.y - from.y);
    if (gap > 0 && gap < 2 * grid) {
      const ov =
        Math.min(Math.max(a.x, b.x), Math.max(from.x, to.x)) -
        Math.max(Math.min(a.x, b.x), Math.min(from.x, to.x));
      if (ov > 0) return ov;
    }
  } else if (vertA && vertB) {
    const gap = Math.abs(a.x - from.x);
    if (gap > 0 && gap < 2 * grid) {
      const ov =
        Math.min(Math.max(a.y, b.y), Math.max(from.y, to.y)) -
        Math.max(Math.min(a.y, b.y), Math.min(from.y, to.y));
      if (ov > 0) return ov;
    }
  }
  return 0;
}

type Bodies = ReturnType<typeof visibleInstanceBounds>;
type PinList = ReturnType<typeof pinPoints>;

type ReconnectGuard = {
  beforeBodies: Bodies;
  allBodies: Bodies;
  pins: PinList;
  sameNetPins: ReadonlyMap<string, ReadonlySet<string>>;
  logicalOf: (netId: string) => string;
};

function oldTightBodyIds(
  run: Run,
  beforeBodies: Bodies,
  grid: number,
): ReadonlySet<string> {
  const ends = routeEndpoints(run.wire);
  const end0Id = ends[0].kind === "terminal" ? ends[0].instanceId : "";
  const end1Id = ends[1].kind === "terminal" ? ends[1].instanceId : "";
  const tightPad = 0.75 * grid - 1e-6;
  const oldLine = run.shape.centerline;
  const ids = new Set<string>();
  for (const { id, bounds } of beforeBodies) {
    if (id === end0Id || id === end1Id) continue;
    for (let k = 1; k < oldLine.length; k++) {
      const oa = oldLine[k - 1],
        ob = oldLine[k];
      if (oa && ob && intrudes(oa, ob, bounds, tightPad)) {
        ids.add(id);
        break;
      }
    }
  }
  return ids;
}

function blocked(
  run: Run,
  path: Path,
  stationary: Bodies,
  grid: number,
  guard?: ReconnectGuard,
  oldTightIds?: ReadonlySet<string>,
) {
  if (!guard) {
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
  const ends = routeEndpoints(run.wire);
  const end0Id = ends[0].kind === "terminal" ? ends[0].instanceId : "";
  const end1Id = ends[1].kind === "terminal" ? ends[1].instanceId : "";
  const tightPad = 0.75 * grid - 1e-6;
  const ownPins = guard.sameNetPins.get(run.wire.netId);
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1],
      b = path[i];
    if (!a || !b) continue;
    const left = Math.min(a.x, b.x),
      right = Math.max(a.x, b.x),
      top = Math.min(a.y, b.y),
      bottom = Math.max(a.y, b.y);
    for (const { id, bounds } of guard.allBodies) {
      if (id !== end0Id && id !== end1Id) {
        const pad = oldTightIds?.has(id) ? 0 : tightPad;
        if (intrudes(a, b, bounds, pad)) return true;
      } else {
        const touchesStart = i === 1 && id === end0Id;
        const touchesEnd = i === path.length - 1 && id === end1Id;
        if (!touchesStart && !touchesEnd && intrudes(a, b, bounds, 0))
          return true;
      }
    }
    for (const p of guard.pins) {
      const px = p.point.x,
        py = p.point.y;
      if (px < left || px > right || py < top || py > bottom) continue;
      if (ownPins?.has(`${p.instanceId}:${p.pinName}`)) {
        const isStartPin =
          ends[0].kind === "terminal" &&
          ends[0].instanceId === p.instanceId &&
          ends[0].pinName === p.pinName;
        const isEndPin =
          ends[1].kind === "terminal" &&
          ends[1].instanceId === p.instanceId &&
          ends[1].pinName === p.pinName;
        if ((i === 1 && isStartPin) || (i === path.length - 1 && isEndPin))
          continue;
      }
      return true;
    }
  }
  return false;
}

function extraParallelOverlap(
  path: Path,
  oldLine: Path,
  wire: RouteBranch,
  fixed: Segment[],
  grid: number,
  logicalOf?: (netId: string) => string,
) {
  const selfLogical = logicalOf ? logicalOf(wire.netId) : wire.netId;
  const measure = (line: Path) => {
    let sum = 0;
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1],
        b = line[i];
      if (!a || !b) continue;
      const loX = Math.min(a.x, b.x) - 2 * grid,
        hiX = Math.max(a.x, b.x) + 2 * grid,
        loY = Math.min(a.y, b.y) - 2 * grid,
        hiY = Math.max(a.y, b.y) + 2 * grid;
      for (const s of fixed) {
        if (
          Math.max(s.from.x, s.to.x) < loX ||
          Math.min(s.from.x, s.to.x) > hiX ||
          Math.max(s.from.y, s.to.y) < loY ||
          Math.min(s.from.y, s.to.y) > hiY
        )
          continue;
        const otherLogical = logicalOf ? logicalOf(s.wire.netId) : s.wire.netId;
        if (otherLogical === selfLogical) continue;
        sum += parallelOverlapUnder2Grid(a, b, s.from, s.to, grid);
      }
    }
    return sum;
  };
  const next = measure(path);
  if (!next) return 0;
  return Math.max(0, next - measure(oldLine));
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
  guard?: ReconnectGuard,
  dual?: {
    to: Point;
    toExit?: { outward: Point; correction: number } | undefined;
  },
): Patch[] {
  if (reserveReplay()) return [];
  const joint = mode === "joint";
  const { wire, shape, a, b } = run;
  const line = shape.centerline;
  const first = line[0],
    last = line.at(-1);
  if (!first || !last) return [];
  const oldTightIds = guard
    ? oldTightBodyIds(run, guard.beforeBodies, grid)
    : undefined;
  if (members.has(a) && members.has(b) && !dual) {
    const path = line.map(move);
    if (blocked(run, path, stationary, grid, guard, oldTightIds)) return [];
    const cost = projectedCrossings(path, wire, fixed, mode);
    if (!Number.isFinite(cost)) return [];
    const parCost = guard
      ? extraParallelOverlap(path, line, wire, fixed, grid, guard.logicalOf)
      : 0;
    return [{ run, path, turns: 0, saved: 0, cost, parCost }];
  }
  const from = dual ? true : members.has(a);
  const targetStart = from ? move(first) : first;
  const targetEnd = dual ? dual.to : from ? last : move(last);
  const paths: Path[] = directPaths(targetStart, targetEnd);
  // Leave the remote route untouched if a short splice suffices.
  if (!dual) {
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
        ...corridorPaths(targetStart, targetEnd, line, grid, Boolean(guard)),
      );
      for (const splice of slidingSplices(old, move))
        paths.push(from ? splice : splice.reverse());
    }
  } else if (joint) {
    paths.push(
      ...corridorPaths(targetStart, targetEnd, line, grid, Boolean(guard)),
    );
  }
  const options: Patch[] = [];
  let best: Patch | undefined;
  let bestPar = Infinity;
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
    if (dual?.toExit) {
      const endPt = path.at(-1),
        prevPt = path.at(-2);
      if (
        !endPt ||
        !prevPt ||
        Math.sign(prevPt.x - endPt.x) !== dual.toExit.outward.x ||
        Math.sign(prevPt.y - endPt.y) !== dual.toExit.outward.y
      )
        continue;
    }
    const corrected = correctedExits(wire, shape, path);
    if (corrected === undefined) continue;
    const turns =
      line.length -
      path.length +
      corrected +
      (exit?.correction ?? 0) +
      (dual?.toExit?.correction ?? 0);
    const saved = length(line) - length(path);
    const value = turns * grid * 5 + saved;
    // An equally short elbow on the other side may still be clear.
    // Reject contacts outright and break geometric ties by crossings.
    if (
      (!guard && !joint && value < score) ||
      blocked(run, path, stationary, grid, guard, oldTightIds)
    )
      continue;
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
    const parCost = guard
      ? extraParallelOverlap(path, line, wire, fixed, grid, guard.logicalOf)
      : 0;
    if (joint) options.push({ run, path, turns, saved, cost, parCost });
    else if (
      Number(parCost > 0) < Number(bestPar > 0) ||
      (Number(parCost > 0) === Number(bestPar > 0) &&
        (value > score ||
          ((guard ? value === score : true) && cost < bestCrossings)))
    ) {
      bestPar = parCost;
      bestCrossings = cost;
      score = value;
      best = { run, path, turns, saved, cost, parCost };
    }
  }
  if (!joint) return best ? [best] : [];
  return options
    .sort(
      (a, b) =>
        Number((a.parCost ?? 0) > 0) - Number((b.parCost ?? 0) > 0) ||
        a.cost - b.cost ||
        b.turns - a.turns ||
        b.saved - a.saved ||
        (a.parCost ?? 0) - (b.parCost ?? 0),
    )
    .slice(0, guard ? 6 : 5);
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
  guard?: ReconnectGuard,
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
            undefined,
            guard,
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
  postTopology = true,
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
  const logicalOf = (netId: string) =>
    ir.nets.get(netId)?.logicalNetId ?? netId;
  const sameNetPins = new Map<string, Set<string>>();
  if (postTopology) {
    for (const net of doc.nets) {
      const keys = new Set<string>();
      for (const t of net.terminals) keys.add(`${t.instanceId}:${t.pinName}`);
      sameNetPins.set(net.id, keys);
    }
  }
  const tightPad = 0.75 * grid - 1e-6;
  const fixedWireClearOfMovedBody = (
    bodyId: string,
    oldBounds: Rect,
    newBounds: Rect,
    fixedSegs: Segment[],
  ) =>
    !fixedSegs.some(({ wire, from, to }) => {
      if (intrudes(from, to, newBounds, 0)) return true;
      const ends = routeEndpoints(wire);
      const owns =
        (ends[0].kind === "terminal" && ends[0].instanceId === bodyId) ||
        (ends[1].kind === "terminal" && ends[1].instanceId === bodyId);
      if (owns) return false;
      return (
        intrudes(from, to, newBounds, tightPad) &&
        !intrudes(from, to, oldBounds, tightPad)
      );
    });
  const stationaryClearOfMovedBody = (
    oldBounds: Rect,
    newBounds: Rect,
    stationaryBodies: Bodies,
  ) =>
    !stationaryBodies.some((b) => {
      if (boxesIntersect(newBounds, b.bounds)) return true;
      const nextGap = rectGap(newBounds, b.bounds);
      if (nextGap >= 0.75 * grid - 1e-6) return false;
      return nextGap + 1e-6 < rectGap(oldBounds, b.bounds);
    });
  if (mode === "orient") {
    const changes: Proposal[] = [];
    const stop = () => stopped() || reserveReplay();
    const paired = new Set(
      ir.stages.flatMap((s) => s.symmetry?.pairs.flat() ?? []),
    );
    const placementById = new Map(
      doc.instances.flatMap((i) =>
        i.placement ? [[i.id, i.placement] as const] : [],
      ),
    );
    const boxById = new Map(boxes.map((b) => [b.id, b.bounds] as const));
    const runOrientTrial = (
      members: Set<string>,
      stationary: Bodies,
      fixed: Segment[],
      before: number,
      leads: readonly DualRetarget[],
      prefix: SchematicEdit[],
      placements: ReadonlyMap<
        string,
        {
          pose: NonNullable<
            ReturnType<typeof ir.instances.get>
          >["poses"][number];
          position: Point;
        }
      >,
    ) => {
      const movedBodies: Bodies = [];
      if (postTopology) {
        for (const [id, { pose, position }] of placements) {
          const nextBounds: Rect = {
            x: position.x + pose.inkBounds.x,
            y: position.y + pose.inkBounds.y,
            width: pose.inkBounds.width,
            height: pose.inkBounds.height,
          };
          const oldBounds = boxById.get(id) ?? nextBounds;
          if (
            !stationaryClearOfMovedBody(oldBounds, nextBounds, stationary) ||
            !fixedWireClearOfMovedBody(id, oldBounds, nextBounds, fixed)
          )
            return false;
          movedBodies.push({ id, bounds: nextBounds });
        }
        for (let i = 0; i < movedBodies.length; i++) {
          for (let j = i + 1; j < movedBodies.length; j++) {
            const a = movedBodies[i],
              b = movedBodies[j];
            if (a && b && boxesIntersect(a.bounds, b.bounds)) return false;
          }
        }
      }
      const guard: ReconnectGuard | undefined = postTopology
        ? {
            beforeBodies: boxes,
            allBodies: [...stationary, ...movedBodies],
            pins: [
              ...points.filter((p) => !placements.has(p.instanceId)),
              ...[...placements].flatMap(([instanceId, { pose, position }]) =>
                [...pose.pinOffsets].flatMap(([pinName, pin]) =>
                  pin.visible
                    ? [
                        {
                          instanceId,
                          pinName,
                          point: {
                            x: position.x + pin.contact.x,
                            y: position.y + pin.contact.y,
                          },
                        },
                      ]
                    : [],
                ),
              ),
            ],
            sameNetPins,
            logicalOf,
          }
        : undefined;
      const choices: Patch[][] = [];
      for (const { run, move, moveTo, exit, toExit } of leads) {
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
          guard,
          moveTo ? { to: moveTo, toExit } : undefined,
        );
        if (!options.length) return true;
        choices.push(options);
      }
      const accepted = combinePaths(choices, before, "joint", stop);
      if (!accepted) return undefined;
      for (const { patches, drop, turns, saved } of accepted)
        changes.push({ prefix, patches, drop, turns, saved });
      return true;
    };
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
      for (const { prefix, leads, placements } of orientationTrials(
        instance,
        placement,
        runs,
        grid,
        keepY,
        aligned.pins.get(id) ?? new Set(),
        stop,
      )) {
        if (!remaining--) break search;
        const ok = runOrientTrial(
          members,
          stationary,
          fixed,
          before,
          leads,
          prefix,
          placements,
        );
        if (ok === undefined) break search;
      }
    }
    const seenPairs = new Set<string>();
    if (postTopology) {
      pairSearch: for (const stage of ir.stages) {
        for (const [leftId, rightId] of stage.symmetry?.pairs ?? []) {
          if (stop() || remaining <= 0) break pairSearch;
          if (leftId === rightId || held.has(leftId) || held.has(rightId))
            continue;
          const pairKey = [leftId, rightId].sort().join(":");
          if (seenPairs.has(pairKey)) continue;
          seenPairs.add(pairKey);
          const leftInst = ir.instances.get(leftId),
            rightInst = ir.instances.get(rightId),
            atL = placementById.get(leftId),
            atR = placementById.get(rightId);
          if (!leftInst?.channel || !rightInst?.channel || !atL || !atR)
            continue;
          const runs = [
            ...new Set([
              ...(incident.get(leftId) ?? []),
              ...(incident.get(rightId) ?? []),
            ]),
          ];
          if (!runs.length || runs.length > 20) continue;
          const members = new Set([leftId, rightId]);
          const keepY = split(aligned.y, members);
          const moving = new Set(runs.map((r) => r.wire));
          const fixed = segments.filter((s) => !moving.has(s.wire));
          const before = originalCrossings(runs, fixed);
          const stationary = boxes.filter((b) => !members.has(b.id));
          for (const { prefix, leads, placements } of pairOrientationTrials(
            leftInst,
            atL,
            rightInst,
            atR,
            runs,
            grid,
            keepY,
            aligned.pins.get(leftId) ?? new Set(),
            aligned.pins.get(rightId) ?? new Set(),
            stop,
          )) {
            if (!remaining--) break pairSearch;
            const ok = runOrientTrial(
              members,
              stationary,
              fixed,
              before,
              leads,
              prefix,
              placements,
            );
            if (ok === undefined) break pairSearch;
          }
        }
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
  const crossGuard: ReconnectGuard | undefined = postTopology
    ? {
        beforeBodies: boxes,
        allBodies: boxes,
        pins: points,
        sameNetPins,
        logicalOf,
      }
    : undefined;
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
        ? crossedPairs(
            incident,
            segments,
            boxes,
            grid,
            stopped,
            reserveReplay,
            crossGuard,
          )
        : [];
  if (!changes) return empty;
  if (mode === "fixed") return rankedRoutes(changes, stopped);
  const patchMode = joint ? "joint" : "single";
  const instances = new Set(doc.instances.map((i) => i.id));
  let trials = 0;
  search: for (const ids of groups(ir, incident, postTopology)) {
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
    const stationaryPins = postTopology
      ? points.filter((p) => !members.has(p.instanceId))
      : [];
    const movingPins = postTopology
      ? points.filter((p) => members.has(p.instanceId))
      : [];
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
      const movedBodies: Bodies = [];
      let bodyBlocked = false;
      for (const { id, bounds } of bodies) {
        const at = { ...bounds, ...move(bounds) };
        if (
          postTopology
            ? !stationaryClearOfMovedBody(bounds, at, stationary) ||
              !fixedWireClearOfMovedBody(id, bounds, at, fixed)
            : stationary.some((b) => boxesIntersect(at, b.bounds)) ||
              fixed.some(({ from, to }) => intrudes(from, to, at))
        ) {
          bodyBlocked = true;
          break;
        }
        if (postTopology) movedBodies.push({ id, bounds: at });
      }
      if (bodyBlocked) continue;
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
      const guard: ReconnectGuard | undefined = postTopology
        ? {
            beforeBodies: boxes,
            allBodies: [...stationary, ...movedBodies],
            pins: [
              ...stationaryPins,
              ...movingPins.map((p) => ({ ...p, point: move(p.point) })),
            ],
            sameNetPins,
            logicalOf,
          }
        : undefined;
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
          undefined,
          guard,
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
