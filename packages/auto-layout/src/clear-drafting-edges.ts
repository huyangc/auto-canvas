import {
  createLabelClearanceContext,
  NET_LABEL_INK_ABOVE_WIRE,
  visibleInstanceBounds,
} from "@icm/derived";
import { MAX_SCHEMATIC_EDITS_PER_TRANSACTION } from "@icm/edit-engine";
import {
  equalJsonValue,
  flattenRichText,
  freezeSnapshot,
  type DraftingObject,
  type SchematicDocument,
} from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { draftingBoxClear, draftingGroups } from "./drafting-groups.js";
import {
  draftingTranslation,
  withDraftingTranslation,
} from "./drafting-search.js";
import { checkedDrawing } from "./drawing-guards.js";
import { gap, wiresAtInk } from "./drawing-labels.js";
import { emptyChoices } from "./layout-choices.js";
import { calibratedScore } from "./routed-search-score.js";
import { auditDrafting } from "./routing-audit.js";
import { replayEdits } from "./transaction.js";
import type { AutoLayoutResult } from "./types.js";

type Drawing = { result: AutoLayoutResult; final: SchematicDocument };
type Text = Extract<DraftingObject, { kind: "text" }>;

function caption(object: DraftingObject): object is Text {
  return (
    object.kind === "text" &&
    !object.locked &&
    !object.polarity &&
    object.rotation === 0 &&
    object.anchor.kind === "free" &&
    (!object.typographyToken || object.typographyToken === "label") &&
    !!flattenRichText(object.content).trim() &&
    !flattenRichText(object.content).includes("\n")
  );
}

