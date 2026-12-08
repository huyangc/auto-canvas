import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

const crlf = "line one\r\nline two\r\n";
const mixed = "line one\nline two\r\n";
const lf = "line one\nline two\n";
const bom = "\uFEFFcafé\r\n";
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

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function snapshot() {
  return Object.fromEntries(
    readdirSync(vendor, { recursive: true, withFileTypes: true }).map(
      (entry) => {
        const path = join(entry.parentPath, entry.name);
        return [path, entry.isDirectory() ? null : readFileSync(path)];
      },
    ),
  );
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
  writeFileSync(join(upstream, "bom.txt"), bom);
  writeFileSync(join(upstream, "agent-rsi-demo", "excluded.txt"), "excluded\n");
  commit("initial");
});

afterEach(() => {
  rmSync(fixture, { recursive: true, force: true });
});

it("normalizes text from the selected commit and excludes the demo", () => {
  const pinned = git("rev-parse", "HEAD");
  writeFileSync(join(upstream, "mixed.txt"), "new bytes\n");
  commit("replace mixed file");

  const synced = cli("--sync", upstream, "--ref", pinned);
  expect(synced.stderr).toBe("");
  expect(synced.status).toBe(0);
  expect(readFileSync(join(vendor, "crlf.txt"))).toEqual(Buffer.from(lf));
  expect(readFileSync(join(vendor, "mixed.txt"))).toEqual(Buffer.from(lf));
  expect(readFileSync(join(vendor, "bom.txt"))).toEqual(Buffer.from("café\n"));
  expect(() =>
    readFileSync(join(vendor, "agent-rsi-demo", "excluded.txt")),
  ).toThrow(/ENOENT/u);
  const manifestText = readFileSync(join(vendor, "VENDOR.json"), "utf8");
  expect(manifestText.endsWith("\n")).toBe(true);
  const manifest = JSON.parse(manifestText);
  expect(manifest.normalization).toBe("utf8-no-bom-lf");
  expect(Object.keys(manifest.files)).toEqual([
    ".gitattributes",
    "bom.txt",
    "crlf.txt",
    "mixed.txt",
  ]);
  expect(manifest.files["mixed.txt"]).toEqual({
    sha256: sha256(lf),
    upstreamBlob: git("rev-parse", `${pinned}:mixed.txt`),
  });
  expect(cli("--check").status).toBe(0);
});

