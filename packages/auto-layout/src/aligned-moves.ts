import { buildEndpointObjectLookup } from "@icm/derived";
import type { SchematicEdit } from "@icm/edit-engine";
import {
  isPowerMarkerSymbol,
  routeEndpoints,
  type Point,
  type RouteBranch,
  type SchematicDocument,
} from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { classifyNets, isMos } from "./net-roles.js";
import { seriesRcBranches } from "./series-rc-layout.js";
import { seriesRcReading } from "./series-rc-reading.js";
import { pinPoints } from "./geometry.js";
import { protectedObjects } from "./global-route-order.js";
import { placementUnits } from "./search-moves.js";
import { planningMemo, type plannedGeometry } from "./planning-reuse.js";
import type { RecognizedGroup } from "./types.js";
import { unionFind } from "./units.js";
import { simplifyPolyline } from "./v2/router-grid.js";

type Shape = NonNullable<ReturnType<typeof plannedGeometry>>;
type Run = { wire: RouteBranch; geometry: Shape; nodes: string[] };
type Unit = { objects: string[]; runs: Set<Run> };

const objectOf = (e: RouteBranch["start"]) =>
  e.kind === "terminal" ? e.instanceId : e.junctionId;

// Keep a row of input pins together even if some circles are filled.
// Channel polarity and the supply sign likewise do not define an axis.
export function alignmentFamily(symbolId: string) {
  if (symbolId === "port-filled") return "port";
  if (isPowerMarkerSymbol(symbolId)) return "ground";
  return isMos(symbolId) ? "nmos" : symbolId;
}

// A lead can pull just the feed of a parallel RC network. That leaves
// every private RC trace intact, yet breaks the position of the reference
// branch relative to its signal hosts. Move those hosts with the branches.
// A supply or ground does not tie unrelated loads to this group.
function parallelRcUnits(doc: SchematicDocument, resolver: SymbolResolver) {
  const branches = seriesRcBranches(doc, resolver);
  if (branches.length < 2) return [];
  const parallel = new Map<string, typeof branches>();
  for (const branch of branches) {
    const key = JSON.stringify([branch.r.outerNet, branch.c.outerNet].sort());
    const list = parallel.get(key) ?? [];
    list.push(branch);
    parallel.set(key, list);
  }
  const shared = [...parallel.values()].filter((list) => list.length > 1);
  if (!shared.length) return [];
  const straight = new Set(
    seriesRcReading(doc, resolver)
      .branches.filter((b) => b.bends === 0)
      .map((b) => b.junction),
  );
  const { logicalNetResolution: logical } = buildEndpointObjectLookup(doc);
  const { rails } = classifyNets(doc, resolver);
  const supply = new Set(
    [...rails.keys()].map((id) => logical.byBaseNetId.get(id)?.id),
  );
  const groups: string[][] = [];
  for (const list of shared) {
    const aligned = list.filter((b) => straight.has(b.junction));
    const first = aligned[0];
    if (!first || aligned.length < 2) continue;
    const ids = new Set(
      aligned.flatMap(({ r, c }) => [r.instance.id, c.instance.id]),
    );
    for (const net of doc.nets) {
      const group = logical.byBaseNetId.get(net.id);
      if (
        !group ||
        (group.id !== first.r.outerNet && group.id !== first.c.outerNet) ||
        supply.has(group.id)
      )
        continue;
      for (const terminal of net.terminals) ids.add(terminal.instanceId);
    }
    groups.push([...ids]);
  }
  return groups;
}

// Keep the same units as placement, including parallel attachments and
// symmetric subcircuits that aren't persisted as explicit groups. Also
// carry every member and tail recognized by the winning engine.
export function rigidDevices(
  doc: SchematicDocument,
  resolver: SymbolResolver,
  groups: readonly RecognizedGroup[],
) {
  const units = planningMemo(doc, resolver, "drawingUnits", () => [
    ...[...placementUnits(doc, resolver, new Set()).units.values()].filter(
      (ids) => ids.length > 1,
    ),
    ...parallelRcUnits(doc, resolver),
  ]);
  return [
    ...units,
    ...groups.map((g) => [
      ...g.members,
      ...(g.extraMemberIds ?? []),
      ...(g.tailInstanceId ? [g.tailInstanceId] : []),
    ]),
  ];
}

type AxisMove = {
  unit: Unit;
  contains: (root: string) => boolean;
  shift?: number;
};

function movable(unit: Unit, held: ReadonlySet<string>) {
  return (
    unit.runs.size > 0 &&
    unit.runs.size <= 15 &&
    unit.objects.length <= 8 &&
    !unit.objects.some((id) => held.has(id))
  );
}

function* singleUnits(units: Map<string, Unit>): Generator<AxisMove> {
  for (const [key, unit] of units) yield { unit, contains: (id) => id === key };
}

