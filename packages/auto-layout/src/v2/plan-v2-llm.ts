import type { SchematicDocument } from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { reusePlanning } from "../planning-reuse.js";
import { preview, reusePreviews } from "../transaction.js";
import type {
  AutoLayoutDiagnostic,
  AutoLayoutOptions,
  AutoLayoutResult,
} from "../types.js";
import {
  checkGate0Integrity,
  compareEnergyV2,
  computeEnergyV2,
} from "./energy.js";
import { emitAndPolishLayoutV2, type EmitOutcomeV2 } from "./label-and-emit.js";
import { captureMarkerAnchorsV2 } from "./marker-anchors.js";
import { compileCircuitV2 } from "./motif-compiler.js";
import {
  generatePlacementCandidatesV2,
  realizeCoordinatesV2,
} from "./parametric-placer.js";
import { routeLayoutV2 } from "./pathfinder-router.js";
import {
  draftingClearanceV2,
  fixedLayoutObjectIdsV2,
  planAutoLayoutV2,
} from "./plan-v2.js";
import { polishPlacementV2 } from "./placer-local-polish.js";
import { refineRoutedLayoutV2 } from "./post-route-refine.js";
import {
  applyStage1BlueprintV2,
  buildDirectBlueprintStateV2,
  buildStage1BlueprintPromptV2,
  extractStage1NetlistV2,
  parseAndValidateStage1BlueprintV2,
  type Stage1BlueprintStyleV2,
  type Stage1BlueprintV2,
} from "./stage1-blueprint.js";
import type {
  CompiledCircuitIR,
  EnergyBreakdownV2,
  PlacementCandidateV2,
} from "./types.js";

/** Return a blueprint object or JSON text for the requested style. */
export type Stage1BlueprintGeneratorV2 = (request: {
  style: Stage1BlueprintStyleV2;
  system: string;
  user: string;
  /** Aborts on cancellation or expiry of the caller's search deadline. */
  signal: AbortSignal;
}) => Promise<unknown>;

export interface AutoLayoutV2LlmOptions {
  generator: Stage1BlueprintGeneratorV2;
  /** Defaults to both styles, with hierarchical first for ties between styles. */
  styles?: readonly Stage1BlueprintStyleV2[];
  /** Minimum number of stage members needed to request blueprints. Defaults to 8. */
  minCoreDevices?: number;
  /** Number of placement-search finalists to route per style. Defaults to 4. */
  maxSaCandidates?: number;
  /** Per-request timeout in ms when no earlier search deadline is set. Defaults to 30000. */
  requestTimeoutMs?: number;
  title?: string;
}

export interface BlueprintSelectionV2 {
  winner: "deterministic" | Stage1BlueprintStyleV2;
  candidate: "direct" | "sa" | null;
  baselineEnergy: EnergyBreakdownV2 | null;
  selectedEnergy: EnergyBreakdownV2 | null;
}

export interface AutoLayoutV2LlmResult extends AutoLayoutResult {
  blueprintSelection?: BlueprintSelectionV2;
}

function stopped(search: AutoLayoutOptions["search"]): boolean {
  return Boolean(
    search?.signal?.aborted ||
    (search?.deadline !== undefined && Date.now() >= search.deadline),
  );
}

const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

