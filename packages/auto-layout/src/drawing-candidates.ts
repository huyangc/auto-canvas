import { rebuildRoutePath, type SchematicEdit } from "@icm/edit-engine";
import {
  routeEndpoints,
  type Point,
  type RouteBranch,
  type SchematicDocument,
} from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { drawnBodyLeads, protectedObjects } from "./global-route-order.js";
import { plannedGeometry } from "./planning-reuse.js";
import { compareIds } from "./recognize.js";

import { intersectSegments, visibleInstanceBounds } from "@icm/derived";
import { drawingEnergy } from "./drawing-guards.js";
import { alignedMoves } from "./aligned-moves.js";
import { boxesIntersect, enclosingBox, pinPoints } from "./geometry.js";
import { crossesInterior } from "./routing-audit.js";
import type { RecognizedGroup } from "./types.js";
import { simplifyPolyline } from "./v2/router-grid.js";

type Shape = NonNullable<ReturnType<typeof plannedGeometry>>;
type Path = readonly Point[];
type Arm = { wire: RouteBranch; geometry: Shape; far: Point; reverse: boolean };
type Change = {
  routes: RouteBranch[];
  prefix: SchematicEdit[];
  drop?: number;
  gaps?: number;
  aligns?: boolean;
  turns: number;
  saved: number;
};

export function length(line: Path) {
  let total = 0;
  for (const [i, p] of line.entries()) {
    const q = line[i - 1];
    if (q) total += Math.abs(p.x - q.x) + Math.abs(p.y - q.y);
  }
  return total;
}

const median = (a: number, b: number, c: number) =>
  Math.max(Math.min(a, b), Math.min(Math.max(a, b), c));

export function directPaths(a: Point, b: Point): Path[] {
  if (a.x === b.x && a.y === b.y) return [];
  if (a.x === b.x || a.y === b.y) return [[a, b]];
  return [
    [a, { x: a.x, y: b.y }, b],
    [a, { x: b.x, y: a.y }, b],
  ];
}

function heading(line: Path, reverse: boolean) {
  const a = line.at(reverse ? -1 : 0),
    b = line.at(reverse ? -2 : 1);
  if (!a || !b) return;
  return { x: Math.sign(b.x - a.x), y: Math.sign(b.y - a.y) };
}

// Preserve all escape directions. A terminal may change its heading only
// to follow its outward normal. Count those corrections as removed turns.
export function correctedExits(
  wire: RouteBranch,
  geometry: Shape,
  after: Path,
) {
  const before = geometry.centerline;
  const [a, b] = routeEndpoints(wire);
  const first = wire.legs[0],
    last = wire.legs.at(-1);
  if (!first || !last || after.length < 2) return;
  const { from, to } = geometry.endpointConnections;
  let corrected = 0;
  for (const [end, leg, normal, reverse] of [
    [a, first, from.outward, false],
    [b, last, to.outward, true],
  ] as const) {
    const prior = heading(before, reverse),
      next = heading(after, reverse);
    if (!prior || !next) return;
    if (next.x === prior.x && next.y === prior.y) continue;
    if (leg.mode === "escape") return;
    if (end.kind === "terminal") {
      if (!normal || normal.x !== next.x || normal.y !== next.y) return;
      corrected++;
    }
  }
  return corrected;
}

export function redraw(wire: RouteBranch, geometry: Shape, after: Path) {
  const corrected = correctedExits(wire, geometry, after);
  const first = wire.legs[0],
    last = wire.legs.at(-1);
  if (corrected === undefined || !first || !last) return;
  const [a, b] = routeEndpoints(wire);
  if (after.length === geometry.centerline.length) {
    const legs = wire.legs.map((leg, i) => {
      const position = after[i + 1];
      return position && leg.to.kind === "bend"
        ? { ...leg, to: { ...leg.to, position } }
        : leg;
    });
    return { route: { ...wire, legs }, corrected };
  }
  // Keep the start-side leg of each merged span. A proposal can
  // itself be the input of another sweep before the caller applies it.
  const route = rebuildRoutePath(
    wire,
    a,
    b,
    after.slice(1, -1),
    after
      .slice(1)
      .map((_, i) =>
        (i === 0 && first.mode === "escape") ||
        (i === after.length - 2 && last.mode === "escape")
          ? "escape"
          : first.mode === "manual"
            ? "manual"
            : "auto",
      ),
    "drawing-shortcut",
  );
  return { route, corrected };
}

export function simple(path: Path) {
  for (const [i, p] of path.entries()) {
    const q = path[i - 1];
    if (!q) continue;
    if (p.x === q.x && p.y === q.y) return false;
    for (let j = 1; j < i - 1; j++) {
      const a = path[j - 1],
        b = path[j];
      if (a && b && intersectSegments(q, p, a, b)) return false;
    }
  }
  return true;
}