// R187. If a shortened lead would have less than two grid steps left,
// its far end must follow. Walk only in the direction of travel. A link
// pointing away from the movement lengthens and never forces another move.
function* linkedUnits(
  units: Map<string, Unit>,
  runs: Run[],
  find: (id: string) => string,
  axis: "x" | "y",
  grid: number,
  held: ReadonlySet<string>,
  stopped: () => boolean,
): Generator<AxisMove> {
  const edges = new Map<string, { target: string; span: number }[]>();
  function link(from: string, target: string, span: number) {
    const links = edges.get(from) ?? [];
    links.push({ target, span });
    edges.set(from, links);
  }
  for (const {
    nodes,
    geometry: { centerline },
  } of runs) {
    if (stopped()) return;
    for (let i = 1; i < centerline.length; i++) {
      const start = nodes[i - 1],
        end = nodes[i],
        p = centerline[i - 1],
        q = centerline[i];
      if (start === undefined || end === undefined || !p || !q) return;
      const a = find(start),
        b = find(end);
      if (a === b) continue;
      const span = q[axis] - p[axis];
      if (!span) continue;
      link(a, b, span);
      link(b, a, -span);
    }
  }
  const seen = new Set<string>();
  let visits = 65536;
  for (const [root, first] of units) {
    if (!movable(first, held)) continue;
    const links = edges.get(root);
    if (!links?.length) continue;
    for (const dir of [1, -1]) {
      // No possible step would carry a second end. R182 already
      // considers the corresponding single-unit slide.
      if (!links.some(({ span }) => dir * span > 0 && dir * span < 8 * grid))
        continue;
      travel: for (let step = 1; step <= 6; step++) {
        if (stopped()) return;
        const shift = dir * step * grid;
        const cluster = new Set([root]);
        let saved = 0;
        const unit: Unit = { objects: [], runs: new Set() };
        // Iteration includes newly added neighbours. A cycle visits each
        // unit once. Never move just the unblocked part of a chain.
        for (const id of cluster) {
          const next = units.get(id);
          if (!next || !movable(next, held)) continue travel;
          unit.objects.push(...next.objects);
          for (const run of next.runs) unit.runs.add(run);
          if (!movable(unit, held)) continue travel;
          for (const { target, span } of edges.get(id) ?? []) {
            if (--visits < 0) return;
            // A lead inside the cluster contributes once in each direction
            // and cancels. Only changing leads count towards the savings.
            saved += Math.sign(span) * shift;
            if (dir * span > 0 && dir * span < (step + 2) * grid)
              cluster.add(target);
          }
        }
        if (cluster.size < 2 || !unit.objects.length || saved < 2 * grid)
          continue;
        const identity = JSON.stringify([shift, ...[...cluster].sort()]);
        if (seen.has(identity)) continue;
        seen.add(identity);
        yield { unit, shift, contains: (id) => cluster.has(id) };
      }
    }
  }
}

