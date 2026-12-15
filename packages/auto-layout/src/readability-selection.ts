import type { SchematicDocument } from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import {
  compareReadingTasks,
  readingTaskMetrics,
} from "./readability-tasks.js";
import { planningMemo } from "./planning-reuse.js";
import { readabilityMetrics, readabilityScore } from "./readability-metrics.js";

// Dev-only calibrated minimum with physical completeness compared first (T074).
// The frozen metric and its weights stay unchanged.
const READABILITY_SELECTION_WEIGHT = 30000;

/** Complete routed previews only. Planning-local caching cannot retain a
 * caller's mutable document or depend on previously evaluated drawings. */
export function readabilityTerm(
  document: SchematicDocument,
  resolver: SymbolResolver,
): number {
  if (document.instances.length > 40 || !READABILITY_SELECTION_WEIGHT) return 0;
  return unboundedReadabilityTerm(document, resolver);
}

/** Calibrated score for routed 2D reshaping at any circuit size. */
export function unboundedReadabilityTerm(
  document: SchematicDocument,
  resolver: SymbolResolver,
): number {
  if (!READABILITY_SELECTION_WEIGHT) return 0;
  return (
    READABILITY_SELECTION_WEIGHT *
    planningMemo(document, resolver, "selection-readability", () =>
      readabilityScore(readabilityMetrics(document, resolver, "weighted")),
    )
  );
}

/** A soft wire/compactness veto yields only when the composite improves and
 * recognized pair-grouping and branch-tracing tasks do not regress. */
export function improvesReadability(
  before: SchematicDocument,
  after: SchematicDocument,
  resolver: SymbolResolver,
  stopped?: () => boolean,
): boolean {
  if (
    before.instances.length > 40 ||
    after.instances.length > 40 ||
    stopped?.()
  )
    return false;
  const next = readabilityTerm(after, resolver);
  if (stopped?.() || !(next < readabilityTerm(before, resolver)) || stopped?.())
    return false;
  const baseline = readingTaskMetrics(before, resolver);
  if (stopped?.()) return false;
  const candidate = readingTaskMetrics(after, resolver);
  if (stopped?.()) return false;
  const change = compareReadingTasks(baseline, candidate);
  // With no recognized task in either drawing, use the frozen composite.
  // Lost opportunities or a harder reading task do not earn an exception.
  return (
    change === "better" ||
    change === "equal" ||
    baseline.pairGrouping.opportunities +
      baseline.branchTracing.opportunities +
      candidate.pairGrouping.opportunities +
      candidate.branchTracing.opportunities ===
      0
  );
}
