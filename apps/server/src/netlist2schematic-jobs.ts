import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { lstat, readdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve, sep } from "node:path";
import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";

const prefix = "/api/netlist2schematic";
const jobIdPattern = /^[0-9a-f]{32}$/u;
const leaseSeconds = 8;
const totalSeconds = 300;
const hardDeadlineMs = (totalSeconds + 30) * 1000;
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

class JobRequestError extends Error {
  constructor(
    readonly status: 400 | 429 | 503 | 507,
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
  const { project, documentIds, runId, presentation } = value;
  if (presentation !== undefined && presentation !== "netlist")
    return invalid('presentation must be "netlist"');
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
  return { type: "plan", runId, project, documentIds, presentation };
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
  estimatedBytes: number;
  cell: number;
  stage: string;
  status: Status;
  touched: number;
  started?: number;
  finished?: number;
  message?: string;
  results?: { resultKind?: string }[];
}

function workerEntry() {
  const packaged = resolve(
    import.meta.dirname,
    "../../../packages/netlist2schematic-bridge/dist/notebook-web-job.js",
  );
  if (existsSync(packaged)) return packaged;

  const require = createRequire(
    new URL(
      "../../../packages/netlist2schematic-bridge/package.json",
      import.meta.url,
    ),
  );
  try {
    const entry = join(
      dirname(require.resolve("@icm/netlist2schematic-bridge")),
      "../dist/web-job.js",
    );
    return existsSync(entry) ? entry : undefined;
  } catch {
    return undefined;
  }
}

function checkoutRunner(env: NodeJS.ProcessEnv): Runner | string {
  let python = env.AUTO_CANVAS_N2S_PYTHON;
  if (!python) return "AUTO_CANVAS_N2S_PYTHON is unset";
  if (python.includes("/") || python.includes(sep)) python = resolve(python);
  const entry = workerEntry();
  if (!entry) return "The built bridge worker is missing";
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

// The active worker can rename progress files or remove intermediates during a scan.
async function measuredEntry(
  path: string,
): Promise<{ bytes: number; directory: boolean; time: number }> {
  try {
    const info = await lstat(path);
    if (!info.isDirectory())
      return { bytes: info.size, directory: false, time: info.mtimeMs };
    let bytes = 0;
    for (const name of await readdir(path))
      bytes += (await measuredEntry(join(path, name))).bytes;
    return { bytes, directory: true, time: info.mtimeMs };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return { bytes: 0, directory: false, time: 0 };
  }
}

function engineReservation() {
  const root = resolve(
    import.meta.dirname,
    "../../../engines/netlist2schematic",
  );
  let bytes = 0;
  for (const entry of readdirSync(root, {
    recursive: true,
    withFileTypes: true,
  }))
    if (!entry.isDirectory())
      bytes += lstatSync(join(entry.parentPath, entry.name)).size;
  return Math.max(16 * 1024 ** 2, 3 * bytes);
}

function lockOwner(path: string): number | undefined {
  try {
    const { pid } = JSON.parse(readFileSync(path, "utf8"));
    if (Number.isSafeInteger(pid) && pid > 0) return pid;
    throw new Error("Invalid layout job root lock");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return undefined;
  }
}

function claimLock(path: string): void {
  for (;;) {
    try {
      writeFileSync(path, JSON.stringify({ pid: process.pid }), {
        flag: "wx",
        mode: 0o600,
      });
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    const pid = lockOwner(path);
    if (pid === undefined) continue;
    if (pidAlive(pid))
      throw new Error("Layout job root is in use by process " + pid);
    // Only one contender may unlink a dead owner's lock. Recheck after taking
    // the recovery lock in case another server already replaced that owner.
    const recovery = path + ".recovery";
    claimLock(recovery);
    try {
      if (lockOwner(path) === pid) unlinkSync(path);
    } finally {
      unlinkSync(recovery);
    }
  }
}

function pidAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EPERM") return true;
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
}

function killRecordedGroups(directory: string) {
  if (process.platform === "win32") return;
  let groups: unknown;
  try {
    groups = JSON.parse(
      readFileSync(join(directory, "process-groups.json"), "utf8"),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT")
      console.error("Reading layout worker process groups failed", error);
    return;
  }
  if (!Array.isArray(groups)) {
    console.error("Invalid layout worker process group list", directory);
    return;
  }
  for (const pid of groups) {
    if (!Number.isSafeInteger(pid) || pid <= 1) continue;
    try {
      process.kill(-pid, "SIGKILL");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH")
        console.error(
          "Stopping layout worker process group failed",
          pid,
          error,
        );
    }
  }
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
    escalateAt?: number;
  };
  private stopping = false;
  private admission = Promise.resolve();
  private readonly pendingOwners: string[] = [];
  private readonly maxBytes: number;
  private readonly perDocumentBytes: number = 0;
  private ownsLock = false;

  constructor({
    env = process.env,
    runner,
    perDocumentBytes,
    now = () => performance.now(),
  }: {
    env?: NodeJS.ProcessEnv;
    runner?: Runner;
    perDocumentBytes?: number;
    now?: () => number;
  } = {}) {
    this.root = resolve(
      env.AUTO_CANVAS_N2S_JOBS_ROOT || ".local/netlist2schematic-jobs",
    );
    this.maxBytes = Number(env.AUTO_CANVAS_N2S_JOBS_MAX_BYTES ?? 2 * 1024 ** 3);
    this.now = now;
    this.runner =
      Number.isSafeInteger(this.maxBytes) && this.maxBytes >= 0
        ? (runner ?? checkoutRunner(env))
        : "AUTO_CANVAS_N2S_JOBS_MAX_BYTES must be a nonnegative integer";
    if (typeof this.runner === "function") {
      try {
        this.perDocumentBytes = perDocumentBytes ?? engineReservation();
        mkdirSync(this.root, { recursive: true, mode: 0o700 });
        claimLock(join(this.root, "server.lock"));
        this.ownsLock = true;
        this.timer = setInterval(() => this.expire(), 250).unref();
      } catch (error) {
        this.runner = error instanceof Error ? error.message : String(error);
      }
    }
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

  async submit(owner: string, payload: unknown) {
    const { reason } = this.health();
    if (reason)
      throw new JobRequestError(503, "netlist2schematic-unavailable", reason);
    const request = validateRequest(payload);
    const unfinished = [...this.jobs.values()].filter(
      (j) => j.finished === undefined,
    );
    if (
      unfinished.length + this.pendingOwners.length >= 4 ||
      unfinished.filter((j) => j.owner === owner).length +
        this.pendingOwners.filter((pending) => pending === owner).length >=
        2
    )
      throw new JobRequestError(
        429,
        "queue-full",
        "The local layout queue is full; wait or cancel an existing run",
      );
    // Serialize the disk check and allocation, bounding waiting submissions by the queue limits.
    this.pendingOwners.push(owner);
    const admitted = this.admission
      .then(() => this.admit(owner, request))
      .finally(() => {
        this.pendingOwners.splice(this.pendingOwners.indexOf(owner), 1);
      });
    this.admission = admitted.then(
      () => {},
      () => {},
    );
    return admitted;
  }

  private async admit(
    owner: string,
    request: ReturnType<typeof validateRequest>,
  ) {
    let serialized = JSON.stringify(request);
    // The portable copy also carries symbol definitions and the added rails.
    // Only one such copy exists at a time. The worker checks its encoded size.
    const presentationBytes =
      request.presentation === "netlist"
        ? 3 * Buffer.byteLength(serialized)
        : undefined;
    if (presentationBytes !== undefined)
      serialized = JSON.stringify({ ...request, presentationBytes });
    const cells = request.documentIds.length;
    const requestBytes = Buffer.byteLength(serialized);
    const outputBytes = 2 * requestBytes + this.perDocumentBytes;
    // The temporary rail input is gone before a draft overlaps the plain retry.
    const extraBytes =
      presentationBytes === undefined
        ? 0
        : Math.max(presentationBytes, outputBytes);
    const estimatedBytes = 2 * requestBytes + cells * outputBytes + extraBytes;
    await this.prune(estimatedBytes);
    if (this.stopping)
      throw new JobRequestError(
        503,
        "netlist2schematic-unavailable",
        "The layout service is stopping",
      );
    const id = randomUUID().replaceAll("-", "");
    const directory = join(this.root, id);
    mkdirSync(directory, { mode: 0o700 });
    try {
      writeFileSync(join(directory, "worker-request.json"), serialized);
    } catch (error) {
      await rm(directory, { recursive: true, force: true });
      throw error;
    }
    const job: Job = {
      id,
      directory,
      owner,
      runId: request.runId,
      cells,
      estimatedBytes,
      cell: 1,
      status: "queued",
      stage: "queued",
      touched: this.now(),
    };
    this.jobs.set(id, job);
    const view = this.view(job);
    this.startNext();
    return view;
  }

  private async prune(estimatedBytes: number) {
    let required = estimatedBytes;
    let count = 1; // Include the directory about to be created.
    const finished = [];
    for (const id of await readdir(this.root)) {
      if (id === "server.lock") continue;
      const entry = await measuredEntry(join(this.root, id));
      required += entry.bytes;
      if (!entry.directory || !jobIdPattern.test(id)) continue;
      count++;
      const job = this.jobs.get(id);
      if (this.active?.job.id === id || job?.status === "queued") {
        // Account for outputs that admitted workers have yet to write.
        required += Math.max(0, (job?.estimatedBytes ?? 0) - entry.bytes);
      } else {
        finished.push({ id, ...entry });
      }
    }
    const removals = [];
    for (const entry of finished.sort((a, b) => a.time - b.time)) {
      if (required <= this.maxBytes && count <= 200) break;
      removals.push(entry.id);
      required -= entry.bytes;
      count--;
    }
    if (required > this.maxBytes || count > 200)
      throw new JobRequestError(
        507,
        "storage-full",
        "Layout job storage budget exhausted",
      );
    for (const id of removals)
      await rm(join(this.root, id), { recursive: true, force: true });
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
          // A worker that exits unexpectedly may leave detached subprocesses behind.
          killRecordedGroups(job.directory);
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

  private stopWorker(graceMs: number) {
    const active = this.active;
    if (!active) return;
    const now = this.now();
    const at = Math.min(now + graceMs, active.job.started! + hardDeadlineMs);
    if (active.escalateAt !== undefined && active.escalateAt <= at) return;
    const forceStop = () => {
      active.worker.kill("SIGKILL");
      killRecordedGroups(active.job.directory);
    };
    clearTimeout(active.escalation);
    if (at <= now) forceStop();
    else {
      if (active.escalateAt === undefined) active.worker.kill("SIGTERM");
      active.escalation = setTimeout(forceStop, at - now).unref();
    }
    active.escalateAt = at;
  }

  private stop(job: Job, reason: string) {
    if (job.finished !== undefined) return;
    if (this.active?.job === job) this.stopWorker(10_000);
    this.finish(job, "cancelled", reason);
  }

  private expire() {
    const now = this.now();
    for (const job of this.jobs.values()) {
      if (job.finished !== undefined) continue;
      if (now - job.touched >= leaseSeconds * 1000)
        this.stop(job, "Editor disconnected or cancelled; lease expired");
      else if (job.started !== undefined && now - job.started >= hardDeadlineMs)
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
    this.stopWorker(2000);
    for (const job of this.jobs.values())
      this.stop(job, "Layout service stopped");
    await Promise.all([this.active?.settled, this.admission]);
    if (this.ownsLock) {
      this.ownsLock = false;
      const path = join(this.root, "server.lock");
      if (lockOwner(path) === process.pid) unlinkSync(path);
    }
  }
}

export function registerNetlist2schematicJobs(
  app: Hono,
  manager: Netlist2schematicJobs,
  userOf: (c: Context) => string,
  publicOrigin?: string,
  trustedHost?: (hostname: string) => boolean,
) {
  app.use(prefix + "/*", async (c, next) => {
    c.header("Cache-Control", "private, no-store");
    const origin = c.req.header("Origin");
    const url = new URL(c.req.url);
    if (
      (trustedHost && !trustedHost(url.hostname)) ||
      c.req.header("Sec-Fetch-Site") === "cross-site" ||
      (origin && origin !== (publicOrigin ?? url.origin))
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
      maxSize: 8 * 1024 * 1024,
      onError: (c) => c.json({ error: "too-large" }, 413),
    }),
    async (c) => {
      const payload: unknown = await c.req.json().catch(() => null);
      try {
        return c.json(await manager.submit(userOf(c), payload), 202);
      } catch (error) {
        if (error instanceof JobRequestError) {
          if (error.status === 507) return c.json({ error: error.code }, 507);
          return c.json(
            { error: error.code, message: error.message },
            error.status,
          );
        }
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
