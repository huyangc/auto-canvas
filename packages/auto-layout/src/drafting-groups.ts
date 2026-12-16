import {
  type createLabelClearanceContext,
  deriveDocumentContactEvidence,
  endpointKey,
  isVisibleEndpoint,
  projectPointToRouteSegment,
  resolveDocumentRoutingGeometry,
  resolveDraftingObjectGeometry,
  resolveEndpointPoint,
  visibleInstanceBounds,
} from "@icm/derived";
import type {
  DraftingObject,
  Point,
  Rect,
  SchematicDocument,
} from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import {
  boxesIntersect,
  draftingBounds,
  enclosingBox,
  pinPoints,
} from "./geometry.js";

const center = (b: Rect): Point => ({
  x: b.x + b.width / 2,
  y: b.y + b.height / 2,
});
const subtract = (a: Point, b: Point): Point => ({
  x: a.x - b.x,
  y: a.y - b.y,
});
const distance = (a: Rect, b: Rect) =>
  Math.hypot(
    Math.max(a.x - b.x - b.width, b.x - a.x - a.width, 0),
    Math.max(a.y - b.y - b.height, b.y - a.y - a.height, 0),
  );
const pointBox = (p: Point): Rect => ({ ...p, width: 0, height: 0 });
function envelope(boxes: Rect[]): Rect {
  const x = Math.min(...boxes.map((b) => b.x)),
    y = Math.min(...boxes.map((b) => b.y));
  return {
    x,
    y,
    width: Math.max(...boxes.map((b) => b.x + b.width)) - x,
    height: Math.max(...boxes.map((b) => b.y + b.height)) - y,
  };
}
function netKey(document: SchematicDocument, id: string) {
  return JSON.stringify(
    document.nets
      .find((n) => n.id === id)
      ?.terminals.map((p) => endpointKey({ kind: "terminal", ...p }))
      .sort() ?? [],
  );
}
type Owner =
  | { kind: "instance"; id: string; point: Point; pinName?: string }
  | {
      kind: "route" | "junction";
      id: string;
      net: string;
      netId: string;
      point: Point;
      reference: Point;
    };
export interface DraftingGroup {
  objects: DraftingObject[];
  bounds: Rect;
  owner?: Owner;
}

/** A seat is usable only after both independent queries finish. Only
 * ordinary contacts can inherit an authored owner overlap, never a dot. */
export function draftingBoxClear(
  context: Pick<
    ReturnType<typeof createLabelClearanceContext>,
    "conflictsAt" | "dotsAt"
  >,
  bounds: Rect,
  id: string,
  stop?: () => boolean,
  allowedOwner?: string,
): boolean {
  if (stop?.()) return false;
  const hits = context.conflictsAt(bounds, id);
  if (stop?.() || hits.some((hit) => hit !== allowedOwner)) return false;
  return context.dotsAt(bounds).length === 0 && !stop?.();
}

/** R150 exempts only an existing overlap with the original instance owner. */
export function authoredOwnerOverlaps(
  source: SchematicDocument,
  resolver: SymbolResolver,
  groups: readonly DraftingGroup[],
  stop?: () => boolean,
) {
  const ownerOverlaps = new Map<string, string>();
  if (stop?.()) return;
  const sourceParts = visibleInstanceBounds(source, resolver);
  if (stop?.()) return;
  const sourceInk = draftingBounds(source, resolver);
  for (const group of groups) {
    if (stop?.()) return;
    if (group.owner?.kind !== "instance") continue;
    const owner = group.owner;
    const part = sourceParts.find((p) => p.id === owner.id);
    for (const object of group.objects) {
      if (stop?.()) return;
      const ink = sourceInk.find((b) => b.id === object.id);
      if (part && ink && boxesIntersect(part.bounds, ink.bounds))
        ownerOverlaps.set(object.id, owner.id);
    }
  }
  return ownerOverlaps;
}

/** R150: connected ink components, followed by nearest geometric ownership.
 * Locks freeze the entire touching component, so a box cannot leave its note.
 * A selection limits returned components, never the ink used for grouping or
 * locks. Seat searches need ownership only for the component being moved. */
