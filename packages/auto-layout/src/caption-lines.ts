import { NET_LABEL_INK_ABOVE_WIRE, visibleInstanceBounds } from "@icm/derived";
import { MAX_SCHEMATIC_EDITS_PER_TRANSACTION } from "@icm/edit-engine";
import {
  equalJsonValue,
  freezeSnapshot,
  type Annotation,
  type SchematicDocument,
} from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import {
  draftingTranslation,
  withDraftingTranslation,
} from "./drafting-search.js";
import { checkedDrawing } from "./drawing-guards.js";
import {
  CAPTION_TIE,
  captionLines,
  captionMargin,
  gap,
  oppositePortSide,
  separated,
} from "./drawing-labels.js";
import { integerPoint } from "./geometry.js";
import { createLabelOwnership } from "./label-ownership.js";
import { emptyChoices } from "./layout-choices.js";
import { calibratedScore } from "./routed-search-score.js";
import { replayEdits } from "./transaction.js";
import type { AutoLayoutResult } from "./types.js";

type Drawing = { result: AutoLayoutResult; final: SchematicDocument };
type Axis = "x" | "y";

// R186. When a caption is clear of ink but reads as belonging to its
// neighbour, a single shift can break a whole line. Move the entire
// baseline up/down, or the entire column left/right, by the same amount.
export function alignCaptionLines(
  source: SchematicDocument,
  resolver: SymbolResolver,
  drawing: Drawing,
  stopped: () => boolean,
  gateSource: SchematicDocument,
  reserved: number,
) {
  const { result, final } = drawing;
  const room = Math.min(
    32,
    MAX_SCHEMATIC_EDITS_PER_TRANSACTION - reserved - result.edits.length,
  );
  if (
    stopped() ||
    !result.edits.length ||
    room < 2 ||
    final.annotations.length < 2 ||
    result.diagnostics.some((d) => d.severity === "error")
  )
    return drawing;

  const owner = createLabelOwnership(final, resolver, undefined, stopped);
  if (!owner || stopped()) return drawing;
  const { context: ctx, flagAt } = owner;
  const lines = captionLines(final, ctx, stopped)?.lines;
  if (!lines?.length || stopped()) return drawing;
  const bodies = new Map(
    visibleInstanceBounds(final, resolver).map((b) => [b.id, b.bounds]),
  );
  if (stopped()) return drawing;
  const originals = new Map(gateSource.annotations.map((a) => [a.id, a]));
  const held = new Set(
    [...source.layoutGroups, ...source.constraints].flatMap((g) => g.objectIds),
  );
  const counts = new Map<string, number>();
  for (const { anchor } of final.annotations) {
    if (stopped()) return drawing;
    if (anchor.kind === "object")
      counts.set(anchor.objectId, (counts.get(anchor.objectId) ?? 0) + 1);
  }
  const grid = final.presentation.grid;
  const seats = new Map<string, Annotation>();
  let before: Pick<typeof owner, "flagAt"> | undefined;
  let probes = 4096;

  function member(a: Annotation) {
    if (stopped()) return;
    const { anchor } = a;
    if (
      anchor.kind !== "object" ||
      seats.has(a.id) ||
      a.locked ||
      held.has(a.id) ||
      held.has(anchor.objectId) ||
      counts.get(anchor.objectId) !== 1 ||
      (a.kind !== "instance-label" && a.kind !== "instance-value") ||
      (a.binding?.kind === "net-name" &&
        (a.binding.memberEndpoint || a.binding.memberEndpoints))
    )
      return;
    const body = bodies.get(anchor.objectId);
    if (!body) return;
    const { inkBounds: old, position } = ctx.measure(a);
    if (
      stopped() ||
      ctx.findingsAt(a).struck.length ||
      stopped() ||
      ctx.wireInkAt(old).length ||
      stopped() ||
      flagAt(a) ||
      stopped()
    )
      return;
    const original = originals.get(a.id);
    if (original) {
      if (original.locked) return;
      before ??= createLabelOwnership(gateSource, resolver, "source", stopped);
      if (!before || stopped() || before.flagAt(original) || stopped()) return;
    }
    const margin = captionMargin(old, body, bodies.values());
    if (stopped()) return;
    const needsHelp = margin <= CAPTION_TIE || separated(ctx, old, body);
    const reach = gap(old, body);
    return { a, anchor, old, body, position, needsHelp, reach };
  }
  type Member = NonNullable<ReturnType<typeof member>>;
  function place(
    m: Member,
    axis: Axis,
    d: number,
    ignore: Set<string>,
    port: boolean,
  ) {
    if (stopped()) return;
    const { a, anchor, old, body, position, needsHelp, reach } = m;
    const seat: Annotation = {
      ...a,
      anchor: {
        ...anchor,
        localOffset: {
          ...anchor.localOffset,
          [axis]: anchor.localOffset[axis] + d,
        },
        fallbackPosition: integerPoint({
          ...position,
          [axis]: position[axis] + d,
        }),
      },
    };
    const { inkBounds: box, position: at } = ctx.measure(seat);
    if (stopped()) return;
    // captionLines groups every member sharing this coordinate and
    // offset. At an L corner the other guide uses only the perpendicular
    // coordinate and offset. Leave both fixed, even for a rotated owner.
    const other = axis === "x" ? "y" : "x";
    if (
      at[other] !== position[other] ||
      Math.abs(at[axis] - position[axis] - d) > 1e-7
    )
      return;

    const next = gap(box, body);
    if (
      next > Math.max(1.5 * grid, reach) ||
      (!needsHelp && next > reach + grid / 3) ||
      (port && oppositePortSide(body, old, box)) ||
      captionMargin(box, body, bodies.values()) < grid / 5 ||
      stopped() ||
      separated(ctx, box, body)
    )
      return;
    const pad = NET_LABEL_INK_ABOVE_WIRE / 2;
    const near = {
      x: box.x - pad,
      y: box.y - pad,
      width: box.width + 2 * pad,
      height: box.height + 2 * pad,
    };
    if (stopped() || !ctx.clearAt(seat, box, ignore)) return;
    if (stopped() || ctx.wireInkAt(box).length) return;
    if (stopped() || flagAt(seat, box)) return;
    if (stopped() || ctx.enclosedAt(box)) return;
    if (stopped() || ctx.struckAt(near, a.id).length) return;
    if (stopped() || ctx.drawnWiresAt(near).length) return;
    if (
      stopped() ||
      ctx.labelsWithin(box, a.id, grid / 2).some((id) => !ignore.has(id))
    )
      return;
    return seat;
  }
  for (const { axis, members, family } of lines) {
    if (stopped()) return drawing;
    if (probes <= 0 || seats.size + 2 > room) break;
    if (members.length > 8 || seats.size + members.length > room) continue;
    const group = members.map(member).filter((m): m is Member => !!m);
    if (group.length !== members.length || !group.some((m) => m.needsHelp))
      continue;
    const ignore = new Set(members.map((a) => a.id));
    // The first feasible offset is the smallest move. The group's
    // internal gaps stay fixed. All other labels keep their current seats.
    offsets: for (
      let step = 1;
      step <= Math.min(60, 4 * grid) && probes > 0;
      step++
    ) {
      for (const delta of [-step, step]) {
        if (stopped()) return drawing;
        if (probes < group.length) {
          probes = 0;
          break offsets;
        }
        probes -= group.length;
        const trial = group.map((m) =>
          place(m, axis, delta, ignore, family === "port"),
        );
        if (!trial.every((s): s is Annotation => !!s)) continue;
        for (const seat of trial) {
          if (stopped()) return drawing;
          seats.set(seat.id, seat);
          ctx.accept(seat);
        }
        break offsets;
      }
    }
  }
  if (!seats.size || stopped()) return drawing;
  const edits = [
    ...result.edits,
    ...Array.from(seats.values(), (annotation) => ({
      kind: "upsert_schematic_annotation" as const,
      annotation,
    })),
  ];
  if (stopped()) return drawing;
  const tx = replayEdits(source, resolver, edits);
  if (
    !tx.ok ||
    stopped() ||
    !equalJsonValue(tx.document, {
      ...final,
      annotations: final.annotations.map((a) => seats.get(a.id) ?? a),
    })
  )
    return drawing;
  const after = freezeSnapshot(tx.document);
  if (stopped()) return drawing;
  const actual = createLabelOwnership(after, resolver, undefined, stopped);
  if (!actual || stopped()) return drawing;
  for (const a of seats.values()) {
    if (stopped()) return drawing;
    const box = actual.context.measure(a).inkBounds;
    if (
      stopped() ||
      !actual.context.clearAt(a, box) ||
      stopped() ||
      actual.flagAt(a, box) ||
      stopped() ||
      !equalJsonValue(box, ctx.measure(a).inkBounds)
    )
      return drawing;
  }
  if (!checkedDrawing(final, after, gateSource, resolver, stopped, "R186"))
    return drawing;
  const next = withDraftingTranslation(
    { ...result, edits },
    draftingTranslation(result),
  );
  if (stopped()) return drawing;
  const score = calibratedScore(
    { result: next, final: after, choices: emptyChoices() },
    resolver,
  );
  if (
    stopped() ||
    score >
      calibratedScore({ ...drawing, choices: emptyChoices() }, resolver) ||
    stopped()
  )
    return drawing;
  return { result: next, final: after };
}
