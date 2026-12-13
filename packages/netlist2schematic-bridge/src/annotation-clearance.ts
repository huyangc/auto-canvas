import { boxesIntersect } from "@icm/auto-layout";
import {
  createLabelClearanceContext,
  objectStyleProfile,
  resolveDocumentStyleProfile,
  resolveRouteAttachment,
  resolveVisualAnchor,
  type ResolvedDocumentRoutingGeometry,
} from "@icm/derived";
import {
  transformPoint,
  type Annotation,
  type Point,
  type Rect,
  type SchematicDocument,
} from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";

type RouteAnchor = Extract<Annotation["anchor"], { kind: "route" }>;

/** Clip a resolved leg to the open ink box, including diagonal legs. */
function legCrossesInk(from: Point, to: Point, box: Rect) {
  let enter = 0;
  let leave = 1;
  for (const [axis, size] of [
    ["x", "width"],
    ["y", "height"],
  ] as const) {
    const start = from[axis];
    const delta = to[axis] - start;
    const min = box[axis];
    const max = min + box[size];
    if (delta === 0) {
      if (start <= min || start >= max) return false;
    } else {
      const a = (min - start) / delta;
      const b = (max - start) / delta;
      enter = Math.max(enter, Math.min(a, b));
      leave = Math.min(leave, Math.max(a, b));
    }
  }
  return enter < leave;
}

/** SVG marker glyphs sit on the wire. Only a following current caption uses the offset. */
export function renderedAnnotationPlacement(
  document: SchematicDocument,
  resolver: SymbolResolver,
  annotation: Annotation,
  routing: ResolvedDocumentRoutingGeometry,
) {
  const { anchor } = annotation;
  const marker = annotation.kind === "route-marker";
  if (anchor.kind !== "route") {
    const { position } = resolveVisualAnchor(
      document,
      resolver,
      anchor,
      routing,
    );
    return {
      conductorPoint: undefined,
      position,
      captionPosition: position,
      rotation: marker ? 0 : annotation.rotation,
    } as const;
  }

  const route = routing.routes.get(anchor.routeId);
  const attachment = route && resolveRouteAttachment(route, anchor);
  const conductorPoint = attachment?.conductorPoint;
  const offset = attachment?.labelPoint ?? anchor.fallbackPosition;
  const position = marker
    ? (conductorPoint ?? anchor.fallbackPosition)
    : offset;
  const follows = anchor.orientation === "follow";
  return {
    conductorPoint,
    position,
    captionPosition:
      annotation.markerKind === "current" && follows ? offset : position,
    rotation: marker
      ? follows
        ? (attachment?.rotation ?? 0)
        : 0
      : annotation.rotation,
  };
}

export function annotationClearance(
  seated: SchematicDocument,
  resolver: SymbolResolver,
) {
  const clearance = createLabelClearanceContext(seated, resolver);
  const visibleIds = new Set(
    clearance.visible.map((annotation) => annotation.id),
  );
  const profile = resolveDocumentStyleProfile(seated.presentation);
  const placedGlyphs = new Map<string, Rect[]>();
  const removedIds = new Set<string>();

  function renderedInk(annotation: Annotation) {
    if (annotation.kind !== "route-marker")
      return { caption: annotation, glyphs: [] };
    const { markerKind } = annotation;
    const { position, captionPosition, rotation } = renderedAnnotationPlacement(
      seated,
      resolver,
      annotation,
      clearance.routing,
    );
    const caption: Annotation = {
      ...annotation,
      anchor: { kind: "free", position: captionPosition },
      alignment: markerKind === "current" ? "middle" : annotation.alignment,
      rotation: markerKind ? 0 : rotation,
    };
    const style = objectStyleProfile(profile, annotation);
    const turn = (offset: Point) =>
      transformPoint(offset, position, { rotation, mirror: "none" });
    if (markerKind === "current") {
      const halfLength = style.annotations.arrowHeadLength / 2;
      const halfWidth = style.annotations.arrowHeadWidth / 2;
      const tip = turn({ x: halfLength, y: 0 });
      const left = turn({ x: -halfLength, y: -halfWidth });
      const right = turn({ x: -halfLength, y: halfWidth });
      const x = Math.min(tip.x, left.x, right.x);
      const y = Math.min(tip.y, left.y, right.y);
      return {
        caption,
        glyphs: [
          {
            x,
            y,
            width: Math.max(tip.x, left.x, right.x) - x,
            height: Math.max(tip.y, left.y, right.y) - y,
          },
        ],
      };
    }
    if (markerKind !== "voltage") return { caption, glyphs: [] };
    const { polarityOffsetX, polarityHalfGap } = style.annotations;
    const size = style.typography.polarityFontSize;
    // Each polarity sign stays upright at its turned offset.
    const glyphs = [-1, 1].map((side) => {
      const point = turn({ x: -polarityOffsetX, y: side * polarityHalfGap });
      return {
        x: point.x - size / 2,
        y: point.y + 4 - size,
        width: size,
        height: size * 1.25,
      };
    });
    return { caption, glyphs };
  }

  function accept(annotation: Annotation) {
    const { caption, glyphs } = renderedInk(annotation);
    clearance.accept(caption);
    if (glyphs.length) placedGlyphs.set(annotation.id, glyphs);
  }

  function inkBounds(annotation: Annotation) {
    const { caption, glyphs } = renderedInk(annotation);
    // A current arrow uses its own conductor as its shaft.
    const shaft =
      annotation.markerKind === "current" && annotation.anchor.kind === "route"
        ? annotation.anchor.routeId
        : undefined;
    return [
      { bounds: clearance.measure(caption).inkBounds, shaft: undefined },
      ...glyphs.map((bounds) => ({ bounds, shaft })),
    ];
  }

  for (const annotation of clearance.visible)
    if (annotation.kind === "route-marker") accept(annotation);

  function conflictsAt(box: Rect, annotationId: string) {
    const conflicts = clearance.conflictsAt(box, annotationId);
    for (const [id, glyphs] of placedGlyphs)
      if (
        id !== annotationId &&
        glyphs.some((glyph) => boxesIntersect(glyph, box))
      )
        conflicts.push(id);
    return conflicts.filter((id) => !removedIds.has(id));
  }

  return {
    visibleIds,
    accept,
    inkBounds,
    routing: clearance.routing,
    wireInkAt: clearance.wireInkAt,
    measure: clearance.measure,
    remove(id: string) {
      removedIds.add(id);
    },
    conflictsAt,
    dotsAt: clearance.dotsAt,
    seatConflict(annotation: Annotation, duplicateId?: string) {
      const { caption, glyphs } = renderedInk(annotation);
      const clear = (box: Rect, shaftId?: string) =>
        conflictsAt(box, annotation.id).every(
          (id) => id === duplicateId || id === shaftId,
        ) && !clearance.dotsAt(box).length;
      if (!clear(clearance.measure(caption).inkBounds)) return "occupied";
      const shaft: RouteAnchor | undefined =
        annotation.markerKind === "current" &&
        annotation.anchor.kind === "route"
          ? annotation.anchor
          : undefined;
      for (const glyph of glyphs) {
        if (!clear(glyph, shaft?.routeId)) return "occupied";
        // The route ID covers all its legs. Only the anchored leg serves as
        // the current arrow's shaft.
        if (
          shaft &&
          clearance.routing.routes
            .get(shaft.routeId)
            ?.segments.some(
              (leg) =>
                leg.address.legId !== shaft.legId &&
                legCrossesInk(leg.from, leg.to, glyph),
            )
        )
          return "bend";
      }
      return undefined;
    },
  };
}