async function requestBlueprint(
  generator: Stage1BlueprintGeneratorV2,
  request: Omit<Parameters<Stage1BlueprintGeneratorV2>[0], "signal">,
  search: AutoLayoutOptions["search"],
  requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
): Promise<unknown> {
  const { signal, deadline } = search ?? {};
  if (stopped(search)) throw new Error("Search cancelled or deadline expired");

  const controller = new AbortController();
  const abort = () => controller.abort(new Error("Search cancelled"));
  signal?.addEventListener("abort", abort, { once: true });
  const now = Date.now();
  const timeoutDeadline = now + Math.max(0, requestTimeoutMs);
  const useSearchDeadline =
    deadline !== undefined && deadline <= timeoutDeadline;
  const effectiveDeadline = useSearchDeadline ? deadline : timeoutDeadline;
  const timer = setTimeout(
    () =>
      controller.abort(
        new Error(
          useSearchDeadline
            ? "Search deadline expired"
            : "Blueprint request timed out",
        ),
      ),
    Math.min(2_147_483_647, Math.max(0, effectiveDeadline - now)),
  );
  try {
    const cancelled = new Promise<never>((_, reject) => {
      controller.signal.addEventListener(
        "abort",
        () => reject(controller.signal.reason),
        { once: true },
      );
    });
    const response = Promise.resolve().then(() =>
      generator({ ...request, signal: controller.signal }),
    );
    return await Promise.race([response, cancelled]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}

function skipped(
  style: Stage1BlueprintStyleV2,
  reason: string,
): AutoLayoutDiagnostic {
  return {
    severity: "warning",
    code: "AUTO_LAYOUT_LLM_BLUEPRINT_SKIPPED",
    rule: "v2",
    message: `${style}: ${reason}`,
  };
}

function evaluateBlueprint(
  ir: CompiledCircuitIR,
  blueprint: Stage1BlueprintV2,
  resolver: SymbolResolver,
  options: AutoLayoutOptions,
  fixed: ReadonlySet<string>,
  maxSaCandidates: number,
) {
  const irLlm = applyStage1BlueprintV2(ir, blueprint);
  const { lockedDrafting, draftingConflict, finalDraftingConflict } =
    draftingClearanceV2(irLlm, resolver, fixed);
  const probes = captureMarkerAnchorsV2(ir.source, resolver);
  const isValid = (outcome: EmitOutcomeV2 | null): outcome is EmitOutcomeV2 =>
    Boolean(
      outcome?.gate0.ok &&
      !finalDraftingConflict(outcome) &&
      !outcome.result.diagnostics.some(({ severity }) => severity === "error"),
    );

  let best:
    | {
        kind: "direct" | "sa";
        result: AutoLayoutResult;
        energy: EnergyBreakdownV2;
      }
    | undefined;
  const consider = (kind: "direct" | "sa", placement: PlacementCandidateV2) => {
    if (stopped(options.search) || draftingConflict(placement.placements))
      return;
    const routed = routeLayoutV2(irLlm, placement, resolver, options);
    const outcome = emitAndPolishLayoutV2(
      irLlm,
      routed,
      resolver,
      options,
      probes,
    );
    if (!isValid(outcome)) return;
    const emitted = {
      routed,
      outcome,
      energy: computeEnergyV2(outcome.finalDocument, resolver),
    };
    const refined = refineRoutedLayoutV2(
      irLlm,
      emitted,
      resolver,
      options,
      probes,
    );
    const valid = isValid(refined.outcome) ? refined : emitted;
    if (!best || compareEnergyV2(valid.energy, best.energy) < 0)
      best = { kind, result: valid.outcome.result, energy: valid.energy };
  };

  const direct = realizeCoordinatesV2(
    irLlm,
    buildDirectBlueprintStateV2(irLlm, blueprint),
    [],
    lockedDrafting,
    true,
  );
  const polished = polishPlacementV2(irLlm, direct, options.search);
  consider("direct", draftingConflict(polished.placements) ? direct : polished);
  if (maxSaCandidates > 0 && !stopped(options.search)) {
    const candidates = generatePlacementCandidatesV2(
      irLlm,
      options,
      true,
      lockedDrafting,
    );
    for (const candidate of candidates.slice(0, maxSaCandidates))
      consider("sa", candidate);
  }
  return best;
}

/** @public Run provider-supplied Stage-1 blueprints alongside the deterministic V2 baseline. */
export async function planAutoLayoutV2WithLlm(
  document: SchematicDocument,
  resolver: SymbolResolver,
  options: AutoLayoutOptions & { llmBlueprint?: AutoLayoutV2LlmOptions } = {},
): Promise<AutoLayoutV2LlmResult> {
  const baseline = planAutoLayoutV2(document, resolver, options);
  const llm = options.llmBlueprint;
  if (!llm) return baseline;
  const {
    generator,
    styles = ["hierarchical", "flat"],
    minCoreDevices = 8,
    maxSaCandidates = 4,
    requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
    title,
  } = llm;
  const fixed = fixedLayoutObjectIdsV2(document, options);
  if (
    !styles.length ||
    document.instances.every(({ id }) => fixed.has(id)) ||
    document.instances.some(({ id, placement }) => fixed.has(id) && !placement)
  )
    return baseline;

  const ir = reusePlanning(() =>
    reusePreviews(() => compileCircuitV2(document, resolver, options)),
  );
  if ("error" in ir || [...ir.instances.values()].every(({ fixed }) => fixed))
    return baseline;
  const netlist = extractStage1NetlistV2(ir, title);
  if (!netlist.devices.length || netlist.devices.length < minCoreDevices)
    return baseline;
  const expectedIds = netlist.devices.map(({ id }) => id);

  const answers = await Promise.all(
    styles.map(async (style) => {
      try {
        const prompt = buildStage1BlueprintPromptV2(netlist, style);
        const raw = await requestBlueprint(
          generator,
          { style, ...prompt },
          options.search,
          requestTimeoutMs,
        );
        return {
          style,
          blueprint: parseAndValidateStage1BlueprintV2(raw, expectedIds, style),
        };
      } catch (error) {
        return {
          style,
          warning: skipped(
            style,
            error instanceof Error ? error.message : String(error),
          ),
        };
      }
    }),
  );

  return reusePlanning(() =>
    reusePreviews(() => {
      const replay = preview(document, resolver, baseline.edits);
      const baselineEnergy =
        replay.ok &&
        !baseline.diagnostics.some(({ severity }) => severity === "error") &&
        checkGate0Integrity(ir.presentedSource, replay.document, resolver).ok
          ? computeEnergyV2(replay.document, resolver)
          : null;
      let result = baseline;
      let blueprintSelection: BlueprintSelectionV2 = {
        winner: "deterministic",
        candidate: null,
        baselineEnergy,
        selectedEnergy: baselineEnergy,
      };
      const warnings: AutoLayoutDiagnostic[] = [];
      for (const answer of answers) {
        const { style } = answer;
        if (!answer.blueprint) {
          warnings.push(answer.warning);
          continue;
        }
        try {
          if (stopped(options.search))
            throw new Error("Search cancelled or deadline expired");
          const best = evaluateBlueprint(
            ir,
            answer.blueprint,
            resolver,
            options,
            fixed,
            maxSaCandidates,
          );
          if (!best)
            throw new Error(
              "No candidate passed Gate 0 and drafting clearance",
            );
          if (
            !blueprintSelection.selectedEnergy ||
            compareEnergyV2(best.energy, blueprintSelection.selectedEnergy) < 0
          ) {
            result = best.result;
            blueprintSelection = {
              winner: style,
              candidate: best.kind,
              baselineEnergy,
              selectedEnergy: best.energy,
            };
          }
        } catch (error) {
          warnings.push(
            skipped(
              style,
              error instanceof Error ? error.message : String(error),
            ),
          );
        }
      }
      return {
        ...result,
        diagnostics: [...result.diagnostics, ...warnings],
        blueprintSelection,
      };
    }),
  );
}
