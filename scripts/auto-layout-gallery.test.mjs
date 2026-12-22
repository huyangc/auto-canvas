import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import {
  referenceDrift,
  galleryPanel,
  readGalleryPair,
} from "./lib/gallery-panel.mjs";

const sha = (value) => createHash("sha256").update(value).digest("hex");

test("regular Gallery runs keep the approved 256 pairs apart from the 13 complex circuits", () => {
  const { rows: daily, fingerprint: dailyHash } = galleryPanel();
  const { rows: complex, fingerprint: complexHash } = galleryPanel("complex");
  assert.equal(daily.length, 256);
  assert.equal(complex.length, 13);
  assert.equal(new Set([...daily, ...complex].map(({ id }) => id)).size, 269);
  assert.equal(daily.filter(({ strict }) => strict).length, 224);
  assert.equal(complex.filter(({ strict }) => strict).length, 3);
  assert(daily.every(({ size }) => size >= 2 && size <= 10));
  assert(complex.every(({ size }) => size > 10));
  // Independent fingerprints of the two explicitly approved, ordered lists.
  assert.equal(
    dailyHash,
    "00f8ab3787b62995a248f4fdf505ab06b6424802159cc811464c11824cd6a882",
  );
  assert.equal(
    complexHash,
    "bc0a6a00be3f31b4e725380d8373fd5bb0a5c4854a9d2bd7291cf1fdf1d24f7b",
  );
  assert.throws(() => galleryPanel("mixed"), /panel/);
});

test("a missing or changed source cannot silently pair with another input", () => {
  const dir = mkdtempSync(join(tmpdir(), "gallery-source-"));
  const id = "example";
  const parts = [
    ["projects", "json", "project"],
    ["originals", "svg", "<svg/>"],
    ["netlists", "sp", "R1 a 0 1000\n"],
    ["inputs", "json", "import"],
  ];
  const record = {
    id,
    digest: sha(JSON.stringify(parts.map(([, , bytes]) => sha(bytes)))),
  };
  try {
    for (const [folder, ext, text] of parts) {
      mkdirSync(join(dir, folder));
      writeFileSync(join(dir, folder, id + "." + ext), text);
    }
    assert.deepEqual(readGalleryPair(dir, record), {
      original: "project",
      input: "import",
      spice: "R1 a 0 1000\n",
    });
    for (const [folder, ext, text] of parts) {
      const file = join(dir, folder, id + "." + ext);
      writeFileSync(file, text + " ");
      assert.throws(() => readGalleryPair(dir, record), /example/);
      writeFileSync(file, text);
    }
    rmSync(join(dir, "netlists", "example.sp"));
    assert.throws(() => readGalleryPair(dir, record), /example.sp/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an empty archive fails on the first missing pair in the requested panel", () => {
  const dir = mkdtempSync(join(tmpdir(), "gallery-cli-"));
  try {
    for (const [name, flags] of [
      ["daily", []],
      ["complex", ["--panel", "complex"]],
    ]) {
      const result = spawnSync(
        process.execPath,
        [
          "scripts/auto-layout-gallery.mjs",
          "--verify",
          "--data",
          dir,
          ...flags,
        ],
        { encoding: "utf8" },
      );
      assert.equal(result.status, 1);
      assert(
        result.stderr.includes(galleryPanel(name).rows[0].id),
        result.stderr,
      );
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the editor plans from SPICE only and validates the replay even for a non-strict reference", async () => {
  const { importSpiceSources } =
    await import("../packages/spice/dist/index.js");
  const { convertProject } = await import("./netlist-input.mjs");
  const { bundleImportDisplay } =
    await import("./lib/import-display-bundle.mjs");
  const { evaluatePair } = await import("./lib/gallery-eval.mjs");
  const source =
    "\n.subckt example a b\nR1 a mid 2k\nR2 mid b 1k\n.ends example\n";
  const { project } = await importSpiceSources(
    [{ path: "divider.sp", bytes: new TextEncoder().encode(source) }],
    "divider.sp",
  );
  assert(project);
  const pair = await convertProject(
    project,
    "divider",
    "global",
    await import(await bundleImportDisplay()),
  );
  assert.equal(pair.meta.stage, "converted");
  const data = {
    input: pair.project,
    original: JSON.stringify(project),
    spice: pair.netlist,
  };
  const first = evaluatePair(data);
  assert.equal(first.status, "ok");
  assert.equal(first.referenceOK, false);
  assert(first.document.routes.length > 0);
  assert(Number.isFinite(first.score.total));
  assert(["reference", "v2", "tie"].includes(first.preferred));
  assert.equal(first.search.seed, 1);
  assert(first.search.evaluations > 0);
  const seeded = evaluatePair(data, 42);
  assert.equal(seeded.search.seed, 42);
  assert.equal(seeded.search.evaluations, first.search.evaluations);
  assert.equal(seeded.status, "ok");
  const shifted = JSON.parse(data.original);
  for (const inst of shifted.documents[0].instances)
    if (inst.placement) inst.placement.position.x += 500;
  assert.notDeepEqual(shifted, JSON.parse(data.original));
  assert.deepEqual(
    evaluatePair({ ...data, original: JSON.stringify(shifted) }).document,
    first.document,
  );
  assert.throws(
    () => evaluatePair({ ...data, spice: source + "* changed\n" }),
    /SPICE/,
  );
}, 30_000);

test("a failed evaluation without a Gate 0 verdict does not report reference drift", () => {
  assert.deepEqual(
    referenceDrift([
      { id: "failed", status: "failed", strict: true },
      { id: "unchanged", status: "ok", strict: false, referenceOK: false },
      { id: "nowClean", status: "ok", strict: false, referenceOK: true },
      { id: "nowWarned", status: "refused", strict: true, referenceOK: false },
    ]),
    ["nowClean", "nowWarned"],
  );
});
