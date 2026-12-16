import type { DerivedRect, Point, SchematicDocument } from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { plannedGeometry } from "../planning-reuse.js";
import type { Placement } from "../types.js";
import { placementEscapeBoundsV2, poseOf } from "./placer-scoring.js";
import type {
  CompiledCircuitIR,
  CompiledInstanceV2,
  PoseOptionV2,
  PlacementCandidateV2,
  RoutedLayoutV2,
  RoutedNetResultV2,
} from "./types.js";

// Above this size the planner needs to share a sweep across devices.
export const largeLayout = 22;

// Emission and refinement can split a wire or insert a junction.
export function comparable(doc: SchematicDocument) {
  return (
    doc.routes.length <= 256 &&
    doc.junctions.length <= 128 &&
    (doc.drafting?.objects.length ?? 0) <= 64
  );
}

export type Axis = "x" | "y";
export const axes = ["x", "y"] as const;
export const other = (a: Axis): Axis => (a === "x" ? "y" : "x");
export const key = (p: Point) => p.x + "," + p.y;
export const same = (p: Point, q: Point) => p.x === q.x && p.y === q.y;
export const add = (p: Point, q: Point): Point => ({
  x: p.x + q.x,
  y: p.y + q.y,
});
export const difference = (p: Point, q: Point): Point => ({
  x: p.x - q.x,
  y: p.y - q.y,
});
export const along = (axis: Axis, distance: number): Point =>
  axis === "x" ? { x: distance, y: 0 } : { x: 0, y: distance };
export const length = (p: Point, q: Point) =>
  Math.abs(p.x - q.x) + Math.abs(p.y - q.y);
export const marker = (part: Part) =>
  ["port", "ground", "vdd"].includes(part.instance.kind);

// A pin moves with its device. A junction has two independent coordinates
// and can be shared by several leads. Object keys keep the two namespaces
// distinct even for arbitrary input identifiers.
export type Anchor = string | Point;
export type Pin = Point & { id: string; name: string; outward: Point };
export type End =
  Pin | (Point & { id: Point; name?: undefined; outward?: undefined });
export type Part = {
  instance: CompiledInstanceV2;
  at: Placement;
  pose: PoseOptionV2;
  box: DerivedRect;
  pins: Map<string, Pin>;
};
export type Lead = {
  a: End;
  b: End;
  line: Point[];
  firstStep: Point;
  lastStep: Point;
  tree: RoutedNetResultV2;
};
export type Graph = {
  parts: Map<string, Part>;
  leads: Lead[];
  incident: Map<Anchor, Lead[]>;
  trees: Map<RoutedNetResultV2, Lead[]>;
  taps: Map<string, Point>;
};

export function makePart(
  instance: CompiledInstanceV2,
  at: Placement,
): Part | undefined {
  const pose = poseOf(instance, at);
  if (!pose || pose.rotation !== at.rotation || pose.mirror !== at.mirror)
    return;
  const pins = new Map<string, Pin>();
  for (const [name, pin] of pose.pinOffsets) {
    if (!pin.visible) continue;
    // Pin necks require a fixed escape segment.
    if (!same(pin.landing, pin.contact)) return;
    pins.set(name, {
      ...add(at.position, pin.contact),
      id: instance.id,
      name,
      outward: pin.outward,
    });
  }
  return {
    instance,
    at,
    pose,
    box: placementEscapeBoundsV2(pose, at.position),
    pins,
  };
}

function graphParts(
  ir: CompiledCircuitIR,
  placements: ReadonlyMap<string, Placement>,
) {
  const parts = new Map<string, Part>();
  for (const [id, instance] of ir.instances) {
    const at = placements.get(id);
    if (!at) return;
    const part = makePart(instance, at);
    if (!part) return;
    parts.set(id, part);
  }
  return parts;
}

// Resolve each physical tree against its own terminal set. In particular a
// shared base net can have several independent local marker trees.
export function connect(
  ir: CompiledCircuitIR,
  parts: Map<string, Part>,
  routes: RoutedNetResultV2[],
  previous?: Graph,
): Graph | undefined {
  const leads: Lead[] = [],
    incident = new Map<Anchor, Lead[]>(),
    trees = new Map<RoutedNetResultV2, Lead[]>(),
    taps = new Map<string, Point>();
  const register = (lead: Lead) => {
    leads.push(lead);
    for (const end of [lead.a, lead.b]) {
      const links = incident.get(end.id);
      if (links) links.push(lead);
      else incident.set(end.id, [lead]);
    }
  };
  for (const tree of routes) {
    const net = ir.nets.get(tree.netId);
    if (!net || tree.octilinear.length) return;
    // Trees are immutable within a sweep. Reuse a resolved tree only if
    // all of its terminal objects are still at the same placement and pose.
    const original = previous?.trees.get(tree);
    const contacts = tree.terminals ?? net.terminals;
    if (
      previous &&
      original &&
      contacts.every(
        ({ instanceId }) =>
          previous.parts.get(instanceId) === parts.get(instanceId),
      )
    ) {
      for (const p of tree.junctions) {
        if (taps.has(key(p))) return;
        taps.set(key(p), p);
      }
      trees.set(tree, original);
      for (const lead of original) register(lead);
      continue;
    }
    const ends = new Map<string, End>();
    for (const { instanceId, pinName } of contacts) {
      const pin = parts.get(instanceId)?.pins.get(pinName);
      if (!pin || ends.has(key(pin))) return;
      ends.set(key(pin), pin);
    }
    for (const p of tree.junctions) {
      if (ends.has(key(p)) || taps.has(key(p))) return;
      taps.set(key(p), p);
      ends.set(key(p), { ...p, id: p });
    }
    const branches: Lead[] = [];
    trees.set(tree, branches);
    for (const line of tree.polylines) {
      const [first, firstStep] = line;
      const last = line.at(-1),
        lastStep = line.at(-2);
      if (!first || !last || !firstStep || !lastStep) return;
      const a = ends.get(key(first)),
        b = ends.get(key(last));
      if (!a || !b || a === b) return;
      const lead = { a, b, line, firstStep, lastStep, tree };
      register(lead);
      branches.push(lead);
    }
  }
  return { parts, leads, incident, trees, taps };
}

