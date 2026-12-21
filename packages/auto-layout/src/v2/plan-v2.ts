import { initialBranchPaths } from "./intent-spacing.js";
import { initialTracks } from "./intent-tracks.js";
import { initialColumns } from "./intent-columns.js";
import {
  finishBranchSpacingV2,
  prepareIntentV2,
  finishIntentV2,
  prepareBranchesV2,
  prepareTopologyV2,
  topologyLayoutsV2,
} from "./topology.js";
import { refreshDraftingWarningsV2 } from "./topology-notes.js";
import type { Drawing } from "./topology-captions.js";
import { moduleFlowCandidatesV2 } from "./module-flow.js";
import { polishSettledSteinerRoutesV2 } from "./post-topology-steiner.js";
import { polishStructuralClarityV2 } from "./post-topology-structure.js";
import { applyPowerRailPresentationV2 } from "./power-rail-presentation.js";
import { makeFreshId } from "./label-and-emit.js";
import { documentObjectIds } from "@icm/edit-engine";
import { followNetLabels } from "../net-label-seat.js";
import { preview } from "../transaction.js";
import { preservePortSeats } from "../drawing-ports.js";
import {
  changedModulePitchV2,
  type MatchedModuleV2,
  matchedModulesV2,
  moduleRowCandidatesV2,
} from "./placer-module-layout.js";
import {
  freezeSnapshot,
  isFrozenSnapshot,
  type SchematicDocument,
} from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { packBranchesV2 } from "./branch-packing.js";
import { generateFunctionalCandidatesV2 } from "./placer-functional.js";
import { flowFinalists, initialFlowLayouts } from "./placer-flow-starts.js";
import { bestRoutedDrawingV2, improveRouteSpanV2 } from "./route-span.js";
import { drawingEnergy, functionalEnergy } from "../drawing-guards.js";
import { draftingBounds } from "../geometry.js";
import { netlistPresentation } from "../netlist-presentation.js";
import { clearStruckLabels } from "../clear-struck-labels.js";
import { improveSignalTracks, refineDrawing } from "../signal-tracks.js";
import { reusePlanning } from "../planning-reuse.js";
import { timePlanning } from "../timing.js";
import {
  replayEdits,
  reusePreviews,
  type ReplayCheck,
} from "../transaction.js";
import { comparable } from "./topology-graph.js";
import type {
  AutoLayoutOptions,
  AutoLayoutResult,
  Placement,
} from "../types.js";
import { checkGate0Integrity, compareEnergyV2 } from "./energy.js";
import { emitAndPolishLayoutV2, type EmitOutcomeV2 } from "./label-and-emit.js";
import { captureMarkerAnchorsV2 } from "./marker-anchors.js";
import { readableCellLayoutV2 } from "./motif-poses.js";
import { compileCircuitV2 } from "./motif-compiler.js";
import {
  draftingClearanceConflictV2,
  generatePlacementCandidatesV2,
} from "./parametric-placer.js";
import { routeLayoutV2 } from "./pathfinder-router.js";
import { coreDeviceCountV2 } from "./component-semantics.js";
import { focusedRoutingBudgetV2 } from "./placer-search.js";
import { placementLabelBoundsV2, poseOf } from "./placer-scoring.js";
import { refineRoutedLayoutV2 } from "./post-route-refine.js";
import { routeVisualCostV2 } from "./router-rails.js";
import type {
  CompiledCircuitIR,
  PlacementCandidateV2,
  RoutedLayoutV2,
  RoutingEnergyV2,
} from "./types.js";

/**
 * Select the lowest-energy Gate-0-valid emitted candidate, strictly excluding
 * refused (error-diagnosed, zero-edit) outcomes from energy ranking so a
 * candidate-specific refusal can never beat a valid layout.
 */
