import {
  boxesIntersect,
  draftingBounds,
  draftingDisplacements,
  draftingGroups,
  enclosingBox,
  movedObject,
} from "@icm/auto-layout";
import {
  createLabelClearanceContext,
  nearestRouteSegment,
  resolveAnchorTargetPosition,
  resolveDocumentRoutingGeometry,
  resolveDraftingObjectGeometry,
  resolveEndpointPoint,
  resolveVisualAnchor,
  visibleInstanceBounds,
} from "@icm/derived";
import type { SchematicEdit } from "@icm/edit-engine";
import {
  snapGridPoint,
  type DraftingObject,
  type Point,
  type Rect,
  type SchematicDocument,
  type VisualAnchor,
} from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { annotationClearance } from "./annotation-clearance.js";
import { markerInstanceIds } from "./device-nets.js";
import type { FollowChange } from "./drawing-follow.js";
import { savedNetIds } from "./follow-net.js";
import { same, translate } from "./native-geometry.js";
import type { NativePlan } from "./native-plan.js";

type Group = ReturnType<typeof draftingGroups>[number];
const center = (b: Rect) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });
const generatedInk = (object: DraftingObject) =>
  object.kind === "arrow" && /^n2s-supply-ink-[0-9a-f]{18}$/u.test(object.id);

export function frameDisplacement(
  source: SchematicDocument,
  seated: SchematicDocument,
  resolver: SymbolResolver,
): Point {
  // A stranded marker, and a newly generated rail cap, cannot define the shift
  // of the circuit they follow. Compare the same placed devices in both frames.
  const markers = markerInstanceIds(source);
  const placed = new Set(
    seated.instances.filter((i) => i.placement).map((i) => i.id),
  );
  const devices = source.instances.filter(
    (i) => i.placement && placed.has(i.id) && !markers.has(i.id),
  );
  const ids = new Set(devices.map((i) => i.id));
  const before = devices.length ? { ...source, instances: devices } : source;
  const after = devices.length
    ? { ...seated, instances: seated.instances.filter((i) => ids.has(i.id)) }
    : seated;
  return translate(
    center(enclosingBox(after, resolver)),
    center(enclosingBox(before, resolver)),
    -1,
  );
}

function groupDisplacement(
  source: SchematicDocument,
  seated: SchematicDocument,
  resolver: SymbolResolver,
  group: Group,
  frame: Point,
) {
  const owner = group.owner;
  if (!owner) return frame;
  const delta = draftingDisplacements(source, seated, resolver, [group])?.get(
    group,
  );
  if (delta || owner.kind === "instance") return delta;
  // B can add a supply pin or split a conductor. A's exact terminal-set key
  // then disappears. Search only the surviving pieces of the source base net.
  const nets = savedNetIds(source, seated, owner.netId);
  const expected = translate(owner.point, frame);
  let points =
    owner.kind === "junction"
      ? seated.junctions.filter((j) => nets.has(j.netId)).map((j) => j.position)
      : [];
  if (!points.length) {
    const routes = resolveDocumentRoutingGeometry(seated, resolver).routes;
    points = [...routes.values()]
      .filter((r) => nets.has(r.netId))
      .flatMap((r) => nearestRouteSegment(r, expected)?.point ?? []);
  }
  if (!points.length)
    points = seated.nets
      .filter((n) => nets.has(n.id))
      .flatMap((n) =>
        n.terminals.flatMap(
          (t) =>
            resolveEndpointPoint(seated, resolver, {
              kind: "terminal",
              ...t,
            }) ?? [],
        ),
      );
  const nearest = points.sort(
    (a, b) =>
      Math.hypot(a.x - expected.x, a.y - expected.y) -
      Math.hypot(b.x - expected.x, b.y - expected.y),
  )[0];
  return nearest && translate(nearest, owner.point, -1);
}

