import type { SchematicDocument } from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { reusePlanning } from "../planning-reuse.js";
import { timePlanning } from "../timing.js";
import { reusePreviews } from "../transaction.js";
import type { AutoLayoutOptions, AutoLayoutResult } from "../types.js";
import {
  checkGate0Integrity,
  compareEnergyV2,
  computeEnergyV2,
} from "./energy.js";
import { emitAndPolishLayoutV2, type EmitOutcomeV2 } from "./label-and-emit.js";
import { captureMarkerAnchorsV2 } from "./marker-anchors.js";
import { compileCircuitV2 } from "./motif-compiler.js";
import { generatePlacementCandidatesV2 } from "./parametric-placer.js";
import { routeLayoutV2 } from "./pathfinder-router.js";
import { coreDeviceCountV2 } from "./component-semantics.js";
import { focusedRoutingBudgetV2 } from "./placer-search.js";
import { refineRoutedLayoutV2 } from "./post-route-refine.js";
import { routeVisualCostV2 } from "./router-rails.js";
import type {
  EnergyBreakdownV2,
  PlacementCandidateV2,
  RoutedLayoutV2,
} from "./types.js";

/**
 * Select the lowest-energy Gate-0-valid emitted candidate, strictly excluding
 * refused (error-diagnosed, zero-edit) outcomes from energy ranking so a
 * candidate-specific refusal can never beat a valid layout.
 */
function rankEmittedCandidatesV2(
  outcomes: readonly (EmitOutcomeV2 | null)[],
  resolver: SymbolResolver,
):
  | {
      kind: "passed";
      outcome: EmitOutcomeV2;
      energy: EnergyBreakdownV2;
      index: number;
    }
  | { kind: "refused"; result: AutoLayoutResult }
  | { kind: "failed"; reasons: string[] } {
  let bestPassed:
    | { outcome: EmitOutcomeV2; energy: EnergyBreakdownV2; index: number }
    | undefined;
  let firstRefusal: EmitOutcomeV2 | undefined;
  let lastFailureReasons: string[] = [];

  for (let i = 0; i < outcomes.length; i++) {
    const emitted = outcomes[i];
    if (!emitted) {
      lastFailureReasons.push(`candidate ${i} preview rejected`);
      continue;
    }
    if (
      emitted.result.diagnostics.some((d) => d.severity === "error") &&
      emitted.result.edits.length === 0
    ) {
      if (!firstRefusal) firstRefusal = emitted;
      continue;
    }
    if (!emitted.gate0.ok) {
      lastFailureReasons = emitted.gate0.reasons;
      continue;
    }
    const energy = computeEnergyV2(emitted.finalDocument, resolver);
    if (!bestPassed || compareEnergyV2(energy, bestPassed.energy) < 0) {
      bestPassed = { outcome: emitted, energy, index: i };
    }
  }

  if (bestPassed) {
    return { kind: "passed", ...bestPassed };
  }
  if (firstRefusal) {
    return { kind: "refused", result: firstRefusal.result };
  }
  return { kind: "failed", reasons: lastFailureReasons };
}

/** @internal */
export function selectBestEmittedCandidateV2(
  outcomes: readonly (EmitOutcomeV2 | null)[],
  resolver: SymbolResolver,
) {
  const selected = rankEmittedCandidatesV2(outcomes, resolver);
  return selected.kind === "passed"
    ? { kind: selected.kind, result: selected.outcome.result }
    : selected;
}

/**
 * Clean-room 4-stage first-principles auto-layout engine (`v2`).
 *
 * Stage 1: Unified motif/symmetry/stack/passive compiler + 3-way DAG decomposition.
 * Stage 2: Pure-memory difference-constraint 2D compactor + deterministic SA/LNS.
 * Stage 3: Pure-memory PathFinder negotiated congestion + Steiner global router.
 * Stage 4: Single-transaction edit synthesis, label seating, and Gate-0 verification.
 *
 * If all v2 candidates fail Gate 0 or edit-engine transaction invariants and a
 * `fallbackFn` is supplied, invokes `fallbackFn` and tags the warning so callers
 * can observe exact fallback rate.
 */
