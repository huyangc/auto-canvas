import type { Instance } from "@icm/model";
import type { SchematicEdit } from "@icm/edit-engine";

export type Placement = NonNullable<Instance["placement"]>;
/** R63's drafts; R166 adds a stack-aligned candidate of the first three and
 * R168 a convention-solved draft. */
export type LayoutStrategy =
  | "template"
  | "layered"
  | "stages"
  | "feedback-rows"
  | "passive-skeleton"
  | "mcts"
  | "skeleton-sa"
  | "convention"
  | "template+stack"
  | "layered+stack"
  | "stages+stack";
export type NetRole = "supply" | "ground" | "input" | "output" | "internal";
/** Experimental block semantics, independent of the partition's source. */
export type BlockRole =
  | "bias"
  | "input"
  | "gain"
  | "output"
  | "load"
  | "cross-coupled"
  | "coupled-inductors"
  | "cmfb"
  | "compensation"
  | "switch"
  | "logic"
  | "other";
export interface LayoutPartition {
  blocks: { id: string; title?: string; role?: BlockRole; members: string[] }[];
  /** Block ids in signal order, left to right; optional. */
  flow?: string[];
  /** Relative block centres in any common unit; enables the oracle floorplan. */
  arrangement?: Record<string, { x: number; y: number }>;
}
export interface AutoLayoutOptions {
  /** Evaluation-only optional planner units to omit. */
  ablate?: ReadonlySet<string>;
  /** Spend an additional bounded budget optimizing pin positions and shared wire trees. */
  quality?: "optimized";
  /** Optional partition constraints for placement. */
  partition?: LayoutPartition;
  fixedInstanceIds?: ReadonlySet<string>;
  /** R165: the input carries only its netlist; decide its rail symbols first. */
  presentation?: "netlist";
  /** Layout engine version; defaults to "v1". */
  engine?: "v1" | "v2";
  /** Omit for bounded deterministic search; zero evaluations selects quick mode. */
  search?: {
    seed: number;
    evaluations: number;
    deadline?: number;
    signal?: AbortSignal;
    onProgress?: (p: {
      evaluations: number;
      best: number;
      current: number;
    }) => void;
  };
}
export interface AutoLayoutDiagnostic {
  severity: "error" | "warning";
  code: string;
  rule: string;
  message: string;
}
export interface RecognizedGroup {
  id: string;
  kind: "differential-pair" | "current-mirror" | "matched-pair";
  members: [string, string];
  facing?: "inward" | "outward";
  /** R143: polarity pins in member then extra-member order; rederived from electrical coupling. */
  coupledDotPins?: string[];
  extraMemberIds?: string[];
  diodeInstanceId?: string;
  tailInstanceId?: string;
}
export interface SymmetryComponent {
  pairs: [string, string][];
  axis: string[];
  conflicted: string[];
}
export interface AutoLayoutResult {
  edits: SchematicEdit[];
  groups: RecognizedGroup[];
  diagnostics: AutoLayoutDiagnostic[];
}

export interface StructureMember {
  role:
    | "primary"
    | "secondary"
    | "reference"
    | "output"
    | "input"
    | "tail"
    | "member"
    | "input-reference-side"
    | "input-output-side"
    | "load-reference"
    | "load-output";
  instanceIds: string[];
}
export interface Structure {
  kind:
    | "current-mirror"
    | "differential-pair"
    | "cross-coupled-pair"
    | "coupled-inductors"
    | "matched-pair"
    | "differential-pair-mirror-load"
    | "common-gate-pair";
  members: StructureMember[];
}
export interface Ambiguity {
  kind:
    | "mirror-reference"
    | "differential-pair"
    | "cross-coupled-pair"
    | "common-gate-pair"
    | "tail";
  netId?: string;
  instanceIds: string[];
}

/** Atomic electrical grouping for experimental functional partitioning. */
export interface RecognitionUnit {
  id: string;
  kind: string;
  members: { id: string; roles: string[] }[];
  title?: string;
  role?: BlockRole;
  source: "structure" | "template" | "persisted" | "attachment" | "device";
}
export interface PartitionBlock {
  id: string;
  title: string;
  role: BlockRole;
  members: string[];
  unitIds: string[];
  provenance: "llm" | "attached" | "rule" | "template";
  confidence: number;
}
