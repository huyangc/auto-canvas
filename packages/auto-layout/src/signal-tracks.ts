import {
  MAX_SCHEMATIC_EDITS_PER_TRANSACTION,
  type SchematicEdit,
} from "@icm/edit-engine";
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
import {
  anchorsFollow,
  cleanupLength,
  closeChannels,
} from "./channel-compaction.js";
import { preservePortSeats, type PortCheck } from "./drawing-ports.js";
import { enclosingBox } from "./geometry.js";
import { emptyChoices } from "./layout-choices.js";
import { calibratedScore } from "./routed-search-score.js";
import { checkedDrawing, drawingEnergy } from "./drawing-guards.js";
import { copyRuleEdits, retainedRule, runRule } from "./rule-trace.js";
import { auditWithPairs } from "./routing-audit.js";
import {
  ambiguousContact,
  proposedTracks,
  tracksPreserved,
} from "./shared-track.js";
import { drawingCandidates, movesClear } from "./drawing-candidates.js";
import { signalTrackCandidates } from "./track-candidates.js";
import { preview, replayEdits, type ReplayCheck } from "./transaction.js";
import type { AutoLayoutResult } from "./types.js";

type OnWinner = (drawing: {
  result: AutoLayoutResult;
  final: SchematicDocument;
}) => void;

const trackLimits = {
  R181: { probes: 36, replays: 12, changes: 3 },
  R182: { probes: 56, replays: 16, changes: 5 },
  // Earlier blocked proposals can still lead this list. Scan twice the
  // R182 probe budget but allow the same number of actual replays.
  R188: { probes: 140, replays: 20, changes: 3 },
};

