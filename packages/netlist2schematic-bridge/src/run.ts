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
import { parseProject } from "@icm/project-protocol";
import { parsePythonJson, sha256 } from "./python-json.js";
import { snapshotDocument, type Direction } from "./snapshot.js";
import { compileSnapshot } from "./profile.js";
import { buildNativePlan } from "./native-plan.js";
import type { applyNativePlan } from "./apply.js";
import { stageEngine, writeJson } from "./stage.js";

type XY = [number, number];
type Segment = [XY, XY];
export interface WirePlan {
  protocolVersion: number;
  result_kind?: string;
  components: {
    engine_id: string;
    instance_id: string;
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

/** @public Read Python wire geometry without losing integral floats in stable IDs. */
export function parseWirePlan(text: string): WirePlan {
  return parsePythonJson(text) as WirePlan;
}

const maxTimeoutMs = 2 ** 31 - 1;

function timeoutMilliseconds(seconds: number): number {
  const milliseconds = seconds * 1000;
  if (milliseconds > maxTimeoutMs)
    throw new Error(`Timeout exceeds Node's maximum of ${maxTimeoutMs} ms`);
  return milliseconds;
}

export async function runBounded(
  command: readonly string[],
  opts: {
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
      let stopped: number | undefined;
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
        done(stopped ?? code ?? (signal === "SIGINT" ? 130 : 1));
      });
    });
  } finally {
    closeSync(fd);
  }
}

type Input =
  | { projectPath: string; project?: never; bytes?: never }
  | { project: CircuitProject; bytes: Uint8Array; projectPath?: never };
