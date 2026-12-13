import type { SchematicEdit } from "@icm/edit-engine";
import {
  isPowerMarkerSymbol,
  routeEndpoints,
  type Point,
  type RouteBranch,
  type SchematicDocument,
} from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { isMos } from "./net-roles.js";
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

// Keep the same units as placement, including parallel attachments and
// symmetric subcircuits that aren't persisted as explicit groups. Also
// carry every member and tail recognized by the winning engine.
export function rigidDevices(
  doc: SchematicDocument,
  resolver: SymbolResolver,
  groups: readonly RecognizedGroup[],
) {
  const units = planningMemo(doc, resolver, "drawingUnits", () =>
    [...placementUnits(doc, resolver, new Set()).units.values()].filter(
      (ids) => ids.length > 1,
    ),
  );
  return [
    ...units,
    ...groups.map((g) => [
      ...g.members,
      ...(g.extraMemberIds ?? []),
      ...(g.tailInstanceId ? [g.tailInstanceId] : []),
    ]),
  ];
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
    for (const [key, unit] of units) {
      if (stopped()) return;
      if (
        !unit.runs.size ||
        unit.runs.size > 15 ||
        unit.objects.length > 8 ||
        unit.objects.some((id) => held.has(id))
      )
        continue;
      const shifts = new Set<number>(),
        snaps = new Set<number>();
      let forward = Infinity,
        backward = Infinity;
      const incident = [...unit.runs].map((run) => {
        const moves = run.nodes.map((id) => find(id) === key);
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
      for (const delta of shifts) {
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
