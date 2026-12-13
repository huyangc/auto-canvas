import { visibleInstanceBounds } from "@icm/derived";
import {
  MAX_SCHEMATIC_EDITS_PER_TRANSACTION,
  type SchematicEdit,
} from "@icm/edit-engine";
import {
  equalJsonValue,
  freezeSnapshot,
  type Point,
  type SchematicDocument,
} from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import {
  canCompact,
  cleanupLength,
  translateEdit,
  translateRoute,
} from "./channel-compaction.js";
import {
  draftingTranslation,
  withDraftingTranslation,
} from "./drafting-search.js";
import { drawingCandidates, movesClear } from "./drawing-candidates.js";
import { checkedDrawing } from "./drawing-guards.js";
import { preservePortSeats } from "./drawing-ports.js";
import { enclosingBox } from "./geometry.js";
import { emptyChoices } from "./layout-choices.js";
import { calibratedScore } from "./routed-search-score.js";
import { auditWithPairs } from "./routing-audit.js";
import { copyRuleEdits } from "./rule-trace.js";
import {
  ambiguousContact,
  proposedTracks,
  tracksPreserved,
} from "./shared-track.js";
import { replayEdits } from "./transaction.js";
import type { AutoLayoutResult } from "./types.js";

type Drawing = { result: AutoLayoutResult; final: SchematicDocument };

// In the local frame a slide can shorten the lead of the leftmost or
// uppermost device. Compensate with a translation of the whole plan, so
// the device itself can stay put. Never round a fractional change of origin.
function restoreOrigin(
  before: ReturnType<typeof enclosingBox>,
  original: SchematicDocument,
  proposed: SchematicDocument,
  resolver: SymbolResolver,
) {
  const box = enclosingBox(proposed, resolver);
  const dx = Math.round(before.x - box.x),
    dy = Math.round(before.y - box.y);
  const grid = proposed.presentation.grid;
  if (
    (!dx && !dy) ||
    dx > 0 ||
    dy > 0 ||
    dx % grid ||
    dy % grid ||
    Math.abs(before.x - box.x - dx) > 1e-7 ||
    Math.abs(before.y - box.y - dy) > 1e-7
  )
    return;
  const move = (p: Point) => ({ x: p.x + dx, y: p.y + dy });
  const expected: SchematicDocument = {
    ...proposed,
    instances: proposed.instances.map((i) => ({
      ...i,
      placement: i.placement && {
        ...i.placement,
        position: move(i.placement.position),
      },
    })),
    junctions: proposed.junctions.map((j) => ({
      ...j,
      position: move(j.position),
    })),
    routes: proposed.routes.map((w) => translateRoute(w, move)),
  };
  // A fallback follows the owner's net displacement, which may be
  // zero when the slide and the origin compensation cancel.
  const positioned = new Set<string>();
  const translate = (edit: SchematicEdit): SchematicEdit => {
    if (edit.kind === "move_instance" || edit.kind === "place_instance")
      positioned.add(edit.instanceId);
    if (edit.kind === "move_junction" || edit.kind === "add_junction")
      positioned.add(edit.junctionId);
    if (edit.kind !== "upsert_schematic_annotation")
      return translateEdit(edit, move);
    const { annotation } = edit,
      { anchor } = annotation;
    // The edit engine carries an existing fallback with its object.
    // Before that specific object moves, its label is still in the
    // source frame even if another part has already moved.
    if (
      anchor.kind === "free" ||
      (anchor.kind === "object" && !positioned.has(anchor.objectId))
    )
      return edit;
    return {
      ...edit,
      annotation: {
        ...annotation,
        anchor: { ...anchor, fallbackPosition: move(anchor.fallbackPosition) },
      },
    };
  };
  if (original.annotations.length) {
    const positions = (doc: SchematicDocument) => {
      const points = new Map(doc.junctions.map((j) => [j.id, j.position]));
      for (const i of doc.instances)
        if (i.placement) points.set(i.id, i.placement.position);
      return points;
    };
    const old = positions(original),
      next = positions(expected);
    expected.annotations = original.annotations.map((a) => {
      const { anchor } = a;
      if (anchor.kind === "free") return a;
      const p = anchor.fallbackPosition;
      let fallbackPosition = move(p);
      if (anchor.kind === "object") {
        const from = old.get(anchor.objectId),
          to = next.get(anchor.objectId);
        if (!from || !to) return a;
        fallbackPosition = {
          x: p.x + (to.x - from.x),
          y: p.y + (to.y - from.y),
        };
      }
      return { ...a, anchor: { ...anchor, fallbackPosition } };
    });
  }
  return { expected, translate };
}

