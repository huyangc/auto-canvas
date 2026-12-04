import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { runBounded, planDocument } from "../src/run.js";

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