export function draftingGroups(
  source: SchematicDocument,
  resolver: SymbolResolver,
  selection?: ReadonlySet<string>,
  stop?: () => boolean,
): DraftingGroup[] {
  const objects = source.drafting?.objects ?? [];
  const ink = draftingBounds(source, resolver);
  const remaining = new Set(objects.map((_, i) => i));
  let groups: DraftingGroup[] = [];
  while (remaining.size) {
    if (stop?.()) return [];
    const indices = [remaining.values().next().value!];
    remaining.delete(indices[0]!);
    for (const i of indices) {
      if (stop?.()) return [];
      for (const j of remaining) {
        const a = ink[i]!.bounds,
          b = ink[j]!.bounds;
        const related = [objects[i]!, objects[j]!].some(
          (o) =>
            o.anchor.kind === "object" &&
            [objects[i]!.id, objects[j]!.id].includes(o.anchor.objectId),
        );
        if (related || touchingDraftingBounds(a, b)) {
          indices.push(j);
          remaining.delete(j);
        }
      }
    }
    const members = indices.map((i) => objects[i]!);
    const locked = members.some(
      (o) =>
        o.locked ||
        [...source.layoutGroups, ...source.constraints].some(
          (g) => g.locked && g.objectIds.includes(o.id),
        ),
    );
    if (!locked)
      groups.push({
        objects: members,
        bounds: envelope(indices.map((i) => ink[i]!.bounds)),
      });
  }
  if (selection)
    groups = groups.filter((g) => g.objects.some((o) => selection.has(o.id)));
  if (!groups.length) return groups;
  if (stop?.()) return [];
  const ownerOf = draftingOwnerReader(source, resolver, stop);
  if (!ownerOf) return [];
  for (const group of groups) {
    if (stop?.()) return [];
    const owner = ownerOf(group);
    if (stop?.()) return [];
    if (owner) group.owner = owner;
  }
  return groups;
}

export function touchingDraftingBounds(a: Rect, b: Rect) {
  return (
    distance(a, b) <=
    Math.max(4, Math.min(a.width, a.height, b.width, b.height) / 2)
  );
}