function rankEmittedCandidatesV2(
  outcomes: readonly (EmitOutcomeV2 | null)[],
  resolver: SymbolResolver,
  useFunctional = false,
):
  | {
      kind: "passed";
      outcome: EmitOutcomeV2;
      energy: RoutingEnergyV2;
      index: number;
    }
  | { kind: "refused"; result: AutoLayoutResult }
  | { kind: "failed"; reasons: string[] } {
  let bestPassed:
    | { outcome: EmitOutcomeV2; energy: RoutingEnergyV2; index: number }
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
    const energy = useFunctional
      ? functionalEnergy(emitted.finalDocument, resolver)
      : drawingEnergy(emitted.finalDocument, resolver);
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

// Final contact geometry also covers loads on a common rail and
// active branches outside the passive modules in the placement IR.
function preservesParallelLoads(
  a: ReturnType<typeof functionalEnergy>["details"],
  b: ReturnType<typeof functionalEnergy>["details"],
) {
  return (
    b.parallelSeparation <= a.parallelSeparation + 1e-9 &&
    b.misalignedLoads <= a.misalignedLoads
  );
}

// A lower wiring estimate can come from splitting a divider or
// displacing a tail. Compare the actual emitted drawings before one
// of the new starts can displace a verified primary placement.
function preservesSignalGroups(
  before: EmitOutcomeV2,
  incumbent: EmitOutcomeV2,
  trial: EmitOutcomeV2,
  resolver: SymbolResolver,
) {
  const current = functionalEnergy(incumbent.finalDocument, resolver);
  const next = functionalEnergy(trial.finalDocument, resolver);
  if (next.total >= current.total || compareEnergyV2(next, current) >= 0)
    return false;
  // Compare group defects to the same primary start on every trial.
  // Both total scores must keep improving over the current winner.
  const a = functionalEnergy(before.finalDocument, resolver).details,
    b = next.details;
  return (
    b.crossings <= a.crossings &&
    b.potentialInversions <= a.potentialInversions &&
    b.transistorOrientationViolations <= a.transistorOrientationViolations &&
    b.crowdedCrossings <= a.crowdedCrossings &&
    b.enclosedSignalPorts <= a.enclosedSignalPorts &&
    b.brokenStacks <= a.brokenStacks &&
    preservesParallelLoads(a, b) &&
    b.splitDividers <= a.splitDividers &&
    b.splitOutputColumns <= a.splitOutputColumns &&
    b.symmetryViolations <= a.symmetryViolations &&
    b.unalignedMirrorGates <= a.unalignedMirrorGates &&
    b.reverseControls <= a.reverseControls &&
    b.forwardFlowInversions <= a.forwardFlowInversions &&
    b.tailOffset <= a.tailOffset
  );
}

/** @internal */
export function selectBestEmittedCandidateV2(
  outcomes: readonly (EmitOutcomeV2 | null)[],
  resolver: SymbolResolver,
) {
  const selected = rankEmittedCandidatesV2(outcomes, resolver, true);
  return selected.kind === "passed"
    ? { kind: selected.kind, result: selected.outcome.result }
    : selected;
}

function validateFallback(
  document: SchematicDocument,
  resolver: SymbolResolver,
  fallback: AutoLayoutResult,
  reason: string,
  presentation: AutoLayoutOptions["presentation"],
): AutoLayoutResult {
  if (fallback.diagnostics.some(({ severity }) => severity === "error")) {
    return { ...fallback, edits: [] };
  }
  const replay = fallback.edits.length
    ? replayEdits(document, resolver, fallback.edits)
    : { ok: true as const, document };
  // R165 can add ground instances and redraw cell pins. The fallback
  // may also have dropped that presentation, so require its exact prefix.
  let reference = document;
  if (replay.ok && presentation === "netlist") {
    const expected = netlistPresentation(document, resolver);
    if (
      expected.edits.length &&
      JSON.stringify(fallback.edits.slice(0, expected.edits.length)) ===
        JSON.stringify(expected.edits)
    )
      reference = expected.document;
  }
  const failures = replay.ok
    ? checkGate0Integrity(reference, replay.document, resolver).reasons
    : [
        `transaction rejected: ${replay.diagnostics
          .map(({ code, message }) => `${code}: ${message}`)
          .join("; ")}`,
      ];
  if (failures.length) {
    return {
      edits: [],
      groups: [],
      diagnostics: [
        ...fallback.diagnostics,
        {
          severity: "error",
          code: "AUTO_LAYOUT_RULE_UNSATISFIED",
          rule: "v2",
          message: `v2 fallback failed Gate 0: ${failures.join("; ")}`,
        },
      ],
    };
  }
  return {
    ...fallback,
    diagnostics: [
      ...fallback.diagnostics,
      {
        severity: "warning",
        code: "AUTO_LAYOUT_V2_FALLBACK",
        rule: "v2",
        message: `v2 fell back to v1: ${reason}`,
      },
    ],
  };
}

export function draftingClearanceV2(
  ir: CompiledCircuitIR,
  resolver: SymbolResolver,
  fixed: ReadonlySet<string>,
) {
  const lockedDraftingIds = new Set(
    (ir.cleaned.drafting?.objects ?? [])
      .filter((object) => object.locked || fixed.has(object.id))
      .map(({ id }) => id),
  );
  const lockedDrafting = lockedDraftingIds.size
    ? draftingBounds(ir.cleaned, resolver).filter(({ id }) =>
        lockedDraftingIds.has(id),
      )
    : [];
  const draftingConflict = (placements: PlacementCandidateV2["placements"]) =>
    draftingClearanceConflictV2(ir, placements, lockedDrafting);
  const finalDraftingConflict = ({ finalDocument }: EmitOutcomeV2) =>
    lockedDrafting.length
      ? draftingConflict(
          new Map(
            finalDocument.instances.flatMap(({ id, placement }) =>
              placement ? [[id, placement] as const] : [],
            ),
          ),
        )
      : undefined;
  return { lockedDrafting, draftingConflict, finalDraftingConflict };
}

export function fixedLayoutObjectIdsV2(
  document: SchematicDocument,
  options: AutoLayoutOptions,
): ReadonlySet<string> {
  const fixed = new Set(options.fixedInstanceIds ?? []);
  for (const owner of [...document.layoutGroups, ...document.constraints]) {
    if (owner.locked) {
      for (const id of owner.objectIds) fixed.add(id);
    }
  }
  return fixed;
}

function fixedPlacementCandidate(
  document: SchematicDocument,
  ir: CompiledCircuitIR,
): PlacementCandidateV2 {
  const placements = new Map<string, Placement>();
  const reservedLabelBoxes: PlacementCandidateV2["reservedLabelBoxes"] = [];
  for (const { id, placement } of document.instances) {
    if (!placement) continue;
    placements.set(id, placement);
    const instance = ir.instances.get(id);
    const pose = instance && poseOf(instance, placement);
    if (!pose) continue;
    const label = placementLabelBoundsV2(instance, pose, placement.position);
    if (label) reservedLabelBoxes.push(label);
  }
  return {
    placements,
    reservedLabelBoxes,
    addedMarkers: [],
    proxyEnergy: 0,
    tag: "fixed",
  };
}

/** The first valid drawing must have complete R10 warnings even on
 * a zero budget. Once it is ready, an interrupted audit can only
 * discard an optional improvement, never separate edits from warnings. */
function drawingDelivery(
  source: SchematicDocument,
  resolver: SymbolResolver,
  stop?: () => boolean,
) {
  type Candidate = Drawing | EmitOutcomeV2;
  let saved:
    | {
        final: SchematicDocument;
        input: AutoLayoutResult;
        result: AutoLayoutResult;
      }
    | undefined;
  const complete = (drawing: Candidate) => {
    const final = "final" in drawing ? drawing.final : drawing.finalDocument;
    if (
      saved &&
      ((saved.final === final && saved.input === drawing.result) || stop?.())
    )
      return saved.result;
    const result = refreshDraftingWarningsV2(
      source,
      resolver,
      final,
      drawing.result,
      saved ? stop : undefined,
    );
    if (!result) return saved?.result ?? drawing.result;
    saved = { final, input: drawing.result, result };
    return result;
  };
  // Untimed plans audit only the final drawing. A timed plan keeps
  // the last complete pair before entering another optional search.
  const retain = (drawing: Candidate) => {
    if (!stop || !source.drafting?.objects.length) return false;
    complete(drawing);
    return stop();
  };
  const passed = (drawing: Candidate) => ({
    kind: "passed" as const,
    result: complete(drawing),
  });
  const checkpoint =
    stop && source.drafting?.objects.length ? retain : undefined;
  return { retain, passed, checkpoint };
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
        const fixed = fixedLayoutObjectIdsV2(document, options);
        const fixedUnplaced = document.instances.find(
          (instance) => fixed.has(instance.id) && !instance.placement,
        );
        if (fixedUnplaced) {
          return {
            edits: [],
            groups: [],
            diagnostics: [
              {
                severity: "error",
                code: "AUTO_LAYOUT_FIXED_UNPLACED",
                rule: "R1",
                message: `R1: fixed instance ${fixedUnplaced.id} is unplaced`,
              },
            ],
          };
        }
        if (
          document.instances.length < 2 &&
          (options.presentation !== "netlist" || !document.instances.length) &&
          checkGate0Integrity(document, document, resolver).ok
        ) {
          // A valid drawing can already have a wire crossing drafting ink.
          // Report it on the unchanged sheet without emitting any edits.
          const result: AutoLayoutResult = {
            edits: [],
            groups: [],
            diagnostics: [],
          };
          return (
            refreshDraftingWarningsV2(document, resolver, document, result) ??
            result
          );
        }

        // Partition mode delegates cleanly until native v2 partition constraints land
        if (options.partition) {
          if (fallbackFn) {
            return validateFallback(
              document,
              resolver,
              fallbackFn(),
              "partition mode delegated to legacy engine",
              options.presentation,
            );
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

        // All trial integrity checks compare against the same presentation.
        // Own this one snapshot so existing plan-scoped readers can reuse
        // its electrical signature without freezing the caller's document.
        if (!isFrozenSnapshot(compiled.presentedSource))
          compiled.presentedSource = freezeSnapshot(
            structuredClone(compiled.presentedSource),
          );
        const probes = captureMarkerAnchorsV2(document, resolver);
        const { lockedDrafting, draftingConflict, finalDraftingConflict } =
          draftingClearanceV2(compiled, resolver, fixed);
        const allFixed = [...compiled.instances.values()].every((i) => i.fixed);

        // Stage 2: Generate diverse pure-memory placement candidates
        let clearanceFailure: string | undefined;
        const generateCandidates = (
          searchOptions: AutoLayoutOptions,
          align = true,
        ) =>
          generatePlacementCandidatesV2(
            compiled,
            searchOptions,
            align,
            lockedDrafting,
          );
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
            const conflict = draftingConflict(candidate.placements);
            if (conflict) {
              clearanceFailure = conflict;
              continue;
            }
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
        const primary = allFixed
          ? [fixedPlacementCandidate(document, compiled)]
          : generateCandidates(options);
        // Derive the signal and branch arrangements while both
        // primary placements still exist. Keep the ordinary routing
        // quota and its fallback unchanged.
        const columnPlans = fixed.size
          ? []
          : initialColumns(compiled, primary, options);
        const trackPlans = fixed.size
          ? []
          : initialTracks(compiled, primary, options);
        const branchPaths = initialBranchPaths(compiled, trackPlans, primary);
        routeCandidates(primary);
        const primaryRouteCount = routedList.length;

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
          !allFixed &&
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
          routeCandidates(generateCandidates(retry).slice(0, retryLimit));
        }

        // An interrupted audit has no usable verdict, even if the wall
        // clock moves back before delivery.
        let interrupted = false;
        const stopped = () =>
          (interrupted ||=
            !!options.search?.signal?.aborted ||
            (options.search?.deadline !== undefined &&
              Date.now() >= options.search.deadline));
        // Capture retries before selection sorts the routed list. These
        // signatures participate in deduplication before the route cap.
        const originals = [
          ...primary,
          ...routedList.slice(primaryRouteCount).map((r) => r.candidate),
        ];
        const selectLayouts = (
          layouts: RoutedLayoutV2[],
          recovery?: CompiledCircuitIR,
        ) => {
          const ir = recovery ?? compiled;
          layouts.sort(
            (a, b) =>
              a.unroutedNets.length - b.unroutedNets.length ||
              a.routedEnergy - b.routedEnergy ||
              routeVisualCostV2(a, ir.grid) - routeVisualCostV2(b, ir.grid) ||
              a.crossings - b.crossings,
          );

          const canProject =
            !recovery && !allFixed && !fixed.size && layouts === routedList;
          const prepared = canProject
            ? prepareTopologyV2(ir, layouts, resolver, options, stopped)
            : [];
          const earlyBranches = canProject
            ? prepareBranchesV2(
                ir,
                layouts[0],
                resolver,
                options,
                stopped,
                prepared,
              )
            : undefined;
          const intentPlans = canProject
            ? prepareIntentV2(
                ir,
                layouts[0],
                resolver,
                options,
                stopped,
                columnPlans,
                trackPlans,
                branchPaths,
              )
            : undefined;
          // Stage 4: Emit transaction edits, polish labels, and score with Energy v2 + Gate 0
          const emitClearLayout = (
            routed: RoutedLayoutV2,
            stop?: () => boolean,
          ) => {
            const emitted = emitAndPolishLayoutV2(
              ir,
              routed,
              resolver,
              options,
              probes,
              stop,
            );
            if (stop?.()) return null;
            const conflict = emitted && finalDraftingConflict(emitted);
            if (emitted && conflict) {
              emitted.gate0.ok = false;
              emitted.gate0.reasons.push(conflict);
            }
            return emitted;
          };
          const emittedOutcomes: (EmitOutcomeV2 | null)[] = [];
          for (const layout of layouts) {
            if (recovery && stopped())
              return { kind: "failed" as const, reasons: [] };
            emittedOutcomes.push(emitClearLayout(layout));
          }
          if (recovery && stopped())
            return { kind: "failed" as const, reasons: [] };
          const selected = rankEmittedCandidatesV2(
            emittedOutcomes,
            resolver,
            Boolean(allFixed || recovery),
          );
          if (selected.kind !== "passed") {
            if (selected.kind === "failed" && clearanceFailure) {
              selected.reasons.push(clearanceFailure);
            }
            return selected;
          }
          const { retain, passed, checkpoint } = drawingDelivery(
            ir.source,
            resolver,
            options.search?.deadline !== undefined || options.search?.signal
              ? stopped
              : undefined,
          );
          // Recovery has spent its two-seed budget. Return the ranked,
          // validated drawing before optional trials can exhaust a deadline.
          if (allFixed || recovery) return passed(selected.outcome);
          if (retain(selected.outcome)) return passed(selected.outcome);
          let initial = {
            routed: layouts[selected.index]!,
            outcome: selected.outcome,
            energy: selected.energy,
          };
          let triedStart: PlacementCandidateV2 | undefined;
          // Keep the primary route budget, topology projections and
          // recovery independent of this optional floorplan search.
          if (canProject && !stopped()) {
            // Each attempted position belongs to its original shortlist,
            // even when drafting or routing rules eliminate that position.
            const extra: (RoutedLayoutV2 | undefined)[] = [];
            for (const start of initialFlowLayouts(
              ir,
              options,
              originals,
              initial.routed.candidate,
              branchPaths,
            )) {
              if (stopped()) break;
              const routed = draftingConflict(start.placements)
                ? undefined
                : routeLayoutV2(ir, start, resolver, options);
              if (stopped()) break;
              extra.push(routed);
            }
            for (const routed of flowFinalists(ir, extra)) {
              if (stopped()) break;
              const trial = rankEmittedCandidatesV2(
                [emitClearLayout(routed, stopped)],
                resolver,
              );
              if (
                trial.kind !== "passed" ||
                stopped() ||
                trial.energy.total >= initial.energy.total ||
                compareEnergyV2(trial.energy, initial.energy) >= 0 ||
                !preservesSignalGroups(
                  selected.outcome,
                  initial.outcome,
                  trial.outcome,
                  resolver,
                )
              )
                continue;
              initial = {
                routed,
                outcome: trial.outcome,
                energy: trial.energy,
              };
            }
            if (initial.outcome !== selected.outcome) {
              if (retain(initial.outcome)) return passed(initial.outcome);
              triedStart = initial.routed.candidate;
            }
          }
          const refined = refineRoutedLayoutV2(
            ir,
            initial,
            resolver,
            options,
            probes,
            checkpoint
              ? (outcome) => {
                  if (!finalDraftingConflict(outcome)) checkpoint(outcome);
                }
              : undefined,
          );
          const winner = finalDraftingConflict(refined.outcome)
            ? initial.outcome
            : refined.outcome;
          if ((options.search?.evaluations ?? 24) <= 0 || fixed.size)
            return passed(winner);
          const finish = (
            winner: EmitOutcomeV2,
            stop = stopped,
            acceptReplay?: ReplayCheck,
            onWinner?: (drawing: Drawing) => void,
          ) => {
            const tracks = improveSignalTracks(
              document,
              resolver,
              winner.result,
              winner.finalDocument,
              stop,
              ir.presentedSource,
              0,
              "R181",
              undefined,
              undefined,
              acceptReplay,
              onWinner,
            );
            return refineDrawing(
              document,
              resolver,
              tracks.result,
              tracks.final,
              stop,
              ir.presentedSource,
              0,
              undefined,
              acceptReplay,
              onWinner,
            );
          };
          if (retain(winner)) return passed(winner);
          // Only this finish works on the incumbent. A span or layout
          // trial must still pass its outer comparison before delivery.
          const original = finish(winner, stopped, undefined, checkpoint);
          if (winner !== refined.outcome) return passed(original);
          if (retain(original)) return passed(original);
          const routedWinner = improveRouteSpanV2(
            ir,
            refined.routed.candidate,
            original,
            resolver,
            options,
            emitClearLayout,
            finish,
            stopped,
            retain,
          );
          const pack = (drawing: Drawing, module?: MatchedModuleV2) =>
            packBranchesV2(
              ir,
              drawing,
              resolver,
              options,
              stopped,
              module,
              undefined,
              retain,
            );
          // An inner packing step can improve a trial that still loses
          // the outer comparison. Only the outer search may retain it.
          const finishTrial = (
            outcome: EmitOutcomeV2,
            stop = stopped,
            acceptReplay?: ReplayCheck,
          ) =>
            packBranchesV2(
              ir,
              finish(outcome, stop, acceptReplay),
              resolver,
              options,
              stop,
              undefined,
              acceptReplay,
            );
          if (retain(routedWinner)) return passed(routedWinner);
          const incumbent = pack(routedWinner);
          if (layouts !== routedList || stopped()) return passed(incumbent);
          // Build independent initial layouts from the unplaced circuit.
          // Even generation is optional until the incumbent is secure.
          if (retain(incumbent)) return passed(incumbent);
          let bestVisualPrimitive:
            | { candidate: PlacementCandidateV2; energy: RoutingEnergyV2 }
            | undefined;
          const selectedFunctional = functionalEnergy(
            selected.outcome.finalDocument,
            resolver,
          );
          for (let j = 0; j < emittedOutcomes.length; j++) {
            if (j === selected.index) continue;
            const altOutcome = emittedOutcomes[j];
            const altLayout = layouts[j];
            if (!altOutcome?.gate0.ok || !altLayout) continue;
            const altFunc = functionalEnergy(
              altOutcome.finalDocument,
              resolver,
            );
            if (
              altFunc.details.crossings <= selected.energy.details.crossings &&
              compareEnergyV2(altFunc, selectedFunctional) < 0 &&
              (!bestVisualPrimitive ||
                compareEnergyV2(altFunc, bestVisualPrimitive.energy) < 0)
            ) {
              bestVisualPrimitive = {
                candidate: altLayout.candidate,
                energy: altFunc,
              };
            }
          }
          const alternatives = generateFunctionalCandidatesV2(
            compiled,
            options,
            lockedDrafting,
            originals,
            triedStart,
          );
          const candidatePool = bestVisualPrimitive
            ? [bestVisualPrimitive.candidate, ...alternatives]
            : alternatives;
          const compare = (
            seeds: PlacementCandidateV2[],
            drawing: typeof original,
          ) =>
            !seeds.length || stopped()
              ? drawing
              : bestRoutedDrawingV2(
                  ir,
                  seeds.filter((c) => !draftingConflict(c.placements)),
                  drawing,
                  resolver,
                  options,
                  emitClearLayout,
                  finishTrial,
                  stopped,
                  retain,
                  undefined,
                  true,
                );
          const winnerLayout = compare(candidatePool, incumbent);
          const polishFixed = (
            drawing: typeof original,
            allowDevicePolish = false,
          ) => {
            const stop = () =>
              stopped() ||
              (options.search?.deadline !== undefined &&
                Date.now() + 80 >= options.search.deadline);
            if (
              stop() ||
              retain(drawing) ||
              ir.instances.size > 96 ||
              drawing.final.drafting?.objects.length ||
              drawing.final.noConnects.length ||
              drawing.final.inductorCouplings?.length ||
              drawing.final.routes.length > 256 ||
              drawing.final.junctions.length > 128
            )
              return drawing;
            const nonRegressing = (
              a: ReturnType<typeof functionalEnergy>["details"],
              b: ReturnType<typeof functionalEnergy>["details"],
            ) =>
              b.crowdedCrossings <= a.crowdedCrossings &&
              b.displacedBridges <= a.displacedBridges &&
              b.splitDividers <= a.splitDividers &&
              b.splitOutputColumns <= a.splitOutputColumns &&
              b.seriesSeparation <= a.seriesSeparation + 1e-9 &&
              preservesParallelLoads(a, b) &&
              b.misalignedDrives <= a.misalignedDrives &&
              b.reverseControls <= a.reverseControls &&
              b.tailOffset <= a.tailOffset + 1e-9 &&
              b.wireStruckLabels <= a.wireStruckLabels &&
              b.wireSeparatedLabels <= a.wireSeparatedLabels &&
              b.elevatedGroundMarkers <= a.elevatedGroundMarkers &&
              b.buriedRailSources <= a.buriedRailSources &&
              b.tightGrazedPorts <= a.tightGrazedPorts &&
              b.fourWayJunctions <= a.fourWayJunctions &&
              b.crowdedJunctions <= a.crowdedJunctions &&
              b.offCenterPassives <= a.offCenterPassives &&
              b.standaloneRightGates <= a.standaloneRightGates &&
              b.tightSymbolWires <= a.tightSymbolWires;
            let best = drawing;
            let currentDoc = best.final;
            let priorFunc = functionalEnergy(currentDoc, resolver);
            if (
              allowDevicePolish &&
              !stop() &&
              (options.search?.evaluations ?? 24) >= 2
            ) {
              const structNext = polishStructuralClarityV2(
                ir,
                best,
                resolver,
                options,
                emitClearLayout,
                (o) => finishTrial(o, stop, comparable),
                stop,
              );
              if (
                structNext.final !== best.final &&
                comparable(structNext.final)
              ) {
                const structFunc = functionalEnergy(structNext.final, resolver);
                const a = priorFunc.details;
                const b = structFunc.details;
                const majorMotifRepair =
                  b.crossings < a.crossings ||
                  b.brokenStacks < a.brokenStacks ||
                  b.misalignedLoads < a.misalignedLoads ||
                  b.splitDividers < a.splitDividers ||
                  b.splitOutputColumns < a.splitOutputColumns ||
                  b.motifIntrusions < a.motifIntrusions ||
                  b.offCenterPassives < a.offCenterPassives ||
                  b.standaloneRightGates < a.standaloneRightGates ||
                  b.diffPassiveAsymmetry < a.diffPassiveAsymmetry - 1e-6;
                const structNonRegressing = majorMotifRepair
                  ? nonRegressing(
                      {
                        ...a,
                        fourWayJunctions: Math.max(
                          a.fourWayJunctions,
                          b.fourWayJunctions,
                        ),
                        crowdedJunctions: Math.max(
                          a.crowdedJunctions,
                          b.crowdedJunctions,
                        ),
                      },
                      b,
                    )
                  : nonRegressing(a, b);
                if (
                  structFunc.total < priorFunc.total &&
                  compareEnergyV2(structFunc, priorFunc) < 0 &&
                  structNonRegressing
                ) {
                  best = structNext;
                  currentDoc = best.final;
                  priorFunc = structFunc;
                }
              }
            }
            const modes = allowDevicePolish
              ? (["joint-groups", "orient", "fixed"] as const)
              : (["fixed"] as const);
            for (const mode of modes) {
              if (stop()) break;
              const next = improveSignalTracks(
                document,
                resolver,
                best.result,
                best.final,
                stop,
                ir.presentedSource,
                0,
                "R182",
                preservePortSeats(resolver, stop),
                (doc) =>
                  moduleFlowCandidatesV2(
                    ir,
                    doc,
                    resolver,
                    stop,
                    mode,
                    options.search?.deadline,
                    true,
                  ),
                (candidate) => {
                  if (!comparable(candidate)) return false;
                  if (candidate === currentDoc) return true;
                  const candFunc = functionalEnergy(candidate, resolver);
                  return (
                    candFunc.total < priorFunc.total &&
                    compareEnergyV2(candFunc, priorFunc) < 0 &&
                    nonRegressing(priorFunc.details, candFunc.details)
                  );
                },
                (winner) => {
                  currentDoc = winner.final;
                  priorFunc = functionalEnergy(winner.final, resolver);
                },
              );
              best = { ...best, ...next };
            }
            if (!stop() && (options.search?.evaluations ?? 24) >= 2) {
              const steinerNext = polishSettledSteinerRoutesV2(
                ir,
                document,
                resolver,
                best.result,
                best.final,
                stop,
                ir.presentedSource,
              );
              if (steinerNext.final !== best.final) {
                best = { ...best, ...steinerNext };
                currentDoc = best.final;
                priorFunc = functionalEnergy(currentDoc, resolver);
              }
            }
            if (!stop()) {
              const reserved = documentObjectIds(best.final);
              for (const id of documentObjectIds(document)) reserved.add(id);
              const fresh = makeFreshId(document.id, reserved);
              const prailed = applyPowerRailPresentationV2({
                source: document,
                current: best.final,
                edits: best.result.edits,
                resolver,
                fresh,
                stop,
              });
              if (prailed.document !== best.final) {
                const followed = followNetLabels(
                  document,
                  resolver,
                  { ...best.result, edits: prailed.edits },
                  options,
                  stop,
                );
                const replayed = preview(document, resolver, followed.edits);
                if (
                  replayed.ok &&
                  comparable(replayed.document) &&
                  checkGate0Integrity(
                    ir.presentedSource,
                    replayed.document,
                    resolver,
                  ).ok
                ) {
                  const prailFunc = functionalEnergy(
                    replayed.document,
                    resolver,
                  );
                  if (
                    prailFunc.total <= priorFunc.total + 1e-9 &&
                    nonRegressing(priorFunc.details, prailFunc.details)
                  ) {
                    best = {
                      ...best,
                      result: followed,
                      final: replayed.document,
                    };
                    currentDoc = best.final;
                    priorFunc = prailFunc;
                  }
                }
              }
            }
            if (
              (best.final !== drawing.final ||
                priorFunc.details.wireSeparatedLabels > 0 ||
                priorFunc.details.wireStruckLabels > 0 ||
                priorFunc.details.labelClearance > 0) &&
              best.final.annotations.length &&
              !stop()
            ) {
              const cleared = clearStruckLabels(
                document,
                resolver,
                best,
                stop,
                ir.presentedSource,
                0,
              );
              if (cleared.final !== best.final && comparable(cleared.final)) {
                const clearedFunc = functionalEnergy(cleared.final, resolver);
                if (
                  clearedFunc.total <= priorFunc.total + 1e-9 &&
                  compareEnergyV2(clearedFunc, priorFunc) <= 0 &&
                  nonRegressing(priorFunc.details, clearedFunc.details)
                ) {
                  best = { ...best, ...cleared };
                }
              }
            }
            return best;
          };
          if (
            retain(winnerLayout) ||
            stopped() ||
            options.partition ||
            (options.search?.evaluations ?? 24) < 2 ||
            fixed.size ||
            ir.source.constraints.length ||
            ir.source.layoutGroups.length ||
            [...ir.instances.values()].some((i) => i.fixed)
          )
            return passed(polishFixed(winnerLayout, false));
          const topology = (drawing: typeof original) => {
            if (retain(drawing)) return passed(drawing);
            let ordinary: Drawing | undefined;
            const chosenTopology = topologyLayoutsV2(
              ir,
              refined.routed,
              prepared,
              drawing,
              resolver,
              options,
              emitClearLayout,
              (o, stop) => finishTrial(o, stop, comparable),
              stopped,
              retain,
              earlyBranches,
              (before) => {
                ordinary = before;
              },
            );
            const spaced = finishBranchSpacingV2(
              ir,
              refined.routed,
              chosenTopology,
              resolver,
              options,
              stopped,
            );
            if (!intentPlans || retain(spaced))
              return passed(polishFixed(spaced, true));
            return passed(
              polishFixed(
                finishIntentV2(
                  ir,
                  refined.routed,
                  intentPlans,
                  spaced,
                  resolver,
                  options,
                  emitClearLayout,
                  (o, s) => finishTrial(o, s, comparable),
                  stopped,
                  retain,
                  ordinary,
                ),
                true,
              ),
            );
          };
          if (ir.instances.size > 64) return topology(winnerLayout);
          const finishFlow = (drawing: typeof original) => {
            const stop = () =>
              stopped() ||
              (options.search?.deadline !== undefined &&
                Date.now() + 80 >= options.search.deadline);
            if (
              stop() ||
              drawing.final.drafting?.objects.length ||
              drawing.final.noConnects.length ||
              drawing.final.inductorCouplings?.length ||
              drawing.final.routes.length > 256 ||
              drawing.final.junctions.length > 128
            )
              return topology(drawing);
            // Keep each verified winner. Joint and orientation proposals have
            // their own bounded replay pass and must improve that drawing.
            let best = drawing;
            for (const mode of ["single", "joint-groups", "orient"] as const) {
              if (stop()) break;
              const next = improveSignalTracks(
                document,
                resolver,
                best.result,
                best.final,
                stop,
                ir.presentedSource,
                0,
                "R182",
                preservePortSeats(resolver, stop),
                (doc) =>
                  moduleFlowCandidatesV2(
                    ir,
                    doc,
                    resolver,
                    stop,
                    mode,
                    options.search?.deadline,
                    false,
                  ),
              );
              best = { ...best, ...next };
            }
            return topology(best);
          };
          const modules = matchedModulesV2(ir, winnerLayout.final);
          if (!modules.length) return finishFlow(winnerLayout);
          const rows = moduleRowCandidatesV2(
            ir,
            winnerLayout.final,
            options,
            modules,
            [
              ...originals,
              ...(triedStart ? [triedStart] : []),
              ...alternatives,
              refined.routed.candidate,
            ],
            stopped,
          );
          const chosen = compare(rows, winnerLayout);
          if (retain(chosen)) return passed(chosen);
          let packed = chosen;
          // A fresh route may change the axis or the matched rows.
          for (const module of chosen === winnerLayout
            ? modules
            : matchedModulesV2(ir, chosen.final)) {
            if (stopped()) break;
            const next = pack(packed, module);
            if (next === packed) continue;
            if (retain(next)) return passed(next);
            if (changedModulePitchV2(module, packed.final, next.final))
              return finishFlow(next);
            // X can only succeed when a pair contracts. A wire-only or
            // rigid Y move keeps the other stage's X axis and pairs valid.
            packed = next;
          }
          return finishFlow(packed);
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
          routeCandidates(generateCandidates(options, false));
          const fallback = routedList.slice(previousCount);
          if (fallback.length) selected = selectLayouts(fallback);
        }
        if (selected.kind === "passed" || selected.kind === "refused") {
          return selected.result;
        }
        const lastFailureReasons = selected.reasons;

        // A preferred rotation can put long pin names on the same
        // short edge. Keep a verified legacy drawing if one exists.
        // Recover only a missing route, never override another refusal.
        const legacy = fallbackFn
          ? validateFallback(
              document,
              resolver,
              fallbackFn(),
              lastFailureReasons.join("; ") || "preview rejected",
              options.presentation,
            )
          : undefined;
        if (legacy) {
          const errors = legacy.diagnostics.filter(
            (d) => d.severity === "error",
          );
          if (
            !errors.length ||
            errors.some((d) => d.code !== "AUTO_LAYOUT_CONNECTION_REFUSED")
          )
            return legacy;
        }
        if (
          !fixed.size &&
          !document.drafting?.objects.length &&
          (options.search?.evaluations ?? 24) > 0 &&
          lastFailureReasons.some((r) =>
            r.startsWith("VISUAL_LABEL_OVERLAP="),
          ) &&
          !stopped()
        ) {
          const clear = readableCellLayoutV2(compiled, resolver, stopped);
          if (clear && !stopped()) {
            // Only deterministic placement seeds, no extra annealing.
            const seedsOnly = {
              ...options,
              search: { seed: 1, ...options.search, evaluations: 0 },
            };
            const recovery: RoutedLayoutV2[] = [];
            for (const p of generatePlacementCandidatesV2(
              clear,
              seedsOnly,
            ).slice(0, 2)) {
              if (stopped()) break;
              // Keep the normal negotiated routing rounds for each seed.
              recovery.push(routeLayoutV2(clear, p, resolver, options));
            }
            if (recovery.length && !stopped()) {
              const usable = selectLayouts(recovery, clear);
              if (usable.kind === "passed" && !stopped()) return usable.result;
            }
          }
        }
        if (legacy) return legacy;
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
