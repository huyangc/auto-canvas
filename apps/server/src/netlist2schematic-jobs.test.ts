import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { Hono } from "hono";
import { afterEach, expect, it, vi } from "vitest";
import {
  Netlist2schematicJobs,
  registerNetlist2schematicJobs,
} from "./netlist2schematic-jobs.js";

vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return { ...fs, existsSync: vi.fn(fs.existsSync) };
});
vi.mock("node:child_process", async (importOriginal) => {
  const child = await importOriginal<typeof import("node:child_process")>();
  return { ...child, spawnSync: vi.fn(child.spawnSync) };
});

const payload = {
  type: "plan",
  runId: 7,
  project: { documents: [{ id: "rc" }] },
  documentIds: ["rc"],
};
const prefix = "/api/netlist2schematic";
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0)) await dispose();
  vi.useRealTimers();
});

function harness(maxBytes?: number, perDocumentBytes = 0) {
  const root = mkdtempSync(join(tmpdir(), "n2s-manager-"));
  const clock = { now: 0 };
  const workers: {
    id: string;
    kill: ReturnType<typeof vi.fn>;
    finish: () => void;
  }[] = [];
  const manager = new Netlist2schematicJobs({
    env: {
      AUTO_CANVAS_N2S_JOBS_ROOT: root,
      AUTO_CANVAS_N2S_JOBS_MAX_BYTES: maxBytes?.toString(),
    },
    now: () => clock.now,
    perDocumentBytes,
    runner(directory) {
      const { promise, resolve } = Promise.withResolvers<void>();
      const kill = vi.fn();
      workers.push({
        id: basename(directory),
        kill,
        finish: () => {
          writeFileSync(
            join(directory, "results.json"),
            JSON.stringify([
              {
                documentId: "rc",
                resultKind: "editable_draft",
                result: { edits: [], groups: [], diagnostics: [] },
                milliseconds: 50,
              },
            ]),
          );
          resolve();
        },
      });
      return { done: promise, kill };
    },
  });
  cleanup.push(async () => {
    const closing = manager.close();
    for (const worker of workers) worker.finish();
    await closing;
    rmSync(root, { recursive: true, force: true });
  });
  let owner = "alice";
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("sessionUser", {
      id: owner,
      displayName: owner,
      email: null,
      provider: "account",
      isAdmin: false,
      role: "user",
    });
    await next();
  });
  registerNetlist2schematicJobs(app, manager, (c) => c.get("sessionUser").id);
  const post = (body: unknown = payload, headers?: Record<string, string>) =>
    app.request(prefix + "/jobs", {
      method: "POST",
      body: JSON.stringify(body),
      ...(headers && { headers }),
    });
  const request = (id: string, method = "GET") =>
    app.request(prefix + "/jobs/" + id, { method });
  return {
    manager,
    root,
    clock,
    workers,
    app,
    post,
    request,
    as: (id: string) => {
      owner = id;
    },
  };
}

it("rejects invalid job requests and keeps only worker input fields", async () => {
  const h = harness();
  for (const wrong of [
    null,
    {},
    { ...payload, type: "run" },
    { ...payload, presentation: "plain" },
    { ...payload, presentation: null },
    { ...payload, runId: -1 },
    { ...payload, runId: 1.2 },
    { ...payload, runId: true },
    { ...payload, project: {} },
    ...[
      [],
      [1],
      [""],
      ["rc", "rc"],
      ["absent"],
      ["x".repeat(201)],
      Array.from({ length: 33 }, (_, i) => String(i)),
    ].map((documentIds) => ({ ...payload, documentIds })),
  ]) {
    const r = await h.post(wrong);
    expect(r.status).toBe(400);
    expect(await r.json()).toMatchObject({
      error: "invalid-request",
      message: expect.any(String),
    });
  }
  expect(
    (await h.post(payload, { "Content-Length": String(8 * 1024 * 1024 + 1) }))
      .status,
  ).toBe(413);
  const ok = await h.post({
    ...payload,
    presentation: "netlist",
    presentationBytes: 1,
    command: "ignored",
    totalSeconds: 1,
    outDir: "elsewhere",
  });
  expect(ok.status).toBe(202);
  const view = await ok.json();
  expect(view).toMatchObject({
    jobId: expect.stringMatching(/^[a-f0-9]{32}$/u),
    runId: 7,
    status: "queued",
    executionSeconds: 0,
    progress: { cell: 1, cells: 1, budget: 0, evaluations: 0 },
  });
  expect(
    JSON.parse(
      readFileSync(join(h.root, view.jobId, "worker-request.json"), "utf8"),
    ),
  ).toEqual({
    ...payload,
    presentation: "netlist",
    presentationBytes:
      3 *
      Buffer.byteLength(
        JSON.stringify({ ...payload, presentation: "netlist" }),
      ),
  });
});

