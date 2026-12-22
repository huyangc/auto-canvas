#!/usr/bin/env node
// Local, owner-approved Gallery panel. The private archive is shared by worktrees.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  isMainThread,
  parentPort,
  Worker,
  workerData,
} from "node:worker_threads";
import { galleryPanel, readGalleryPair } from "./lib/gallery-panel.mjs";

function sharedArchive() {
  const common = execFileSync(
    "git",
    ["rev-parse", "--path-format=absolute", "--git-common-dir"],
    { cwd: import.meta.dirname, encoding: "utf8" },
  ).trim();
  return resolve(common, "../../auto-canvas-cases/library/v2-gallery-v1");
}

async function main() {
  const { values: args } = parseArgs({
    options: {
      panel: { type: "string", default: "daily" },
      data: { type: "string" },
      verify: { type: "boolean" },
      jobs: { type: "string", default: "3" },
      seed: { type: "string" },
      out: { type: "string" },
    },
  });
  const { rows, fingerprint } = galleryPanel(args.panel);
  const data = resolve(
    args.data ?? process.env.AUTO_CANVAS_GALLERY ?? sharedArchive(),
  );
  const jobs = Number(args.jobs);
  assert(
    Number.isInteger(jobs) && jobs >= 1 && jobs <= 12,
    "--jobs must be 1–12",
  );
  const seed = args.seed === undefined ? undefined : Number(args.seed);
  if (seed !== undefined)
    assert(
      Number.isSafeInteger(seed) && seed >= 1 && seed <= 0xffffffff,
      "invalid --seed",
    );
  for (const row of rows) readGalleryPair(data, row);
  console.log(
    `Gallery v1 ${args.panel}: ${rows.length} verified pairs, ${rows.filter(({ strict }) => strict).length} strict references`,
  );
  if (args.verify) return;
  const out = resolve(args.out ?? `tmp/v2-gallery/${args.panel}-${Date.now()}`);
  mkdirSync(dirname(out), { recursive: true });
  mkdirSync(out);
  await run(rows, { data, out, jobs, seed, fingerprint, panel: args.panel });
}

function totals(pairs, key) {
  const sum = (f) => pairs.reduce((v, t) => v + f(t[key]), 0);
  return {
    total: sum((s) => s.total),
    crossings: sum((s) => s.details.crossings),
    visibleCorners: sum((s) => s.details.visibleCorners),
    wireLength: sum((s) => s.details.wireLength),
  };
}

async function run(rows, { data, out, jobs, seed, fingerprint, panel }) {
  const queue = rows.toSorted((a, b) => b.size - a.size);
  const finished = new Map();
  const t0 = performance.now();
  function launch() {
    return new Promise((ok, fail) => {
      const worker = new Worker(new URL(import.meta.url), {
        workerData: { data, out, seed },
      });
      const next = () => worker.postMessage(queue.shift() ?? null);
      worker.on("error", fail);
      worker.on("exit", (code) =>
        code ? fail(new Error("Gallery worker exited " + code)) : ok(),
      );
      worker.on("message", (result) => {
        finished.set(result.id, result);
        if (finished.size % 32 === 0)
          console.log(finished.size + "/" + rows.length);
        next();
      });
      next();
    });
  }
  for (const sub of ["v2", "documents"]) mkdirSync(join(out, sub));
  await Promise.all(Array.from({ length: jobs }, launch));
  assert.equal(finished.size, rows.length);
  const cases = rows.map(({ id }) => finished.get(id));
  const valid = cases.filter((t) => t.status === "ok");
  const strict = valid.filter((t) => t.strict && t.referenceOK);
  const summary = {
    panel,
    fingerprint,
    node: process.version,
    seed: seed ?? "editor",
    jobs,
    seconds: (performance.now() - t0) / 1000,
    count: cases.length,
    ok: valid.length,
    referenceDrift: cases
      .filter((t) => t.strict !== t.referenceOK)
      .map((t) => t.id),
    allV2: totals(valid, "score"),
    compared: strict.length,
    preferred: Object.fromEntries(
      ["reference", "v2", "tie"].map((key) => [
        key,
        strict.filter((t) => t.preferred === key).length,
      ]),
    ),
    original: totals(strict, "reference"),
    v2: totals(strict, "score"),
  };
  writeFileSync(
    join(out, "report.json"),
    JSON.stringify({ summary, cases }, null, 2) + "\n",
  );
  console.log(out, summary);
  if (valid.length !== cases.length || summary.referenceDrift.length)
    process.exitCode = 1;
}

if (isMainThread) await main();
else {
  const { evaluatePair } = await import("./lib/gallery-eval.mjs");
  const { data, out, seed } = workerData;
  parentPort.on("message", (row) => {
    if (!row) {
      parentPort.close();
      return;
    }
    const { id, size, strict } = row;
    try {
      const { svg, document, ...metrics } = evaluatePair(
        readGalleryPair(data, row),
        seed,
      );
      if (document) {
        writeFileSync(
          join(out, "documents", id + ".json"),
          JSON.stringify(document) + "\n",
        );
        writeFileSync(join(out, "v2", id + ".svg"), svg);
      }
      parentPort.postMessage({ id, size, strict, ...metrics });
    } catch (e) {
      parentPort.postMessage({
        id,
        size,
        strict,
        status: "failed",
        errors: [String(e)],
      });
    }
  });
}