function searchOffsets(sourceGrid: number, grid: number) {
  const points: Point[] = [];
  const seen = new Set<string>();
  // Native routing can refine a ten-unit drawing to a one-unit grid. Try
  // fine seats first, then the four authored-grid cells used for drafting in A.
  for (const minPitch of [4, sourceGrid]) {
    const pitch = Math.max(grid, Math.ceil(minPitch / grid) * grid);
    const pass: Point[] = [];
    for (let x = -4; x <= 4; x++)
      for (let y = -4; y <= 4; y++) {
        const p = { x: x * pitch, y: y * pitch };
        const key = `${p.x},${p.y}`;
        if (!seen.has(key)) pass.push(p);
        seen.add(key);
      }
    points.push(
      ...pass.sort((a, b) => Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y)),
    );
  }
  return points;
}

function standaloneMarkers(source: SchematicDocument, plan: NativePlan) {
  // Every engine marker has an expected pin. Every wired leftover has a home.
  // T261 deliberately leaves a separately named, one-terminal base net unwired.
  const handled = new Set([
    ...(source.netlist?.terminals.flatMap((t) => t.interfaceInstanceIds) ?? []),
    ...plan.expectedPins.map((p) => p.endpoint.instanceId),
    ...(plan.leftoverMarkers ?? []).map((m) => m.marker.instanceId),
  ]);
  const markers = markerInstanceIds(source);
  return source.nets.flatMap((net) => {
    const pin = net.terminals[0];
    if (
      net.terminals.length !== 1 ||
      !pin ||
      !markers.has(pin.instanceId) ||
      handled.has(pin.instanceId)
    )
      return [];
    const marker = source.instances.find((i) => i.id === pin.instanceId);
    return marker ? [{ marker, netId: net.id }] : [];
  });
}

export function standaloneMarkerFollow(
  source: SchematicDocument,
  seated: SchematicDocument,
  resolver: SymbolResolver,
  plan: NativePlan,
): FollowChange[] {
  const markers = standaloneMarkers(source, plan);
  if (!markers.length) return [];
  const frame = frameDisplacement(source, seated, resolver);
  const offsets = searchOffsets(
    source.presentation.grid,
    seated.presentation.grid,
  );
  const changes: FollowChange[] = [];
  let working = seated;
  const ids = new Set(markers.map((m) => m.marker.id));
  const netIds = new Set(markers.map((m) => m.netId));
  for (const { marker } of markers) {
    const placement = marker.placement;
    if (!placement) {
      changes.push({
        ids: [marker.id],
        edits: [],
        warning: "The standalone marker has no source placement to follow.",
      });
      continue;
    }
    // Model the marker's ink as a floating symbol for A's ownership query.
    // Exclude the standalone pieces themselves so none can own another.
    const probe: DraftingObject = {
      id: marker.id,
      kind: "floating-symbol",
      symbolId: marker.symbolId,
      anchor: { kind: "free", position: placement.position },
      transform: { mirror: placement.mirror, rotation: placement.rotation },
      locked: false,
      zIndex: 0,
    };
    const owners = {
      ...source,
      instances: source.instances.filter((i) => !ids.has(i.id)),
      routes: source.routes.filter((r) => !netIds.has(r.netId)),
      junctions: source.junctions.filter((j) => !netIds.has(j.netId)),
      drafting: { objects: [probe] },
    };
    const group = draftingGroups(owners, resolver)[0];
    if (!group) {
      changes.push({
        ids: [marker.id],
        edits: [],
        warning: "The standalone marker is locked.",
      });
      continue;
    }
    const delta =
      groupDisplacement(owners, working, resolver, group, frame) ?? frame;
    const position = snapGridPoint(
      translate(placement.position, delta),
      seated.presentation.grid,
    );
    const body = visibleInstanceBounds(
      { ...working, instances: [marker] },
      resolver,
    )[0]?.bounds;
    const attached = working.annotations.filter(
      (a) => a.anchor.kind === "object" && a.anchor.objectId === marker.id,
    );
    const context = createLabelClearanceContext(
      {
        ...working,
        instances: working.instances.filter((i) => i.id !== marker.id),
        annotations: working.annotations.filter((a) => !attached.includes(a)),
      },
      resolver,
    );
    const oldLabels = createLabelClearanceContext(working, resolver);
    const ink = [
      ...(body ? [body] : []),
      ...attached
        .filter((a) => a.visible !== false)
        .map((a) => oldLabels.measure(a).inkBounds),
    ];
    const offset = offsets.find((offset) =>
      ink.every((box) => {
        const target = {
          ...box,
          ...translate(
            translate(box, translate(position, placement.position, -1)),
            offset,
          ),
        };
        return (
          !context.conflictsAt(target, marker.id).length &&
          !context.dotsAt(target).length
        );
      }),
    );
    const target = offset ? translate(position, offset) : position;
    const move = (p: Point): SchematicEdit[] =>
      same(p, placement.position)
        ? []
        : [{ kind: "move_instance", instanceId: marker.id, position: p }];
    changes.push({
      ids: [marker.id],
      edits: move(target),
      fallback: move(position),
      ...(!offset
        ? { warning: "The standalone marker has no clear spot near its owner." }
        : {}),
    });
    working = {
      ...working,
      instances: working.instances.map((i) =>
        i.id === marker.id
          ? { ...i, placement: { ...placement, position: target } }
          : i,
      ),
    };
  }
  return changes;
}