export function planAutoLayoutV2(
  document: SchematicDocument,
  resolver: SymbolResolver,
  options: AutoLayoutOptions = {},
  fallbackFn?: () => AutoLayoutResult,
): AutoLayoutResult {
  return reusePlanning(() =>
    reusePreviews(() =>
      timePlanning(() => {
        if (!document.instances.length) {
          return { edits: [], groups: [], diagnostics: [] };
        }

        const fixed = new Set(options.fixedInstanceIds ?? []);
        for (const owner of [
          ...document.layoutGroups,
          ...document.constraints,
        ]) {
          if (owner.locked) {
            for (const id of owner.objectIds) fixed.add(id);
          }
        }
        const movableCount = document.instances.filter(
          (i) => !fixed.has(i.id),
        ).length;
        if (movableCount < 2 && options.presentation !== "netlist") {
          const allPlaced = document.instances.every((i) =>
            Boolean(i.placement),
          );
          const selfGate0 = allPlaced
            ? checkGate0Integrity(document, document, resolver)
            : undefined;
          if (allPlaced && selfGate0?.ok) {
            return { edits: [], groups: [], diagnostics: [] };
          }
          if (movableCount === 0) {
            return {
              edits: [],
              groups: [],
              diagnostics: [
                {
                  severity: "error",
                  code: "AUTO_LAYOUT_RULE_UNSATISFIED",
                  rule: "v2",
                  message: `v2 layout failed Gate 0: ${selfGate0?.reasons.join("; ") || "unplaced instances"}`,
                },
              ],
            };
          }
        }

        // Partition mode delegates cleanly until native v2 partition constraints land
        if (options.partition) {
          if (fallbackFn) {
            const fb = fallbackFn();
            return {
              ...fb,
              diagnostics: [
                ...fb.diagnostics,
                {
                  severity: "warning",
                  code: "AUTO_LAYOUT_V2_FALLBACK",
                  rule: "v2",
                  message:
                    "v2 fell back to v1: partition mode delegated to legacy engine",
                },
              ],
            };
          }
          throw new Error(
            "autoLayoutV2 partition mode requires legacy fallback engine",
          );
        }

        // Stage 1: Compile circuit IR (motif + symmetry + 3-way decomposition + 8-pose tables)
        const compiled = compileCircuitV2(document, resolver, options);
        if ("error" in compiled) {
          return {
            edits: [],
            groups: [],
            diagnostics: [compiled.error],
          };
        }

        const probes = captureMarkerAnchorsV2(document, resolver);

        // Stage 2: Generate diverse pure-memory placement candidates
        const routedList: RoutedLayoutV2[] = [];
        const routeCandidates = (candidates: PlacementCandidateV2[]) => {
          const best = Math.min(
            ...candidates.map(({ proxyEnergy }) => proxyEnergy),
          );
          const threshold = best + Math.max(4_000, Math.abs(best) * 0.5);
          let cleanCount = routedList.filter(
            (r) => r.unroutedNets.length === 0 && r.envelopeBreaches === 0,
          ).length;
          for (const candidate of candidates) {
            if (
              !candidate.requiredSeed &&
              !candidate.compactSpacing &&
              compiled.instances.size >= 22 &&
              cleanCount >= 2 &&
              candidate.proxyEnergy > threshold
            )
              continue;
            if (options.search?.signal?.aborted) break;
            if (
              options.search?.deadline !== undefined &&
              Date.now() >= options.search.deadline &&
              routedList.length > 0
            )
              break;
            const routed = routeLayoutV2(
              compiled,
              candidate,
              resolver,
              options,
            );
            routedList.push(routed);
            if (!routed.unroutedNets.length && !routed.envelopeBreaches)
              cleanCount++;
          }
        };
        routeCandidates(generatePlacementCandidatesV2(compiled, options));

        // When every finalist crosses a rail, a second placement start can
        // open tracks unavailable to any reroute of the first placement.
        const focusedBudget = focusedRoutingBudgetV2(
          coreDeviceCountV2(compiled),
        );
        const retryLimit = Math.min(
          2,
          (focusedBudget ?? Infinity) - routedList.length,
        );
        if (
          retryLimit > 0 &&
          (options.search?.evaluations ?? 24) > 0 &&
          compiled.instances.size <= 35 &&
          routedList.length > 0 &&
          routedList.every((r) => r.railCrossings > 0) &&
          !options.search?.signal?.aborted &&
          (options.search?.deadline === undefined ||
            Date.now() < options.search.deadline)
        ) {
          const retry = {
            ...options,
            search: {
              ...options.search,
              seed: (options.search?.seed ?? 1) + 1,
              evaluations: options.search?.evaluations ?? 24,
            },
          };
          routeCandidates(
            generatePlacementCandidatesV2(compiled, retry).slice(0, retryLimit),
          );
        }

        const selectLayouts = (layouts: RoutedLayoutV2[]) => {
          layouts.sort(
            (a, b) =>
              a.unroutedNets.length - b.unroutedNets.length ||
              a.routedEnergy - b.routedEnergy ||
              routeVisualCostV2(a, compiled.grid) -
                routeVisualCostV2(b, compiled.grid) ||
              a.crossings - b.crossings,
          );

          // Stage 4: Emit transaction edits, polish labels, and score with Energy v2 + Gate 0
          const emittedOutcomes = layouts.map((routed) =>
            emitAndPolishLayoutV2(compiled, routed, resolver, options, probes),
          );
          const selected = rankEmittedCandidatesV2(emittedOutcomes, resolver);
          if (selected.kind !== "passed") return selected;
          const refined = refineRoutedLayoutV2(
            compiled,
            {
              routed: layouts[selected.index]!,
              outcome: selected.outcome,
              energy: selected.energy,
            },
            resolver,
            options,
            probes,
          );
          return { kind: "passed" as const, result: refined.outcome.result };
        };
        let selected = selectLayouts(routedList);
        if (
          selected.kind === "failed" &&
          routedList.some(
            ({ candidate }) => candidate.alignedStageRowIds?.size,
          ) &&
          !options.search?.signal?.aborted &&
          (options.search?.deadline === undefined ||
            Date.now() < options.search.deadline)
        ) {
          const previousCount = routedList.length;
          routeCandidates(
            generatePlacementCandidatesV2(compiled, options, false),
          );
          const fallback = routedList.slice(previousCount);
          if (fallback.length) selected = selectLayouts(fallback);
        }
        if (selected.kind === "passed" || selected.kind === "refused") {
          return selected.result;
        }
        const lastFailureReasons = selected.reasons;

        if (fallbackFn) {
          const fb = fallbackFn();
          return {
            ...fb,
            diagnostics: [
              ...fb.diagnostics,
              {
                severity: "warning",
                code: "AUTO_LAYOUT_V2_FALLBACK",
                rule: "v2",
                message: `v2 fell back to v1: ${lastFailureReasons.join("; ") || "preview rejected"}`,
              },
            ],
          };
        }

        return {
          edits: [],
          groups: [],
          diagnostics: [
            ...compiled.earlyDiagnostics,
            {
              severity: "error",
              code: "AUTO_LAYOUT_RULE_UNSATISFIED",
              rule: "v2",
              message: `v2 layout failed Gate 0: ${lastFailureReasons.join("; ") || "preview rejected"}`,
            },
          ],
        };
      }),
    ),
  );
}
