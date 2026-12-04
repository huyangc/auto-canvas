export { snapshotDocument } from "./snapshot.js";
/** @public Compile a native snapshot without running Python. */
export { compileSnapshot } from "./profile.js";
/** @public Stage a compiled profile for an independent engine run. */
export { stageEngine } from "./stage.js";
/** @public Load a saved engine wire plan for byte-identical native plan generation. */
export { parseWirePlan } from "./run.js";
export { planDocument, layoutDocument } from "./run.js";
/** @public Native wire-plan interchange consumed by the bridge's edit builder. */
export type { Snapshot } from "./snapshot.js";
/** @public Native-to-engine mapping kept beside the wire plan. */
export type { Profile } from "./profile.js";
/** @public Validated engine geometry returned by planDocument. */
export type {
  LayoutOptions,
  LayoutReport,
  ResultPolicy,
  LayoutBudget,
  DraftProgress,
  WirePlan,
} from "./run.js";
/** @public Stable identifiers for the wire-plan consumer. */
export { stableId } from "./python-json.js";
/** @public Convert verified geometry to native, revision-checked edits. */
export { buildNativePlan, type NativePlan } from "./native-plan.js";
/** @public Apply and validate a native drawing in memory. */
export { applyNativePlan } from "./apply.js";
/** @public Recheck a combined browser transaction on the posted Project. */
export { browserResult } from "./web-result.js";
/** @public The payload consumed by the editor from a successful web job. */
export type { WebJobCellResult } from "./web-job.js";
