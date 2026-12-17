import { boxesIntersect, draftingBounds } from "@icm/auto-layout";
import type { Annotation, Point, SchematicDocument } from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { annotationClearance } from "./annotation-clearance.js";
import type { FollowChange } from "./drawing-follow.js";
import type { NativePlan } from "./native-plan.js";

type Seat = NonNullable<NativePlan["formalLabels"]>[number];

function* alternatives(
  preferred: Seat,
  origin: Point,
  port: boolean,
  supply: boolean,
) {
  yield preferred;
  if (supply) {
    const sign = preferred.y < origin.y ? -1 : 1;
    yield { x: origin.x - 14, y: preferred.y, anchor: "end" as const };
    for (const gap of [16, 24, 32])
      yield {
        x: origin.x,
        y: origin.y + sign * gap + 4,
        anchor: "middle" as const,
      };
  }
  if (port) {
    for (const y of [16, -9, 21, -16])
      yield { x: origin.x, y: origin.y + y, anchor: "middle" as const };
  }
  // Native port names have no equivalent in the engine input. They can
  // occupy a planned seat. Keep the fallback close to the actual owner.
  for (const r of port ? [10, 16] : [24, 32]) {
    for (const side of [-1, 1]) {
      for (const dy of [4, -10, 18]) {
        yield {
          x: origin.x + side * r,
          y: origin.y + dy,
          anchor: side < 0 ? ("end" as const) : ("start" as const),
        };
      }
    }
    for (const side of [-1, 1])
      yield {
        x: origin.x,
        y: origin.y + side * (r + 5) + 4,
        anchor: "middle" as const,
      };
  }
  // Dense drawings can leave just one corner between a body, its value
  // and an adjacent supply. Check those pockets before keeping the old seat.
  for (const dx of port ? [0, 6, 12, 18, 22, 26] : [14, 18, 22, 26]) {
    for (const dy of [-14, 22, -18, 26, -22, 30, -26]) {
      for (const side of [-1, 1]) {
        yield {
          x: origin.x + side * dx,
          y: origin.y + dy,
          anchor: side < 0 ? ("end" as const) : ("start" as const),
        };
      }
    }
  }
}

/** Seat visible, unlocked native labels after all rotations and wiring.
 * Preserve rich text, bindings and identity. Apply only replay-verified edits.
 */
export function formalLabelEdits(
  source: SchematicDocument,
  doc: SchematicDocument,
  resolver: SymbolResolver,
  plan: Pick<NativePlan, "edits" | "formalLabels"> &
    Partial<Pick<NativePlan, "powerPresentation">>,
): FollowChange[] {
  if (!plan.formalLabels) return [];
  const ink = annotationClearance(doc, resolver);
  // Formal VDD and VSS pins have additional editable strokes. Native wire
  // clearance alone cannot see the extension from the pin to its cap.
  const caps = draftingBounds(doc, resolver).filter((item) =>
    /^n2s-supply-ink-[0-9a-f]{18}$/u.test(item.id),
  );
  const byId = new Map(plan.formalLabels.map((s) => [s.instanceId, s]));
  // The preview can split a supply into separately named conductors.
  // Replay edits address the original ids until the transaction commits.
  const originals = new Map(source.annotations.map((a) => [a.id, a]));
  for (const edit of plan.edits)
    if (edit.kind === "upsert_schematic_annotation")
      originals.set(edit.annotation.id, edit.annotation);
  const instances = new Map(doc.instances.map((i) => [i.id, i]));
  // A split formal rail can also own a caption on a real junction. Use
  // the label point from the glyph, keeping offsets relative to its owner.
  const glyphOwners = new Set(
    plan.powerPresentation?.glyphs.map(({ owner }) =>
      owner.kind === "terminal" ? owner.instanceId : owner.junctionId,
    ),
  );
  const junctions = new Map(doc.junctions.map((j) => [j.id, j.position]));
  const changes: FollowChange[] = [];
  for (const label of doc.annotations) {
    const anchor = label.anchor;
    if (
      anchor.kind !== "object" ||
      label.locked ||
      !ink.visibleIds.has(label.id)
    )
      continue;
    const instance = instances.get(anchor.objectId);
    const glyph = glyphOwners.has(anchor.objectId);
    const seat =
      byId.get(anchor.objectId) ??
      (glyph && {
        instanceId: anchor.objectId,
        ...anchor.fallbackPosition,
        anchor: label.alignment,
      });
    const origin =
      instance?.placement?.position ?? junctions.get(anchor.objectId);
    if (!seat || !origin) continue;
    const port = !glyph && instance?.symbolId === "port";
    const supply = glyph || instance?.symbolId === "vdd-port";
    const bound = label.binding;
    if (!(
      ((port || supply) &&
        (bound?.kind === "cell-terminal-name" || bound?.kind === "net-name")) ||
      (bound?.kind === "instance-reference" &&
        bound.instanceId === anchor.objectId)
    ))
      continue;
    for (const point of alternatives(seat, origin, port, supply)) {
      const x = Math.round(point.x),
        y = Math.round(point.y);
      const offset = { x: x - origin.x, y: y - origin.y };
      const candidate: Annotation = {
        ...label,
        rotation: 0,
        alignment: point.anchor,
        anchor: { ...anchor, localOffset: offset, fallbackPosition: { x, y } },
      };
      // A web document can retain authored supply taps absent from the
      // formal drawing. Even its preferred seat must clear the actual wires.
      if (ink.seatConflict(candidate)) continue;
      if (caps.length) {
        const box = ink.measure(candidate).inkBounds;
        if (caps.some((cap) => boxesIntersect(cap.bounds, box))) continue;
      }
      if (
        label.rotation === 0 &&
        label.alignment === point.anchor &&
        anchor.localOffset.x === offset.x &&
        anchor.localOffset.y === offset.y
      )
        break;
      ink.accept(candidate);
      const original = originals.get(label.id);
      const written =
        bound.kind === "net-name" && original?.binding?.kind === "net-name"
          ? { ...candidate, binding: original.binding, netId: original.netId }
          : candidate;
      changes.push({
        ids: [label.id],
        edits: [{ kind: "upsert_schematic_annotation", annotation: written }],
      });
      break;
    }
  }
  return changes;
}
