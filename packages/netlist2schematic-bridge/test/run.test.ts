import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, expect, it } from "vitest";
import { parseProject, serializeProject } from "@icm/project-protocol";
import { runBounded, layoutDocument, planDocument } from "../src/run.js";
import { compileSnapshot, type Snapshot } from "../src/index.js";
import { digest } from "../src/python-json.js";

const rcProject = join(
  import.meta.dirname,
  "fixtures/native-rc-filters/project.icproj.json",
);

const dirs: string[] = [];
function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), "n2s-run-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

it.each(["timeout", "abort"])("kills both processes on %s", async (mode) => {
  const dir = tempDir(),
    pidFile = join(dir, "pids");
  // Both process IDs come from children of this test's invocation.
  const program = `
    const { spawn }=require("node:child_process");
    const child=spawn(process.execPath,["-e","setInterval(()=>{},10000)"],{stdio:"ignore"});
    require("node:fs").writeFileSync(process.argv[1],JSON.stringify([process.pid,child.pid]));
    setInterval(()=>{},10000);
  `;
  const controller = new AbortController();
  const completion = runBounded([process.execPath, "-e", program, pidFile], {
    seconds: mode === "timeout" ? 1.5 : 10,
    signal: controller.signal,
    cwd: dir,
    logFile: join(dir, "log"),
  });
  try {
    await expect
      .poll(() => existsSync(pidFile), { interval: 10, timeout: 1200 })
      .toBe(true);
    if (mode === "abort") controller.abort();
    expect(await completion).toBe(mode === "abort" ? 130 : 124);
    const pids: number[] = JSON.parse(readFileSync(pidFile, "utf8"));
    for (const pid of pids) {
      await expect
        .poll(
          () => {
            try {
              process.kill(pid, 0);
              return false;
            } catch (e) {
              return (e as NodeJS.ErrnoException).code === "ESRCH";
            }
          },
          { interval: 10, timeout: 900 },
        )
        .toBe(true);
    }
  } finally {
    controller.abort();
    await completion;
  }
});

it("preserves nonempty output and refuses a directory containing the source", async () => {
  const dir = tempDir(),
    source = join(dir, "project.icproj.json");
  writeFileSync(source, "existing input");
  await expect(
    planDocument({ projectPath: source, outDir: dir }),
  ).rejects.toThrow("Output must be separate");
  const out = tempDir();
  writeFileSync(join(out, "sentinel"), "existing result");
  await expect(
    planDocument({ projectPath: source, outDir: out }),
  ).rejects.toThrow("Choose an empty output");
  expect(readdirSync(out)).toEqual(["sentinel"]);
  expect(readFileSync(source, "utf8")).toBe("existing input");
});

it("refuses a fallback alias already claimed by an earlier native net hint", async () => {
  const project = structuredClone(
    parseProject(readFileSync(rcProject, "utf8")),
  );
  const document = project.documents.find(
    (doc) => doc.id === project.topDocumentId,
  );
  const [first, second] = (document?.connectivityEvidence ?? [])
    .filter((evidence) => evidence.kind === "net-name-hint")
    .sort((a, b) => a.netId.localeCompare(b.netId, "en"));
  if (!first || !second) throw new Error("Expected two RC signal net hints");
  const alias = "n_" + digest(second.netId).slice(0, 12);
  first.sourceName = alias;
  second.sourceName = alias;
  const dir = tempDir();
  const projectPath = join(dir, "project.icproj.json");
  const outDir = join(dir, "out");
  writeFileSync(projectPath, serializeProject(project));
  await expect(planDocument({ projectPath, outDir })).rejects.toThrow(
    "Distinct native nets cannot share a layout alias",
  );
  expect(readdirSync(join(outDir, "private"))).toEqual([
    "native-snapshot.json",
  ]);
});

it.skipIf(process.platform === "win32")(
  "starts a relative interpreter from the caller's directory",
  async () => {
    const dir = tempDir();
    const shim = join(dir, "python");
    writeFileSync(shim, "#!/bin/sh\necho relative interpreter ran\nexit 17\n", {
      mode: 0o755,
    });
    await expect(
      planDocument({
        projectPath: rcProject,
        outDir: join(dir, "out"),
        python: relative(process.cwd(), shim),
      }),
    ).rejects.toThrow(
      /core-flow failed \(exit 17\)[\s\S]*relative interpreter ran/,
    );
  },
);

it("rejects a process timeout beyond Node's timer range before opening the log", async () => {
  const cwd = tempDir(),
    logFile = join(cwd, "log");
  await expect(
    runBounded([process.execPath, "--version"], {
      cwd,
      logFile,
      seconds: 2147483.648,
    }),
  ).rejects.toThrow("Timeout exceeds Node's maximum of 2147483647 ms");
  expect(existsSync(logFile)).toBe(false);
});

it("includes the process margin in the engine timer range check", async () => {
  const outDir = join(tempDir(), "out");
  await expect(
    planDocument({ projectPath: rcProject, outDir, engineSeconds: 2147480 }),
  ).rejects.toThrow("Timeout exceeds Node's maximum of 2147483647 ms");
  expect(existsSync(outDir)).toBe(false);
});

it("refuses a native alias equal to a generated floating-pin node", () => {
  const snapshot: Snapshot = JSON.parse(
    readFileSync(
      join(import.meta.dirname, "fixtures/native-rc-filters/snapshot.json"),
      "utf8",
    ),
  );
  const document = snapshot.project.documents.find(
    (doc) => doc.id === snapshot.documentId,
  );
  const input = document?.nets.find((net) =>
    net.terminals.some((t) => t.instanceId === "R1" && t.pinName === "1"),
  );
  const hint = document?.connectivityEvidence.find(
    (e) => e.kind === "net-name-hint" && e.sourceName === "out",
  );
  if (!input || hint?.kind !== "net-name-hint")
    throw new Error("Expected the RC input net and output hint");
  input.terminals = input.terminals.filter((t) => t.instanceId !== "R1");
  hint.sourceName = "floating_" + digest(["R1", "1"]).slice(0, 12);
  expect(() => compileSnapshot(snapshot)).toThrow(
    "Distinct native nets cannot share a layout alias",
  );
});

it("rejects incompatible policies and invalid editable deadlines before staging", async () => {
  const options = { projectPath: rcProject, outDir: join(tempDir(), "out") };
  await expect(
    planDocument({ ...options, resultPolicy: "editable" }),
  ).rejects.toThrow("The editable result policy requires layout");
  await expect(
    layoutDocument({ ...options, layoutBudget: "adaptive" }),
  ).rejects.toThrow(
    "Adaptive layout budget requires the editable result policy",
  );
  for (const totalSeconds of [0, -1, NaN, Infinity])
    await expect(
      layoutDocument({ ...options, resultPolicy: "editable", totalSeconds }),
    ).rejects.toThrow("positive and finite");
  await expect(
    layoutDocument({ ...options, resultPolicy: "editable", engineSeconds: 1 }),
  ).rejects.toThrow("takes totalSeconds, not engineSeconds");
  expect(existsSync(options.outDir)).toBe(false);
});