// Candidate caption positions and the final grouped drawing must use the
// same distances, ownership radius, tie order and pin-contact rules.
export function draftingOwnerReader(
  source: SchematicDocument,
  resolver: SymbolResolver,
  stop?: () => boolean,
) {
  const keys = new Map<string, string>();
  const key = (id: string) => {
    if (!keys.has(id)) keys.set(id, netKey(source, id));
    return keys.get(id)!;
  };
  const parts = visibleInstanceBounds(source, resolver);
  if (stop?.()) return;
  const routing = resolveDocumentRoutingGeometry(source, resolver);
  if (stop?.()) return;
  const pins: ReturnType<typeof pinPoints> = [];
  for (const pin of pinPoints(source, resolver)) {
    if (stop?.()) return;
    if (isVisibleEndpoint(source, resolver, { kind: "terminal", ...pin }))
      pins.push(pin);
  }
  if (stop?.()) return;
  const reference = center(enclosingBox(source, resolver));
  if (stop?.()) return;
  return (
    group: Pick<DraftingGroup, "objects" | "bounds">,
  ): Owner | undefined => {
    if (stop?.()) return;
    const owners: { owner: Owner; distance: number }[] = parts.map((p) => ({
      owner: { kind: "instance", id: p.id, point: center(p.bounds) },
      distance: distance(group.bounds, p.bounds),
    }));
    for (const junction of source.junctions) {
      if (stop?.()) return;
      owners.push({
        owner: {
          kind: "junction",
          id: junction.id,
          net: key(junction.netId),
          netId: junction.netId,
          point: junction.position,
          reference,
        },
        distance: distance(group.bounds, pointBox(junction.position)),
      });
    }
    // Measure segment-to-ink distance from the centre and all four corners.
    const b = group.bounds;
    const samples = [
      center(b),
      { x: b.x, y: b.y },
      { x: b.x + b.width, y: b.y },
      { x: b.x, y: b.y + b.height },
      { x: b.x + b.width, y: b.y + b.height },
    ];
    for (const route of source.routes) {
      if (stop?.()) return;
      for (const segment of routing.routes.get(route.id)?.segments ?? []) {
        // Retain the first nearest projection, as in the stable owner sort.
        let nearest: { point: Point; distance: number } | undefined;
        for (const p of samples) {
          if (stop?.()) return;
          const hit = projectPointToRouteSegment(p, segment);
          if (!hit) continue;
          const gap = distance(b, pointBox(hit.point));
          if (!nearest || gap < nearest.distance)
            nearest = { point: hit.point, distance: gap };
        }
        if (stop?.()) return;
        if (nearest)
          owners.push({
            owner: {
              kind: "route",
              id: route.id,
              net: key(route.netId),
              netId: route.netId,
              point: nearest.point,
              reference,
            },
            distance: nearest.distance,
          });
      }
    }
    if (stop?.()) return;
    owners.sort((a, b) => a.distance - b.distance);
    if (stop?.()) return;
    const first = owners[0];
    if (
      first &&
      first.distance <= 1.5 * Math.max(group.bounds.width, group.bounds.height)
    ) {
      // A pseudo-port touching a pin follows that pin through mirroring or
      // rotation, not the symbol centre. Refine only an already-owned group:
      // this does not expand the ownership radius used by readability metrics.
      const circles: { center: Point; radius: number }[] = [];
      for (const object of group.objects) {
        if (stop?.()) return;
        if (object.kind !== "circle") continue;
        const shape = resolveDraftingObjectGeometry(
          source,
          resolver,
          object,
          routing,
        );
        if (shape.kind === "circle") circles.push(shape);
      }
      if (stop?.()) return;
      const touching = pins.filter(
        (pin) =>
          circles.some(
            (circle) =>
              Math.hypot(
                pin.point.x - circle.center.x,
                pin.point.y - circle.center.y,
              ) <=
              circle.radius + 1,
          ) ||
          (first.owner.kind !== "instance" &&
            Math.hypot(
              pin.point.x - first.owner.point.x,
              pin.point.y - first.owner.point.y,
            ) < 1e-6),
      );
      if (stop?.()) return;
      if (touching.length === 1) {
        const pin = touching[0]!;
        return {
          kind: "instance",
          id: pin.instanceId,
          pinName: pin.pinName,
          point: pin.point,
        };
      }
      return first.owner;
    }
  };
}

