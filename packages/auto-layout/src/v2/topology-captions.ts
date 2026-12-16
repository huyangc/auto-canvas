import type { Annotation, SchematicDocument } from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import type { AutoLayoutResult } from "../types.js";
import {
  createLabelClearanceContext,
  visibleInstanceBounds,
} from "@icm/derived";
import { MAX_SCHEMATIC_EDITS_PER_TRANSACTION } from "@icm/edit-engine";
import {
  captionGuides,
  captionMargin,
  gap,
  separated,
  wiresAtInk,
  compareLabelReadings,
} from "../drawing-labels.js";
import { preview } from "../transaction.js";
import { integerPoint } from "../geometry.js";
export type Drawing = { result: AutoLayoutResult; final: SchematicDocument };

// A new neighbour can make a previously clear caption ambiguous.
// Keep its object anchor, angle and text. Consider only isolated
// instance names or values, never separate members of a grouped label.
// The caller replays all drawing guards on the new document.
export function clearCaptions(
  source: SchematicDocument,
  before: SchematicDocument,
  drawing: Drawing,
  resolver: SymbolResolver,
  stop: () => boolean,
): Drawing | undefined {
  const doc = drawing.final;
  if (
    stop() ||
    !doc.annotations.length ||
    compareLabelReadings(before, doc, resolver, stop) !== "worse" ||
    stop()
  )
    return;
  const ctx = createLabelClearanceContext(doc, resolver);
  if (stop()) return;
  const wires = wiresAtInk(ctx, stop);
  if (stop()) return;
  const guides = captionGuides(doc, ctx, stop);
  if (!guides || stop()) return;
  const grid = doc.presentation.grid;
  const bodies = new Map(
    visibleInstanceBounds(doc, resolver).map((b) => [b.id, b.bounds]),
  );
  if (stop()) return;
  const owners = new Map<string, number>();
  for (const { anchor } of doc.annotations) {
    if (stop()) return;
    if (anchor.kind === "object")
      owners.set(anchor.objectId, (owners.get(anchor.objectId) ?? 0) + 1);
  }
  if (stop()) return;
  const edits = [...drawing.result.edits];
  // Scan in distance order. Cap both the radius and the probe count
  // independently of the document's grid setting.
  const step = Math.max(1, Math.ceil(grid / 10)),
    moves = [];
  for (let i = -20; i <= 20; i++)
    for (let j = -20; j <= 20; j++) {
      const x = i * step,
        y = j * step;
      const d = Math.hypot(x, y);
      if (d && d <= 2 * grid) moves.push({ x, y, d });
    }
  moves.sort((a, b) => a.d - b.d);
  let attempts = 8192;
  for (const a of ctx.visible) {
    const { anchor } = a;
    if (stop()) return;
    if (
      a.locked ||
      anchor.kind !== "object" ||
      owners.get(anchor.objectId) !== 1 ||
      (a.kind !== "instance-label" && a.kind !== "instance-value")
    )
      continue;
    const body = bodies.get(anchor.objectId);
    if (!body) continue;
    const { position, inkBounds: old } = ctx.measure(a);
    if (stop()) return;
    const away = gap(old, body);
    const struck = ctx.findingsAt(a).struck.length > 0;
    if (stop()) return;
    const inside = ctx.enclosedAt(old);
    if (stop()) return;
    if (
      captionMargin(old, body, bodies.values()) >= grid / 5 &&
      !stop() &&
      !separated(ctx, old, body) &&
      !stop() &&
      ctx.clearAt(a, old) &&
      !stop() &&
      !wires(old).length
    )
      continue;
    let choice: Annotation | undefined,
      cost = Infinity;
    for (const { x, y, d } of moves) {
      if (d >= cost) break;
      if (stop() || --attempts < 0) return;
      const seat = {
        ...a,
        anchor: {
          ...anchor,
          localOffset: integerPoint({
            x: anchor.localOffset.x + x,
            y: anchor.localOffset.y + y,
          }),
          fallbackPosition: integerPoint({
            x: position.x + x,
            y: position.y + y,
          }),
        },
      };
      const box = ctx.measure(seat).inkBounds;
      if (stop()) return;
      const reach = gap(box, body);
      if (
        reach > Math.max(1.5 * grid, away) ||
        (!struck && guides(a, seat, body, old, box)) ||
        stop() ||
        captionMargin(box, body, bodies.values()) < grid / 5
      )
        continue;
      if (stop() || !ctx.clearAt(seat, box)) continue;
      if (stop() || (!inside && ctx.enclosedAt(box))) continue;
      if (stop() || wires(box, 1).length) continue;
      if (stop() || separated(ctx, box, body)) continue;
      if (stop()) return;
      const score =
        d + reach + ctx.labelsWithin(box, a.id, grid / 2).length * grid;
      if (score < cost) {
        cost = score;
        choice = seat;
      }
    }
    if (stop()) return;
    if (!choice) continue;
    ctx.accept(choice);
    edits.push({ kind: "upsert_schematic_annotation", annotation: choice });
  }
  if (
    edits.length === drawing.result.edits.length ||
    edits.length > MAX_SCHEMATIC_EDITS_PER_TRANSACTION ||
    stop()
  )
    return;
  const next = preview(source, resolver, edits);
  if (next.ok && !stop())
    return { final: next.document, result: { ...drawing.result, edits } };
}
