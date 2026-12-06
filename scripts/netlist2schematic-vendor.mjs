import { isUtf8 } from "node:buffer";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const root = fileURLToPath(
  new URL("../engines/netlist2schematic", import.meta.url),
);
const upstream = "Netlist2schematic";
const excluded = ["agent-rsi-demo/"];
const normalization = "utf8-no-bom-lf";
const manifestName = "VENDOR.json";
const localChangesName = "LOCAL_CHANGES.md";
const manifestPath = join(root, manifestName);
const gitObjectId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;
const sha256 = /^[a-f0-9]{64}$/u;

function git(source, ...args) {
  return execFileSync("git", ["--no-optional-locks", "-C", source, ...args], {
    maxBuffer: 64 * 1024 * 1024,
  });
}

function digest(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function normalize(bytes, path) {
  if (!isUtf8(bytes)) throw new Error(`Invalid UTF-8: ${path}`);
  const normalized = bytes
    .toString("utf8")
    .replace(/^\uFEFF+/u, "")
    .replaceAll("\r\n", "\n");
  if (normalized.includes("\0")) throw new Error(`NUL byte: ${path}`);
  if (normalized.includes("\r")) throw new Error(`Lone CR: ${path}`);
  return Buffer.from(normalized, "utf8");
}

function requireNormalized(bytes, path) {
  if (!bytes.equals(normalize(bytes, path))) {
    throw new Error(`Expected UTF-8 without BOM and with LF: ${path}`);
  }
}

function isRuntimePath(path) {
  const parts = path.split("/");
  return (
    parts[0] === "output" ||
    parts[0] === ".venv" ||
    parts.includes("__pycache__")
  );
}

function scan() {
  for (const path of [dirname(root), root]) {
    const entry = lstatSync(path, { throwIfNoEntry: false });
    if (entry && !entry.isDirectory())
      throw new Error(`Expected a directory: ${path}`);
  }

  const files = new Map();
  const directories = [];
  const runtimeDirectories = [];
  function visit(path) {
    for (const entry of readdirSync(join(root, path), {
      withFileTypes: true,
    })) {
      const relative = path ? `${path}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (isRuntimePath(relative)) {
          runtimeDirectories.push(relative);
          continue;
        }
        visit(relative);
        directories.push(relative);
      } else {
        files.set(relative, entry);
      }
    }
  }
  if (lstatSync(root, { throwIfNoEntry: false })) visit("");
  return { files, directories, runtimeDirectories };
}

function readManifest(entry, { allowLegacy = false } = {}) {
  if (!entry?.isFile())
    throw new Error(`Missing regular file: ${manifestName}`);
  const bytes = readFileSync(manifestPath);
  requireNormalized(bytes, manifestName);
  const manifest = JSON.parse(bytes.toString("utf8"));
  const legacy = allowLegacy && manifest?.normalization === undefined;
  if (
    manifest?.upstream !== upstream ||
    typeof manifest.commit !== "string" ||
    !gitObjectId.test(manifest.commit) ||
    JSON.stringify(manifest.excluded) !== JSON.stringify(excluded) ||
    (!legacy && manifest.normalization !== normalization) ||
    (manifest.localChangesSha256 !== undefined &&
      (typeof manifest.localChangesSha256 !== "string" ||
        !sha256.test(manifest.localChangesSha256))) ||
    !manifest.files ||
    typeof manifest.files !== "object" ||
    Array.isArray(manifest.files)
  ) {
    throw new Error(`Invalid ${manifestName}`);
  }
  for (const [path, record] of Object.entries(manifest.files)) {
    const hash = legacy ? record : record?.sha256;
    const local = record?.local;
    if (
      (local !== undefined &&
        (typeof local?.sha256 !== "string" ||
          !sha256.test(local.sha256) ||
          typeof local?.task !== "string" ||
          !local.task.trim())) ||
      typeof hash !== "string" ||
      !sha256.test(hash) ||
      (!legacy &&
        (typeof record?.upstreamBlob !== "string" ||
          !gitObjectId.test(record.upstreamBlob)))
    ) {
      throw new Error(`Invalid ${manifestName} entry: ${path}`);
    }
    if (local && manifest.localChangesSha256 === undefined)
      throw new Error(
        `Recorded local change to ${path} requires localChangesSha256 for ${localChangesName}`,
      );
  }
  return manifest;
}

function check() {
  const { files } = scan();
  const manifest = readManifest(files.get(manifestName));
  files.delete(manifestName);

  const expected = new Map(Object.entries(manifest.files));
  if (manifest.localChangesSha256 !== undefined) {
    expected.set(localChangesName, { sha256: manifest.localChangesSha256 });
  }
  const differences = [];
  for (const [path, entry] of files) {
    if (!expected.has(path)) differences.push(`Unexpected: ${path}`);
    else if (!entry.isFile())
      differences.push(`Expected a regular file: ${path}`);
    else {
      const bytes = readFileSync(join(root, path));
      const record = expected.get(path);
      if (digest(bytes) !== (record.local?.sha256 ?? record.sha256)) {
        differences.push(`SHA-256 mismatch: ${path}`);
      }
      try {
        requireNormalized(bytes, path);
      } catch (error) {
        differences.push(error.message);
      }
    }
    expected.delete(path);
  }
  for (const path of expected.keys()) differences.push(`Missing: ${path}`);

  if (differences.length) throw new Error(differences.sort().join("\n"));
  const localCount = Object.values(manifest.files).filter(
    (record) => record.local,
  ).length;
  console.log(
    `OK: ${files.size} files at ${manifest.commit}, ${localCount} recorded local changes`,
  );
}

function ancestors(path) {
  const parents = [];
  for (
    let end = path.lastIndexOf("/");
    end > 0;
    end = path.lastIndexOf("/", end - 1)
  ) {
    parents.push(path.slice(0, end));
  }
  return parents;
}

function syncConflicts(
  { files, directories, runtimeDirectories },
  previous,
  blobs,
) {
  const incomingDirectories = new Set([...blobs.keys()].flatMap(ancestors));
  const conflicts = [];
  for (const [path, record] of Object.entries(previous?.files ?? {})) {
    if (record.local)
      conflicts.push(`Recorded local change (${record.local.task}): ${path}`);
  }
  for (const [path, entry] of files) {
    if (path === manifestName) continue;
    if (previous && Object.hasOwn(previous.files, path)) {
      const record = previous.files[path];
      const hash = previous.normalization ? record.sha256 : record;
      if (
        !record.local &&
        (!entry.isFile() || digest(readFileSync(join(root, path))) !== hash)
      ) {
        conflicts.push(`Locally modified: ${path}`);
      }
    } else if (
      !previous ||
      blobs.has(path) ||
      incomingDirectories.has(path) ||
      ancestors(path).some((parent) => blobs.has(parent))
    ) {
      conflicts.push(`Unowned path: ${path}`);
    }
  }
  for (const path of runtimeDirectories) {
    if (ancestors(path).some((parent) => blobs.has(parent))) {
      conflicts.push(`Runtime directory blocks import: ${path}`);
    }
  }
  const knownPaths = new Set([
    ...files.keys(),
    ...directories,
    ...runtimeDirectories,
  ]);
  for (const path of [...incomingDirectories, ...blobs.keys(), manifestName]) {
    if (
      knownPaths.has(path) ||
      ancestors(path).some(
        (parent) => !knownPaths.has(parent) || files.has(parent),
      )
    )
      continue;
    if (lstatSync(join(root, path), { throwIfNoEntry: false })) {
      conflicts.push(`Existing path with a different spelling: ${path}`);
    }
  }
  return conflicts;
}

function sync(source, ref) {
  if (git(source, "rev-parse", "--show-prefix").toString().trim()) {
    throw new Error(`Pass the root of the upstream checkout: ${source}`);
  }
  if (
    git(source, "status", "--porcelain=v1", "-z", "--untracked-files=all")
      .length
  ) {
    throw new Error(`Upstream checkout is dirty: ${source}`);
  }

  const commit = git(
    source,
    "rev-parse",
    "--verify",
    "--end-of-options",
    `${ref}^{commit}`,
  )
    .toString()
    .trim();
  const tree = git(source, "ls-tree", "-r", "-z", commit)
    .toString("utf8")
    .split("\0")
    .filter(Boolean);
  const blobs = new Map();
  for (const record of tree) {
    const separator = record.indexOf("\t");
    const [mode, type, object] = record.slice(0, separator).split(" ");
    const path = record.slice(separator + 1);
    if (excluded.some((prefix) => path.startsWith(prefix))) continue;
    const segments = path.split("/");
    if (
      segments.some(
        (part) =>
          !part ||
          part === "." ||
          part === ".." ||
          part.toLowerCase() === ".git" ||
          part.includes("\\"),
      ) ||
      [manifestName, localChangesName].includes(segments[0]) ||
      isRuntimePath(path)
    ) {
      throw new Error(`Reserved or unsupported upstream path: ${path}`);
    }
    if (type !== "blob" || !["100644", "100755"].includes(mode)) {
      throw new Error(`Unsupported upstream entry (${mode}): ${path}`);
    }
    blobs.set(path, {
      bytes: normalize(git(source, "cat-file", "blob", object), path),
      mode: mode === "100755" ? 0o755 : 0o644,
      upstreamBlob: object,
    });
  }

  const current = scan();
  const { files, directories } = current;
  if (directories.includes(manifestName)) {
    throw new Error(`Expected a regular file: ${manifestName}`);
  }
  const previous = files.has(manifestName)
    ? readManifest(files.get(manifestName), { allowLegacy: true })
    : undefined;
  const conflicts = syncConflicts(current, previous, blobs);
  if (conflicts.length) throw new Error(conflicts.sort().join("\n"));

  let localChangesSha256;
  if (files.has(localChangesName) || directories.includes(localChangesName)) {
    if (!files.get(localChangesName)?.isFile())
      throw new Error(`Expected a regular file: ${localChangesName}`);
    const ledger = readFileSync(join(root, localChangesName));
    requireNormalized(ledger, localChangesName);
    localChangesSha256 = digest(ledger);
  }

  for (const path of Object.keys(previous?.files ?? {})) {
    if (!blobs.has(path) && files.has(path) && path !== manifestName) {
      unlinkSync(join(root, path));
    }
  }
  for (const path of directories) {
    if (
      blobs.has(path) ||
      ancestors(path).some((parent) => blobs.has(parent))
    ) {
      rmdirSync(join(root, path));
    }
  }
  mkdirSync(root, { recursive: true });
  for (const [path, { bytes, mode }] of blobs) {
    const target = join(root, path);
    mkdirSync(dirname(target), { recursive: true });
    if (files.has(path)) unlinkSync(target);
    writeFileSync(target, bytes, { flag: "wx", mode });
  }

  const hashes = Object.fromEntries(
    [...blobs.keys()].sort().map((path) => {
      const { bytes, upstreamBlob } = blobs.get(path);
      return [path, { sha256: digest(bytes), upstreamBlob }];
    }),
  );
  if (files.has(manifestName)) unlinkSync(manifestPath);
  writeFileSync(
    manifestPath,
    `${JSON.stringify({ upstream, commit, excluded, normalization, localChangesSha256, files: hashes }, null, 2)}\n`,
    { flag: "wx" },
  );
  console.log(`Synced: ${blobs.size} files at ${commit}`);
}

try {
  const { values } = parseArgs({
    options: {
      check: { type: "boolean" },
      sync: { type: "string" },
      ref: { type: "string" },
    },
  });
  if (values.sync && !values.check) sync(values.sync, values.ref ?? "HEAD");
  else if (values.sync === undefined && values.ref === undefined) check();
  else
    throw new Error(
      "Usage: node scripts/netlist2schematic-vendor.mjs [--check | --sync <upstream-checkout> [--ref <commit>]]",
    );
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