export function from(lead: Lead, owner: Anchor) {
  return lead.a.id === owner
    ? { start: lead.a, end: lead.b, next: lead.firstStep, line: lead.line }
    : {
        start: lead.b,
        end: lead.a,
        next: lead.lastStep,
        line: [...lead.line].reverse(),
      };
}

export function terminals(leads: Lead[]) {
  const pins = new Set<Pin>();
  for (const { a, b } of leads) {
    if (a.outward) pins.add(a);
    if (b.outward) pins.add(b);
  }
  return [...pins];
}

// Solve equality constraints on each axis separately. An entire column
// including its taps can align to another column without folding the
// connections within it. Also try breaking the equality at the boundary.
export function straightGroups(graph: Graph, axis: Axis) {
  const sets = new Map<Anchor, Set<Anchor>>();
  for (const id of graph.incident.keys()) sets.set(id, new Set([id]));
  for (const { a, b, line } of graph.leads) {
    if (line.length !== 2 || a[axis] !== b[axis]) continue;
    const first = sets.get(a.id),
      second = sets.get(b.id);
    if (!first || !second || first === second) continue;
    for (const id of second) {
      first.add(id);
      sets.set(id, first);
    }
  }
  return sets;
}

export function supported(
  routes: RoutedNetResultV2[],
  grid: number,
  previous?: Graph,
) {
  let segments = 0;
  for (const tree of routes) {
    if (tree.octilinear.length) return false;
    // Immutable trees passed the coordinate checks on the previous
    // graph. Their segments still consume space in this trial.
    const reused = previous?.trees.has(tree);
    for (const line of tree.polylines) {
      if (line.length < 2) return false;
      segments += line.length - 1;
      if (segments > 512) return false;
      if (reused) continue;
      for (const [i, p] of line.entries()) {
        if (p.x % grid || p.y % grid) return false;
        if (!i) continue;
        const last = line[i - 1];
        if (!last || same(last, p) || (last.x !== p.x && last.y !== p.y))
          return false;
      }
    }
  }
  return true;
}

// Read only the planner's own tentative drawing. Keep the partition of
// each multi-marker net. Never connect two trees just because they share
// a power claim.
export function feedback(
  ir: CompiledCircuitIR,
  seed: PlacementCandidateV2,
  doc: SchematicDocument,
  resolver: SymbolResolver,
) {
  const placements = new Map(
    doc.instances.flatMap((i) =>
      i.placement ? [[i.id, i.placement] as const] : [],
    ),
  );
  if (placements.size !== ir.instances.size) return;
  const parts = graphParts(ir, placements);
  if (!parts) return;
  const groups = new Map<string, Point[][]>();
  for (const wire of doc.routes) {
    const line = plannedGeometry(doc, resolver, wire)?.centerline;
    if (!line || line.length < 2) return;
    const lines = groups.get(wire.netId) ?? [];
    lines.push([...line]);
    groups.set(wire.netId, lines);
  }
  const routes: RoutedNetResultV2[] = [];
  for (const [netId, lines] of groups) {
    const net = ir.nets.get(netId);
    if (!net) return;
    const clusters = seed.localRailClusters?.get(netId);
    const pending = new Set(lines);
    const joints = doc.junctions
      .filter((j) => j.netId === netId)
      .map((j) => j.position);
    for (const terminals of clusters ?? [net.terminals]) {
      const points = new Set<string>();
      for (const t of terminals) {
        const pin = parts.get(t.instanceId)?.pins.get(t.pinName);
        if (!pin) return;
        points.add(key(pin));
      }
      const polylines: Point[][] = [];
      let size;
      do {
        size = pending.size;
        for (const line of pending) {
          const start = line[0],
            end = line.at(-1);
          if (!start || !end) return;
          const a = key(start),
            b = key(end);
          if (!points.has(a) && !points.has(b)) continue;
          points.add(a);
          points.add(b);
          polylines.push(line);
          pending.delete(line);
        }
      } while (pending.size < size);
      if (polylines.length)
        routes.push({
          netId,
          terminals,
          polylines,
          junctions: joints.filter((p) => points.has(key(p))),
          octilinear: [],
        });
    }
    if (pending.size) return;
  }
  if (supported(routes, ir.grid)) return connect(ir, parts, routes);
}

export function guideGraph(ir: CompiledCircuitIR, guide: RoutedLayoutV2) {
  const parts = graphParts(ir, guide.candidate.placements);
  return parts && connect(ir, parts, guide.routes);
}