/** Missing or ambiguous electrical owners refuse the candidate, never guess a net. */
export function draftingDisplacements(
  source: SchematicDocument,
  final: SchematicDocument,
  resolver: SymbolResolver,
  groups: DraftingGroup[],
  stop?: () => boolean,
  sameTree?: (
    owner: Exclude<Owner, { kind: "instance" }>,
    kind: "junction" | "route",
    id: string,
  ) => boolean,
): Map<DraftingGroup, Point> | undefined {
  const oldBox = enclosingBox(source, resolver);
  if (stop?.()) return;
  const nextBox = enclosingBox(final, resolver);
  if (stop?.()) return;
  const parts = visibleInstanceBounds(final, resolver);
  if (stop?.()) return;
  const sourceParts = visibleInstanceBounds(source, resolver);
  if (stop?.()) return;
  const routing = resolveDocumentRoutingGeometry(final, resolver);
  if (stop?.()) return;
  const deltas = new Map<DraftingGroup, Point>();
  for (const group of groups) {
    if (stop?.()) return;
    const owner = group.owner;
    if (!owner) continue;
    if (owner.kind === "instance") {
      const part = parts.find((p) => p.id === owner.id);
      if (!part) return;
      const point = owner.pinName
        ? resolveEndpointPoint(final, resolver, {
            kind: "terminal",
            instanceId: owner.id,
            pinName: owner.pinName,
          })
        : center(part.bounds);
      if (!point || stop?.()) return;
      deltas.set(group, subtract(point, owner.point));
      continue;
    }
    if (owner.net === "[]") {
      // Routing can drop a terminal-less conductor. Follow the nearest source
      // instance geometrically without changing the group's inferred owner.
      const nearest = sourceParts.toSorted(
        (a, b) =>
          distance(group.bounds, a.bounds) - distance(group.bounds, b.bounds) ||
          a.id.localeCompare(b.id),
      )[0];
      const part = nearest && parts.find((p) => p.id === nearest.id);
      if (!nearest || !part) return;
      deltas.set(group, subtract(center(part.bounds), center(nearest.bounds)));
      continue;
    }
    const nets = final.nets.filter((n) => netKey(final, n.id) === owner.net);
    if (nets.length !== 1) return;
    const shift = subtract(center(nextBox), owner.reference);
    const expected = { x: owner.point.x + shift.x, y: owner.point.y + shift.y };
    const points: Point[] = [];
    if (owner.kind === "junction")
      for (const j of final.junctions) {
        if (stop?.()) return;
        if (
          j.netId === nets[0]!.id &&
          (!sameTree || sameTree(owner, "junction", j.id))
        )
          points.push(j.position);
      }
    if (!points.length)
      for (const route of final.routes) {
        if (stop?.()) return;
        if (
          route.netId !== nets[0]!.id ||
          (sameTree && !sameTree(owner, "route", route.id))
        )
          continue;
        if (stop?.()) return;
        for (const segment of routing.routes.get(route.id)?.segments ?? []) {
          if (stop?.()) return;
          const hit = projectPointToRouteSegment(expected, segment);
          if (hit) points.push(hit.point);
        }
      }
    if (stop?.()) return;
    points.sort(
      (a, b) =>
        Math.hypot(a.x - expected.x, a.y - expected.y) -
        Math.hypot(b.x - expected.x, b.y - expected.y),
    );
    if (stop?.()) return;
    // R140 may collapse the entire conductor onto a licensed pin contact.
    if (!points.length)
      points.push(
        ...deriveDocumentContactEvidence(final, resolver)
          .contacts.filter(
            (c) => c.netId === nets[0]!.id && c.endpoints.length > 1,
          )
          .map((c) => c.point),
      );
    if (stop?.()) return;
    // A one-terminal Net needs no route after layout. Its authored wire end
    // still denotes that pin: carry the ink to the surviving terminal rather
    // than refusing every drafting group because the old stub disappeared.
    if (!points.length && nets[0]!.terminals.length === 1) {
      const point = resolveEndpointPoint(final, resolver, {
        kind: "terminal",
        ...nets[0]!.terminals[0]!,
      });
      if (point) points.push(point);
    }
    if (!points[0] || stop?.()) return;
    deltas.set(group, subtract(points[0], owner.point));
  }
  // All unowned ink is one rigid block. Keep its original edge gap on the
  // nearest side, and its centre offset along that edge.
  const free = groups.filter((g) => !g.owner);
  if (free.length) {
    const box = envelope(free.map((g) => g.bounds));
    const sides = [
      {
        axis: "y" as const,
        old: oldBox.y,
        next: nextBox.y,
        gap: oldBox.y - box.y - box.height,
      },
      {
        axis: "y" as const,
        old: oldBox.y + oldBox.height,
        next: nextBox.y + nextBox.height,
        gap: box.y - oldBox.y - oldBox.height,
      },
      {
        axis: "x" as const,
        old: oldBox.x,
        next: nextBox.x,
        gap: oldBox.x - box.x - box.width,
      },
      {
        axis: "x" as const,
        old: oldBox.x + oldBox.width,
        next: nextBox.x + nextBox.width,
        gap: box.x - oldBox.x - oldBox.width,
      },
    ].sort((a, b) => b.gap - a.gap);
    const side = sides[0]!;
    const delta = subtract(center(nextBox), center(oldBox));
    delta[side.axis] = side.next - side.old;
    for (const group of free) deltas.set(group, delta);
  }
  if (!stop?.()) return deltas;
}