// R185. Keep R182's winner, including the finished caption seats. Only
// revisit aligned moves which would otherwise violate its anchor check.
export function closeLeadingEdge(
  source: SchematicDocument,
  resolver: SymbolResolver,
  drawing: Drawing,
  stopped: () => boolean,
  gateSource: SchematicDocument,
  reserved: number,
) {
  const { result, final } = drawing;
  const limit = MAX_SCHEMATIC_EDITS_PER_TRANSACTION - reserved;
  if (
    stopped() ||
    result.edits.length >= limit ||
    !canCompact(drawing) ||
    final.annotations.some((a) => a.anchor.kind === "free") ||
    source.layoutGroups.some((g) => g.locked || g.kind === "custom")
  )
    return drawing;
  const cleanup = cleanupLength(result.edits);
  const origin = enclosingBox(final, resolver);
  const leading = new Set(
    visibleInstanceBounds(final, resolver)
      .filter((b) => b.bounds.x === origin.x || b.bounds.y === origin.y)
      .map((b) => b.id),
  );
  const before = auditWithPairs(final, resolver);
  if (stopped() || before.problems.length) return drawing;
  const validPorts = preservePortSeats(resolver, stopped);
  const valid = (trial: ReturnType<typeof auditWithPairs>) =>
    !trial.problems.length &&
    trial.bends <= before.bends &&
    trial.crossings <= before.crossings &&
    trial.crossingPairs <= before.crossingPairs &&
    trial.wireLength < before.wireLength;
  let probes = 32,
    replays = 6;
  for (const { routes, prefix, saved } of drawingCandidates(
    final,
    resolver,
    stopped,
    result.groups,
    before.crossings > 0,
    leading,
  )) {
    if (stopped() || !probes || !replays) break;
    if (
      saved <= 0 ||
      result.edits.length + prefix.length + routes.length > limit
    )
      continue;
    probes--;
    const proposal = proposedTracks(final, prefix, routes);
    const plan = restoreOrigin(origin, final, proposal, resolver);
    if (
      !plan ||
      // Planning may persist recognized groups. On a grouped input
      // only allow restoration of its exact existing placements.
      (source.layoutGroups.length &&
        !equalJsonValue(plan.expected.instances, source.instances)) ||
      !movesClear(final, plan.expected, resolver, prefix) ||
      stopped() ||
      ambiguousContact(proposal, resolver, routes, stopped) ||
      stopped() ||
      !valid(auditWithPairs(proposal, resolver))
    )
      continue;
    if (stopped()) break;
    const edits = [
      ...result.edits,
      ...prefix,
      ...routes.map((route) => ({ kind: "set_route_path" as const, route })),
    ].map((e, index) => (index < cleanup ? e : plan.translate(e)));
    replays--;
    const tx = replayEdits(source, resolver, edits);
    if (stopped() || !tx.ok || tx.document === source) continue;
    const after = freezeSnapshot(tx.document);
    if (
      !tracksPreserved(plan.expected, after, resolver, routes) ||
      !equalJsonValue(plan.expected.annotations, after.annotations)
    )
      continue;
    const bounds = enclosingBox(after, resolver);
    if (
      origin.x !== bounds.x ||
      origin.y !== bounds.y ||
      bounds.width > origin.width ||
      bounds.height > origin.height
    )
      continue;
    const changed = new Set(routes.map((w) => w.id));
    if (
      stopped() ||
      ambiguousContact(
        after,
        resolver,
        after.routes.filter((w) => changed.has(w.id)),
        stopped,
      ) ||
      stopped() ||
      !valid(auditWithPairs(after, resolver)) ||
      !validPorts(final, after) ||
      !checkedDrawing(final, after, gateSource, resolver, stopped, "R182") ||
      stopped()
    )
      continue;
    const next = withDraftingTranslation(
      { ...result, edits },
      draftingTranslation(result),
    );
    if (
      calibratedScore(
        { final: after, result: next, choices: emptyChoices() },
        resolver,
      ) > calibratedScore({ ...drawing, choices: emptyChoices() }, resolver) ||
      stopped()
    )
      continue;
    copyRuleEdits(result.edits, edits);
    return { result: next, final: after };
  }
  return drawing;
}