// The x variables on a vertical segment move together. Connect them
// through junctions, shared pins, devices and recognized groups. Repeat
// independently for y. No search over the entire page is necessary.
export function* alignedMoves(
  doc: SchematicDocument,
  resolver: SymbolResolver,
  groups: readonly RecognizedGroup[],
  paths: Map<RouteBranch, Shape>,
  stopped: () => boolean,
  gaps: boolean,
  linked: boolean,
) {
  if (
    doc.constraints.length ||
    doc.noConnects.length ||
    doc.inductorCouplings?.length
  )
    return;
  const held = protectedObjects(doc, true);
  const instances = new Map(doc.instances.map((i) => [i.id, i]));
  const taps = new Map(doc.junctions.map((j) => [j.id, j]));
  const pins = pinPoints(doc, resolver);
  const same = new Map<string, string>();
  for (const p of pins) {
    const key = p.point.x + "," + p.point.y;
    const id = same.get(key);
    if (id && id !== p.instanceId) {
      held.add(id);
      held.add(p.instanceId);
    }
    same.set(key, p.instanceId);
  }
  for (const group of doc.layoutGroups)
    for (const id of group.objectIds) held.add(id);
  for (const j of doc.junctions) {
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
  const nodes = [...instances.keys(), ...taps.keys()];
  const runs: Run[] = [];
  for (const wire of doc.routes) {
    const geometry = paths.get(wire);
    const [start, end] = routeEndpoints(wire);
    if (!geometry) {
      held.add(objectOf(start));
      held.add(objectOf(end));
      continue;
    }
    const bends = wire.legs.flatMap((l) =>
      l.to.kind === "bend" ? [l.to.bendId] : [],
    );
    nodes.push(...bends);
    runs.push({
      wire,
      geometry,
      nodes: [objectOf(start), ...bends, objectOf(end)],
    });
  }
  const grid = doc.presentation.grid;
  const rigid = rigidDevices(doc, resolver, groups);
  for (const axis of ["x", "y"] as const) {
    if (stopped()) return;
    const { join, find } = unionFind(nodes);
    // Equal devices on a shared row or column should not be scattered
    // by shortening individual leads, even on different Nets.
    const rows = new Map<string, Map<number, string>>();
    for (const i of doc.instances) {
      if (!i.placement) continue;
      const value = i.placement.position[axis];
      const family = alignmentFamily(i.symbolId);
      const row = rows.get(family) ?? new Map<number, string>();
      const first = row.get(value);
      if (first !== undefined) join([first, i.id]);
      else row.set(value, i.id);
      rows.set(family, row);
    }
    for (const ids of rigid) join(ids);
    for (const {
      nodes,
      geometry: { centerline: line },
    } of runs) {
      for (let i = 1; i < line.length; i++) {
        const a = nodes[i - 1],
          b = nodes[i];
        if (a === undefined || b === undefined) return;
        if (line[i - 1]?.[axis] === line[i]?.[axis]) join([a, b]);
      }
    }
    const units = new Map<string, Unit>();
    // A free track between two bends can slide without a device edit.
    for (const id of nodes) {
      const key = find(id),
        unit = units.get(key) ?? { objects: [], runs: new Set<Run>() };
      if (instances.has(id) || taps.has(id)) unit.objects.push(id);
      units.set(key, unit);
    }
    for (const run of runs)
      for (const id of run.nodes) units.get(find(id))?.runs.add(run);
    const choices = linked
      ? linkedUnits(units, runs, find, axis, grid, held, stopped)
      : singleUnits(units);
    for (const { unit, contains, shift } of choices) {
      if (stopped()) return;
      if (!movable(unit, held)) continue;
      const shifts = new Set<number>(),
        snaps = new Set<number>();
      let forward = Infinity,
        backward = Infinity;
      const incident = [...unit.runs].map((run) => {
        const moves = run.nodes.map((id) => contains(find(id)));
        const line = run.geometry.centerline;
        for (const [i, point] of line.entries()) {
          const prior = line[i - 1];
          if (!prior || moves[i] === moves[i - 1]) continue;
          const delta = (point[axis] - prior[axis]) * (moves[i] ? -1 : 1);
          if (!delta) continue;
          // Snap to the next bend or leave two grid steps on a lead.
          if (Math.abs(delta) <= 12 * grid) shifts.add(delta);
          const slack = Math.abs(delta) - 2 * grid;
          if (delta > 0) forward = Math.min(forward, slack);
          else backward = Math.min(backward, slack);
          if (slack > 0)
            shifts.add(Math.sign(delta) * Math.min(6 * grid, slack));
        }
        return { run, moves };
      });
      // A short slide can also finish on another existing device axis.
      for (const id of unit.objects) {
        const part = instances.get(id);
        if (!part?.placement) continue;
        const row = rows.get(alignmentFamily(part.symbolId));
        if (!row) continue;
        const value = part.placement.position[axis];
        for (let step = -6; step <= 6; step++)
          if (step && row.has(value + step * grid)) {
            shifts.add(step * grid);
            snaps.add(step * grid);
          }
      }
      // Where unrelated ends nearly touch, reserve the probes for
      // separating them. Otherwise a symbol can block the longest
      // slide, so try shorter steps with the same two-grid clearance.
      if (!gaps && unit.objects.length) {
        for (let step = 1; step < 6; step++) {
          const span = step * grid;
          if (Number.isFinite(forward) && span < forward) shifts.add(span);
          if (Number.isFinite(backward) && span < backward) shifts.add(-span);
        }
      }
      if (gaps) {
        shifts.add(grid);
        shifts.add(-grid);
      }
      for (const delta of shift === undefined ? shifts : [shift]) {
        if (stopped()) return;
        const move = (p: Point): Point => ({ ...p, [axis]: p[axis] + delta });
        const prefix: SchematicEdit[] = [];
        for (const id of unit.objects) {
          const placement = instances.get(id)?.placement;
          const junction = taps.get(id);
          if (placement)
            prefix.push({
              kind: "move_instance",
              instanceId: id,
              position: move(placement.position),
            });
          else if (junction)
            prefix.push({
              kind: "move_junction",
              junctionId: id,
              position: move(junction.position),
            });
        }
        if (prefix.length !== unit.objects.length) continue;
        const paths = incident.map(({ run, moves }) => {
          const { wire, geometry } = run;
          const shifted = geometry.centerline.map((p, i) =>
            moves[i] ? move(p) : p,
          );
          return { wire, geometry, after: simplifyPolyline(shifted) };
        });
        const hasSlack = delta > 0 ? delta <= forward : -delta <= backward;
        yield { prefix, paths, hasSlack, aligns: snaps.has(delta) };
      }
    }
  }
}
