import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parsePythonJson } from "./python-json.js";
import type { WirePlan } from "./run.js";

/** @public Read Python wire geometry without losing integral floats in stable IDs. */
export function parseWirePlan(text: string): WirePlan {
  return parsePythonJson(text) as WirePlan;
}

function selectionKey(wire: WirePlan) {
  function metric(name: string) {
    const value = wire.metrics[name];
    if (typeof value !== "number" || !Number.isFinite(value))
      throw new Error("Invalid editable candidate metric: " + name);
    return value;
  }
  const candidate = String(wire.selected_candidate);
  if ((wire.result_kind ?? "complete") === "complete")
    return [
      0,
      metric("bends"),
      metric("crossings"),
      metric("wirelength"),
      candidate,
    ];
  const draft = wire.draft;
  if (!draft) throw new Error("Missing editable draft progress");
  // Keep in sync with drafts.py. Branch breaks, interleaving, order and
  // fork intrusions precede progress. Empty slots and stem geometry break ties.
  const [
    breaks,
    interleaving,
    order,
    holes,
    intrusion = 0,
    outside = 0,
    distance = 0,
    error = 0,
  ] = draft.structure_rank;
  return [
    1,
    breaks!,
    interleaving!,
    order!,
    intrusion,
    -draft.connected_terminal_fraction,
    -draft.completed_nets,
    draft.remaining_connections,
    holes!,
    outside,
    distance,
    error,
    metric("bends"),
    metric("wirelength"),
    candidate,
  ];
}
function compareKeys(a: (number | string)[], b: (number | string)[]) {
  for (const [i, left] of a.entries()) {
    const right = b[i];
    if (right === undefined) return 1;
    if (left !== right) return left < right ? -1 : 1;
  }
  return a.length - b.length;
}

function readCandidate(folder: string, file: string) {
  const path = realpathSync(file);
  if (dirname(path) !== realpathSync(folder))
    throw new Error("Candidate output escaped its directory");
  return parseWirePlan(readFileSync(path, "utf8"));
}

// Only primary candidates may supply an interrupted-run checkpoint.
function checkCandidate(
  wire: WirePlan,
  digest: string,
  stale = "Stale or foreign editable candidate artifact",
) {
  if (wire.source_hash !== digest) throw new Error(stale);
  if (!["2", "3"].includes(String(wire.selected_candidate)))
    throw new Error("Stale or foreign editable candidate artifact");
  if (!wire.validation?.geometry_valid)
    throw new Error("Unverified editable candidate artifact");
  return wire;
}

export function choosePayloads(
  folder: string,
  digest: string,
  exclude?: WirePlan,
  draftsOnly = false,
) {
  let best:
    { wire: WirePlan; key: ReturnType<typeof selectionKey> } | undefined;
  for (const file of existsSync(folder) ? readdirSync(folder).sort() : []) {
    if (!/^candidate-.*-wire-plan\.json$/u.test(file)) continue;
    const wire = checkCandidate(
      readCandidate(folder, join(folder, file)),
      digest,
    );
    if (draftsOnly && wire.result_kind !== "editable_draft") continue;
    if (
      exclude &&
      String(wire.selected_candidate) === String(exclude.selected_candidate)
    )
      continue;
    const key = selectionKey(wire);
    if (!best || compareKeys(key, best.key) < 0) best = { wire, key };
  }
  return best?.wire;
}

function readWinner(folder: string, digest: string, expected?: unknown) {
  const wire = readCandidate(folder, join(folder, "flow-winner.json"));
  const id = String(wire.selected_candidate);
  const pipeline = wire.candidate_pipeline as
    | {
        selected_candidate?: string;
        candidate_order?: string[];
        candidates?: { candidate_id: string; status: string }[];
        reference_fallback_used?: boolean;
        composition?: { selected?: string };
      }
    | undefined;
  if (
    wire.source_hash !== digest ||
    !["1", "2", "3", "4"].includes(id) ||
    wire.result_kind !== "complete" ||
    wire.validation?.valid !== true ||
    wire.validation.geometry_valid !== true ||
    wire.validation.complete !== true ||
    (expected !== undefined && id !== String(expected)) ||
    pipeline?.selected_candidate !== id ||
    !pipeline.candidate_order?.includes(id) ||
    !pipeline.candidates?.some(
      (row) => row.candidate_id === id && row.status === "valid",
    ) ||
    (id === "1" && !pipeline.reference_fallback_used) ||
    (id === "4" && pipeline.composition?.selected !== id)
  )
    throw new Error("Stale or unverified flow winner");
  return wire;
}

// The core saves its selected placement before the bridge exports the wire
// plan. A timeout or a failed export in that interval must not unlock it.
export function hasEngineSelection(folder: string) {
  return (
    existsSync(join(folder, "flow-selection.json")) ||
    existsSync(join(folder, "layout-input-placement.json")) ||
    existsSync(join(folder, "flow-winner.json"))
  );
}

export function chooseEditableWire(
  folder: string,
  digest: string,
  { web = false, interrupted = false } = {},
) {
  const winner = join(folder, "flow-winner.json");
  const summary = join(folder, "editable-engine-report.json");
  const report = existsSync(summary)
    ? JSON.parse(readFileSync(summary, "utf8"))
    : undefined;
  // Atomic publication may finish just before the supervisor's deadline.
  // A verified engine winner takes precedence even without a 2/3 checkpoint.
  if (existsSync(winner)) {
    if (
      report &&
      (!report.wire_plan || resolve(report.wire_plan) !== resolve(winner))
    )
      throw new Error("Stale candidate selection");
    const result = readWinner(folder, digest, report?.selected_candidate);
    const decision = join(folder, "flow-selection.json");
    if (existsSync(decision)) {
      const saved = JSON.parse(readFileSync(decision, "utf8"));
      if (
        saved.source_hash !== digest ||
        saved.selected_candidate !== String(result.selected_candidate)
      )
        throw new Error("Published winner differs from the engine selection");
    }
    return result;
  }
  if (
    (report?.wire_plan && resolve(report.wire_plan) === resolve(winner)) ||
    (web && hasEngineSelection(folder))
  )
    throw new Error("Missing published flow winner");
  // A normal exit may explicitly nominate a verified partial drawing for
  // manual routing. Only a timed-out run may leave the choice unspecified.
  if (web && !interrupted) {
    if (report?.status !== "editable_draft" || !report.wire_plan)
      throw new Error("No engine-selected web drawing");
    const partial = checkCandidate(
      readCandidate(folder, resolve(report.wire_plan)),
      digest,
    );
    if (
      partial.result_kind !== "editable_draft" ||
      String(partial.selected_candidate) !== String(report.selected_candidate)
    )
      throw new Error("Stale web draft selection");
    return partial;
  }
  const checkpoint = choosePayloads(folder, digest, undefined, web);
  if (!checkpoint)
    throw new Error(
      "No safe full-device layout was available for manual routing",
    );
  if (report) {
    const { wire_plan } = report;
    if (
      wire_plan &&
      statSync(resolve(wire_plan), { throwIfNoEntry: false })?.isFile()
    ) {
      const selected = checkCandidate(
        readCandidate(folder, resolve(wire_plan)),
        digest,
        "Stale candidate selection",
      );
      if (web && selected.result_kind !== "editable_draft") return checkpoint;
      return selected.result_kind === "editable_draft" &&
        checkpoint.result_kind !== "editable_draft"
        ? checkpoint
        : selected;
    }
  }
  return checkpoint;
}