// Replace a subpath by one segment or an elbow. A corner retained on
// either side of the splice can disappear when both runs line up.
function shortcuts(wire: RouteBranch, geometry: Shape, changes: Change[]) {
  const line = geometry.centerline;
  const seen = new Set<string>();
  const before = length(line);
  for (const [i, a] of line.entries()) {
    for (let j = i + 2; j < line.length; j++) {
      const b = line[j];
      if (!b) continue;
      for (const elbow of directPaths(a, b)) {
        const path = simplifyPolyline([
          ...line.slice(0, i),
          ...elbow,
          ...line.slice(j + 1),
        ]);
        if (path.length < 2 || path.length > line.length) continue;
        const key = path.map((p) => p.x + "," + p.y).join("/");
        if (seen.has(key)) continue;
        seen.add(key);
        if (!simple(path)) continue;
        const next = redraw(wire, geometry, path);
        // Flipping one elbow can straighten a pin exit even when
        // no explicit bend disappears from the route.
        if (!next || (path.length === line.length && !next.corrected)) continue;
        changes.push({
          routes: [next.route],
          prefix: [],
          turns: line.length - path.length + next.corrected,
          saved: before - length(path),
        });
      }
    }
  }
}

// One arm leaves the T and then turns towards another arm. Project
// that elbow's far end onto the other arm, moving the T along the
// existing wire. Leave the old tap as a bend on the third arm. Unlike
// a median of all three far ends, this keeps distant bends in place.
function slideTap(junctionId: string, arms: Arm[], changes: Change[]) {
  const paths = arms.map(({ wire, geometry, reverse }) => ({
    wire,
    geometry,
    reverse,
    line: reverse ? [...geometry.centerline].reverse() : geometry.centerline,
  }));
  next: for (const pivot of paths) {
    const [tap, bend, far] = pivot.line;
    if (!tap || !bend || !far) continue;
    const axis = tap.x === bend.x ? "x" : "y";
    const offset = far[axis] - tap[axis];
    if (
      !offset ||
      !paths.some(({ line }) => {
        const to = line[1];
        return (
          to && (offset > 0 ? to[axis] >= far[axis] : to[axis] <= far[axis])
        );
      })
    )
      continue;
    const position = { ...tap, [axis]: far[axis] };
    let turns = 0,
      saved = 0;
    const routes: RouteBranch[] = [];
    for (const arm of paths) {
      const { wire, geometry, reverse, line } = arm;
      const path = simplifyPolyline([
        position,
        ...(pivot === arm ? line.slice(2) : line),
      ]);
      if (path.length < 2 || !simple(path)) continue next;
      const edit = redraw(wire, geometry, reverse ? [...path].reverse() : path);
      if (!edit) continue next;
      turns += line.length - path.length + edit.corrected;
      saved += length(line) - length(path);
      routes.push(edit.route);
    }
    if (turns >= 0 && saved >= 0 && (turns || saved))
      changes.push({
        routes,
        turns,
        saved,
        prefix: [{ kind: "move_junction", junctionId, position }],
      });
  }
}

function alignTap(junctionId: string, arms: Arm[], changes: Change[]) {
  const [one, two, three] = arms;
  if (!one || !two || !three) return;
  const a = one.far,
    b = two.far,
    c = three.far;
  // The coordinate-wise median is the shortest rectilinear meeting
  // point for three fixed ends. Try both orders of an elbow when needed.
  const position = { x: median(a.x, b.x, c.x), y: median(a.y, b.y, c.y) };
  const choices = ({ wire, geometry, reverse, far }: Arm) =>
    directPaths(position, far).flatMap((path) => {
      const next = redraw(wire, geometry, reverse ? [...path].reverse() : path);
      return next ? [next.route] : [];
    });
  const before = arms.reduce((sum, arm) => sum + arm.wire.legs.length, 0);
  const saved = arms.reduce(
    (n, arm) =>
      n + length(arm.geometry.centerline) - length([position, arm.far]),
    0,
  );
  const left = choices(one),
    middle = choices(two),
    right = choices(three);
  for (const first of left)
    for (const second of middle)
      for (const third of right) {
        const routes = [first, second, third];
        const turns =
          before - routes.reduce((sum, r) => sum + r.legs.length, 0);
        // Moving the tap can trade a bend on one arm for a bend on
        // another, shortening the run and straightening the receiving pin.
        if (turns < 0 || (!turns && saved <= 0)) continue;
        changes.push({
          routes,
          turns,
          saved,
          prefix: [{ kind: "move_junction", junctionId, position }],
        });
      }
}

