import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { layoutDocument } from "../packages/netlist2schematic-bridge/dist/index.js";

const { values } = parseArgs({
  options: {
    "input-dir": { type: "string" },
    "out-dir": { type: "string" },
    catalog: { type: "string" },
    "result-policy": { type: "string", default: "complete" },
    "layout-budget": { type: "string", default: "legacy" },
    "total-seconds": { type: "string", default: "300" },
    jobs: { type: "string", default: "3" },
    iterations: { type: "string", default: "2000" },
    "engine-seconds": { type: "string", default: "120" },
  },
});
if (!values["input-dir"] || !values["out-dir"])
  throw new Error("Expected --input-dir and --out-dir");

const input = resolve(values["input-dir"]);
const out = resolve(values["out-dir"]);
if (out === input) throw new Error("Choose a separate output directory");
const jobs = Number(values.jobs);
const iterations = Number(values.iterations);
const engineSeconds = Number(values["engine-seconds"]);
if (
  !Number.isSafeInteger(jobs) ||
  jobs < 1 ||
  !Number.isSafeInteger(iterations) ||
  iterations < 0 ||
  !Number.isFinite(engineSeconds) ||
  engineSeconds <= 0
)
  throw new Error("Invalid job count or engine budget");
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const catalog = new Map(
  (values.catalog ? readJson(values.catalog) : []).map((c) => [c.id, c]),
);
const resultPath = join(out, "results.jsonl");
mkdirSync(out, { recursive: true });
// A resume must use the settings that produced the rows already recorded.
const editable = values["result-policy"] === "editable";
const settings = {
  resultPolicy: values["result-policy"],
  layoutBudget: values["layout-budget"],
  totalSeconds: Number(values["total-seconds"]),
  iterations,
  engineSeconds: editable ? null : engineSeconds,
};
// Without any finished row the settings may be replaced.
const settingsPath = join(out, "run-settings.json");
const hasRows =
  existsSync(resultPath) && readFileSync(resultPath, "utf8").includes("\n");
const recorded = existsSync(settingsPath)
  ? readFileSync(settingsPath, "utf8")
  : undefined;
if (hasRows && recorded === undefined)
  throw new Error(`${out} holds results with unrecorded settings`);
if (hasRows && recorded !== JSON.stringify(settings) + "\n")
  throw new Error(
    `${out} holds results from other settings: ${recorded.trim()}`,
  );
writeFileSync(settingsPath, JSON.stringify(settings) + "\n");
// Refuse to record refusals that only reflect a broken engine interpreter.
const python = process.env.AUTO_CANVAS_N2S_PYTHON || "python3";
if (spawnSync(python, ["-B", "-c", "import networkx"]).status !== 0)
  throw new Error(`Python ${python} cannot import networkx`);
// A partial final row (an interrupted append) is dropped and its case rerun;
// a malformed row anywhere else is an error.
let text = existsSync(resultPath) ? readFileSync(resultPath, "utf8") : "";
if (text && !text.endsWith("\n")) {
  text = text.slice(0, text.lastIndexOf("\n") + 1);
  writeFileSync(resultPath, text);
}
const completed = new Set(
  text
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line).id),
);
const ids = readdirSync(input, { withFileTypes: true })
  .filter((e) => (e.isFile() || e.isSymbolicLink()) && e.name.endsWith(".json"))
  .map((e) => basename(e.name, ".json"))
  .sort();
const pending = ids.filter((id) => !completed.has(id));
const queue = pending.values();
const controller = new AbortController();
const stop = () => controller.abort();
process.once("SIGINT", stop);
process.once("SIGTERM", stop);

// Compilation and plan construction run between reported subprocess steps.
function finalStage(report, dir) {
  const last = report.steps.at(-1);
  if (!last) {
    // An editable budget can expire before the snapshot step starts.
    if (report.status === "failed") return "native-snapshot";
    throw new Error(`Adapter report has no stages in ${dir}`);
  }
  // An editable sidecar that timed out (124) may still leave a usable
  // checkpoint; attribute a later failure by its artifacts below.
  const acceptedTimeout =
    last.stage === "core-flow" &&
    report.result_policy === "editable" &&
    last.returncode === 124;
  if ((last.returncode !== 0 && !acceptedTimeout) || report.status !== "failed")
    return last.stage;
  if (last.stage === "native-snapshot")
    return existsSync(join(dir, "private/adapter-profile.json"))
      ? "engine-staging"
      : "profile-compile";
  if (last.stage === "core-flow" && report.result_policy === "editable")
    return existsSync(join(dir, "private/engine-wire-plan.json"))
      ? "native-plan"
      : last.stage;
  if (last.stage === "core-geometry")
    return report.message === "Core layout failed independent verification"
      ? last.stage
      : "native-plan";
  if (last.stage === "native-apply-and-verify") return "publication";
  return last.stage;
}

async function worker() {
  for (const id of queue) {
    controller.signal.throwIfAborted();
    const caseDir = join(out, "case-" + id);
    // Preserve artifacts from an interrupted case. Only a finished row counts.
    const dir = existsSync(caseDir)
      ? mkdtempSync(caseDir + "-retry-")
      : caseDir;
    try {
      await layoutDocument({
        projectPath: join(input, id + ".json"),
        outDir: dir,
        iterations,
        // Editable mode runs its own schedule inside totalSeconds.
        ...(editable ? {} : { engineSeconds }),
        resultPolicy: values["result-policy"],
        layoutBudget: values["layout-budget"],
        totalSeconds: Number(values["total-seconds"]),
        signal: controller.signal,
      });
    } catch (error) {
      // A missing interpreter or an I/O error invalidates the measurement.
      if (error.syscall || !existsSync(join(dir, "adapter-report.json")))
        throw error;
    }
    controller.signal.throwIfAborted();
    const report = readJson(join(dir, "adapter-report.json"));
    const stage = finalStage(report, dir);
    const code = report.message?.match(
      /(?:^|\n|; )(NATIVE_[A-Z_]+|STALE_INPUT)\b/u,
    )?.[1];
    const entry = catalog.get(id);
    const row = {
      id,
      bucket: entry?.bucket ?? null,
      parts: entry?.parts ?? null,
      stage,
      status: report.status,
      complete: report.complete ?? report.status === "valid",
      draft: report.draft ?? null,
      seconds: report.seconds,
      directory: basename(dir),
      ...(report.message ? { message: report.message } : {}),
      ...(code ? { code } : {}),
      ...(report.steps.at(-1)?.returncode
        ? { returncode: report.steps.at(-1).returncode }
        : {}),
      ...(report.status === "valid"
        ? { engineMetrics: report.engine_metrics }
        : {}),
    };
    appendFileSync(resultPath, JSON.stringify(row) + "\n");
  }
}
const start = performance.now();
try {
  await Promise.all(
    Array.from({ length: Math.min(jobs, pending.length) }, worker),
  );
} finally {
  stop();
  process.removeListener("SIGINT", stop);
  process.removeListener("SIGTERM", stop);
}
console.log(
  `Processed ${pending.length}, skipped ${ids.length - pending.length} in ${((performance.now() - start) / 1000).toFixed(2)} seconds`,
);
