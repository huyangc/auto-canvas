import {
  createLabelClearanceContext,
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
type Line = { axis: "x" | "y"; family: string; members: Annotation[] };
type CaptionLines = { families: Map<string, string>; lines: Line[] };

export function captionLines(
  doc: SchematicDocument,
  ctx: Context,
): CaptionLines;
export function captionLines(
  doc: SchematicDocument,
  ctx: Context,
  stop: (() => boolean) | undefined,
): CaptionLines | undefined;
export function captionLines(
  doc: SchematicDocument,
  ctx: Context,
  stop?: () => boolean,
) {
  if (stop?.()) return;
  const families = new Map(
    doc.instances.map((i) => [i.id, alignmentFamily(i.symbolId)]),
  );
  const lines: Line[] = [];
  for (const axis of ["x", "y"] as const) {
    const groups = new Map<string, Line>();
    for (const a of ctx.visible) {
      if (stop?.()) return;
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
      const group = groups.get(key);
      if (group) group.members.push(a);
      else groups.set(key, { axis, family, members: [a] });
    }
    for (const line of groups.values()) {
      if (stop?.()) return;
      if (line.members.length > 1) lines.push(line);
    }
  }
  if (!stop?.()) return { families, lines };
}

export function oppositePortSide(body: Rect, old: Rect, box: Rect) {
  const opposite = (axis: "x" | "y", size: "width" | "height") =>
    (old[axis] + old[size] <= body[axis] &&
      box[axis] >= body[axis] + body[size]) ||
    (box[axis] + box[size] <= body[axis] &&
      old[axis] >= body[axis] + body[size]);
  return opposite("x", "width") || opposite("y", "height");
}
export function captionGuides(
  doc: SchematicDocument,
  ctx: Context,
  stop?: () => boolean,
) {
  const grouping = captionLines(doc, ctx, stop);
  if (!grouping) return;
  const { families, lines } = grouping;
  const shared = { x: new Set<string>(), y: new Set<string>() };
  for (const { axis, members } of lines)
    for (const a of members) {
      if (stop?.()) return;
      shared[axis].add(a.id);
    }
  if (stop?.()) return;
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
    const inward =
      families.get(a.anchor.objectId) === "port" &&
      oppositePortSide(body, old, box);
    return Number(lostLine) + Number(inward);
  };
}

// A caption can clear all conductors but sit across a wire from
// the part it names. Measure this on the two visible bounding boxes.
export function separated(ctx: Context, label: Rect, body: Rect) {
  return ctx.drawnCrossings(centre(label), centre(body)).length > 0;
}

// Keep the optional spacing preference separate from actual contact.
// An expanded centreline box can include space beyond a flat cap or
// inside a dash gap. Neither alone is evidence of a repaired strike.
export function wiresAtInk(ctx: Context, stopped?: () => boolean) {
  return (box: Rect, minimum = 0) => {
    const ink = ctx.wireInkAt(box);
    if (!minimum || stopped?.()) return ink;
    const near = ctx.drawnWiresAt({
      x: box.x - minimum,
      y: box.y - minimum,
      width: box.width + 2 * minimum,
      height: box.height + 2 * minimum,
    });
    return ink.length ? [...new Set([...near, ...ink])].sort() : near;
  };
}

function labelReadings(
  doc: SchematicDocument,
  resolver: SymbolResolver,
  stopped?: () => boolean,
) {
  return planningMemo(
    doc,
    resolver,
    "drawingLabelReadings",
    () => {
      const ctx = createLabelClearanceContext(doc, resolver);
      if (stopped?.()) return;
      const strokes = wiresAtInk(ctx, stopped);
      if (stopped?.()) return;
      const bodies = new Map(
        visibleInstanceBounds(doc, resolver).map((b) => [b.id, b.bounds]),
      );
      let projection:
        ReturnType<typeof deriveElectricalTopologyProjection> | undefined;
      const entries = [];
      for (const a of ctx.visible) {
        if (stopped?.()) return;
        let piece: string | undefined;
        let pins: string[] | undefined;
        if (a.kind === "net-label" || a.kind === "power-label") {
          projection ??= deriveElectricalTopologyProjection(doc, resolver);
          if (stopped?.()) return;
          piece = pieceOf(doc, resolver, projection, a, ctx.routing);
          if (stopped?.()) return;
          if (piece) {
            pins = terminalsOf(projection, piece, stopped);
            if (!pins || stopped?.()) return;
          }
        }
        const box = ctx.measure(a).inkBounds;
        const body =
          a.anchor.kind === "object"
            ? bodies.get(a.anchor.objectId)
            : undefined;
        if (stopped?.()) return;
        const findings = ctx.findingsAt(a);
        if (stopped?.()) return;
        const wires = strokes(box);
        if (stopped?.()) return;
        const margin = body
          ? captionMargin(box, body, bodies.values())
          : Infinity;
        if (stopped?.()) return;
        entries.push([
          a.id,
          {
            ...findings,
            contact:
              wires.length > 0 || findings.struck.some((id) => bodies.has(id)),
            pins,
            piece,
            wires,
            margin,
            separated: body ? separated(ctx, box, body) : false,
          },
        ] as const);
      }
      if (stopped?.()) return;
      return new Map(entries);
    },
    (value) => value !== undefined,
  );
}

// Preserving a count alone can trade the clearance of one label for
// another. A name must still identify the physical piece with its pins.
export function compareLabelReadings(
  before: SchematicDocument,
  after: SchematicDocument,
  resolver: SymbolResolver,
  stopped?: () => boolean,
) {
  if (stopped?.()) return;
  if (!before.annotations.length && !after.annotations.length) return "same";
  const original = labelReadings(before, resolver, stopped);
  if (!original || stopped?.()) return;
  const next = labelReadings(after, resolver, stopped);
  if (!next || stopped?.()) return;
  if (original.size !== next.size) return "worse";
  let clearer = false;
  for (const [id, prior] of original) {
    if (stopped?.()) return;
    const actual = next.get(id);
    if (!actual) return "worse";
    // A neighbour must never become the closest device or draw level.
    // Preserve a lead of a fifth of a grid unless clearing a direct strike.
    // The diagnostic centreline can run through empty space at a hop
    // or a dash gap. Only a real contact can waive the caption guards.
    const cleared = prior.contact && !actual.contact && !actual.struck.length;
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
  if (!stopped?.()) return clearer ? "clearer" : "same";
}