type Options = Input & {
  documentId?: string;
  cell?: string;
  engineRoot?: string;
  outDir: string;
  python?: string;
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

interface LayoutReport {
  status: "valid";
  native_project: string;
  native_svg: string;
  validation: ReturnType<typeof applyNativePlan>["report"] & { output: string };
  native_grid: number;
  original_grid: number;
  engine_metrics: WirePlan["metrics"];
  selected_candidate: WirePlan["selected_candidate"];
  routing_stage: string;
  seconds: number;
}
export function planDocument(options: Options) {
  return runDocument(options, false);
}
export function layoutDocument(options: Options) {
  return runDocument(options, true);
}
function runDocument(options: Options, layout: false): Promise<WirePlan>;
function runDocument(options: Options, layout: true): Promise<LayoutReport>;
async function runDocument(
  options: Options,
  layout: boolean,
): Promise<WirePlan | LayoutReport> {
  const {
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
  const started = performance.now();
  const elapsed = (since: number) =>
    Number(((performance.now() - since) / 1000).toFixed(6));
  const steps: {
    stage: string;
    returncode: number;
    seconds: number;
    log: string;
    command: string[];
  }[] = [];
  const report: Record<string, unknown> = {
    format: "auto-canvas-native-adapter-v1",
    status: "running",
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
    seconds: number,
    native = false,
  ) {
    const command = native
      ? [process.execPath, ...args]
      : [interpreter, "-X", "utf8", "-B", ...args];
    const log = join(logs, stage + ".log");
    const start = performance.now();
    // The upstream CLI would start its worker in a second session. Enter
    // its existing worker mode so this supervisor owns the whole group.
    const env: NodeJS.ProcessEnv = { PYTHONHASHSEED: "0" };
    if (stage === "core-flow") env.NETLIST2SCHEMATIC_BUDGET_WORKER = "1";
    // Pin the engine to the definitions staged for this run, whatever the
    // caller's environment says.
    env.ANALOG_CANVAS_ROOT = join(privateDir, "engine", "analog-canvas-main");
    const code = await runBounded(command, {
      cwd: engineRoot,
      signal,
      seconds,
      logFile: log,
      env,
    });
    steps.push({
      stage,
      returncode: code,
      seconds: elapsed(start),
      log,
      command,
    });
    if (code !== 0)
      throw new Error(
        `${stage} failed (exit ${code}); see ${log}\n${existsSync(log) ? readFileSync(log, "utf8").slice(-3500) : ""}`,
      );
  }
  function takeSnapshot() {
    const start = performance.now(),
      stage = "native-snapshot",
      log = join(logs, stage + ".log");
    let returncode = 0;
    try {
      const project =
        options.project ?? parseProject(Buffer.from(bytes).toString("utf8"));
      const cell = options.cell?.toLowerCase();
      const matches =
        cell === undefined
          ? []
          : project.documents.filter(
              (d) =>
                d.name.toLowerCase() === cell ||
                d.netlist?.name.toLowerCase() === cell,
            );
      if (cell !== undefined && matches.length !== 1)
        throw new Error("Cell name is absent or ambiguous");
      const id = options.documentId ?? matches[0]?.id ?? project.topDocumentId;
      const data = snapshotDocument(project, id, bytes, path);
      writeFileSync(
        join(privateDir, "native-snapshot.json"),
        JSON.stringify(data, null, 2) + "\n",
      );
      writeFileSync(
        log,
        JSON.stringify({ status: "valid", documentId: id }) + "\n",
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
    const snapshot = takeSnapshot();
    const profile = compileSnapshot(snapshot);
    const profilePath = join(privateDir, "adapter-profile.json");
    writeJson(profilePath, profile);
    const stage = join(privateDir, "engine"),
      core = join(out, "engine-result");
    const staged = stageEngine(engineRoot, stage, profile);
    report.engine_snapshot = staged;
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
    const wirePath = join(privateDir, "engine-wire-plan.json");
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
    const wire = parseWirePlan(readFileSync(wirePath, "utf8"));
    if (!wire.validation.valid)
      throw new Error("Core layout failed independent verification");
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
      const plan = buildNativePlan(snapshot, profile, wire),
        planPath = join(out, "native-plan.json");
      writeJson(planPath, plan);
      const inputName = options.projectPath
        ? basename(options.projectPath)
        : "project";
      const stem = basename(inputName, extname(inputName)).replace(
        /\.icproj$/u,
        "",
      );
      const native_project = join(out, stem + "-layout.icproj.json"),
        native_svg = join(out, stem + "-layout.svg");
      const source = path ?? join(privateDir, "source.icproj.json");
      if (!path) writeFileSync(source, bytes);
      try {
        await execute(
          "native-apply-and-verify",
          [
            fileURLToPath(new URL("../dist/apply-worker.js", import.meta.url)),
            join(privateDir, "native-snapshot.json"),
            planPath,
            source,
            privateDir,
            native_project,
          ],
          60,
          true,
        );
      } catch (error) {
        const diagnostic = join(privateDir, "native-validation.json");
        if (
          existsSync(diagnostic) &&
          JSON.parse(readFileSync(diagnostic, "utf8")).status === "failed"
        )
          renameSync(diagnostic, join(out, "native-validation.json"));
        throw error;
      }
      const validation: LayoutReport["validation"] = JSON.parse(
        readFileSync(join(privateDir, "native-validation.json"), "utf8"),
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
    if (layoutFields) {
      for (const [file, target] of [
        ["layout.icproj.json", layoutFields.native_project],
        ["layout.svg", layoutFields.native_svg],
        ["native-validation.json", join(out, "native-validation.json")],
      ] as const) {
        renameSync(join(privateDir, file), target);
        published.push(target);
      }
    }
    const summary = {
      status: "valid" as const,
      input_unchanged: true,
      engine_metrics: wire.metrics,
      selected_candidate: wire.selected_candidate,
      routing_stage: wire.routing_stage,
      seconds: elapsed(started),
    };
    Object.assign(
      report,
      summary,
      { validation: wire.validation },
      layoutFields,
    );
    return layoutFields ? { ...report, ...summary, ...layoutFields } : wire;
  } catch (e) {
    for (const file of published) rmSync(file, { force: true });
    if (layout)
      for (const file of [
        "layout.icproj.json",
        "layout.svg",
        "native-validation.json",
      ])
        rmSync(join(privateDir, file), { force: true });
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
