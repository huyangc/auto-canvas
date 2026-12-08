import { parallelWireClearance } from "../packages/auto-layout/dist/parallel-wire-clearance.js";
import { seriesRcReading } from "../packages/auto-layout/dist/series-rc-reading.js";
import {
  compareReadingProfiles,
  readingProfile,
} from "../packages/auto-layout/dist/reading-profile.js";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import {
  auditRouting,
  floatingPins,
  missingConnections,
} from "../packages/auto-layout/dist/routing-audit.js";
import { refinementMetrics } from "../packages/auto-layout/dist/refine.js";
import { equivalentTerminals } from "../packages/auto-layout/dist/transaction.js";
import {
  compareElectricalGraphs,
  projectElectricalGraph,
} from "../packages/netlist/dist/index.js";
import {
  defaultLayoutSearch,
  planAutoLayout,
} from "../packages/auto-layout/dist/index.js";
import { executeTransaction } from "../packages/edit-engine/dist/index.js";
import { parseProject } from "../packages/project-protocol/dist/index.js";
import {
  buildSvgScene,
  renderDocumentSvg,
} from "../packages/render-svg/dist/index.js";
import {
  builtInSymbols,
  createProjectSymbolResolver,
} from "../packages/symbols/dist/index.js";

const args = process.argv.slice(2);
const flags = new Map();
for (let i = 0; i < args.length; i += 2) {
  if (
    !["--search", "--seed", "--mode", "--engine"].includes(args[i]) ||
    args[i + 1] === undefined
  )
    throw new Error(
      "Usage: auto-layout-review.mjs [--search <seconds> | --mode <editor|quick>] [--seed <n>] [--engine <v1|v2>]",
    );
  flags.set(args[i], args[i + 1]);
}
const mode = flags.get("--mode");
if (mode && (!["editor", "quick"].includes(mode) || flags.has("--search")))
  throw new Error(
    "--mode must be editor or quick and cannot be combined with --search",
  );
const seconds = Number(flags.get("--search") ?? 0);
const seed = Number(flags.get("--seed") ?? 1);
const engine = flags.get("--engine");
if (engine !== undefined && !["v1", "v2"].includes(engine))
  throw new Error(`Invalid --engine ${engine}; expected v1 or v2`);
if (!Number.isFinite(seconds) || seconds < 0 || !Number.isFinite(seed))
  throw new Error("Invalid search duration or seed");
const cases = JSON.parse(
  readFileSync("packages/auto-layout/test/corpus-cases.json", "utf8"),
);
const heldOut = JSON.parse(
  readFileSync("packages/auto-layout/test/held-out-cases.json", "utf8"),
);
const baseline = JSON.parse(
  readFileSync("packages/auto-layout/test/baseline-metrics.json", "utf8"),
);
const output = "tmp/auto-layout-review";
mkdirSync(output, { recursive: true });
const escape = (value) =>
  String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const sections = [];
