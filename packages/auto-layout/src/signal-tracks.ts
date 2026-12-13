import { MAX_SCHEMATIC_EDITS_PER_TRANSACTION } from "@icm/edit-engine";
import {
  equalJsonValue,
  freezeSnapshot,
  type SchematicDocument,
} from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import {
  draftingTranslation,
  withDraftingTranslation,
} from "./drafting-search.js";
import { clearDraftingEdges } from "./clear-drafting-edges.js";
import { clearStruckLabels } from "./clear-struck-labels.js";
import { alignCaptionLines } from "./caption-lines.js";
import { shortenLeads } from "./leading-edge.js";
import { cleanupLength, closeChannels } from "./channel-compaction.js";
import type { PortCheck } from "./drawing-ports.js";
import { checkedDrawing } from "./drawing-guards.js";
import { copyRuleEdits, retainedRule, runRule } from "./rule-trace.js";
import { auditWithPairs } from "./routing-audit.js";
import {
  ambiguousContact,
  proposedTracks,
  tracksPreserved,
} from "./shared-track.js";
import { drawingCandidates, movesClear } from "./drawing-candidates.js";
import { signalTrackCandidates } from "./track-candidates.js";
import { preview, replayEdits } from "./transaction.js";
import type { AutoLayoutResult } from "./types.js";

// Retain pin contacts and every existing junction, including on shared stubs.
export function improveSignalTracks(
  source: SchematicDocument,
  resolver: SymbolResolver,
  result: AutoLayoutResult,
  final: SchematicDocument,
  stopped: () => boolean,
  gateSource = source,
  reservedEdits = 0,
  pass: "R181" | "R182" = "R181",
  checkPorts?: PortCheck,
) {
  const shorten = pass === "R182";
  // v1 prepends R165 after routing. v2 already includes these edits.
  const limit = MAX_SCHEMATIC_EDITS_PER_TRANSACTION - reservedEdits;
  if (
    stopped() ||
    !result.edits.length ||
    (shorten &&
      (final.instances.length > 512 ||
        final.junctions.length > 512 ||
        final.routes.length > 512)) ||
    result.edits.length >= limit ||
    result.diagnostics.some((d) => d.severity === "error")
  )
    return { result, final };
  let before = auditWithPairs(final, resolver);
  // Drafting ink is reported separately from electrical hazards. Keep
  // existing warning sets intact and never introduce a new intersection.
  if (stopped() || (!before.bends && !shorten) || before.problems.length)
    return { result, final };
  // Shared-stub proposals may be longer without avoiding a crossing.
  // Check both the incremental preview and the normalized source replay
  // against the current incumbent, which changes after each accepted move.
  const promising = (audit: ReturnType<typeof auditWithPairs>) => {
    const drop = before.crossings - audit.crossings;
    const extra = audit.wireLength - before.wireLength;
    return (
      !audit.problems.length &&
      drop >= 0 &&
      audit.crossingPairs <= before.crossingPairs &&
      audit.bends <= before.bends &&
      (shorten
        ? extra <= 0
        : (drop > 0 || extra < 0) &&
          extra <= 12 * final.presentation.grid * drop)
    );
  };
  let budget = shorten ? 16 : 12;
  let probes = shorten ? 56 : 36;
  let changes = 0;
  const sweep = (maxChanges: number) => {
    const moved = new Set<string>();
    const proposals = shorten
      ? drawingCandidates(
          final,
          resolver,
          stopped,
          result.groups,
          before.crossings > 0,
        )
      : signalTrackCandidates(source, final, resolver, stopped);
    for (const { routes, prefix } of proposals) {
      if (
        stopped() ||
        !budget ||
        !probes ||
        changes === maxChanges ||
        result.edits.length >= limit
      )
        break;
      if (
        routes.some((route) => moved.has(route.id)) ||
        result.edits.length + prefix.length + routes.length > limit
      )
        continue;
      const delta = [
        ...prefix,
        ...routes.map((route) => ({ kind: "set_route_path" as const, route })),
      ];
      // R182 preserves the graph and verifies the proposed geometry against
      // source replay. R181 can create a tap, so also normalize its delta.
      probes--;
      const proposed = proposedTracks(final, prefix, routes);
      if (shorten && !movesClear(final, proposed, resolver, prefix)) continue;
      if (ambiguousContact(proposed, resolver, routes, stopped)) continue;
      if (stopped()) break;
      if (shorten) {
        if (!promising(auditWithPairs(proposed, resolver))) continue;
      } else {
        const local = preview(final, resolver, delta);
        if (stopped()) break;
        if (
          !local.ok ||
          !promising(auditWithPairs(local.document, resolver)) ||
          ambiguousContact(local.document, resolver, routes, stopped)
        )
          continue;
      }
      if (stopped()) break;
      const edits = [...result.edits, ...delta];
      budget--;
      const tx = replayEdits(source, resolver, edits);
      if (stopped()) break;
      if (!tx.ok || tx.document === source) continue;
      // Full replay detaches the document. Sharing its immutable snapshot
      // lets the audit, both integrity checks and scoring reuse geometry.
      const after = freezeSnapshot(tx.document),
        audit = auditWithPairs(after, resolver);
      if (stopped()) break;
      if (!promising(audit)) continue;
      if (
        !tracksPreserved(proposed, after, resolver, routes) ||
        stopped() ||
        ambiguousContact(after, resolver, routes, stopped)
      )
        continue;
      const next = checkedDrawing(
        final,
        after,
        gateSource,
        resolver,
        stopped,
        pass,
      );
      if (!next || (checkPorts && !checkPorts(final, after))) continue;
      result = withDraftingTranslation(
        { ...result, edits },
        draftingTranslation(result),
      );
      changes++;
      final = after;
      before = audit;
      for (const route of routes) moved.add(route.id);
    }
  };
  sweep(shorten ? 5 : 3);
  // An accepted slide can clear a blocked channel or expose a shortcut
  // on that same route. Rebuild from the new geometry only once, keeping
  // the total under 70 probes, 20 replays and seven accepted moves.
  if (shorten && changes && !stopped() && result.edits.length < limit) {
    probes = Math.min(56, probes + 14);
    budget = Math.min(16, budget + 4);
    sweep(7);
  }
  return { result, final };
}

