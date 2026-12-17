import { spawn, spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { fileURLToPath } from "node:url";
import type { CircuitProject, Rotation } from "@icm/model";
import { sha256 } from "./python-json.js";
import type { Snapshot, Direction } from "./snapshot.js";
import { compileSnapshot } from "./profile.js";
import { buildNativePlan } from "./native-plan.js";
import type { applyNativePlan, WebTerminalOrder } from "./apply.js";
import { stageEngine, writeJson } from "./stage.js";
import { chooseEditableWire, choosePayloads, parseWirePlan } from "./drafts.js";
import { takeSnapshot } from "./apply-worker.js";
export { parseWirePlan } from "./drafts.js";

export interface DraftProgress {
  version: string;
  structure_rank: number[];
  total_nets: number;
  total_terminals: number;
  connected_terminals: number;
  missing_nets: { net: string; components: number; terminals: number }[];
  discarded_nets: string[];
  kept: string;
  complete: false;
  connected_terminal_fraction: number;
  completed_nets: number;
  remaining_connections: number;
}
type XY = [number, number];
type Segment = [XY, XY];
export interface WirePlan {
  protocolVersion: number;
  result_kind?: string;
  source_hash?: string;
  draft?: DraftProgress;
  components: {
    engine_id: string;
    instance_id: string;
    label?: { x: number; y: number; anchor: "start" | "middle" | "end" };
    position: { x: number; y: number };
    rotation: Rotation;
    mirror: "none" | "horizontal" | "vertical" | "both";
    pins: {
      name: string;
      net: string;
      at: XY;
      direction: Direction;
      escape?: XY;
    }[];
  }[];
  routes: Record<string, Segment[]>;
  power: {
    component_id: string;
    pin: string;
    rail_taps?: { component_id: string; pin: string }[];
    net: string;
    symbol: string;
    anchor: XY;
    origin: XY;
    segments: Segment[];
  }[];
  metrics: Record<string, unknown>;
  validation: { valid: boolean; [key: string]: unknown };
  negativeSymbol: unknown;
  selected_candidate: number | string | null;
  routing_stage: string;
  candidate_pipeline: unknown;
  layout_budget?: unknown;
}

class NativeRefusal extends Error {}

const maxTimeoutMs = 2 ** 31 - 1;

function timeoutMilliseconds(seconds: number): number {
  const milliseconds = seconds * 1000;
  if (milliseconds > maxTimeoutMs)
    throw new Error(`Timeout exceeds Node's maximum of ${maxTimeoutMs} ms`);
  return milliseconds;
}

interface SubprocessHooks {
  onSpawn?: ((pid: number) => void) | undefined;
  onExit?: ((pid: number) => void) | undefined;
}

export async function runBounded(
  command: readonly string[],
  opts: SubprocessHooks & {
    seconds: number;
    signal?: AbortSignal | undefined;
    cwd: string;
    logFile: string;
    env?: NodeJS.ProcessEnv;
  },
): Promise<number> {
  if (opts.signal?.aborted) return 130;
  if (!command[0] || !Number.isFinite(opts.seconds) || opts.seconds <= 0)
    throw new Error("Expected a command and positive timeout");
  const milliseconds = timeoutMilliseconds(opts.seconds);
  const fd = openSync(opts.logFile, "w");
  try {
    const child = spawn(command[0], command.slice(1), {
      cwd: opts.cwd,
      detached: process.platform !== "win32",
      windowsHide: true,
      stdio: ["ignore", fd, fd],
      env: { ...process.env, ...opts.env },
    });
    return await new Promise<number>((done, reject) => {
      const pid = child.pid;
      let stopped: number | undefined;
      let registrationError: unknown;
      const stop = (code: number) => {
        if (stopped !== undefined || child.pid === undefined) return;
        stopped = code;
        try {
          if (process.platform === "win32") {
            const systemRoot = process.env.SystemRoot;
            const result =
              systemRoot &&
              spawnSync(
                join(systemRoot, "System32", "taskkill.exe"),
                ["/PID", String(child.pid), "/T", "/F"],
                { stdio: "ignore", windowsHide: true, timeout: 1000 },
              );
            if (!result || result.status !== 0) child.kill("SIGKILL");
          } else process.kill(-child.pid, "SIGKILL");
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "ESRCH") reject(e);
        }
      };
      const abort = () => stop(130);
      const timer = setTimeout(() => stop(124), milliseconds);
      opts.signal?.addEventListener("abort", abort, { once: true });
      child.once("error", reject);
      child.once("close", (code, signal) => {
        clearTimeout(timer);
        opts.signal?.removeEventListener("abort", abort);
        try {
          if (pid !== undefined) opts.onExit?.(pid);
        } catch (error) {
          reject(error);
          return;
        }
        if (registrationError) reject(registrationError);
        else done(stopped ?? code ?? (signal === "SIGINT" ? 130 : 1));
      });
      try {
        if (pid !== undefined) opts.onSpawn?.(pid);
      } catch (error) {
        registrationError = error;
        stop(1);
      }
    });
  } finally {
    closeSync(fd);
  }
}

