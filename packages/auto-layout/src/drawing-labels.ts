import {
  createLabelClearanceContext,
  objectStyleProfile,
  resolveDocumentLogicalNets,
  resolveDocumentStyleProfile,
  visibleInstanceBounds,
  deriveElectricalTopologyProjection,
} from "@icm/derived";
import type { Annotation, Rect, SchematicDocument } from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { alignmentFamily } from "./aligned-moves.js";
import { pieceOf, terminalsOf } from "./net-label-seat.js";
import { planningMemo } from "./planning-reuse.js";

type Context = ReturnType<typeof createLabelClearanceContext>;

const centre = (r: Rect) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });

export const gap = (a: Rect, b: Rect) =>
  Math.hypot(
    Math.max(0, a.x - b.x - b.width, b.x - a.x - a.width),
    Math.max(0, a.y - b.y - b.height, b.y - a.y - a.height),
  );

// Positive when the caption's owner is closer than any other symbol.
// Compare the visible edges, not centres which favour small devices.
// All bounds here come from one visibleInstanceBounds() result.
export function captionMargin(box: Rect, owner: Rect, bodies: Iterable<Rect>) {
  let nearest = Infinity;
  for (const other of bodies) {
    if (other !== owner) nearest = Math.min(nearest, gap(box, other));
  }
  return nearest - gap(box, owner);
}

export const CAPTION_TIE = 1e-7;

// A name can be easy to read by itself and still interrupt a column
// of port names or the shared baseline of a differential pair. Match
// both the device axis and the text axis before preserving a line.
export function captionGuides(doc: SchematicDocument, ctx: Context) {
  const families = new Map(
    doc.instances.map((i) => [i.id, alignmentFamily(i.symbolId)]),
  );
  const shared = { x: new Set<string>(), y: new Set<string>() };
  for (const axis of ["x", "y"] as const) {
    const first = new Map<string, string>();
    for (const a of ctx.visible) {
      if (a.anchor.kind !== "object") continue;
      const family = families.get(a.anchor.objectId);
      if (!family) continue;
      const key = JSON.stringify([
        family,
        a.kind,
        a.rotation,
        axis === "x" ? a.alignment : null,
        a.anchor.localOffset[axis],
        ctx.measure(a).position[axis],
      ]);
      const prior = first.get(key);
      if (prior !== undefined) {
        shared[axis].add(prior);
        shared[axis].add(a.id);
      } else first.set(key, a.id);
    }
  }
  return (
    a: Annotation,
    seat: Annotation,
    body: Rect,
    old: Rect,
    box: Rect,
  ) => {
    if (a.anchor.kind !== "object" || seat.anchor.kind !== "object") return 0;
    const from = a.anchor.localOffset,
      to = seat.anchor.localOffset;
    const lostLine =
      (shared.x.has(a.id) && from.x !== to.x) ||
      (shared.y.has(a.id) && from.y !== to.y);
    const opposite = (axis: "x" | "y", size: "width" | "height") =>
      (old[axis] + old[size] <= body[axis] &&
        box[axis] >= body[axis] + body[size]) ||
      (box[axis] + box[size] <= body[axis] &&
        old[axis] >= body[axis] + body[size]);
    const inward =
      families.get(a.anchor.objectId) === "port" &&
      (opposite("x", "width") || opposite("y", "height"));
    return Number(lostLine) + Number(inward);
  };
}

// A caption can clear all conductors but sit across a wire from
// the part it names. Measure this on the two visible bounding boxes.
export function separated(ctx: Context, label: Rect, body: Rect) {
  return ctx.crossings(centre(label), centre(body)).length > 0;
}

