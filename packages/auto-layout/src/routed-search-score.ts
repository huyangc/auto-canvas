import { planningMemo } from "./planning-reuse.js";
import { improvesReadability } from "./readability-selection.js";
import {
  createLabelClearanceContext,
  diagnoseVisualQuality,
  diagnoseLabelClearance,
  visibleInstanceBounds,
} from "@icm/derived";
import type { SchematicDocument } from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import {
  compareCompleteness,
  ROUTED_SCORE_WEIGHTS,
  routedScore,
  type LayoutRun,
} from "./refine.js";
import { draftingBounds, pinPoints } from "./geometry.js";
import {
  auditRouting,
  floatingPins,
  missingConnections,
} from "./routing-audit.js";

/** R149: finished visible span, including ports, markers, wires and labels. */
function visibleSpan(document: SchematicDocument, resolver: SymbolResolver) {
  return planningMemo(document, resolver, "visibleSpan", () =>
    computeVisibleSpan(document, resolver),
  );
}

function computeVisibleSpan(
  document: SchematicDocument,
  resolver: SymbolResolver,
) {
  const context = createLabelClearanceContext(document, resolver);
  const boxes = [
    ...visibleInstanceBounds(document, resolver).map((b) => b.bounds),
    ...draftingBounds(document, resolver).map((b) => b.bounds),
    ...context.visible.flatMap((annotation) => {
      const label = context.measure(annotation);
      return [label.bounds, label.inkBounds];
    }),
  ];
  const points = [
    ...pinPoints(document, resolver).map((p) => p.point),
    ...[...context.routing.routes.values()].flatMap((r) => r.centerline),
    ...boxes.flatMap((b) => [
      { x: b.x, y: b.y },
      { x: b.x + b.width, y: b.y + b.height },
    ]),
  ];
  if (!points.length) return 0;
  return (
    Math.max(...points.map((p) => p.x)) -
    Math.min(...points.map((p) => p.x)) +
    Math.max(...points.map((p) => p.y)) -
    Math.min(...points.map((p) => p.y))
  );
}

// T058's wire-driven objective, augmented by the shared readability term.
function wireScore(run: LayoutRun, resolver: SymbolResolver) {
  return (
    routedScore(run, resolver) +
    (run.final
      ? (4 - ROUTED_SCORE_WEIGHTS.wireLength) *
        auditRouting(run.final, resolver).wireLength
      : 0)
  );
}

// T059 dev refit: wire 4, visible span 0.5; retain the other R74 weights.
// A 120-unit closure is worth 60, less than one bend (100).
export function calibratedScore(run: LayoutRun, resolver: SymbolResolver) {
  return (
    wireScore(run, resolver) +
    (run.final ? 0.5 * visibleSpan(run.final, resolver) : 0)
  );
}

/** R149: protect primary metrics unless frozen readability improves.
 * Existing wire-driven choices retain their T058 comparison; every new gap
 * move is a compaction trial, even if it also improves the wire objective. */
export function compactionRegresses(
  current: LayoutRun,
  candidate: LayoutRun,
  resolver: SymbolResolver,
  gapMove = false,
) {
  if (!current.final || !candidate.final) return true;
  const completeness = compareCompleteness(candidate, current, resolver);
  if (completeness) return completeness > 0;
  if (improvesReadability(current.final, candidate.final, resolver))
    return false;
  if (!gapMove && wireScore(candidate, resolver) < wireScore(current, resolver))
    return false;
  const before = auditRouting(current.final, resolver);
  const after = auditRouting(candidate.final, resolver);
  return after.crossings > before.crossings || after.bends > before.bends;
}
/** Treat each obstacle struck by a particular label as a separate finding.
 * Removing an old conflict cannot offset a new one on the same label. */
export function retainsLabelClearance(
  before: SchematicDocument,
  after: SchematicDocument,
  resolver: SymbolResolver,
) {
  const conflicts = (doc: SchematicDocument) =>
    diagnoseLabelClearance(doc, resolver).flatMap(({ code, objectIds }) => {
      const [label, ...obstacles] = objectIds;
      return obstacles.map((id) => JSON.stringify([code, label, id]));
    });
  const existing = new Set(conflicts(before));
  return conflicts(after).every((key) => existing.has(key));
}

export function routedGuards(
  document: SchematicDocument,
  resolver: SymbolResolver,
) {
  return planningMemo(document, resolver, "routedGuards", () =>
    computeRoutedGuards(document, resolver),
  );
}

function computeRoutedGuards(
  document: SchematicDocument,
  resolver: SymbolResolver,
) {
  const counts: Record<string, number> = {
    floating: floatingPins(document, resolver).length,
    missing: missingConnections(document, resolver),
  };
  for (const diagnostic of [
    ...diagnoseVisualQuality(document, resolver),
    ...diagnoseLabelClearance(document, resolver),
  ])
    if (
      diagnostic.code.startsWith("VISUAL_") &&
      !(
        document.instances.length <= 40 &&
        ["VISUAL_LABEL_CLEARANCE", "VISUAL_LABEL_OWNER_DISTANCE"].includes(
          diagnostic.code,
        )
      )
    )
      counts[diagnostic.code] = (counts[diagnostic.code] ?? 0) + 1;
  return counts;
}