function circuitFrame(doc: SchematicDocument, resolver: SymbolResolver) {
  const box = enclosingBox(doc, resolver);
  let left = box.x,
    right = box.x + box.width,
    top = box.y,
    bottom = box.y + box.height;
  for (const route of resolveDocumentRoutingGeometry(
    doc,
    resolver,
  ).routes.values())
    for (const p of route.centerline) {
      left = Math.min(left, p.x);
      right = Math.max(right, p.x);
      top = Math.min(top, p.y);
      bottom = Math.max(bottom, p.y);
    }
  // Text commonly sits just outside the outer wire or symbol. Use the same
  // eight default grid pitches as a label naming a conductor at its edge.
  const margin = 80;
  return {
    x: left - margin,
    y: top - margin,
    width: right - left + 2 * margin,
    height: bottom - top + 2 * margin,
  };
}

function outside(box: Rect, frame: Rect) {
  return (
    box.x < frame.x ||
    box.y < frame.y ||
    box.x + box.width > frame.x + frame.width ||
    box.y + box.height > frame.y + frame.height
  );
}

export function outsideDraftingFrame(
  source: SchematicDocument,
  saved: SchematicDocument,
  resolver: SymbolResolver,
): string[] {
  const authored = new Set(
    source.drafting?.objects.filter((o) => !generatedInk(o)).map((o) => o.id),
  );
  if (!authored.size) return [];
  const frame = circuitFrame(saved, resolver);
  return draftingBounds(saved, resolver)
    .filter((b) => authored.has(b.id) && outside(b.bounds, frame))
    .map((b) => b.id);
}

// Preserve the displayed position and orientation of a drafting anchor whose
// route or junction B replaces. movedObject can then translate it normally.
function detachRemovedAnchors(
  object: DraftingObject,
  source: SchematicDocument,
  final: SchematicDocument,
  resolver: SymbolResolver,
): DraftingObject {
  const detach = (a: VisualAnchor): VisualAnchor => {
    if (
      a.kind === "free" ||
      (a.kind === "object" && resolveAnchorTargetPosition(final, a.objectId))
    )
      return a;
    return {
      kind: "free",
      position: snapGridPoint(
        resolveVisualAnchor(source, resolver, a).position,
        1,
      ),
    };
  };
  const anchor = detach(object.anchor);
  switch (object.kind) {
    case "arrow":
      return {
        ...object,
        anchor,
        from: detach(object.from),
        to: detach(object.to),
      };
    case "leader":
      return { ...object, anchor, target: detach(object.target) };
    case "callout":
    case "text": {
      // Ordinary glyphs turn with the authored rotation. The route bearing
      // only contributes to the layout of polarity marks and to callout text.
      if (object.kind === "text" && !object.polarity)
        return { ...object, anchor };
      const shape = resolveDraftingObjectGeometry(source, resolver, object);
      const rotation =
        shape.kind === "callout" || shape.kind === "text"
          ? shape.rotation
          : object.rotation;
      return object.kind === "text"
        ? { ...object, anchor, rotation }
        : { ...object, anchor, rotation, target: detach(object.target) };
    }
    case "rectangle":
    case "circle":
    case "arc":
    case "construction-line":
    case "floating-symbol":
      return { ...object, anchor };
  }
}