it("limits unfinished jobs per owner and globally, draining one worker at a time", async () => {
  const h = harness(),
    ids: string[] = [];
  for (const owner of ["alice", "bob"]) {
    h.as(owner);
    for (let i = 0; i < 2; i++) ids.push((await (await h.post()).json()).jobId);
    const r = await h.post();
    expect(r.status).toBe(429);
    expect(await r.json()).toMatchObject({ error: "queue-full" });
  }
  h.as("carol");
  expect((await h.post()).status).toBe(429);
  expect(h.manager.health()).toMatchObject({
    running: 1,
    unfinished: 4,
    leaseSeconds: 8,
    totalSeconds: 300,
    layoutBudgetPolicy: "adaptive",
  });
  expect(h.workers.map((w) => w.id)).toEqual(ids.slice(0, 1));
  h.workers[0]!.finish();
  await vi.waitFor(() =>
    expect(h.workers.map((w) => w.id)).toEqual(ids.slice(0, 2)),
  );
  expect(h.manager.get("alice", ids[0]!)).toMatchObject({
    status: "succeeded",
    stage: "draft_ready",
    results: [{ resultKind: "editable_draft" }],
  });
});

it("reports atomic progress, hides other owners, and cancels only the requested job", async () => {
  const h = harness();
  const { jobId } = await (await h.post()).json();
  writeFileSync(
    join(h.root, jobId, "progress.json"),
    JSON.stringify({ cell: 1, cells: 1, stage: "cell-1-python" }),
  );
  expect(await (await h.request(jobId)).json()).toMatchObject({
    status: "running",
    stage: "cell-1-python",
  });
  h.as("bob");
  for (const id of [jobId, jobId.toUpperCase(), "invalid"])
    for (const method of ["GET", "DELETE"]) {
      const r = await h.request(id, method);
      expect(r.status).toBe(404);
      expect(r.headers.get("cache-control")).toBe("private, no-store");
    }
  expect(h.workers[0]!.kill).not.toHaveBeenCalled();
  h.as("alice");
  const queued = await (await h.post()).json();
  expect(await (await h.request(queued.jobId, "DELETE")).json()).toMatchObject({
    status: "cancelled",
  });
  expect(await (await h.request(jobId, "DELETE")).json()).toMatchObject({
    status: "cancelled",
    message: "Cancelled by the editor",
  });
  expect(h.workers[0]!.kill.mock.calls).toEqual([["SIGTERM"]]);
  h.workers[0]!.finish();
  await vi.waitFor(() => expect(h.manager.health().running).toBe(0));
  expect(h.workers).toHaveLength(1);
  expect(
    JSON.parse(readFileSync(join(h.root, jobId, "web-job.json"), "utf8"))
      .status,
  ).toBe("cancelled");
});

it("expires the renewed lease without a request and escalates after ten seconds", async () => {
  vi.useFakeTimers();
  const h = harness();
  const { jobId } = await h.manager.submit("alice", payload);
  h.clock.now = 7000;
  h.manager.get("alice", jobId);
  h.clock.now = 14000;
  await vi.advanceTimersByTimeAsync(250);
  expect(h.workers[0]!.kill).not.toHaveBeenCalled();
  h.clock.now = 15100;
  await vi.advanceTimersByTimeAsync(250);
  expect(h.manager.get("alice", jobId)).toMatchObject({
    status: "cancelled",
    message: expect.stringContaining("lease expired"),
  });
  expect(h.workers[0]!.kill.mock.calls).toEqual([["SIGTERM"]]);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(h.workers[0]!.kill.mock.calls).toEqual([["SIGTERM"], ["SIGKILL"]]);
});