export function movesClear(
  before: SchematicDocument,
  after: SchematicDocument,
  resolver: SymbolResolver,
  prefix: readonly SchematicEdit[],
) {
  const moving = new Set(
    prefix.flatMap((e) => (e.kind === "move_instance" ? [e.instanceId] : [])),
  );
  if (!moving.size) return true;
  const boxes = visibleInstanceBounds(after, resolver);
  for (const { id, bounds } of boxes)
    if (
      moving.has(id) &&
      boxes.some((b) => !moving.has(b.id) && boxesIntersect(bounds, b.bounds))
    )
      return false;
  const pins = pinPoints(after, resolver);
  const fixed = new Set(
    pins
      .filter((p) => !moving.has(p.instanceId))
      .map((p) => p.point.x + "," + p.point.y),
  );
  if (
    pins.some(
      (p) => moving.has(p.instanceId) && fixed.has(p.point.x + "," + p.point.y),
    )
  )
    return false;
  const a = enclosingBox(before, resolver),
    b = enclosingBox(after, resolver);
  return a.x === b.x && a.y === b.y;
}

// Only a shortlist estimate. The final energy also distinguishes physical
// components, marked ends and a device legitimately spanning the gap.
function closeEnds(a: Point, b: Point, c: Point, d: Point, grid: number) {
  const horizontal = a.y === b.y;
  const line = horizontal ? "y" : "x",
    along = horizontal ? "x" : "y";
  if (c[line] !== a[line] || d[line] !== a[line]) return false;
  const gap =
    Math.max(Math.min(a[along], b[along]), Math.min(c[along], d[along])) -
    Math.min(Math.max(a[along], b[along]), Math.max(c[along], d[along]));
  return gap > 0 && gap <= 2.5 * grid;
}

function slideCandidates(
  doc: SchematicDocument,
  resolver: SymbolResolver,
  stopped: () => boolean,
  groups: readonly RecognizedGroup[],
  paths: Map<RouteBranch, Shape>,
  crossed: boolean,
  leading?: ReadonlySet<string> | "linked",
) {
  const changes: Change[] = [];
  const grid = doc.presentation.grid;
  if (stopped() || !paths.size) return changes;
  const gaps = drawingEnergy(doc, resolver).details.collinearAbutments > 0;
  if (stopped()) return [];
  // Estimate only the change against stationary wires. The final audit
  // also checks all moving pairs, coincident crossings and shared Nets.
  const obstacles =
    crossed || gaps
      ? doc.routes.flatMap(
          (wire) =>
            plannedGeometry(doc, resolver, wire)?.segments.map(
              ({ from, to }) => ({ wire, from, to }),
            ) ?? [],
        )
      : [];
  let work = 4_000_000,
    trials = 4096;
  moves: for (const move of alignedMoves(
    doc,
    resolver,
    groups,
    paths,
    stopped,
    gaps,
    leading === "linked",
  )) {
    if (trials-- <= 0) break;
    if (
      leading &&
      leading !== "linked" &&
      !move.prefix.some(
        (e) => e.kind === "move_instance" && leading.has(e.instanceId),
      )
    )
      continue;
    let turns = 0,
      saved = 0;
    const routes: RouteBranch[] = [];
    for (const { wire, geometry, after } of move.paths) {
      const line = geometry.centerline;
      if (!simple(after)) continue moves;
      const next = redraw(wire, geometry, after);
      if (!next) continue moves;
      routes.push(next.route);
      turns += line.length - after.length + next.corrected;
      saved += length(line) - length(after);
    }
    const compact = move.hasSlack && saved >= 2 * grid;
    if (saved < 0 || (!turns && !crossed && !gaps && !compact)) continue;
    let drop = 0,
      separated = 0;
    const cost =
      move.paths.reduce(
        (n, p) => n + p.geometry.segments.length + p.after.length - 1,
        0,
      ) * obstacles.length;
    if (obstacles.length && work >= cost) {
      work -= cost;
      const moving = new Set(move.paths.map((p) => p.wire));
      for (const { wire, geometry, after } of move.paths) {
        if (stopped()) return [];
        for (const other of obstacles) {
          if (moving.has(other.wire) || other.wire.netId === wire.netId)
            continue;
          const { from, to } = other;
          for (const s of geometry.segments) {
            if (crossesInterior(s.from, s.to, from, to)) drop++;
            else if (gaps && closeEnds(s.from, s.to, from, to, grid))
              separated++;
          }
          for (const [i, point] of after.entries()) {
            const prior = after[i - 1];
            if (!prior) continue;
            if (crossesInterior(prior, point, from, to)) drop--;
            // Landing an elbow on the other wire merely hides a crossing.
            else if (intersectSegments(prior, point, from, to)) continue moves;
            else if (gaps && closeEnds(prior, point, from, to, grid))
              separated--;
          }
        }
      }
    }
    if (
      drop > 0 ||
      turns > 0 ||
      (drop === 0 && (compact || (move.hasSlack && separated > 0)))
    )
      changes.push({
        turns,
        saved,
        routes,
        prefix: move.prefix,
        drop,
        gaps: separated,
        aligns: move.aligns,
      });
  }

  return changes;
}