function movableDraftingGroups(
  source: SchematicDocument,
  resolver: SymbolResolver,
): Group[] {
  const objects =
    source.drafting?.objects.filter((o) => !generatedInk(o)) ?? [];
  return objects.length
    ? draftingGroups({ ...source, drafting: { objects } }, resolver)
    : [];
}

export function draftingFollow(
  source: SchematicDocument,
  seated: SchematicDocument,
  resolver: SymbolResolver,
): FollowChange[] {
  const groups = movableDraftingGroups(source, resolver);
  if (!groups.length) return [];
  const frame = frameDisplacement(source, seated, resolver);
  const offsets = searchOffsets(
    source.presentation.grid,
    seated.presentation.grid,
  );
  const changes: FollowChange[] = [];
  let working = seated;
  const moving = new Set(groups.flatMap((g) => g.objects.map((o) => o.id)));
  const fixed = {
    ...working,
    drafting: {
      objects: working.drafting?.objects.filter((o) => !moving.has(o.id)) ?? [],
    },
  };
  const context = annotationClearance(fixed, resolver);
  const occupied = draftingBounds(fixed, resolver).map((b) => b.bounds);
  const bounds = circuitFrame(working, resolver);
  for (const group of groups) {
    const ids = group.objects.map((o) => o.id);
    const delta = groupDisplacement(source, working, resolver, group, frame);
    const preferred = snapGridPoint(delta ?? frame, 1);
    const prepared = group.objects.map((o) =>
      detachRemovedAnchors(o, source, working, resolver),
    );
    const place = (delta: Point) =>
      prepared.flatMap(
        (o) => movedObject(o, delta, group, source, working, resolver) ?? [],
      );
    const preferredObjects = place(preferred);
    if (preferredObjects.length !== ids.length) {
      changes.push({
        ids,
        edits: [],
        warning: "The drafting group could not be translated with its owner.",
      });
      continue;
    }
    const withObjects = (objects: DraftingObject[]) => ({
      ...working,
      drafting: {
        objects: [
          ...(working.drafting?.objects ?? []).filter(
            (o) => !ids.includes(o.id),
          ),
          ...objects,
        ],
      },
    });
    const ink = draftingBounds(withObjects(preferredObjects), resolver).filter(
      (b) => ids.includes(b.id),
    );
    const offset = offsets.find((offset) =>
      ink.every((b) => {
        const candidate = { ...b.bounds, ...translate(b.bounds, offset) };
        return (
          !outside(candidate, bounds) &&
          !context.conflictsAt(candidate, b.id).length &&
          !context.dotsAt(candidate).length &&
          !occupied.some((o) => boxesIntersect(o, candidate))
        );
      }),
    );
    const chosen =
      offset && (offset.x || offset.y)
        ? place(translate(preferred, offset))
        : preferredObjects;
    const edits = (objects: DraftingObject[]): SchematicEdit[] =>
      objects
        .filter(
          (o) =>
            JSON.stringify(o) !==
            JSON.stringify(
              working.drafting?.objects.find((old) => old.id === o.id),
            ),
        )
        .map((object) => ({ kind: "upsert_drafting_object", object }));
    const warning = !delta
      ? "The drafting group followed the circuit frame because its owner could not be located."
      : !offset
        ? "The drafting group has no clear spot near its owner."
        : undefined;
    changes.push({
      ids,
      edits: edits(chosen),
      fallback: edits(preferredObjects),
      ...(warning ? { warning } : {}),
    });
    working = withObjects(chosen);
    occupied.push(
      ...ink.map((b) =>
        offset ? { ...b.bounds, ...translate(b.bounds, offset) } : b.bounds,
      ),
    );
  }
  return changes;
}
