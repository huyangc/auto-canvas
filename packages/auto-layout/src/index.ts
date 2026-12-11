/** @public Offline rule ablation evaluator. */
export { ABLATABLE_UNITS, ruleTrace } from "./rule-trace.js";
export { defaultLayoutSearch, planAutoLayout } from "./auto-layout.js";
/** @public First-principles v2 layout engine and scale-normalized energy / Gate-0 evaluation APIs. */
export { planAutoLayoutV2 } from "./v2/plan-v2.js";
/** @public Optional provider-agnostic V2 blueprint planner. */
export {
  planAutoLayoutV2WithLlm,
  type AutoLayoutV2LlmOptions,
  type AutoLayoutV2LlmResult,
  type AutoLayoutV2LlmStyleV2,
  type BlueprintSelectionV2,
  type Stage1BlueprintGeneratorV2,
} from "./v2/plan-v2-llm.js";
/** @public Stage-1 netlist, prompt, and blueprint helpers. */
export {
  applyStage1BlueprintV2,
  buildDirectBlueprintStateV2,
  buildStage1BlueprintPromptV2,
  extractStage1NetlistV2,
  parseAndValidateStage1BlueprintV2,
  type Stage1BlueprintStyleV2,
  type Stage1BlueprintV2,
  type Stage1NetlistV2,
} from "./v2/stage1-blueprint.js";
/** @public Hierarchical sub-block blueprint prompt, validation, and placement APIs. */
export {
  buildHierarchicalBlocksPromptV2,
  parseAndValidateHierarchicalBlocksBlueprintV2,
  realizeHierarchicalBlocksCandidateV2,
  type HierarchicalBlockV2,
  type HierarchicalBlocksBlueprintV2,
} from "./v2/hierarchical-blueprint.js";
/** @public Gate 0 and Energy v2 evaluation helpers for benchmarks and tests. */
export {
  checkGate0Integrity,
  compareEnergyV2,
  compareWithHumanReference,
  computeEnergyV2,
} from "./v2/energy.js";
/** @public Types for Energy v2 and Gate 0 reports. */
export type {
  EnergyBreakdownV2,
  Gate0Report,
  HumanComparisonMetricsV2,
} from "./v2/types.js";
/** @public scripts/auto-layout-eval.mjs imports it from dist/index.js. */
export { llmPartition } from "./llm-layout.js";
/** @internal llm-layout.test.ts pins the LLM-partitioned planning contract. */
export { planAutoLayoutWithLlm, type LlmPartitioner } from "./llm-layout.js";
export type { AutoLayoutDiagnostic, AutoLayoutResult } from "./types.js";
/** @internal Tests weigh routed-score terms against the planner's weights. */
export { ROUTED_SCORE_WEIGHTS } from "./refine.js";
export { netlistPresentation } from "./netlist-presentation.js";
export { classifyNets } from "./net-roles.js";
/** @public Audit the geometry of a committed layout. */
export { auditRouting } from "./routing-audit.js";
/** @internal Native marker seats check the same symbol envelopes as the layout audit. */
export { boxesIntersect } from "./geometry.js";
