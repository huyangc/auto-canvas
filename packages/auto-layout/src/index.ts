/** @public Offline rule ablation evaluator. */
export { ABLATABLE_UNITS, ruleTrace } from "./rule-trace.js";
export { defaultLayoutSearch, planAutoLayout } from "./auto-layout.js";
/** @public First-principles v2 layout engine and scale-normalized energy / Gate-0 evaluation APIs. */
export { planAutoLayoutV2 } from "./v2/plan-v2.js";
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