// Retain pin contacts and every existing junction, including on shared stubs.
export function improveSignalTracks(
  source: SchematicDocument,
  resolver: SymbolResolver,
  result: AutoLayoutResult,
  final: SchematicDocument,
  stopped: () => boolean,
  gateSource = source,
  reservedEdits = 0,
  pass: "R181" | "R182" | "R188" = "R181",
  checkPorts?: PortCheck,
  moduleMoves?: (drawing: SchematicDocument) => Iterable<{
    routes: SchematicDocument["routes"];
    prefix: SchematicEdit[];
  }>,
  acceptReplay?: ReplayCheck,
  onWinner?: OnWinner,
) {
  const revisit = pass === "R188";
  const shorten = pass !== "R181";
  // v1 prepends R165 after routing. v2 already includes these edits.
  const limit = MAX_SCHEMATIC_EDITS_PER_TRANSACTION - reservedEdits;
  if (
    stopped() ||
    (acceptReplay && !acceptReplay(final)) ||
    !result.edits.length ||
    (shorten &&
      (final.instances.length > 512 ||
        final.junctions.length > 512 ||
        final.routes.length > 512)) ||
    result.edits.length >= limit ||
    result.diagnostics.some((d) => d.severity === "error")
  )
    return { result, final };
  const initial = auditWithPairs(final, resolver, undefined, stopped);
  if (!initial) return { result, final };
  let before = initial;
  // Drafting ink is reported separately from electrical hazards. Keep
  // existing warning sets intact and never introduce a new intersection.
  if (stopped() || (!before.bends && !shorten) || before.problems.length)
    return { result, final };
  // Shared-stub proposals may be longer without avoiding a crossing.
  // Check both the incremental preview and the normalized source replay
  // against the current incumbent, which changes after each accepted move.
  const promising = (audit: ReturnType<typeof auditWithPairs>) => {
    if (!audit) return false;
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
  const ports =
    checkPorts ?? (revisit ? preservePortSeats(resolver, stopped) : undefined);
  let { probes, replays } = trackLimits[pass];
  let changes = 0;
  const sweep = (maxChanges: number) => {
    const moved = new Set<string>();
    const proposals = moduleMoves
      ? moduleMoves(final)
      : shorten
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
        !replays ||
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
      if (shorten) {
        if (!movesClear(final, proposed, resolver, prefix)) continue;
        if (stopped()) break;
        if (ambiguousContact(proposed, resolver, routes, stopped)) continue;
        if (stopped()) break;
        if (!promising(auditWithPairs(proposed, resolver, undefined, stopped)))
          continue;
        if (acceptReplay && !acceptReplay(proposed)) continue;
      } else {
        if (acceptReplay && !acceptReplay(proposed)) continue;
        if (stopped()) break;
        if (ambiguousContact(proposed, resolver, routes, stopped)) continue;
        if (stopped()) break;
        const local = preview(final, resolver, delta);
        if (stopped()) break;
        if (
          !local.ok ||
          (acceptReplay && !acceptReplay(local.document)) ||
          !promising(
            auditWithPairs(local.document, resolver, undefined, stopped),
          ) ||
          stopped() ||
          ambiguousContact(local.document, resolver, routes, stopped)
        )
          continue;
      }
      if (stopped()) break;
      const edits = [...result.edits, ...delta];
      replays--;
      const tx = replayEdits(source, resolver, edits);
      if (stopped()) break;
      if (!tx.ok || tx.document === source) continue;
      if (acceptReplay && !acceptReplay(tx.document)) continue;
      // Full replay detaches the document. Sharing its immutable snapshot
      // lets the audit, both integrity checks and scoring reuse geometry.
      const after = freezeSnapshot(tx.document);
      if (stopped()) break;
      const audit = auditWithPairs(after, resolver, undefined, stopped);
      if (!audit || stopped()) break;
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
        revisit ? "R182" : pass,
      );
      if (!next || stopped() || (ports && !ports(final, after))) continue;
      if (stopped()) break;
      if (moduleMoves) {
        const prior = drawingEnergy(final, resolver).details;
        if (
          (next.details.crossings >= prior.crossings &&
            next.details.visibleCorners >= prior.visibleCorners) ||
          !anchorsFollow(final, after, resolver, stopped)
        )
          continue;
      }
      const candidate = withDraftingTranslation(
        { ...result, edits },
        draftingTranslation(result),
      );
      if (revisit) {
        // A late slide must retain the earlier compaction, all caption
        // attachments and the calibrated cost of the finished drawing.
        if (!anchorsFollow(final, after, resolver, stopped)) continue;
        if (stopped()) break;
        const bounds = enclosingBox(final, resolver);
        if (stopped()) break;
        const proposedBounds = enclosingBox(after, resolver);
        if (
          bounds.x !== proposedBounds.x ||
          bounds.y !== proposedBounds.y ||
          proposedBounds.width > bounds.width ||
          proposedBounds.height > bounds.height ||
          stopped()
        )
          continue;
        const score = calibratedScore(
          { result: candidate, final: after, choices: emptyChoices() },
          resolver,
        );
        if (
          stopped() ||
          score >
            calibratedScore(
              { result, final, choices: emptyChoices() },
              resolver,
            ) ||
          stopped()
        )
          continue;
      }
      result = candidate;
      changes++;
      final = after;
      before = audit;
      onWinner?.({ result, final });
      for (const route of routes) moved.add(route.id);
    }
  };
  sweep(trackLimits[pass].changes);
  // An accepted slide can clear a blocked channel or expose a shortcut
  // on that same route. Rebuild from the new geometry only once, keeping
  // the total under 70 probes, 20 replays and seven accepted moves.
  if (pass === "R182" && changes && !stopped() && result.edits.length < limit) {
    probes = Math.min(trackLimits.R182.probes, probes + 14);
    replays = Math.min(trackLimits.R182.replays, replays + 4);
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
  acceptReplay?: ReplayCheck,
  onWinner?: OnWinner,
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
      acceptReplay,
    );
    retainedRule("R183", compact.result.edits, drawing.result.edits);
    drawing = compact;
  }
  function sweepTracks(pass: "R182" | "R188") {
    const shifted = improveSignalTracks(
      source,
      resolver,
      drawing.result,
      drawing.final,
      stopped,
      gateSource,
      reservedEdits,
      pass,
      checkPorts,
      undefined,
      acceptReplay,
    );
    retainedRule(pass, shifted.result.edits, drawing.result.edits);
    drawing = shifted;
  }
  const beforeTracks =
    !drafting && !stopped() && runRule("R182") ? drawing.final : undefined;
  if (beforeTracks) sweepTracks("R182");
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
    if (cleared !== drawing) onWinner?.(cleared);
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
    if (polished !== cleared) onWinner?.(polished);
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
        acceptReplay,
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
    if (aligned !== drawing) onWinner?.(aligned);
    retainedRule("R186", aligned.result.edits, drawing.result.edits);
    drawing = aligned;
  }
  // R188. A caption can vacate a direct connection after R182 has
  // ruled it out. Rebuild from the delivered geometry once, only when
  // something has changed since the beginning of that search.
  if (
    beforeTracks &&
    drawing.final !== beforeTracks &&
    drawing.result.edits.length + reservedEdits <
      MAX_SCHEMATIC_EDITS_PER_TRANSACTION &&
    !stopped() &&
    runRule("R188")
  )
    sweepTracks("R188");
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