type Input =
  | { projectPath: string; project?: never; bytes?: never }
  | { project: CircuitProject; bytes: Uint8Array; projectPath?: never };
export type ResultPolicy = "complete" | "editable";
export type LayoutBudget = "legacy" | "adaptive";
export type LayoutOptions = Input &
  SubprocessHooks & {
    resultPolicy?: ResultPolicy;
    totalSeconds?: number;
    layoutBudget?: LayoutBudget;
    documentId?: string;
    cell?: string;
    engineRoot?: string;
    outDir: string;
    python?: string;
    /** Presentation edits the editor will prepend to the native transaction. */
    reservedEdits?: number;
    /** Only native replay needs the editor's original Base Net member order. */
    webTerminalOrder?: WebTerminalOrder;
    engineSeconds?: number;
    iterations?: number;
    seed?: number;
    signal?: AbortSignal;
  };
const root = fileURLToPath(new URL("../../../", import.meta.url));

function outputPath(path: string): string {
  if (existsSync(path)) return realpathSync(path);
  const parent = dirname(path);
  return join(outputPath(parent), relative(parent, path));
}

export interface LayoutReport {
  status: "valid" | "editable_draft";
  complete: boolean;
  draft: DraftProgress | null;
  draft_metrics: WirePlan["metrics"] | null;
  result_policy: ResultPolicy;
  layout_budget?: unknown;
  layout_budget_policy?: LayoutBudget;
  budget?: { total_seconds: number; includes: string };
  native_project: string;
  native_svg: string;
  validation: ReturnType<typeof applyNativePlan>["report"] & { output: string };
  native_grid: number;
  original_grid: number;
  engine_metrics: WirePlan["metrics"] | null;
  selected_candidate: WirePlan["selected_candidate"];
  routing_stage: string;
  seconds: number;
}
export function planDocument(options: LayoutOptions) {
  return runDocument(options, false);
}
export function layoutDocument(options: LayoutOptions) {
  return runDocument(options, true);
}
function runDocument(options: LayoutOptions, layout: false): Promise<WirePlan>;
function runDocument(
  options: LayoutOptions,
  layout: true,
): Promise<LayoutReport>;
async function runDocument(
  options: LayoutOptions,
  layout: boolean,
): Promise<WirePlan | LayoutReport> {
  const started = performance.now();
  const {
    resultPolicy = "complete",
    totalSeconds = 300,
    layoutBudget = "legacy",
    engineSeconds = 720,
    iterations = 20000,
    seed = 20261029,
    python = process.env.AUTO_CANVAS_N2S_PYTHON || "python3",
    signal,
  } = options;
  if (
    !Number.isFinite(engineSeconds) ||
    engineSeconds <= 0 ||
    !Number.isSafeInteger(iterations) ||
    iterations < 0 ||
    !Number.isSafeInteger(seed)
  )
    throw new Error(
      "Engine budget must be positive, iterations nonnegative and seed an integer",
    );
  if (resultPolicy !== "complete" && resultPolicy !== "editable")
    throw new Error("Unknown result policy");
  if (layoutBudget !== "legacy" && layoutBudget !== "adaptive")
    throw new Error("Unknown layout budget policy");
  const editable = resultPolicy === "editable";
  if (editable && !layout)
    throw new Error("The editable result policy requires layout");
  if (!editable && layoutBudget === "adaptive")
    throw new Error(
      "Adaptive layout budget requires the editable result policy",
    );
  // Editable mode runs the same engine under an end-to-end request deadline.
  if (editable && options.engineSeconds !== undefined)
    throw new Error(
      "The editable result policy takes totalSeconds, not engineSeconds",
    );
  if (editable && !(Number.isFinite(totalSeconds) && totalSeconds > 0))
    throw new Error("Editable total time budget must be positive and finite");
  const remaining = (reserve: number) =>
    Math.max(0, totalSeconds - (performance.now() - started) / 1000 - reserve);
  const engineTimeout = engineSeconds + 10;
  timeoutMilliseconds(engineTimeout);
  const interpreter =
    python.includes("/") || python.includes(sep) ? resolve(python) : python;
  if (options.cell !== undefined && options.documentId !== undefined)
    throw new Error("Choose either cell or document ID");
  const out = outputPath(resolve(options.outDir));
  const path =
    options.projectPath === undefined
      ? undefined
      : realpathSync(options.projectPath);
  if (path) {
    const rel = relative(out, path);
    if (rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel))
      throw new Error(
        "Output must be separate from the input project directory",
      );
  }
  if (existsSync(out) && readdirSync(out).length)
    throw new Error(
      "Choose an empty output directory; existing results are preserved",
    );
  const bytes = options.bytes ?? readFileSync(options.projectPath);
  const inputHash = sha256(bytes);
  const inputUnchanged = () =>
    path
      ? existsSync(path) && sha256(readFileSync(path)) === inputHash
      : sha256(bytes) === inputHash;
  const engineRoot = realpathSync(
    options.engineRoot ?? join(root, "engines/netlist2schematic"),
  );
  const privateDir = join(out, "private"),
    logs = join(out, "logs");
  mkdirSync(out, { recursive: true });
  mkdirSync(privateDir);
  mkdirSync(logs);
  const elapsed = (since: number) =>
    Number(((performance.now() - since) / 1000).toFixed(6));
  const steps: {
    stage: string;
    returncode: number;
    seconds: number;
    log: string;
    command: string[];
  }[] = [];
  const policyFields = editable
    ? {
        result_policy: resultPolicy,
        layout_budget_policy: layoutBudget,
        budget: {
          total_seconds: totalSeconds,
          includes: "snapshot_candidates_export_and_native_validation",
        },
      }
    : {};
  const report: Record<string, unknown> = {
    format: "auto-canvas-native-adapter-v1",
    status: "running",
    ...policyFields,
    source: path ?? "<memory>",
    source_sha256: inputHash,
    target_root: resolve(root),
    engine_root: engineRoot,
    output_dir: out,
    steps,
    target_checkout_modified: false,
    core_source_modified: false,
  };
  async function execute(
    stage: string,
    args: string[],
    cap: number,
    { native = false, reserve = 0, allowTimeout = false, logSuffix = "" } = {},
  ) {
    const seconds = editable ? Math.min(cap, remaining(reserve)) : cap;
    if (seconds <= 0)
      throw new Error(
        "Editable result total time budget exhausted before " + stage,
      );
    const command = native
      ? [process.execPath, ...args]
      : [interpreter, "-X", "utf8", "-B", ...args];
    const log = join(logs, stage + logSuffix + ".log");
    const start = performance.now();
    // The upstream CLI would start its worker in a second session. Enter
    // its existing worker mode so this supervisor owns the whole group.
    const env: NodeJS.ProcessEnv = { PYTHONHASHSEED: "0" };
    if (!editable && stage === "core-flow")
      env.NETLIST2SCHEMATIC_BUDGET_WORKER = "1";
    // Pin the engine to the definitions staged for this run, whatever the
    // caller's environment says.
    env.ANALOG_CANVAS_ROOT = join(privateDir, "engine", "analog-canvas-main");
    const code = await runBounded(command, {
      cwd: engineRoot,
      onSpawn: options.onSpawn,
      onExit: options.onExit,
      signal,
      seconds,
      logFile: log,
      env,
    });
    steps.push({
      stage,
      returncode: code,
      ...(editable ? { allocated_seconds: seconds } : {}),
      seconds: elapsed(start),
      log,
      command,
    });
    if (code !== 0 && !(allowTimeout && code === 124)) {
      const summary = join(out, "engine-result/editable-engine-report.json");
      if (
        editable &&
        stage === "core-flow" &&
        !signal?.aborted &&
        existsSync(summary)
      ) {
        const failure = JSON.parse(readFileSync(summary, "utf8"));
        if (failure.status === "failed" && failure.message)
          throw new Error(failure.message);
      }
      const output = existsSync(log) ? readFileSync(log, "utf8") : "";
      const detail = editable
        ? output.slice(-2200)
        : `see ${log}\n${output.slice(-3500)}`;
      const message = `${stage} failed (exit ${code}); ${detail}`;
      if (stage === "native-apply-and-verify" && (code === 1 || code === 124))
        throw new NativeRefusal(message);
      throw new Error(message);
    }
    return code;
  }
  const worker = fileURLToPath(
    new URL("../dist/apply-worker.js", import.meta.url),
  );
  const source = path ?? join(privateDir, "source.icproj.json");
  const snapshotPath = join(privateDir, "native-snapshot.json");
  async function snapshotForRun(): Promise<Snapshot> {
    if (editable) {
      if (!path) writeFileSync(source, bytes);
      const supplied = join(privateDir, "supplied-project.json");
      if (options.project)
        writeFileSync(supplied, JSON.stringify(options.project));
      await execute(
        "native-snapshot",
        [
          worker,
          "--snapshot",
          source,
          snapshotPath,
          JSON.stringify({
            path,
            cell: options.cell,
            documentId: options.documentId,
          }),
          ...(options.project ? [supplied] : []),
        ],
        20,
        { native: true, reserve: Math.min(40, totalSeconds * 0.2) },
      );
      const snapshot: Snapshot = JSON.parse(readFileSync(snapshotPath, "utf8"));
      if (snapshot.source.sha256 !== inputHash)
        throw new Error("Input native project changed during the run");
      return snapshot;
    }
    const start = performance.now(),
      stage = "native-snapshot",
      log = join(logs, stage + ".log");
    let returncode = 0;
    try {
      const data = takeSnapshot(bytes, options, path, options.project);
      writeFileSync(
        join(privateDir, "native-snapshot.json"),
        JSON.stringify(data, null, 2) + "\n",
      );
      writeFileSync(
        log,
        JSON.stringify({ status: "valid", documentId: data.documentId }) + "\n",
      );
      return data;
    } catch (e) {
      returncode = 1;
      writeFileSync(log, String(e) + "\n");
      throw e;
    } finally {
      steps.push({
        stage,
        returncode,
        seconds: elapsed(start),
        log,
        command: [],
      });
    }
  }
  const published: string[] = [];
  try {
    const snapshot = await snapshotForRun();
    const profile = compileSnapshot(snapshot);
    const profilePath = join(privateDir, "adapter-profile.json");
    writeJson(profilePath, profile);
    const stage = join(privateDir, "engine"),
      core = join(out, "engine-result");
    const staged = stageEngine(engineRoot, stage, profile);
    report.engine_snapshot = staged;
    const wirePath = join(privateDir, "engine-wire-plan.json");
    let wire: WirePlan;
    if (editable) {
      const finishing = Math.min(40, Math.max(4, totalSeconds * 0.15));
      const seconds = Math.min(240, remaining(finishing));
      if (seconds <= 0)
        throw new Error("No time remains for either primary candidate");
      const exit = await execute(
        "core-flow",
        [
          fileURLToPath(new URL("../python/engine_runner.py", import.meta.url)),
          "--engine-root",
          stage,
          "--profile",
          profilePath,
          "--out-dir",
          core,
          "--seconds",
          String(seconds),
          "--iterations",
          String(iterations),
          "--seed",
          String(seed),
          "--layout-budget",
          layoutBudget,
        ],
        seconds + 1,
        { reserve: Math.max(2, finishing - 1), allowTimeout: true },
      );
      wire = chooseEditableWire(core, inputHash, {
        web: options.webTerminalOrder !== undefined,
        interrupted: exit === 124,
      });
      if (options.webTerminalOrder) {
        report.engine_selection = {
          candidate: wire.selected_candidate,
          kind: wire.result_kind,
          port_strategy: "original",
        };
      }
      writeJson(wirePath, wire);
    } else {
      await execute(
        "core-flow",
        [
          join(stage, "run_flow.py"),
          join(stage, "layout-input.cir"),
          "--out-dir",
          core,
          "--iterations",
          String(iterations),
          "--seed",
          String(seed),
          "--time-seconds",
          String(engineSeconds),
          "--formal-output",
          "off",
        ],
        engineTimeout,
      );
      await execute(
        "core-geometry",
        [
          fileURLToPath(new URL("../python/engine_export.py", import.meta.url)),
          "--engine-root",
          stage,
          "--placement",
          join(core, "layout-input-placement.json"),
          "--profile",
          profilePath,
          "--output",
          wirePath,
        ],
        30,
      );
      wire = parseWirePlan(readFileSync(wirePath, "utf8"));
      if (!wire.validation.valid)
        throw new Error("Core layout failed independent verification");
    }
    let verifiedDir = privateDir;
    let layoutFields:
      | Pick<
          LayoutReport,
          | "native_project"
          | "native_svg"
          | "validation"
          | "native_grid"
          | "original_grid"
        >
      | undefined;
    if (layout) {
      const inputName = options.projectPath
        ? basename(options.projectPath)
        : "project";
      const stem = basename(inputName, extname(inputName)).replace(
        /\.icproj$/u,
        "",
      );
      const native_project = join(out, stem + "-layout.icproj.json"),
        native_svg = join(out, stem + "-layout.svg");
      if (!path && !editable) writeFileSync(source, bytes);
      const planPath = join(out, "native-plan.json");
      if (options.webTerminalOrder)
        writeFileSync(
          join(privateDir, "web-terminal-order.json"),
          JSON.stringify(options.webTerminalOrder),
        );
      async function verify(
        candidate: WirePlan,
        destination: string,
        candidatePlan: string,
        reseatSignalPorts = false,
      ) {
        let plan;
        try {
          plan = buildNativePlan(snapshot, profile, candidate, {
            allowDraft: editable,
            reseatSignalPorts,
          });
        } catch (error) {
          if (error instanceof Error)
            throw new NativeRefusal(error.message, { cause: error });
          throw error;
        }
        writeJson(candidatePlan, plan);
        await execute(
          "native-apply-and-verify",
          [
            worker,
            snapshotPath,
            candidatePlan,
            source,
            destination,
            native_project,
            ...(options.webTerminalOrder ? ["--web-terminal-order"] : []),
            ...(options.reservedEdits
              ? [`--reserved-edits=${options.reservedEdits}`]
              : []),
            ...(candidate.result_kind === "editable_draft"
              ? ["--allow-draft"]
              : []),
          ],
          60,
          {
            native: true,
            reserve: 1,
            logSuffix: reseatSignalPorts
              ? "-ports"
              : destination === privateDir
                ? ""
                : "-alternate",
          },
        );
        if (plan.junctionGridFallback) {
          const validation = JSON.parse(
            readFileSync(join(destination, "native-validation.json"), "utf8"),
          );
          const { junctionGridFallback, ...preferred } = plan;
          plan = validation.usedJunctionGridFallback
            ? junctionGridFallback
            : preferred;
          writeJson(candidatePlan, plan);
        }
        return plan;
      }
      let plan;
      try {
        plan = await verify(wire, privateDir, planPath);
      } catch (first) {
        // The first diagnostic is published only with the first refusal, so a
        // later failure after a verified alternate is not masked by it.
        const refuse = () => {
          const diagnostic = join(privateDir, "native-validation.json");
          if (
            existsSync(diagnostic) &&
            JSON.parse(readFileSync(diagnostic, "utf8")).status === "failed"
          )
            renameSync(diagnostic, join(out, "native-validation.json"));
          return first;
        };
        if (
          !(first instanceof NativeRefusal) ||
          !editable ||
          signal?.aborted ||
          !remaining(1)
        )
          throw refuse();
        // A web request owns one immutable engine result. Only the leads
        // added by the editor can be planned again. Non-web callers keep
        // their existing editable checkpoint recovery policy.
        const retryPorts = options.webTerminalOrder !== undefined;
        if (retryPorts && !profile.ports.length) throw refuse();
        const alternate = retryPorts
          ? wire
          : choosePayloads(core, inputHash, wire);
        if (!alternate || !remaining(1)) throw refuse();
        verifiedDir = join(privateDir, "alternate");
        mkdirSync(verifiedDir);
        const alternatePlan = join(verifiedDir, "native-plan.json");
        try {
          plan = await verify(
            alternate,
            verifiedDir,
            alternatePlan,
            retryPorts,
          );
        } catch (error) {
          if (
            error instanceof NativeRefusal ||
            (!signal?.aborted && !remaining(1))
          )
            throw refuse();
          throw error;
        }
        if (!retryPorts) {
          wire = alternate;
          writeJson(wirePath, wire);
        }
        renameSync(alternatePlan, planPath);
      }
      // Both the inner lead search and the outer worker retry can reseat.
      // Read the actual verified plan, including junction-grid fallback.
      if (options.webTerminalOrder && plan.reseatedSignalPorts) {
        report.engine_selection = {
          candidate: wire.selected_candidate,
          kind: wire.result_kind,
          port_strategy: "reseated",
        };
      }
      const validation: LayoutReport["validation"] = JSON.parse(
        readFileSync(join(verifiedDir, "native-validation.json"), "utf8"),
      );
      layoutFields = {
        native_project,
        native_svg,
        validation,
        native_grid: plan.nativeGrid,
        original_grid: plan.originalGrid,
      };
    }
    if (!inputUnchanged())
      throw new Error("Input native project changed during the run");
    for (const [file, hash] of Object.entries(staged.source_sha256)) {
      if (sha256(readFileSync(join(stage, file))) !== hash)
        throw new Error("Staged core source changed during the run");
    }
    if (editable && remaining(0) <= 0)
      throw new Error(
        "Editable result total time budget exhausted before publication",
      );
    if (layoutFields) {
      for (const [file, target] of [
        ["layout.icproj.json", layoutFields.native_project],
        ["layout.svg", layoutFields.native_svg],
        ["native-validation.json", join(out, "native-validation.json")],
      ] as const) {
        renameSync(join(verifiedDir, file), target);
        published.push(target);
      }
    }
    const draft = wire.result_kind === "editable_draft";
    const summary = {
      status: layoutFields?.validation.status ?? ("valid" as const),
      input_unchanged: true,
      engine_metrics: draft ? null : wire.metrics,
      selected_candidate: wire.selected_candidate,
      routing_stage: wire.routing_stage,
      seconds: elapsed(started),
    };
    const outcome = {
      complete: !draft,
      draft: wire.draft ?? null,
      draft_metrics: draft ? wire.metrics : null,
      result_policy: resultPolicy,
    };
    Object.assign(
      report,
      summary,
      { validation: wire.validation },
      layoutFields,
      editable ? { ...outcome, layout_budget: wire.layout_budget ?? null } : {},
    );
    return layoutFields
      ? { ...report, ...policyFields, ...summary, ...layoutFields, ...outcome }
      : wire;
  } catch (e) {
    for (const file of published) rmSync(file, { force: true });
    if (layout) {
      rmSync(join(privateDir, "alternate"), { recursive: true, force: true });
      for (const file of [
        "layout.icproj.json",
        "layout.svg",
        "native-validation.json",
      ])
        rmSync(join(privateDir, file), { force: true });
    }
    Object.assign(report, {
      status: "failed",
      message: e instanceof Error ? e.message : String(e),
      input_unchanged: inputUnchanged(),
    });
    throw e;
  } finally {
    report.seconds ??= elapsed(started);
    try {
      writeJson(join(out, "adapter-report.json"), report);
    } catch (error) {
      for (const file of published) rmSync(file, { force: true });
      throw error;
    }
  }
}