it("starts the hard deadline at dequeue, including time spent checking the browser result", async () => {
  const h = harness();
  const first = await h.manager.submit("alice", payload),
    second = await h.manager.submit("bob", payload);
  for (let time = 7000; time <= 70000; time += 7000) {
    h.clock.now = time;
    h.manager.get("alice", first.jobId);
    h.manager.get("bob", second.jobId);
  }
  h.workers[0]!.finish();
  await vi.waitFor(() => expect(h.workers).toHaveLength(2));
  for (let elapsed = 5000; elapsed < 330000; elapsed += 5000) {
    h.clock.now = 70000 + elapsed;
    expect(h.manager.get("bob", second.jobId)).toMatchObject({
      status: "running",
      executionSeconds: elapsed / 1000,
    });
  }
  h.clock.now = 400000;
  expect(h.manager.get("bob", second.jobId)).toMatchObject({
    status: "cancelled",
    message: expect.stringContaining("deadline"),
  });
  expect(h.workers[1]!.kill.mock.calls).toEqual([["SIGKILL"]]);
});

it("prunes only old job directories and close waits for active cancellation", async () => {
  const h = harness();
  for (let i = 0; i < 201; i++) {
    const dir = join(h.root, i.toString(16).padStart(32, "0"));
    mkdirSync(dir);
    utimesSync(dir, 1000 + i, 1000 + i);
  }
  mkdirSync(join(h.root, "unrelated"));
  const first = await h.manager.submit("alice", payload),
    second = await h.manager.submit("alice", payload);
  let closed = false;
  const closing = h.manager.close().then(() => {
    closed = true;
  });
  expect(h.manager.get("alice", first.jobId)?.status).toBe("cancelled");
  expect(h.manager.get("alice", second.jobId)?.status).toBe("cancelled");
  expect((await h.post()).status).toBe(503);
  expect(closed).toBe(false);
  h.workers[0]!.finish();
  await closing;
  const dirs = readdirSync(h.root);
  expect(dirs).toHaveLength(201);
  expect(dirs).toContain("unrelated");
  expect(dirs).not.toContain("0".repeat(32));
  expect(h.workers).toHaveLength(1);
});

const estimate = Buffer.byteLength(JSON.stringify(payload)) * 4;

it.each([
  { rails: false, cost: 4096 },
  { rails: true, cost: 0 },
  { rails: true, cost: 4096 },
])(
  "reserves the peak of the temporary input and retry output (rails=$rails, output allowance=$cost)",
  async ({ rails, cost }) => {
    const body = {
      ...payload,
      project: { documents: [{ id: "rc" }, { id: "second" }] },
      documentIds: ["rc", "second"],
      ...(rails && { presentation: "netlist" }),
    };
    const extra = rails
      ? 3 * Buffer.byteLength(JSON.stringify(body))
      : undefined;
    const bytes = Buffer.byteLength(
      JSON.stringify({ ...body, presentationBytes: extra }),
    );
    // Two Cells use six request copies and two staging allowances. With free
    // staging the rail input dominates. At 4096 bytes the extra retry dominates.
    const peakExtra = rails && cost > 0 ? 2 * bytes + cost : (extra ?? 0);
    const budget = 6 * bytes + 2 * cost + peakExtra;
    expect((await harness(budget, cost).post(body)).status).toBe(202);
    const h = harness(budget - 1, cost);
    const response = await h.post(body);
    expect(response.status).toBe(507);
    expect(await response.json()).toEqual({ error: "storage-full" });
    expect(readdirSync(h.root)).toEqual(["server.lock"]);
  },
);

it.each([false, true])(
  "escalates two seconds after shutdown (already cancelled: %s)",
  async (cancelFirst) => {
    vi.useFakeTimers();
    const h = harness();
    const job = await h.manager.submit("alice", payload);
    if (cancelFirst) h.manager.cancel("alice", job.jobId);
    const closing = h.manager.close();
    await vi.advanceTimersByTimeAsync(1999);
    expect(h.workers[0]!.kill.mock.calls).toEqual([["SIGTERM"]]);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.workers[0]!.kill.mock.calls).toEqual([["SIGTERM"], ["SIGKILL"]]);
    h.workers[0]!.finish();
    await closing;
  },
);