const measurements = [];
let failures = 0;
for (const fixture of [...cases, ...heldOut]) {
  const held = heldOut.includes(fixture);
  if (fixture === cases[0]) sections.push("<h2>Corpus</h2>");
  if (fixture === heldOut[0]) sections.push("<h2>Held-out circuits</h2>");
  const project = parseProject(readFileSync(fixture.file, "utf8"));
  const document = project.documents.find(
    (d) => d.id === (fixture.documentId ?? project.topDocumentId),
  );
  if (!document) throw new Error(`Missing Document for ${fixture.id}`);
  const resolver = createProjectSymbolResolver(project, builtInSymbols);
  const start = performance.now();
  let evaluations = 0;
  const bestScoreCurve = [];
  const budget = seconds
    ? 1_000_000_000
    : mode === "editor"
      ? defaultLayoutSearch(document).evaluations
      : mode === "quick"
        ? 0
        : null;
  const search =
    budget === null
      ? undefined
      : {
          seed,
          evaluations: budget,
          ...(seconds ? { deadline: Date.now() + seconds * 1000 } : {}),
          onProgress(p) {
            evaluations = p.evaluations;
            if (!bestScoreCurve.length || p.best < bestScoreCurve.at(-1).best)
              bestScoreCurve.push({
                ...p,
                milliseconds: performance.now() - start,
              });
          },
        };
  const plan = planAutoLayout(document, resolver, {
    ...(engine ? { engine } : {}),
    ...(search ? { search } : {}),
  });
  const milliseconds = performance.now() - start;
  const strategy = refinementMetrics(plan)?.strategy;
  const result = plan.diagnostics.some((d) => d.severity === "error")
    ? undefined
    : executeTransaction(
        document,
        {
          transactionId: `review-${fixture.id}`,
          documentId: document.id,
          expectedRevision: document.revision,
          actor: { kind: "agent", id: "auto-layout-review" },
          edits: plan.edits,
        },
        { symbolResolver: resolver },
      );
  const committed = Boolean(result?.ok && result.applied);
  const diagnostics = [...plan.diagnostics, ...(result?.diagnostics ?? [])];
  // R161 permits this held-out frame to be refused with its drawing intact.
  const expectedRefusal =
    fixture.id === "skew" &&
    !plan.edits.length &&
    !plan.groups.length &&
    diagnostics.length === 1 &&
    diagnostics[0].severity === "error" &&
    diagnostics[0].code === "AUTO_LAYOUT_DRAFTING_INTERFACE_UNSUPPORTED";
  if (!committed && !expectedRefusal) failures++;
  const after = committed ? result.document : document;
  const audit = committed ? auditRouting(after, resolver) : undefined;
  const crossingLimit =
    mode === "editor"
      ? fixture.editorCrossingLimit
      : mode === "quick" || seconds
        ? fixture.quickCrossingLimit
        : fixture.crossingLimit;
  if (
    held &&
    audit &&
    (crossingLimit == null || audit.crossings > crossingLimit)
  ) {
    failures++;
    diagnostics.push({
      severity: "error",
      code: "AUTO_LAYOUT_REVIEW_CROSSING_LIMIT",
      rule: "corpus",
      message:
        crossingLimit == null
          ? "This search mode expects a safe refusal."
          : `Observed ${audit.crossings} crossings; limit ${crossingLimit}.`,
    });
  }
  const floating = committed ? floatingPins(after, resolver) : [];
  if (!held && floating.length) failures++;
  if (
    held &&
    floating.some(
      (pin) =>
        !diagnostics.some(
          (d) =>
            d.rule === "R14" &&
            d.message.includes(`${pin.instanceId}.${pin.pinName}`),
        ),
    )
  )
    failures++;
  const originalReading = {
    ...readingProfile(document, resolver),
    seriesRC: seriesRcReading(document, resolver),
    parallelWires: parallelWireClearance(document, resolver),
  };
  const resultReading = committed
    ? {
        ...readingProfile(after, resolver),
        seriesRC: seriesRcReading(after, resolver),
        parallelWires: parallelWireClearance(after, resolver),
      }
    : null;
  let readingVerdict = "ineligible";
  const beforeGraph = projectElectricalGraph(project);
  if (committed) {
    const afterGraph = projectElectricalGraph({
      ...project,
      documents: project.documents.map((d) =>
        d.id === document.id ? after : d,
      ),
    });
    const equivalent =
      equivalentTerminals(document, after, resolver) &&
      (beforeGraph.status !== "ready" ||
        (afterGraph.status === "ready" &&
          compareElectricalGraphs(beforeGraph.graph, afterGraph.graph) ===
            "equal"));
    if (
      equivalent &&
      beforeGraph.status === "ready" &&
      !audit.unsafeProblems.length &&
      !missingConnections(after, resolver) &&
      !auditRouting(document, resolver).unsafeProblems.length &&
      !missingConnections(document, resolver) &&
      !floating.length &&
      !floatingPins(document, resolver).length
    )
      readingVerdict = compareReadingProfiles(originalReading, resultReading);
    const problems = [
      ...audit.unsafeProblems,
      ...(!equivalent ? ["Electrical equivalence failed"] : []),
    ];
    for (const message of problems)
      diagnostics.push({
        severity: "error",
        code: "AUTO_LAYOUT_REVIEW_INVALID_RESULT",
        rule: "R10",
        message,
      });
    if (problems.length) failures++;
  }
  const refinement = refinementMetrics(plan);
  measurements.push({
    section: held ? "held-out" : "corpus",
    baseline: baseline.cases.find((c) => c.id === fixture.id),
    strategy,
    candidates: refinement?.candidates ?? 0,
    score: Number.isFinite(refinement?.score) ? refinement.score : null,
    id: fixture.id,
    milliseconds,
    evaluations,
    bestScoreCurve,
    committed,
    seed: search?.seed ?? null,
    evaluationBudget: budget,
    searchMode: seconds ? "deadline" : (mode ?? "planner-default"),
    crossingLimit: crossingLimit ?? null,
    reading: {
      original: originalReading,
      result: resultReading,
      verdict: readingVerdict,
    },
    routes: committed ? after.routes.length : null,
    crossings: audit?.crossings ?? null,
    bends: audit?.bends ?? null,
    wireLength: audit?.wireLength ?? null,
    floatingPins: floating,
    diagnostics,
  });
  const boxes = [document, after].map(
    (d) => buildSvgScene(d, resolver).viewBox,
  );
  const grid = document.presentation.grid;
  const x = Math.floor(Math.min(...boxes.map((b) => b.x)) / grid) * grid;
  const y = Math.floor(Math.min(...boxes.map((b) => b.y)) / grid) * grid;
  const bounds = {
    x,
    y,
    width:
      Math.ceil(Math.max(...boxes.map((b) => b.x + b.width)) / grid) * grid - x,
    height:
      Math.ceil(Math.max(...boxes.map((b) => b.y + b.height)) / grid) * grid -
      y,
  };
  const originalSvg = renderDocumentSvg(document, resolver, { bounds });
  const resultSvg = renderDocumentSvg(after, resolver, { bounds });
  writeFileSync(`${output}/${fixture.id}.svg`, resultSvg);
  const status = committed
    ? diagnostics.some((d) => d.severity === "error")
      ? "Committed — contract violation"
      : diagnostics.length
        ? "Committed with warnings"
        : "Committed"
    : "Blocked — original retained";
  console.log(
    `${fixture.id}: ${milliseconds.toFixed(3)} ms; ${refinement?.candidates ?? 0} candidates; score ${refinement?.score ?? "—"}; ${status}; ${after.routes.length} Routes; ${audit?.crossings ?? "—"} crossings; ${audit?.bends ?? "—"} bends; ${audit?.wireLength.toFixed(1) ?? "—"} wire units; ${diagnostics.map((d) => d.message).join("; ")}`,
  );
  sections.push(
    `<section><h2>${escape(fixture.id)}</h2><p>${escape(status)} · ${milliseconds.toFixed(3)} ms</p><p>Reading tasks vs original: ${escape(readingVerdict)}</p><details><summary>Task counts and planner diagnostics</summary><pre>${escape(JSON.stringify({ reading: { original: originalReading, result: resultReading }, groups: plan.groups, diagnostics, metrics: audit, refinement }, null, 2))}</pre></details><div class="pair"><figure><figcaption>Original</figcaption>${originalSvg}</figure><figure><figcaption>${escape(status)}</figcaption>${resultSvg}</figure></div></section>`,
  );
}
writeFileSync(`${output}/metrics.json`, JSON.stringify(measurements, null, 2));
writeFileSync(
  `${output}/index.html`,
  `<!doctype html><html lang="en"><meta charset="utf-8"><title>Auto-layout review</title><style>body{font:15px system-ui;margin:24px;color:#18212b;background:#f1f4f7}section{background:white;padding:20px;margin:20px 0;border:1px solid #cbd5df}pre{white-space:pre-wrap;font-size:12px}.pair{display:grid;grid-template-columns:1fr 1fr;gap:20px}figure{margin:0;min-width:0}figcaption{font-weight:bold;margin:8px 0}svg{width:100%;height:auto;max-height:720px;border:1px solid #ddd}</style><h1>Auto-layout corpus review</h1><p>Search mode: ${seconds ? "deadline" : (mode ?? "planner-default")}</p><p>Blocked cases retain their original drawing. Diagnostics explain why no result was committed.</p>${sections.join("\n")}</html>`,
);
console.log(`Before (${baseline.commit}) and after; — means safely refused:`);
console.table(
  measurements.map((m) => ({
    id: m.id,
    "before crossings/bends/length":
      m.baseline?.crossings == null
        ? "—"
        : `${m.baseline.crossings}/${m.baseline.bends}/${m.baseline.wireLength}`,
    "after crossings/bends/length":
      m.crossings == null ? "—" : `${m.crossings}/${m.bends}/${m.wireLength}`,
    "reading vs original": m.reading.verdict,
    score: m.score ?? "—",
    strategy: m.strategy,
    candidates: m.candidates,
    ms: m.milliseconds.toFixed(1),
  })),
);
console.log(
  `Wrote ${cases.length} corpus and ${heldOut.length} held-out SVGs and ${output}/index.html`,
);
if (failures) process.exitCode = 1;
