import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { readdir, rm, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve, sep } from "node:path";
import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";

const prefix = "/api/netlist2schematic";
const jobIdPattern = /^[0-9a-f]{32}$/u;
const leaseSeconds = 8;
const totalSeconds = 300;
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

class JobRequestError extends Error {
  constructor(
    readonly status: 400 | 429 | 503,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function validateRequest(value: unknown) {
  const invalid = (message: string): never => {
    throw new JobRequestError(400, "invalid-request", message);
  };
  if (!record(value) || value.type !== "plan")
    return invalid("Expected an Auto Layout plan request");
  const { project, documentIds, runId } = value;
  if (typeof runId !== "number" || !Number.isSafeInteger(runId) || runId < 0)
    return invalid("runId must be a nonnegative integer");
  if (!record(project) || !Array.isArray(project.documents))
    return invalid("A native in-memory Project is required");
  if (
    !Array.isArray(documentIds) ||
    !documentIds.length ||
    documentIds.length > 32 ||
    !documentIds.every(
      (id) =>
        typeof id === "string" &&
        id.length > 0 &&
        id.length <= 400 &&
        [...id].length <= 200,
    ) ||
    new Set(documentIds).size !== documentIds.length
  )
    return invalid("Choose 1 to 32 distinct Documents");
  const known = new Set(project.documents.filter(record).map((d) => d.id));
  if (documentIds.some((id) => !known.has(id)))
    return invalid("Requested Document is absent from the Project");
  return { type: "plan", runId, project, documentIds };
}

type Worker = {
  done: Promise<void>;
  kill: (signal: "SIGTERM" | "SIGKILL") => void;
};
type Runner = (directory: string) => Worker;
type Status = "queued" | "running" | "succeeded" | "failed" | "cancelled";
interface Job {
  id: string;
  directory: string;
  owner: string;
  runId: number;
  cells: number;
  cell: number;
  stage: string;
  status: Status;
  touched: number;
  started?: number;
  finished?: number;
  message?: string;
  results?: { resultKind?: string }[];
}

function checkoutRunner(env: NodeJS.ProcessEnv): Runner | string {
  let python = env.AUTO_CANVAS_N2S_PYTHON;
  if (!python) return "AUTO_CANVAS_N2S_PYTHON is unset";
  if (python.includes("/") || python.includes(sep)) python = resolve(python);
  // Resolve the workspace package's own export; the offline bundle has no checkout.
  const require = createRequire(
    new URL(
      "../../../packages/netlist2schematic-bridge/package.json",
      import.meta.url,
    ),
  );
  let entry: string;
  try {
    entry = join(
      dirname(require.resolve("@icm/netlist2schematic-bridge")),
      "../dist/web-job.js",
    );
    if (!existsSync(entry)) return "The built bridge worker is missing";
  } catch {
    return "The built bridge worker is missing";
  }
  if (
    spawnSync(python, ["-B", "-c", "import networkx"], {
      timeout: 5000,
      stdio: "ignore",
    }).status !== 0
  )
    return "The configured Python interpreter cannot import networkx";
  return (directory) => {
    const file = openSync(join(directory, "worker.log"), "w");
    try {
      const child = spawn(process.execPath, [entry, directory], {
        detached: true,
        env: { ...process.env, ...env, AUTO_CANVAS_N2S_PYTHON: python },
        stdio:
          process.platform === "win32"
            ? ["ignore", file, file, "ipc"]
            : ["ignore", file, file],
      });
      const done = new Promise<void>((accept, reject) => {
        child.once("error", reject);
        child.once("close", (code, signal) => {
          if (code === 0) accept();
          else {
            let message = "Worker exited: " + (signal ?? code);
            try {
              message =
                readFileSync(join(directory, "worker.log"), "utf8")
                  .trim()
                  .slice(-2000) || message;
            } catch {
              // The log may have become unavailable during the run.
            }
            reject(new Error(message));
          }
        });
      });
      return {
        done,
        kill(signal) {
          if (!child.pid) return;
          try {
            if (process.platform !== "win32") process.kill(-child.pid, signal);
            else if (signal === "SIGTERM") {
              // Windows terminates Node immediately on child.kill("SIGTERM").
              // Let the bridge abort and reap its Python tree first.
              if (child.connected) child.send("abort", () => {});
            } else {
              const root = process.env.SystemRoot;
              const killed =
                root &&
                spawnSync(
                  join(root, "System32", "taskkill.exe"),
                  ["/PID", String(child.pid), "/T", "/F"],
                  { stdio: "ignore", timeout: 1000 },
                );
              if (!killed || killed.status !== 0) child.kill("SIGKILL");
            }
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
          }
        },
      };
    } finally {
      closeSync(file);
    }
  };
}

export class Netlist2schematicJobs {
  private readonly jobs = new Map<string, Job>();
  private readonly root: string;
  private readonly runner: Runner | string;
  private readonly now: () => number;
  private readonly timer?: NodeJS.Timeout;
  private active?: {
    job: Job;
    worker: Worker;
    settled: Promise<void>;
    escalation?: NodeJS.Timeout;
  };
  private stopping = false;
  private pruning = Promise.resolve();

  constructor({
    env = process.env,
    runner,
    now = () => performance.now(),
  }: { env?: NodeJS.ProcessEnv; runner?: Runner; now?: () => number } = {}) {
    this.root = resolve(
      env.AUTO_CANVAS_N2S_JOBS_ROOT || ".local/netlist2schematic-jobs",
    );
    this.now = now;
    this.runner = runner ?? checkoutRunner(env);
    if (typeof this.runner === "function")
      this.timer = setInterval(() => this.expire(), 250).unref();
  }

  health() {
    const reason = this.stopping
      ? "The layout service is stopping"
      : typeof this.runner === "string"
        ? this.runner
        : undefined;
    return {
      available: !reason,
      ...(reason ? { reason } : {}),
      running: this.active ? 1 : 0,
      unfinished: [...this.jobs.values()].filter(
        (j) => j.finished === undefined,
      ).length,
      leaseSeconds,
      totalSeconds,
      layoutBudgetPolicy: "adaptive",
    };
  }

  submit(owner: string, payload: unknown) {
    const { reason } = this.health();
    if (reason)
      throw new JobRequestError(503, "netlist2schematic-unavailable", reason);
    const request = validateRequest(payload);
    const unfinished = [...this.jobs.values()].filter(
      (j) => j.finished === undefined,
    );
    if (
      unfinished.length >= 4 ||
      unfinished.filter((j) => j.owner === owner).length >= 2
    )
      throw new JobRequestError(
        429,
        "queue-full",
        "The local layout queue is full; wait or cancel an existing run",
      );
    const id = randomUUID().replaceAll("-", "");
    const directory = join(this.root, id);
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    mkdirSync(directory, { mode: 0o700 });
    writeFileSync(
      join(directory, "worker-request.json"),
      JSON.stringify(request),
    );
    const job: Job = {
      id,
      directory,
      owner,
      runId: request.runId,
      cells: request.documentIds.length,
      cell: 1,
      status: "queued",
      stage: "queued",
      touched: this.now(),
    };
    this.jobs.set(id, job);
    this.pruning = this.pruning
      .then(() => this.prune())
      .catch((error) =>
        console.error("Layout directory pruning failed", error),
      );
    const view = this.view(job);
    this.startNext();
    return view;
  }

  private async prune() {
    const entries = (await readdir(this.root, { withFileTypes: true })).filter(
      (d) => d.isDirectory() && jobIdPattern.test(d.name),
    );
    if (entries.length <= 200) return;
    const dated = await Promise.all(
      entries.map(async (d) => ({
        id: d.name,
        time: (await stat(join(this.root, d.name))).mtimeMs,
      })),
    );
    dated.sort((a, b) => b.time - a.time);
    for (const { id } of dated.slice(200)) {
      if (this.active?.job.id === id || this.jobs.get(id)?.status === "queued")
        continue;
      await rm(join(this.root, id), { recursive: true, force: true });
    }
  }

  private startNext() {
    if (this.active || this.stopping || typeof this.runner !== "function")
      return;
    this.expire();
    const job = [...this.jobs.values()].find((j) => j.status === "queued");
    if (!job) return;
    job.started = this.now();
    job.status = "running";
    job.stage = "native-input";
    try {
      const worker = this.runner(job.directory);
      const settled = worker.done
        .then(() => {
          if (job.finished !== undefined) return;
          this.progress(job);
          job.results = JSON.parse(
            readFileSync(join(job.directory, "results.json"), "utf8"),
          );
          job.stage = job.results!.some(
            (item) => item.resultKind === "editable_draft",
          )
            ? "draft_ready"
            : "verified";
          this.finish(job, "succeeded");
        })
        .catch((error) => {
          if (job.finished === undefined)
            this.finish(job, "failed", String(error).slice(-2000));
        })
        .finally(() => {
          clearTimeout(this.active?.escalation);
          delete this.active;
          this.startNext();
        });
      this.active = { job, worker, settled };
    } catch (error) {
      this.finish(job, "failed", String(error));
      this.startNext();
    }
  }

  private progress(job: Job) {
    if (job.status !== "running") return;
    try {
      const progress = JSON.parse(
        readFileSync(join(job.directory, "progress.json"), "utf8"),
      );
      job.cell = progress.cell;
      job.stage = progress.stage;
    } catch {
      // Progress is advisory. Keep the last view if the worker has no update.
    }
  }

  private view(job: Job) {
    return {
      jobId: job.id,
      status: job.status,
      stage: job.stage,
      runId: job.runId,
      leaseSeconds,
      totalSeconds,
      executionSeconds:
        job.started === undefined
          ? 0
          : ((job.finished ?? this.now()) - job.started) / 1000,
      progress: { cell: job.cell, cells: job.cells, evaluations: 0, budget: 0 },
      ...(job.status === "succeeded" && { results: job.results }),
      ...(job.message && { message: job.message }),
    };
  }

  private finish(job: Job, status: Status, message?: string) {
    if (status !== "succeeded") this.progress(job);
    job.finished = this.now();
    job.status = status;
    if (message) job.message = message;
    try {
      writeFileSync(
        join(job.directory, "web-job.json"),
        JSON.stringify(this.view(job)),
      );
    } catch (error) {
      console.error("Saving layout job view failed", error);
    }
    const finished = [...this.jobs.values()]
      .filter((j) => j.finished !== undefined)
      .sort((a, b) => a.finished! - b.finished!);
    for (const old of finished.slice(0, -60)) this.jobs.delete(old.id);
  }

  private stop(job: Job, reason: string) {
    if (job.finished !== undefined) return;
    const active = this.active;
    if (active?.job === job) {
      active.worker.kill("SIGTERM");
      active.escalation = setTimeout(
        () => active.worker.kill("SIGKILL"),
        10_000,
      ).unref();
    }
    this.finish(job, "cancelled", reason);
  }

  private expire() {
    const now = this.now();
    for (const job of this.jobs.values()) {
      if (job.finished !== undefined) continue;
      if (now - job.touched >= leaseSeconds * 1000)
        this.stop(job, "Editor disconnected or cancelled; lease expired");
      else if (
        job.started !== undefined &&
        now - job.started >= (totalSeconds + 30) * 1000
      )
        this.stop(job, "Layout service hard deadline exceeded");
    }
  }

  get(owner: string, id: string) {
    this.expire();
    const job = this.jobs.get(id);
    if (!job || job.owner !== owner) return undefined;
    job.touched = this.now();
    this.progress(job);
    return this.view(job);
  }
  cancel(owner: string, id: string) {
    const job = this.jobs.get(id);
    if (!job || job.owner !== owner) return undefined;
    this.stop(job, "Cancelled by the editor");
    return this.view(job);
  }
  async close() {
    this.stopping = true;
    clearInterval(this.timer);
    for (const job of this.jobs.values())
      this.stop(job, "Layout service stopped");
    await Promise.all([this.active?.settled, this.pruning]);
  }
}

export function registerNetlist2schematicJobs(
  app: Hono,
  manager: Netlist2schematicJobs,
  userOf: (c: Context) => string,
  publicOrigin?: string,
) {
  app.use(prefix + "/*", async (c, next) => {
    c.header("Cache-Control", "private, no-store");
    const origin = c.req.header("Origin");
    if (
      c.req.header("Sec-Fetch-Site") === "cross-site" ||
      (origin && origin !== (publicOrigin ?? new URL(c.req.url).origin))
    )
      return c.json({ error: "forbidden" }, 403);
    await next();
  });
  app.get(prefix + "/health", (c) => {
    const health = manager.health();
    return c.json(
      health.available
        ? health
        : { ...health, error: "netlist2schematic-unavailable" },
      health.available ? 200 : 503,
    );
  });
  app.use(prefix + "/*", async (c, next) => {
    if (!manager.health().available)
      return c.json({ error: "netlist2schematic-unavailable" }, 503);
    await next();
  });
  app.post(
    prefix + "/jobs",
    bodyLimit({
      maxSize: 32 * 1024 * 1024,
      onError: (c) => c.json({ error: "too-large" }, 413),
    }),
    async (c) => {
      const payload: unknown = await c.req.json().catch(() => null);
      try {
        return c.json(manager.submit(userOf(c), payload), 202);
      } catch (error) {
        if (error instanceof JobRequestError)
          return c.json(
            { error: error.code, message: error.message },
            error.status,
          );
        throw error;
      }
    },
  );
  for (const method of ["GET", "DELETE"])
    app.on(method, prefix + "/jobs/:id", (c) => {
      const id = c.req.param("id")!;
      const view =
        jobIdPattern.test(id) &&
        (method === "GET"
          ? manager.get(userOf(c), id)
          : manager.cancel(userOf(c), id));
      return view ? c.json(view) : c.json({ error: "not-found" }, 404);
    });
}