// R150 can leave the baseline exactly on a wire. The centreline misses the
// ink, but half the stroke still covers it. Lift only isolated, movable text.
// Never pull a caption out of an authored overlap with its own symbol.
export function clearDraftingEdges(
  source: SchematicDocument,
  resolver: SymbolResolver,
  drawing: Drawing,
  stopped: () => boolean,
  gateSource: SchematicDocument,
  reserved: number,
) {
  const { result, final } = drawing;
  const objects = final.drafting?.objects;
  const room =
    MAX_SCHEMATIC_EDITS_PER_TRANSACTION - reserved - result.edits.length;
  if (
    stopped() ||
    room <= 0 ||
    !result.edits.length ||
    !objects?.some(caption) ||
    objects.length > 128 ||
    !source.drafting?.objects.length ||
    source.drafting.objects.length > 128 ||
    result.diagnostics.some((d) => d.severity === "error")
  )
    return drawing;

  const ctx = createLabelClearanceContext(final, resolver);
  if (stopped()) return drawing;
  const strokes = wiresAtInk(ctx, stopped);
  if (stopped()) return drawing;
  const groups = draftingGroups(final, resolver, undefined, stopped);
  if (stopped()) return drawing;
  const candidates = [];
  for (const group of groups) {
    if (stopped()) return drawing;
    const { objects, bounds, owner } = group;
    if (
      objects.length !== 1 ||
      !objects.every(caption) ||
      owner?.kind !== "route" ||
      ctx.wiresAt(bounds).length
    )
      continue;
    if (stopped()) return drawing;
    if (strokes(bounds).length === 1) candidates.push(group);
  }
  if (!candidates.length || stopped()) return drawing;

  const original = draftingGroups(source, resolver, undefined, stopped);
  if (stopped()) return drawing;
  const sourceContext = createLabelClearanceContext(source, resolver);
  if (stopped()) return drawing;
  const sourceStrokes = wiresAtInk(sourceContext, stopped);
  if (stopped()) return drawing;
  const oldBodies = visibleInstanceBounds(source, resolver);
  if (stopped()) return drawing;
  const bodies = visibleInstanceBounds(final, resolver);
  const held = new Set(
    [...source.layoutGroups, ...source.constraints].flatMap((g) => g.objectIds),
  );
  const seats = new Map<string, { note: Text; netId: string }>();
  const radius = Math.min(6, Math.floor(final.presentation.grid / 2));
  next: for (const {
    objects: [a],
    bounds,
    owner,
  } of candidates.slice(0, 32)) {
    if (stopped()) return drawing;
    if (seats.size >= room) break;
    if (
      !a ||
      !caption(a) ||
      a.anchor.kind !== "free" ||
      held.has(a.id) ||
      owner?.kind !== "route"
    )
      continue;
    const before = original.find(
      (g) => g.objects.length === 1 && g.objects[0]?.id === a.id,
    );
    if (
      !before?.owner ||
      !before.objects.every(caption) ||
      sourceStrokes(before.bounds).length ||
      oldBodies.some((b) => !gap(b.bounds, before.bounds)) ||
      bodies.some((b) => !gap(b.bounds, bounds))
    )
      continue;
    if (stopped()) return drawing;
    const [wire] = strokes(bounds);
    if (!wire || ctx.routing.routes.get(wire)?.netId !== owner.netId) continue;

    for (let step = 1; step <= radius; step++) {
      for (const [x, y] of [
        [0, -step],
        [0, step],
        [-step, 0],
        [step, 0],
      ] as const) {
        if (stopped()) return drawing;
        const box = { ...bounds, x: bounds.x + x, y: bounds.y + y };
        if (
          strokes(box, NET_LABEL_INK_ABOVE_WIRE / 2).length ||
          !draftingBoxClear(ctx, box, a.id, stopped) ||
          ctx.labelsWithin(box, a.id, 1).length ||
          bodies.some((b) => gap(b.bounds, box) < 1)
        )
          continue;
        if (stopped()) return drawing;
        const p = a.anchor.position;
        const note: Text = {
          ...a,
          anchor: { kind: "free", position: { x: p.x + x, y: p.y + y } },
        };
        seats.set(a.id, { note, netId: owner.netId });
        continue next;
      }
    }
  }
  if (!seats.size || stopped()) return drawing;
  const edits = [
    ...result.edits,
    ...[...seats.values()].map(({ note }) => ({
      kind: "upsert_drafting_object" as const,
      object: note,
    })),
  ];
  const tx = replayEdits(source, resolver, edits);
  if (!tx.ok || stopped() || tx.document === source) return drawing;
  const after = freezeSnapshot(tx.document);
  const expected = {
    ...final,
    drafting: {
      ...final.drafting,
      objects: objects.map((o) => seats.get(o.id)?.note ?? o),
    },
  };
  if (!equalJsonValue(expected, after)) return drawing;

  // Also check that two simultaneous shifts did not join drafting groups
  // or change the nearest conductor. Recompute ink from the replay.
  if (stopped()) return drawing;
  const actual = draftingGroups(after, resolver, undefined, stopped);
  for (const [id, seat] of seats) {
    const group = actual.find(
      (g) => g.objects.length === 1 && g.objects[0]?.id === id,
    );
    if (
      stopped() ||
      group?.owner?.kind !== "route" ||
      group.owner.netId !== seat.netId ||
      strokes(group.bounds, NET_LABEL_INK_ABOVE_WIRE / 2).length
    )
      return drawing;
  }
  const cost = (d: Drawing) =>
    calibratedScore({ ...d, choices: emptyChoices() }, resolver);
  const next = {
    result: withDraftingTranslation(
      { ...result, edits },
      draftingTranslation(result),
    ),
    final: after,
  };
  if (stopped()) return drawing;
  const priorProblems = auditDrafting(final, resolver, undefined, stopped);
  if (!priorProblems || stopped()) return drawing;
  const problems = auditDrafting(after, resolver, undefined, stopped);
  if (!problems || stopped() || !equalJsonValue(priorProblems, problems))
    return drawing;
  if (stopped()) return drawing;
  const score = cost(next);
  if (
    stopped() ||
    score > cost(drawing) ||
    stopped() ||
    !checkedDrawing(
      final,
      after,
      gateSource,
      resolver,
      stopped,
      "R184-drafting",
    )
  )
    return drawing;
  return next;
}
