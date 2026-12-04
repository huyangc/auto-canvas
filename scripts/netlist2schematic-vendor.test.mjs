import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

const crlf = "line one\r\nline two\r\n";
const mixed = "line one\nline two\r\n";
let fixture;
let upstream;
let script;
let vendor;

function git(...args) {
  return execFileSync(
    "git",
    [
      "-C",
      upstream,
      "-c",
      "user.name=Vendor Test",
      "-c",
      "user.email=vendor@example.com",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { encoding: "utf8" },
  ).trim();
}

function commit(message) {
  git("add", "--all");
  git("commit", "--quiet", "-m", message);
  return git("rev-parse", "HEAD");
}

function cli(...args) {
  return spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
}

beforeEach(() => {
  fixture = mkdtempSync(join(tmpdir(), "n2s-vendor-"));
  upstream = join(fixture, "upstream");
  vendor = join(fixture, "engines", "netlist2schematic");
  script = join(fixture, "scripts", "netlist2schematic-vendor.mjs");
  mkdirSync(join(upstream, "agent-rsi-demo"), { recursive: true });
  mkdirSync(join(fixture, "scripts"));
  copyFileSync(
    new URL("./netlist2schematic-vendor.mjs", import.meta.url),
    script,
  );

  git("init", "--quiet", "--template=");
  writeFileSync(join(upstream, ".gitattributes"), "* -text\n");
  writeFileSync(join(upstream, "crlf.txt"), crlf);
  writeFileSync(join(upstream, "mixed.txt"), mixed);
  writeFileSync(join(upstream, "agent-rsi-demo", "excluded.txt"), "excluded\n");
  commit("initial");
});

afterEach(() => {
  rmSync(fixture, { recursive: true, force: true });
});

it("syncs the selected commit with exact line endings and excludes the demo", () => {
  const pinned = git("rev-parse", "HEAD");
  writeFileSync(join(upstream, "mixed.txt"), "new bytes\n");
  commit("replace mixed file");

  const synced = cli("--sync", upstream, "--ref", pinned);
  expect(synced.stderr).toBe("");
  expect(synced.status).toBe(0);
  expect(readFileSync(join(vendor, "crlf.txt"))).toEqual(Buffer.from(crlf));
  expect(readFileSync(join(vendor, "mixed.txt"))).toEqual(Buffer.from(mixed));
  expect(() =>
    readFileSync(join(vendor, "agent-rsi-demo", "excluded.txt")),
  ).toThrow(/ENOENT/u);
  const manifest = readFileSync(join(vendor, "VENDOR.json"), "utf8");
  expect(manifest.endsWith("\n")).toBe(true);
  expect(Object.keys(JSON.parse(manifest).files)).toEqual([
    ".gitattributes",
    "crlf.txt",
    "mixed.txt",
  ]);
  expect(cli("--check").status).toBe(0);
});

it("reports changed, unexpected, and missing files", () => {
  expect(cli("--sync", upstream).status).toBe(0);
  writeFileSync(join(vendor, "crlf.txt"), crlf.replace("one", "One"));
  writeFileSync(join(vendor, "stray.txt"), "");
  rmSync(join(vendor, "mixed.txt"));
  const checked = cli();
  expect(checked.status).toBe(1);
  expect(checked.stderr).toContain("SHA-256 mismatch: crlf.txt");
  expect(checked.stderr).toContain("Unexpected: stray.txt");
  expect(checked.stderr).toContain("Missing: mixed.txt");
});

it("refuses dirty sources and replaces stale files while preserving runtime directories", () => {
  expect(cli("--sync", upstream).status).toBe(0);
  rmSync(join(upstream, "crlf.txt"));
  writeFileSync(join(upstream, "mixed.txt"), "new bytes\n");
  const dirty = cli("--sync", upstream);
  expect(dirty.status).toBe(1);
  expect(dirty.stderr).toContain("Upstream checkout is dirty");
  expect(readFileSync(join(vendor, "crlf.txt"), "utf8")).toBe(crlf);

  commit("remove old file");
  for (const path of ["output", ".venv", "package/__pycache__"]) {
    mkdirSync(join(vendor, path), { recursive: true });
    writeFileSync(join(vendor, path, "scratch"), "keep");
  }
  expect(cli().status).toBe(0);
  expect(cli("--sync", upstream).status).toBe(0);
  expect(() => readFileSync(join(vendor, "crlf.txt"))).toThrow(/ENOENT/u);
  expect(readFileSync(join(vendor, "mixed.txt"), "utf8")).toBe("new bytes\n");
  for (const path of ["output", ".venv", "package/__pycache__"]) {
    expect(readFileSync(join(vendor, path, "scratch"), "utf8")).toBe("keep");
  }
});