export function editableTracks(
  doc: SchematicDocument,
  resolver: SymbolResolver,
  stopped: () => boolean,
) {
  const held = protectedObjects(doc);
  const leads = drawnBodyLeads(doc, resolver);
  const paths = new Map<RouteBranch, Shape>();
  const blocked = new Set<string>();
  const grid = doc.presentation.grid;
  for (const wire of doc.routes) {
    if (stopped()) return;
    const ends = routeEndpoints(wire);
    const geometry = plannedGeometry(doc, resolver, wire);
    const line = geometry?.centerline;
    if (
      !geometry ||
      !line ||
      line.length !== wire.legs.length + 1 ||
      line.length > 14 ||
      wire.members ||
      wire.styleOverride ||
      wire.documentStyle ||
      (wire.presentation && wire.presentation !== "wire") ||
      held.has(wire.id) ||
      held.has(wire.netId) ||
      ends.some(
        (e) =>
          e.memberId !== undefined ||
          (e.kind === "terminal" &&
            e.pinName === "B" &&
            leads.has(e.instanceId)),
      ) ||
      wire.legs.some(
        (l, i) =>
          l.mode === "trunk" ||
          l.mode === "locked" ||
          held.has(l.id) ||
          (l.mode === "escape" && i !== 0 && i !== wire.legs.length - 1) ||
          (l.to.kind === "bend" && held.has(l.to.bendId)),
      ) ||
      line.some(
        (p, i) =>
          p.x % grid !== 0 ||
          p.y % grid !== 0 ||
          (i > 0 && p.x !== line[i - 1]?.x && p.y !== line[i - 1]?.y),
      )
    ) {
      for (const e of ends)
        if (e.kind === "junction") blocked.add(e.junctionId);
      continue;
    }
    paths.set(wire, geometry);
  }
  return { paths, blocked, held };
}

export function drawingCandidates(
  doc: SchematicDocument,
  resolver: SymbolResolver,
  stopped: () => boolean,
  groups: readonly RecognizedGroup[],
  crossed: boolean,
  leading?: ReadonlySet<string> | "linked",
) {
  const changes: Change[] = [];
  if (stopped()) return changes;
  const editable = editableTracks(doc, resolver, stopped);
  if (!editable) return [];
  const { paths, blocked, held } = editable;
  // Bound the number of splices independently of the replay budget.
  let splices = 4096;
  const taps = new Map<string, Arm[]>();
  for (const [wire, geometry] of paths) {
    if (stopped()) return [];
    const line = geometry.centerline;
    const ends = routeEndpoints(wire);
    if (leading) continue;
    const trials = (line.length - 2) * (line.length - 1);
    if (line.length >= 3 && splices >= trials) {
      splices -= trials;
      shortcuts(wire, geometry, changes);
    }
    for (const [i, e] of ends.entries())
      if (e.kind === "junction") {
        const arms = taps.get(e.junctionId) ?? [];
        const far = line.at(i === 1 ? 0 : -1);
        if (!far) continue;
        arms.push({ wire, geometry, far, reverse: i === 1 });
        taps.set(e.junctionId, arms);
      }
  }
  for (const j of doc.junctions) {
    if (stopped()) return [];
    const arms = taps.get(j.id);
    if (
      !arms ||
      arms.length !== 3 ||
      j.contactAnchor ||
      j.members ||
      j.styleOverride ||
      j.documentStyle ||
      (j.role && j.role !== "branch") ||
      held.has(j.id) ||
      blocked.has(j.id) ||
      arms.some((a) => a.wire.netId !== j.netId) ||
      new Set(arms.map((a) => a.wire.id)).size !== 3
    )
      continue;
    alignTap(j.id, arms, changes);
    slideTap(j.id, arms, changes);
  }
  if (stopped()) return [];
  changes.push(
    ...slideCandidates(doc, resolver, stopped, groups, paths, crossed, leading),
  );
  return changes.sort(
    (a, b) =>
      (b.drop ?? 0) - (a.drop ?? 0) ||
      b.turns - a.turns ||
      (b.gaps ?? 0) - (a.gaps ?? 0) ||
      Number(!!b.aligns) - Number(!!a.aligns) ||
      b.saved - a.saved ||
      compareIds(a.routes[0]?.id ?? "", b.routes[0]?.id ?? ""),
  );
}
