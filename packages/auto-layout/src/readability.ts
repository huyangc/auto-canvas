import { diagnoseLabelClearance, diagnoseVisualQuality } from "@icm/derived";
import type { SchematicDocument } from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { timePhase } from "./timing.js";

interface Counts {
  labelOverlaps: number;
  labelClearance: number;
  terminalDepartures: number;
}
const cache = new WeakMap<
  SchematicDocument,
  { resolver: SymbolResolver; counts: Counts }
>();

export function readabilityCounts(
  document: SchematicDocument,
  resolver: SymbolResolver,
): Counts;
export function readabilityCounts(
  document: SchematicDocument,
  resolver: SymbolResolver,
  stopped: (() => boolean) | undefined,
): Counts | undefined;
export function readabilityCounts(
  document: SchematicDocument,
  resolver: SymbolResolver,
  stopped?: () => boolean,
): Counts | undefined {
  if (stopped?.()) return;
  const cached = cache.get(document);
  if (cached?.resolver === resolver) return cached.counts;
  return timePhase("readability", () => {
    const visual = diagnoseVisualQuality(document, resolver);
    if (stopped?.()) return;
    const clearance = diagnoseLabelClearance(document, resolver);
    // Both queries are complete. Keep this document's counts even if
    // there is no time left to start the second document.
    const counts = {
      labelOverlaps: visual.filter((d) => d.code === "VISUAL_LABEL_OVERLAP")
        .length,
      labelClearance: clearance.filter(
        (d) => d.code === "VISUAL_LABEL_CLEARANCE",
      ).length,
      terminalDepartures: visual.filter(
        (d) => d.code === "VISUAL_TERMINAL_DEPARTURE",
      ).length,
    };
    cache.set(document, { resolver, counts });
    return counts;
  });
}

export function readabilityRegressed(
  before: SchematicDocument,
  after: SchematicDocument,
  resolver: SymbolResolver,
  stopped?: () => boolean,
) {
  const a = readabilityCounts(before, resolver, stopped);
  if (!a || stopped?.()) return;
  const b = readabilityCounts(after, resolver, stopped);
  if (!b || stopped?.()) return;
  return (
    b.labelOverlaps > a.labelOverlaps ||
    b.labelClearance > a.labelClearance ||
    b.terminalDepartures > a.terminalDepartures
  );
}