// The standard clearance diagnostic uses the centreline. Test the
// conductor edge as well. Most drawings need only one index query.
// A bus, a power rail or a kept style can have a different width.
export function wiresAtInk(doc: SchematicDocument, ctx: Context) {
  const profile = resolveDocumentStyleProfile(doc.presentation);
  const widths = new Map<string, number>();
  let max = profile.strokes.wire / 2;
  let logical: ReturnType<typeof resolveDocumentLogicalNets> | undefined;
  for (const wire of doc.routes) {
    if (
      !wire.documentStyle &&
      !wire.members &&
      wire.presentation !== "power-rail"
    )
      continue;
    const { strokes } = objectStyleProfile(profile, wire);
    let width = strokes.wire;
    if ((wire.members?.length ?? 0) > 1) width *= 1.5;
    if (wire.presentation === "power-rail") {
      logical ??= resolveDocumentLogicalNets(doc);
      if (logical.byBaseNetId.get(wire.netId)?.powerDomain === "vdd")
        width = strokes.powerRail;
    }
    widths.set(wire.id, width / 2);
    max = Math.max(max, width / 2);
  }
  return (box: Rect, minimum = 0) => {
    const hits = (r: number) =>
      ctx.drawnWiresAt({
        x: box.x - r,
        y: box.y - r,
        width: box.width + 2 * r,
        height: box.height + 2 * r,
      });
    const d = Math.max(minimum, max);
    const ids = hits(d);
    if (!widths.size || minimum >= max) return ids;
    return ids.filter((id) => {
      const radius = Math.max(
        minimum,
        widths.get(id) ?? profile.strokes.wire / 2,
      );
      return radius === d || hits(radius).includes(id);
    });
  };
}

function labelReadings(doc: SchematicDocument, resolver: SymbolResolver) {
  return planningMemo(doc, resolver, "drawingLabelReadings", () => {
    const ctx = createLabelClearanceContext(doc, resolver);
    const strokes = wiresAtInk(doc, ctx);
    const bodies = new Map(
      visibleInstanceBounds(doc, resolver).map((b) => [b.id, b.bounds]),
    );
    let projection:
      ReturnType<typeof deriveElectricalTopologyProjection> | undefined;
    return new Map(
      ctx.visible.map((a) => {
        let piece: string | undefined;
        let pins: string[] | undefined;
        if (a.kind === "net-label" || a.kind === "power-label") {
          projection ??= deriveElectricalTopologyProjection(doc, resolver);
          piece = pieceOf(doc, resolver, projection, a, ctx.routing);
          if (piece) pins = terminalsOf(projection, piece);
        }
        const box = ctx.measure(a).inkBounds;
        const body =
          a.anchor.kind === "object"
            ? bodies.get(a.anchor.objectId)
            : undefined;
        return [
          a.id,
          {
            ...ctx.findingsAt(a),
            pins,
            piece,
            wires: strokes(box),
            margin: body ? captionMargin(box, body, bodies.values()) : Infinity,
            separated: body ? separated(ctx, box, body) : false,
          },
        ];
      }),
    );
  });
}

// Preserving a count alone can trade the clearance of one label for
// another. A name must still identify the physical piece with its pins.
export function compareLabelReadings(
  before: SchematicDocument,
  after: SchematicDocument,
  resolver: SymbolResolver,
) {
  if (!before.annotations.length && !after.annotations.length) return "same";
  const original = labelReadings(before, resolver);
  const next = labelReadings(after, resolver);
  if (original.size !== next.size) return "worse";
  let clearer = false;
  for (const [id, prior] of original) {
    const actual = next.get(id);
    if (!actual) return "worse";
    // A neighbour must never become the closest device or draw level.
    // Preserve a lead of a fifth of a grid unless clearing a direct strike.
    const cleared = prior.struck.length > 0 && !actual.struck.length;
    const reserve = Math.min(prior.margin, before.presentation.grid / 5);
    if (
      (prior.margin > CAPTION_TIE && actual.margin <= CAPTION_TIE) ||
      (!cleared && actual.margin + CAPTION_TIE < reserve) ||
      (actual.separated && !prior.separated && !cleared) ||
      actual.wires.some((k) => !prior.wires.includes(k)) ||
      actual.struck.some((k) => !prior.struck.includes(k)) ||
      actual.overlapped.some((k) => !prior.overlapped.includes(k)) ||
      actual.runsOn.some((k) => !prior.runsOn.includes(k)) ||
      (actual.ownerGap !== undefined && prior.ownerGap === undefined) ||
      (prior.pins &&
        ((!prior.pins.length && prior.piece !== actual.piece) ||
          prior.pins.length !== actual.pins?.length ||
          prior.pins.some((k) => !actual.pins?.includes(k))))
    )
      return "worse";
    if (
      (prior.wires.length && !actual.wires.length) ||
      (prior.margin <= CAPTION_TIE && actual.margin > CAPTION_TIE) ||
      (prior.separated && !actual.separated)
    )
      clearer = true;
  }
  return clearer ? "clearer" : "same";
}
