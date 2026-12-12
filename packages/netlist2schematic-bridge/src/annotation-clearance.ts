import { boxesIntersect } from "@icm/auto-layout";
import {
  createLabelClearanceContext,
  objectStyleProfile,
  resolveDocumentStyleProfile,
} from "@icm/derived";
import {
  transformPoint,
  type Annotation,
  type Rect,
  type SchematicDocument,
} from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";

export function annotationClearance(
  seated: SchematicDocument,
  resolver: SymbolResolver,
) {
  const clearance = createLabelClearanceContext(seated, resolver);
  const visibleIds = new Set(
    clearance.visible.map((annotation) => annotation.id),
  );
  const profile = resolveDocumentStyleProfile(seated.presentation);
  const placedSigns = new Map<string, Rect[]>();

  function renderedInk(annotation: Annotation) {
    const { anchor, markerKind } = annotation;
    if (annotation.kind !== "route-marker" || !markerKind)
      return { caption: annotation, signs: [] };

    // resolveVisualAnchor and the renderer both use resolveRouteAttachment.
    // Zero offset measures at its conductor point; only a current caption
    // following the leg uses its offset label point. Both captions are upright.
    const caption: Annotation = {
      ...annotation,
      alignment: markerKind === "current" ? "middle" : annotation.alignment,
      rotation: 0,
      anchor:
        anchor.kind === "route" &&
        (markerKind === "voltage" || anchor.orientation === "horizontal")
          ? { ...anchor, normalOffset: 0 }
          : anchor,
    };
    if (markerKind !== "voltage") return { caption, signs: [] };

    const { position, rotation } = clearance.measure(caption).anchor;
    const style = objectStyleProfile(profile, annotation);
    const { polarityOffsetX, polarityHalfGap } = style.annotations;
    const size = style.typography.polarityFontSize;
    // Each polarity sign stays upright at its turned offset. Use the same
    // baseline and sign bounds as the SVG scene's voltage marker.
    const signs = [-1, 1].map((side) => {
      const point = transformPoint(
        { x: -polarityOffsetX, y: side * polarityHalfGap },
        position,
        { rotation, mirror: "none" },
      );
      return {
        x: point.x - size / 2,
        y: point.y + 4 - size,
        width: size,
        height: size * 1.25,
      };
    });
    return { caption, signs };
  }

  function accept(annotation: Annotation) {
    const { caption, signs } = renderedInk(annotation);
    clearance.accept(caption);
    if (signs.length) placedSigns.set(annotation.id, signs);
  }

  for (const annotation of clearance.visible)
    if (annotation.markerKind === "voltage") accept(annotation);

  return {
    visibleIds,
    accept,
    canSeat(annotation: Annotation, duplicateId?: string) {
      const { caption, signs } = renderedInk(annotation);
      const boxes = [clearance.measure(caption).inkBounds, ...signs];
      return boxes.every(
        (box) =>
          clearance
            .conflictsAt(box, annotation.id)
            .every((id) => id === duplicateId) &&
          [...placedSigns].every(
            ([id, other]) =>
              id === annotation.id ||
              other.every((sign) => !boxesIntersect(sign, box)),
          ),
      );
    },
  };
}