it("reclaims a stale lock and grants exclusive use until the owner's close", async () => {
  const root = mkdtempSync(join(tmpdir(), "n2s-lock-"));
  const path = join(root, "server.lock");
  const dead = spawnSync(process.execPath, ["-e", ""]);
  expect(dead.status).toBe(0);
  writeFileSync(path, JSON.stringify({ pid: dead.pid }));
  const create = () =>
    new Netlist2schematicJobs({
      env: { AUTO_CANVAS_N2S_JOBS_ROOT: root },
      runner: vi.fn(),
      perDocumentBytes: 0,
    });
  const owner = create();
  const other = create();
  try {
    expect(owner.health().available).toBe(true);
    expect(other.health()).toMatchObject({
      available: false,
      reason: "Layout job root is in use by process " + process.pid,
    });
    await other.close();
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
      pid: process.pid,
    });
    await owner.close();
    const next = create();
    try {
      expect(next.health().available).toBe(true);
      await owner.close();
      expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
        pid: process.pid,
      });
      writeFileSync(path, JSON.stringify({ pid: dead.pid }));
      await next.close();
      expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ pid: dead.pid });
    } finally {
      await next.close();
    }
  } finally {
    await other.close();
    await owner.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it("prunes the oldest finished directory for bytes and protects active and queued work", async () => {
  const h = harness(5 * estimate);
  const active = await h.manager.submit("alice", payload);
  const queued = await h.manager.submit("bob", payload);
  const oldest = "a".repeat(32);
  const newest = "b".repeat(32);
  for (const [index, id] of [oldest, newest].entries()) {
    const directory = join(h.root, id);
    mkdirSync(join(directory, "cell-1"), { recursive: true });
    writeFileSync(
      join(directory, "cell-1", "snapshot"),
      Buffer.alloc(2 * estimate),
    );
    utimesSync(directory, 100 + index, 100 + index);
  }
  for (const { jobId } of [active, queued])
    utimesSync(join(h.root, jobId), 1, 1);
  const response = await h.post();
  expect(response.status).toBe(202);
  expect(readdirSync(h.root).sort()).toEqual(
    [
      active.jobId,
      queued.jobId,
      newest,
      (await response.json()).jobId,
      "server.lock",
    ].sort(),
  );
});

it("serializes competing admissions and returns 507 without writing an unfunded request", async () => {
  const h = harness(2 * estimate);
  writeFileSync(join(h.root, "operator-file"), "x");
  const responses = await Promise.all([h.post(), h.post()]);
  expect(responses.map((response) => response.status).sort()).toEqual([
    202, 507,
  ]);
  const rejected = responses.find((response) => response.status === 507)!;
  expect(await rejected.json()).toEqual({ error: "storage-full" });
  const { jobId } = await responses
    .find((response) => response.status === 202)!
    .json();
  expect(readdirSync(h.root).sort()).toEqual(
    [jobId, "operator-file", "server.lock"].sort(),
  );
});

it.skipIf(process.platform === "win32")(
  "escalates an unresponsive worker and reaps its detached subprocess before releasing the slot",
  async () => {
    vi.useFakeTimers();
    const h = harness();
    const job = await h.manager.submit("alice", payload);
    await h.manager.submit("bob", payload);
    const sleep = spawn("sleep", ["60"], { detached: true, stdio: "ignore" });
    const exited = new Promise<NodeJS.Signals | null>((resolve, reject) => {
      sleep.once("error", reject);
      sleep.once("exit", (_code, signal) => resolve(signal));
    });
    try {
      writeFileSync(
        join(h.root, job.jobId, "process-groups.json"),
        JSON.stringify([sleep.pid]),
      );
      h.manager.cancel("alice", job.jobId);
      expect(h.workers[0]!.kill.mock.calls).toEqual([["SIGTERM"]]);
      process.kill(-sleep.pid!, 0);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(h.workers[0]!.kill.mock.calls).toEqual([["SIGTERM"], ["SIGKILL"]]);
      expect(await exited).toBe("SIGKILL");
      expect(() => process.kill(-sleep.pid!, 0)).toThrow(
        expect.objectContaining({ code: "ESRCH" }),
      );
      expect(h.workers).toHaveLength(1);
      h.workers[0]!.finish();
      await vi.advanceTimersByTimeAsync(0);
      expect(h.workers).toHaveLength(2);
    } finally {
      sleep.kill("SIGKILL");
      await exited;
    }
  },
);

it("retires only the oldest finished views and preserves their run directories", async () => {
  const h = harness();
  const running = await h.manager.submit("bob", payload);
  const cancelled: string[] = [];
  for (let i = 0; i < 61; i++) {
    h.clock.now++;
    const { jobId } = await h.manager.submit("alice", payload);
    h.manager.cancel("alice", jobId);
    cancelled.push(jobId);
  }
  expect(h.manager.get("alice", cancelled[0]!)).toBeUndefined();
  expect(h.manager.get("alice", cancelled[1]!)?.status).toBe("cancelled");
  expect(h.manager.get("bob", running.jobId)?.status).toBe("running");
  expect(
    readdirSync(h.root).filter((name) => name !== "server.lock"),
  ).toHaveLength(62);
});

it("records a failed worker and keeps the next job runnable", async () => {
  const h = harness();
  const first = await h.manager.submit("alice", payload);
  const second = await h.manager.submit("alice", payload);
  h.workers[0]!.finish();
  writeFileSync(join(h.root, first.jobId, "results.json"), "incomplete");
  await vi.waitFor(() =>
    expect(h.manager.get("alice", first.jobId)).toMatchObject({
      status: "failed",
      message: expect.any(String),
    }),
  );
  expect(h.manager.get("alice", second.jobId)?.status).toBe("running");
});

it("probes the configured interpreter for the offline package's worker", async () => {
  const root = mkdtempSync(join(tmpdir(), "n2s-package-manager-"));
  const worker = resolve(
    import.meta.dirname,
    "../../../packages/netlist2schematic-bridge/dist/notebook-web-job.js",
  );
  const python = join(root, "python");
  const files = vi.mocked(existsSync);
  const probe = vi.mocked(spawnSync);
  files.mockClear().mockImplementationOnce((path) => path === worker);
  probe.mockClear().mockReturnValueOnce({
    status: 0,
    signal: null,
    output: [],
    pid: 1,
    stdout: Buffer.alloc(0),
    stderr: Buffer.alloc(0),
  });
  const manager = new Netlist2schematicJobs({
    env: {
      AUTO_CANVAS_N2S_PYTHON: python,
      AUTO_CANVAS_N2S_JOBS_ROOT: root,
    },
  });
  cleanup.push(async () => {
    await manager.close();
    rmSync(root, { recursive: true, force: true });
  });
  expect(files).toHaveBeenCalledExactlyOnceWith(worker);
  expect(probe).toHaveBeenCalledExactlyOnceWith(
    python,
    ["-B", "-c", "import networkx"],
    { timeout: 5000, stdio: "ignore" },
  );
  expect(manager.health().available).toBe(true);
});

it("explains unavailable configuration and returns 503 for job operations", async () => {
  for (const env of [{}, { AUTO_CANVAS_N2S_PYTHON: "/no-such-interpreter" }]) {
    const manager = new Netlist2schematicJobs({ env });
    const app = new Hono();
    registerNetlist2schematicJobs(app, manager, () => "local");
    for (const [path, method] of [
      ["/health", "GET"],
      ["/jobs", "POST"],
      ["/jobs/id", "GET"],
      ["/jobs/id", "DELETE"],
    ] as const) {
      const r = await app.request(prefix + path, { method });
      expect(r.status).toBe(503);
      expect(r.headers.get("Cache-Control")).toBe("private, no-store");
      expect(await r.json()).toMatchObject(
        path === "/health"
          ? { available: false, reason: expect.any(String) }
          : { error: "netlist2schematic-unavailable" },
      );
    }
    await manager.close();
  }
});
