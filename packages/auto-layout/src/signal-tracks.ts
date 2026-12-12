import { MAX_SCHEMATIC_EDITS_PER_TRANSACTION } from "@icm/edit-engine";
import type { SchematicDocument } from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import {
  draftingTranslation,
  withDraftingTranslation,
} from "./drafting-search.js";
import { classifyNets } from "./net-roles.js";
import { parallelWireClearance } from "./parallel-wire-clearance.js";
import { railCrossingMetrics } from "./readability-rail-crossings.js";
import { readabilityRegressed } from "./readability.js";
import { routedGuards } from "./routed-search-score.js";
import { auditWithPairs } from "./routing-audit.js";
import {
  ambiguousContact,
  proposedTracks,
  tracksPreserved,
} from "./shared-track.js";
import { signalTrackCandidates } from "./track-candidates.js";
import { preview, replayEdits, terminalPartition } from "./transaction.js";
import type { AutoLayoutResult } from "./types.js";
import {
  checkGate0Integrity,
  compareEnergyV2,
  computeEnergyV2,
} from "./v2/energy.js";

// Retain pin contacts and every existing junction, including on shared stubs.
export function improveSignalTracks(
  source: SchematicDocument,
  resolver: SymbolResolver,
  result: AutoLayoutResult,
  final: SchematicDocument,
  stopped: () => boolean,
  gateSource = source,
  reservedEdits = 0,
) {
  // v1 prepends R165 after routing. v2 already includes these edits.
  const limit = MAX_SCHEMATIC_EDITS_PER_TRANSACTION - reservedEdits;
  if (
    stopped() ||
    !result.edits.length ||
    result.edits.length >= limit ||
    result.diagnostics.some((d) => d.severity === "error")
  )
    return { result, final };
  let before = auditWithPairs(final, resolver);
  // Drafting ink is reported separately from electrical hazards. Keep
  // existing warning sets intact and never introduce a new intersection.
  if (stopped() || !before.bends || before.problems.length)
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
      (drop > 0 || extra < 0) &&
      extra <= 12 * final.presentation.grid * drop
    );
  };
  const rails = (d: SchematicDocument) =>
    railCrossingMetrics(d, resolver, classifyNets(d, resolver).rails)
      .violations;
  const moved = new Set<string>();
  let budget = 12;
  let probes = 36;
  let changes = 0;
  let energy: ReturnType<typeof computeEnergyV2> | undefined;
  for (const { routes, prefix } of signalTrackCandidates(
    source,
    final,
    resolver,
    stopped,
  )) {
    if (
      stopped() ||
      !budget ||
      !probes ||
      changes === 3 ||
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
    // Test the small delta on the already routed snapshot first. Endpoint
    // normalisation may differ, so only the full source replay can win.
    probes--;
    const proposed = proposedTracks(final, prefix, routes);
    if (ambiguousContact(proposed, resolver, routes, stopped)) continue;
    if (stopped()) break;
    const local = preview(final, resolver, delta);
    if (stopped()) break;
    if (
      !local.ok ||
      !promising(auditWithPairs(local.document, resolver)) ||
      ambiguousContact(local.document, resolver, routes, stopped)
    )
      continue;
    if (stopped()) break;
    const edits = [...result.edits, ...delta];
    budget--;
    const tx = replayEdits(source, resolver, edits);
    if (stopped()) break;
    if (!tx.ok) continue;
    const after = tx.document,
      audit = auditWithPairs(after, resolver);
    if (stopped()) break;
    if (!promising(audit)) continue;
    if (
      !tracksPreserved(proposed, after, resolver, routes) ||
      stopped() ||
      ambiguousContact(after, resolver, routes, stopped) ||
      stopped() ||
      readabilityRegressed(final, after, resolver)
    )
      continue;
    if (stopped()) break;
    const railCount = rails(after);
    if (stopped()) break;
    if (railCount > rails(final)) continue;
    if (stopped()) break;
    const clearance = parallelWireClearance(after, resolver);
    if (stopped()) break;
    if (
      clearance.shortfallGrid2 >
      parallelWireClearance(final, resolver).shortfallGrid2
    )
      continue;
    if (stopped()) break;
    const guards = routedGuards(final, resolver);
    if (stopped()) break;
    if (
      Object.entries(routedGuards(after, resolver)).some(
        ([k, v]) => v > (guards[k] ?? 0),
      )
    )
      continue;
    if (stopped()) break;
    const partition = terminalPartition(final, resolver);
    if (stopped()) break;
    if (partition !== terminalPartition(after, resolver)) continue;
    if (stopped()) break;
    if (!checkGate0Integrity(final, after, resolver).ok) continue;
    if (stopped()) break;
    if (!checkGate0Integrity(gateSource, after, resolver).ok) continue;
    if (stopped()) break;
    energy ??= computeEnergyV2(final, resolver);
    if (stopped()) break;
    const next = computeEnergyV2(after, resolver);
    if (
      compareEnergyV2(next, energy) >= 0 ||
      next.total >= energy.total ||
      next.details.crossings > energy.details.crossings ||
      next.details.visibleCorners > energy.details.visibleCorners ||
      next.details.railCrossings > energy.details.railCrossings
    )
      continue;
    if (stopped()) break;
    result = withDraftingTranslation(
      { ...result, edits },
      draftingTranslation(result),
    );
    changes++;
    final = after;
    before = audit;
    energy = next;
    for (const route of routes) moved.add(route.id);
  }
  return { result, final };
}