// Both engines finish the delivered winner here. None of these changes
// compete with the search portfolio or change its evaluation budget.
export function refineDrawing(
  source: SchematicDocument,
  resolver: SymbolResolver,
  result: AutoLayoutResult,
  final: SchematicDocument,
  stopped: () => boolean,
  gateSource = source,
  reservedEdits = 0,
  checkPorts?: PortCheck,
) {
  let drawing = { result, final };
  const drafting = source.drafting?.objects.length;
  // First trim excess pitch. This can bring a group within one
  // unobstructed slide of a bend while leaving its row intact.
  if (!drafting && !stopped() && runRule("R183")) {
    const compact = closeChannels(
      source,
      resolver,
      drawing,
      stopped,
      gateSource,
      checkPorts,
    );
    retainedRule("R183", compact.result.edits, drawing.result.edits);
    drawing = compact;
  }
  if (!drafting && !stopped() && runRule("R182")) {
    const shifted = improveSignalTracks(
      source,
      resolver,
      drawing.result,
      drawing.final,
      stopped,
      gateSource,
      reservedEdits,
      "R182",
      checkPorts,
    );
    retainedRule("R182", shifted.result.edits, drawing.result.edits);
    drawing = shifted;
  }
  if (
    (drawing.final.annotations.length || drafting) &&
    !stopped() &&
    runRule("R184")
  ) {
    const cleared = clearStruckLabels(
      source,
      resolver,
      drawing,
      stopped,
      gateSource,
      reservedEdits,
    );
    const polished = drafting
      ? clearDraftingEdges(
          source,
          resolver,
          cleared,
          stopped,
          gateSource,
          reservedEdits,
        )
      : cleared;
    retainedRule("R184", polished.result.edits, drawing.result.edits);
    drawing = polished;
  }
  if (!drafting)
    for (const pass of ["R185", "R187"] as const) {
      if (stopped() || !runRule(pass)) continue;
      const compact = shortenLeads(
        source,
        resolver,
        drawing,
        stopped,
        gateSource,
        reservedEdits,
        pass,
      );
      retainedRule(pass, compact.result.edits, drawing.result.edits);
      drawing = compact;
    }
  if (drawing.final.annotations.length >= 2 && !stopped() && runRule("R186")) {
    const aligned = alignCaptionLines(
      source,
      resolver,
      drawing,
      stopped,
      gateSource,
      reservedEdits,
    );
    retainedRule("R186", aligned.result.edits, drawing.result.edits);
    drawing = aligned;
  }
  return drawing.result === result || stopped()
    ? drawing
    : omitRoundTrips(source, resolver, drawing, stopped);
}

function omitRoundTrips(
  source: SchematicDocument,
  resolver: SymbolResolver,
  drawing: { result: AutoLayoutResult; final: SchematicDocument },
  stopped: () => boolean,
) {
  // A repeated search may put a device back at its original position
  // after the initial placement moved it away. Avoid recording either
  // move only when the whole transaction still draws the identical page.
  const original = new Map(source.instances.map((i) => [i.id, i.placement]));
  const same = new Set(
    drawing.final.instances
      .filter(
        (i) => i.placement && equalJsonValue(i.placement, original.get(i.id)),
      )
      .map((i) => i.id),
  );
  const kept = drawing.result.edits.filter(
    (e) => e.kind !== "move_instance" || !same.has(e.instanceId),
  );
  if (!kept.length || kept.length === drawing.result.edits.length || stopped())
    return drawing;

  // A move also translates object fallbacks and can carry a split on
  // its lead. Use their final positions when removing the intermediate
  // placement, then compare every field of the replayed document.
  const anchors = new Map(
    drawing.final.annotations.map((a) => [a.id, a.anchor]),
  );
  const taps = new Map(drawing.final.junctions.map((j) => [j.id, j.position]));
  const cleanup = cleanupLength(drawing.result.edits);
  const edits = kept.map((edit, index) => {
    if (index < cleanup) return edit;
    if (edit.kind === "add_junction" && edit.split) {
      const position = taps.get(edit.junctionId);
      if (position) return { ...edit, position };
    }
    if (edit.kind === "upsert_schematic_annotation") {
      const { annotation } = edit;
      const anchor = annotation.anchor;
      const final = anchors.get(annotation.id);
      if (
        anchor.kind === "object" &&
        final?.kind === "object" &&
        anchor.objectId === final.objectId &&
        same.has(anchor.objectId)
      )
        return {
          ...edit,
          annotation: {
            ...annotation,
            anchor: { ...anchor, fallbackPosition: final.fallbackPosition },
          },
        };
    }
    return edit;
  });
  if (stopped()) return drawing;
  const tx = replayEdits(source, resolver, edits);
  if (!tx.ok || stopped() || !equalJsonValue(tx.document, drawing.final))
    return drawing;
  copyRuleEdits(kept, edits);
  return {
    result: withDraftingTranslation(
      { ...drawing.result, edits },
      draftingTranslation(drawing.result),
    ),
    final: drawing.final,
  };
}