it("checks recorded local bytes and protects the task's changes on sync", () => {
  expect(cli("--sync", upstream).status).toBe(0);
  const file = join(vendor, "mixed.txt");
  const manifestPath = join(vendor, "VENDOR.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const local = "layout adapter\n";
  const ledger = "T243 changes mixed.txt for the layout adapter.\n";
  manifest.files["mixed.txt"].local = { sha256: sha256(local), task: "T243" };
  manifest.localChangesSha256 = sha256(ledger);
  writeFileSync(join(vendor, "LOCAL_CHANGES.md"), ledger);
  writeFileSync(manifestPath, JSON.stringify(manifest));
  writeFileSync(file, local);
  expect(cli("--check").status).toBe(0);
  const before = snapshot();
  const refused = cli("--sync", upstream);
  expect(refused.status).toBe(1);
  expect(refused.stderr).toContain("Recorded local change (T243): mixed.txt");
  expect(snapshot()).toEqual(before);
  writeFileSync(file, lf);
  expect(cli("--check").stderr).toContain("SHA-256 mismatch: mixed.txt");
});

it("requires a checksummed ledger when a file has a local override", () => {
  expect(cli("--sync", upstream).status).toBe(0);
  const path = join(vendor, "VENDOR.json");
  const manifest = JSON.parse(readFileSync(path, "utf8"));
  manifest.files["mixed.txt"].local = { sha256: sha256(lf), task: "T243" };
  writeFileSync(path, JSON.stringify(manifest));
  const missingHash = cli("--check");
  expect(missingHash.status).toBe(1);
  expect(missingHash.stderr).toContain(
    "requires localChangesSha256 for LOCAL_CHANGES.md",
  );

  manifest.localChangesSha256 = sha256("T243 ledger\n");
  writeFileSync(path, JSON.stringify(manifest));
  const missingFile = cli("--check");
  expect(missingFile.status).toBe(1);
  expect(missingFile.stderr).toContain("Missing: LOCAL_CHANGES.md");
});

it("syncs the current ledger checksum after the last local change is reconciled", () => {
  expect(cli("--sync", upstream).status).toBe(0);
  const path = join(vendor, "VENDOR.json");
  const manifest = JSON.parse(readFileSync(path, "utf8"));
  manifest.localChangesSha256 = sha256("T243 local changes\n");
  writeFileSync(path, JSON.stringify(manifest));
  const ledger = "T243 local changes reconciled upstream.\n";
  writeFileSync(join(vendor, "LOCAL_CHANGES.md"), ledger);

  expect(cli("--sync", upstream).status).toBe(0);
  expect(JSON.parse(readFileSync(path, "utf8")).localChangesSha256).toBe(
    sha256(ledger),
  );
  expect(cli("--check").status).toBe(0);
});

it("migrates a raw manifest while protecting local edits", () => {
  expect(cli("--sync", upstream).status).toBe(0);
  const manifestPath = join(vendor, "VENDOR.json");
  const {
    upstream: name,
    commit,
    excluded,
    files,
  } = JSON.parse(readFileSync(manifestPath, "utf8"));
  const rawHashes = Object.fromEntries(
    Object.keys(files).map((path) => {
      const bytes = readFileSync(join(upstream, path));
      writeFileSync(join(vendor, path), bytes);
      return [path, sha256(bytes)];
    }),
  );
  writeFileSync(
    manifestPath,
    JSON.stringify({ upstream: name, commit, excluded, files: rawHashes }),
  );
  const path = join(vendor, "crlf.txt");
  writeFileSync(path, lf);
  const before = snapshot();
  const refused = cli("--sync", upstream);
  expect(refused.status).toBe(1);
  expect(refused.stderr).toContain("Locally modified: crlf.txt");
  expect(snapshot()).toEqual(before);

  writeFileSync(path, crlf);
  expect(cli("--sync", upstream).status).toBe(0);
  expect(readFileSync(path, "utf8")).toBe(lf);
  expect(cli("--check").status).toBe(0);
});

it.each([
  ["Invalid UTF-8", Buffer.from([0xc3, 0x28])],
  ["NUL byte", "line\0\n"],
  ["Lone CR", "line\r"],
])("refuses %s before modifying the vendor tree", (error, bytes) => {
  expect(cli("--sync", upstream).status).toBe(0);
  rmSync(join(upstream, "crlf.txt"));
  writeFileSync(join(upstream, "mixed.txt"), "new bytes\n");
  writeFileSync(join(upstream, "z-invalid.txt"), bytes);
  commit("add invalid text and drop an owned file");
  const before = snapshot();

  const result = cli("--sync", upstream);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(`${error}: z-invalid.txt`);
  expect(snapshot()).toEqual(before);
});

it.each([
  ["CRLF", crlf],
  ["BOM", `\uFEFF${lf}`],
])("check rejects reintroduced %s even with a matching hash", (_, bytes) => {
  expect(cli("--sync", upstream).status).toBe(0);
  const path = "crlf.txt";
  const manifestPath = join(vendor, "VENDOR.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  manifest.files[path].sha256 = sha256(bytes);
  writeFileSync(join(vendor, path), bytes);
  writeFileSync(manifestPath, JSON.stringify(manifest));

  const checked = cli("--check");
  expect(checked.status).toBe(1);
  expect(checked.stderr).toContain(
    `Expected UTF-8 without BOM and with LF: ${path}`,
  );
});

it("check rejects CRLF in the manifest", () => {
  expect(cli("--sync", upstream).status).toBe(0);
  const path = join(vendor, "VENDOR.json");
  const manifest = readFileSync(path, "utf8");
  writeFileSync(path, manifest.replaceAll("\n", "\r\n"));

  const checked = cli("--check");
  expect(checked.status).toBe(1);
  expect(checked.stderr).toContain(
    "Expected UTF-8 without BOM and with LF: VENDOR.json",
  );
});

it("reports changed, unexpected, and missing files", () => {
  expect(cli("--sync", upstream).status).toBe(0);
  writeFileSync(join(vendor, "crlf.txt"), lf.replace("one", "One"));
  writeFileSync(join(vendor, "stray.txt"), "");
  rmSync(join(vendor, "mixed.txt"));
  const checked = cli();
  expect(checked.status).toBe(1);
  expect(checked.stderr).toContain("SHA-256 mismatch: crlf.txt");
  expect(checked.stderr).toContain("Unexpected: stray.txt");
  expect(checked.stderr).toContain("Missing: mixed.txt");
});

it("refuses dirty sources and removes only stale owned files on re-sync", () => {
  expect(cli("--sync", upstream).status).toBe(0);
  rmSync(join(upstream, "crlf.txt"));
  writeFileSync(join(upstream, "mixed.txt"), "new bytes\n");
  const dirty = cli("--sync", upstream);
  expect(dirty.status).toBe(1);
  expect(dirty.stderr).toContain("Upstream checkout is dirty");
  expect(readFileSync(join(vendor, "crlf.txt"), "utf8")).toBe(lf);

  commit("remove old file");
  for (const path of ["output", ".venv", "package/__pycache__"]) {
    mkdirSync(join(vendor, path), { recursive: true });
    writeFileSync(join(vendor, path, "scratch"), "keep");
  }
  expect(cli().status).toBe(0);
  mkdirSync(join(vendor, "test_data"));
  writeFileSync(join(vendor, "test_data", "local.cir"), "local input\n");
  expect(cli("--sync", upstream).status).toBe(0);
  expect(() => readFileSync(join(vendor, "crlf.txt"))).toThrow(/ENOENT/u);
  expect(readFileSync(join(vendor, "mixed.txt"), "utf8")).toBe("new bytes\n");
  expect(readFileSync(join(vendor, "test_data", "local.cir"), "utf8")).toBe(
    "local input\n",
  );
  expect(cli("--check").stderr).toContain("Unexpected: test_data/local.cir");
  for (const path of ["output", ".venv", "package/__pycache__"]) {
    expect(readFileSync(join(vendor, path, "scratch"), "utf8")).toBe("keep");
  }
});

it("refuses to remove a locally modified owned file without changing the tree", () => {
  expect(cli("--sync", upstream).status).toBe(0);
  writeFileSync(join(vendor, "crlf.txt"), "local edit\n");
  rmSync(join(upstream, "crlf.txt"));
  writeFileSync(join(upstream, "mixed.txt"), "new bytes\n");
  commit("update upstream");
  const before = snapshot();

  const result = cli("--sync", upstream);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("Locally modified: crlf.txt");
  expect(snapshot()).toEqual(before);
});

it.each([
  ["local.cir", "local.cir"],
  ["local.cir", "local.cir/input.cir"],
  ["test_data/local.cir", "test_data"],
])(
  "refuses a collision between local %s and incoming %s",
  (local, incoming) => {
    expect(cli("--sync", upstream).status).toBe(0);
    const localPath = join(vendor, local);
    const incomingPath = join(upstream, incoming);
    mkdirSync(dirname(localPath), { recursive: true });
    writeFileSync(localPath, "local input\n");
    mkdirSync(dirname(incomingPath), { recursive: true });
    writeFileSync(incomingPath, "upstream input\n");
    rmSync(join(upstream, "crlf.txt"));
    commit("add upstream path and drop an owned file");
    const before = snapshot();

    const result = cli("--sync", upstream);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`Unowned path: ${local}`);
    expect(snapshot()).toEqual(before);
  },
);

it("requires the first import target to contain only runtime files", () => {
  mkdirSync(join(vendor, "output"), { recursive: true });
  writeFileSync(join(vendor, "output", "scratch"), "runtime data\n");
  writeFileSync(join(vendor, "local.cir"), "local input\n");
  const before = snapshot();

  const result = cli("--sync", upstream);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("Unowned path: local.cir");
  expect(snapshot()).toEqual(before);

  rmSync(join(vendor, "local.cir"));
  expect(cli("--sync", upstream).status).toBe(0);
  expect(readFileSync(join(vendor, "output", "scratch"), "utf8")).toBe(
    "runtime data\n",
  );
});
