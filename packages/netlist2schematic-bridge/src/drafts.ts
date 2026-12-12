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

// Every editable result, checkpoint or sidecar selection, must come from
// candidate 2 or 3 of this input and carry verified geometry.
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
) {
  let best:
    { wire: WirePlan; key: ReturnType<typeof selectionKey> } | undefined;
  for (const file of existsSync(folder) ? readdirSync(folder).sort() : []) {
    if (!/^candidate-.*-wire-plan\.json$/u.test(file)) continue;
    const wire = checkCandidate(
      readCandidate(folder, join(folder, file)),
      digest,
    );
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

export function chooseEditableWire(folder: string, digest: string) {
  const checkpoint = choosePayloads(folder, digest);
  if (!checkpoint)
    throw new Error(
      "No safe full-device layout was available for manual routing",
    );
  const summary = join(folder, "editable-engine-report.json");
  if (existsSync(summary)) {
    const { wire_plan } = JSON.parse(readFileSync(summary, "utf8"));
    if (
      wire_plan &&
      statSync(resolve(wire_plan), { throwIfNoEntry: false })?.isFile()
    ) {
      const selected = checkCandidate(
        readCandidate(folder, resolve(wire_plan)),
        digest,
        "Stale candidate selection",
      );
      return selected.result_kind === "editable_draft" &&
        checkpoint.result_kind !== "editable_draft"
        ? checkpoint
        : selected;
    }
  }
  return checkpoint;
}
