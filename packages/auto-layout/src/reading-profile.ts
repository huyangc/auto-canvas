import type { SchematicDocument } from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import {
  compareReadingTasks,
  readingTaskMetrics,
  type ReadingTaskMetrics,
} from "./readability-tasks.js";
import { signalCrossings } from "./signal-crossings.js";

export function readingProfile(
  document: SchematicDocument,
  resolver: SymbolResolver,
): ReadingTaskMetrics & { signalCrossings: number | null } {
  return {
    ...readingTaskMetrics(document, resolver),
    signalCrossings: signalCrossings(document, resolver),
  };
}

/** Descriptive comparison of two valid layouts of the same electrical graph.
 * Lower counts are favorable. Conflicting dimensions stay visible without a
 * fitted exchange rate between a separated pair and a signal crossing. */
export function compareReadingProfiles(
  baseline: ReturnType<typeof readingProfile>,
  candidate: ReturnType<typeof readingProfile>,
) {
  const tasks = compareReadingTasks(baseline, candidate);
  if (
    tasks === "insufficient" ||
    baseline.signalCrossings === null ||
    candidate.signalCrossings === null
  )
    return "insufficient";
  const cross = candidate.signalCrossings - baseline.signalCrossings;
  if ((tasks === "better" && cross > 0) || (tasks === "worse" && cross < 0))
    return "trade-off";
  if (tasks !== "equal") return tasks;
  return cross < 0 ? "better" : cross > 0 ? "worse" : "equal";
}
