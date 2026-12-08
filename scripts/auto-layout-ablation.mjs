import { createHash } from "node:crypto";
import {
  existsSync,
  globSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { ABLATABLE_UNITS } from "../packages/auto-layout/dist/index.js";

const root = "tmp/t224";
const modes = ["drawing", "netlist"];
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const digest = (value) => createHash("sha256").update(value).digest("hex");
const introducedDefects = [
  "danglingWires",
  "unconnectedPins",
  "touchingNotConnected",
];
const defects = ["missing", "floating", ...introducedDefects];
// Increment when the compact measurement changes.
const measurementVersion = 1;

/** Identify the planner build and the local modules that define its measurements. */
export async function runConfigurationKey(
  evaluator = new URL("./auto-layout-eval.mjs", import.meta.url),
  scripts = fileURLToPath(new URL("./", import.meta.url)),
) {
  const { parsers } = await import("prettier/plugins/babel");
  const dist = fileURLToPath(
    new URL("../packages/auto-layout/dist/", import.meta.url),
  );
  const planner = globSync("**/*", { cwd: dist })
    .sort()
    .filter((file) => statSync(join(dist, file)).isFile())
    .map((file) => [file, digest(readFileSync(join(dist, file)))]);
  const modules = new Map();
  function visitModule(url) {
    const file = fileURLToPath(url);
    const path = relative(scripts, file);
    if (path === ".." || path.startsWith(".." + sep) || isAbsolute(path))
      return;
    if (modules.has(path)) return;
    const source = readFileSync(file, "utf8");
    modules.set(path, digest(source));

    function visit(node) {
      if (!node?.type) return;
      const specifier =
        node.type === "ImportExpression"
          ? node.source.value
          : [
                "ImportDeclaration",
                "ExportNamedDeclaration",
                "ExportAllDeclaration",
              ].includes(node.type)
            ? node.source?.value
            : undefined;
      if (
        typeof specifier === "string" &&
        /^(?:\.\.?\/|\/|file:)/u.test(specifier)
      ) {
        const dependency = new URL(specifier, url);
        if (dependency.protocol === "file:") visitModule(dependency);
      }
      for (const child of Object.values(node)) {
        if (Array.isArray(child)) child.forEach(visit);
        else visit(child);
      }
    }
    visit(parsers.babel.parse(source).program);
  }
  visitModule(evaluator);
  const measurements = [...modules].sort(([a], [b]) => a.localeCompare(b));
  return digest(JSON.stringify({ planner, measurements, measurementVersion }));
}

function compact(m) {
  const r = m.result;
  return {
    id: m.id,
    status: m.status,
    planHash: m.planHash,
    milliseconds: m.milliseconds,
    ...(m.error ? { error: m.error } : {}),
    result: r && {
      missing: r.missingConnections,
      floating: r.floatingPins.length,
      ...Object.fromEntries(
        introducedDefects.map((key) => [
          key,
          m.integrity.introduced[key].length,
        ]),
      ),
      crossings: r.crossings,
      bends: r.bends,
      wireLength: r.wireLength,
      aspectRatio: r.aspectRatio,
      area: r.layoutWidth * r.layoutHeight,
    },
  };
}

const changed = (base, trial) =>
  base.planHash !== trial.planHash || base.status !== trial.status;

function evaluate(mode, id, units, directory, resourceLimits) {
  const args = [
    join(root, "inputs", mode),
    "--out",
    directory,
    "--ablate",
    units.join(","),
  ];
  if (mode === "netlist")
    args.push(
      "--presentation",
      "netlist",
      "--reference",
      join(root, "inputs/drawing"),
    );
  return new Promise((done, fail) => {
    const worker = new Worker(
      new URL("./auto-layout-eval.mjs", import.meta.url),
      {
        resourceLimits,
        argv: args,
        workerData: { file: id + ".json" },
      },
    );
    let measurement;
    worker.once("message", (message) => {
      measurement = message.measurement;
    });
    worker.once("error", fail);
    worker.once("exit", (code) => {
      if (code || !measurement)
        fail(new Error(`Evaluation worker exited ${code} for ${mode}/${id}`));
      else done(compact(measurement));
    });
  });
}

function readCheckpoint(c, units, configurationKey) {
  const directory = join(
    root,
    "runs",
    configurationKey ?? "",
    c.mode,
    c.id,
    units.length === 1
      ? units[0]
      : "group-" + digest(units.join(",")).slice(0, 16),
  );
  const path = join(directory, "result.json");
  if (!existsSync(path)) return { directory, path };
  const saved = readJson(path);
  if (saved.configurationKey !== configurationKey) return { directory, path };
  if (
    saved.baseHash !== c.base.planHash ||
    saved.units.join(",") !== units.join(",") ||
    saved.trial.id !== c.id
  )
    throw new Error(`Stale checkpoint: ${path}`);
  if (saved.trial.status === "threw" && c.base.status !== "threw")
    throw new Error(`New exception in ${path}\n${saved.trial.error}`);
  return { directory, path, ...saved };
}

async function evaluateSingleton(
  c,
  unit,
  { directory, path },
  configurationKey,
) {
  const units = [unit];
  let trial;
  try {
    trial = await evaluate(c.mode, c.id, units, directory);
  } catch (error) {
    if (error.code !== "ERR_WORKER_OUT_OF_MEMORY") throw error;
    console.warn(`Retrying ${directory} with a larger worker heap`);
    trial = await evaluate(c.mode, c.id, units, directory, {
      maxOldGenerationSizeMb: 8192,
    });
  }
  if (trial.status === "threw" && c.base.status !== "threw")
    throw new Error(`New exception in ${directory}\n${trial.error}`);
  const temporary = path + "." + process.pid + ".tmp";
  writeFileSync(
    temporary,
    JSON.stringify({
      configurationKey,
      baseHash: c.base.planHash,
      units,
      trial,
      source: "leave-one-out",
    }),
  );
  renameSync(temporary, path);
  return { trial, directory, path };
}

function sampleCases(configurationKey) {
  return modes.flatMap((mode) => {
    const path = join(root, "check-default", mode, "report.json");
    const defaults = readJson(path);
    if (
      defaults.configurationKey !== configurationKey ||
      defaults.ablate?.length
    )
      throw new Error(`Default report needs a fresh evaluation: ${path}`);
    const base = readJson(join(root, "base-default", mode, "report.json"));
    const originals = new Map(base.cases.map((c) => [c.id, c]));
    if (defaults.cases.length !== originals.size)
      throw new Error(`Default case count changed in ${mode}`);
    const totalMs = defaults.cases.reduce((s, c) => s + c.milliseconds, 0);
    return defaults.cases.map((m) => {
      const original = originals.get(m.id);
      if (!original || changed(original, m))
        throw new Error(`Default differs for ${mode}/${m.id}`);
      originals.delete(m.id);
      const group = [],
        singles = [];
      for (const unit of ABLATABLE_UNITS) {
        const t = m.ruleTrace[unit];
        if (t.adopted > t.ran || t.ran !== t.eligible)
          throw new Error(`Invalid default trace for ${m.id}/${unit}`);
        if (t.ran) (t.adopted === 0 ? group : singles).push(unit);
      }
      return {
        mode,
        id: m.id,
        split: m.split,
        base: compact(m),
        trace: m.ruleTrace,
        group,
        singles,
        wallEstimate: (defaults.wallMilliseconds * m.milliseconds) / totalMs,
        trials: new Map(),
        rank: digest(`t224:1:${m.id}.json`),
      };
    });
  });
}

/** @internal Exercises cached group resolution in the ablation tests. */
export function replayGroup(units, outcome) {
  const evidence = {
    changed: null,
    misses: [],
    interactions: [],
    unresolved: [],
  };
  if (!units.length) return evidence;
  evidence.changed = outcome(units);
  if (evidence.changed === undefined) {
    evidence.changed = null;
    evidence.unresolved.push({ units, missing: [units] });
    return evidence;
  }

  function follow(group, differs) {
    if (!differs) return;
    if (group.length === 1) {
      evidence.misses.push(group[0]);
      return;
    }
    const mid = Math.ceil(group.length / 2);
    const halves = [group.slice(0, mid), group.slice(mid)];
    const outcomes = halves.map(outcome);
    const missing = halves.filter((_, i) => outcomes[i] === undefined);
    if (missing.length) evidence.unresolved.push({ units: group, missing });
    else if (outcomes.every((v) => !v)) evidence.interactions.push(group);
    halves.forEach((half, i) => follow(half, outcomes[i]));
  }
  follow(units, evidence.changed);
  return evidence;
}

async function run(jobs) {
  const start = performance.now();
  const configurationKey = await runConfigurationKey();
  const cases = sampleCases(configurationKey);
  const statuses = { single: {} };
  const historicalStatuses = {};
  let firstRunMs = Infinity;
  let lastCheckpointMs = 0;
  function record(run) {
    firstRunMs = Math.min(firstRunMs, statSync(run.directory).birthtimeMs);
    lastCheckpointMs = Math.max(lastCheckpointMs, statSync(run.path).mtimeMs);
    const { status } = run.trial;
    statuses.single[status] = (statuses.single[status] ?? 0) + 1;
  }

  const queue = [];
  for (const mode of modes) {
    const ranked = cases
      .filter((c) => c.mode === mode)
      .sort((a, b) => a.rank.localeCompare(b.rank));
    for (const unit of ABLATABLE_UNITS) {
      const eligible = ranked.filter((c) => c.trace[unit].eligible > 0);
      const remaining = [];
      let selected = 0;
      for (const c of eligible) {
        const saved = readCheckpoint(c, [unit], configurationKey);
        if (saved.trial) {
          c.trials.set(unit, saved);
          record(saved);
          selected++;
        } else if (
          c.singles.includes(unit) ||
          readCheckpoint(c, [unit]).trial
        ) {
          queue.push({ c, unit, saved });
          selected++;
        } else {
          remaining.push({ c, unit, saved });
        }
      }
      queue.push(...remaining.slice(0, Math.max(0, 30 - selected)));
    }
  }

  for (const c of cases) {
    c.groupEvidence = replayGroup(c.group, (units) => {
      const saved = readCheckpoint(c, units);
      if (!saved.trial || saved.source === "leave-one-out") return undefined;
      if (units.length > 1) {
        const { status } = saved.trial;
        historicalStatuses[status] = (historicalStatuses[status] ?? 0) + 1;
      }
      return changed(c.base, saved.trial);
    });
  }

  queue.sort((a, b) => b.c.base.milliseconds - a.c.base.milliseconds);
  const planned = queue.length;
  const minutes =
    (queue.reduce((sum, { c }) => sum + c.wallEstimate, 0) * 8) / jobs / 60000;
  console.log(
    `${planned} new single-unit case-runs planned at ${jobs} jobs, projected ${minutes.toFixed(1)} min. Group resolution uses checkpoints only.`,
  );
  const resumed = Object.values(statuses.single).reduce((sum, n) => sum + n, 0);
  console.log(`Reusing ${resumed} single-unit checkpoints.`);
  let runs = 0;
  const failures = [];
  await Promise.all(
    Array.from({ length: jobs }, async () => {
      while (queue.length) {
        const { c, unit, saved } = queue.shift();
        try {
          const result = await evaluateSingleton(
            c,
            unit,
            saved,
            configurationKey,
          );
          c.trials.set(unit, result);
          record(result);
          if (++runs % 50 === 0)
            console.log(`${runs}/${planned} evaluated, ${queue.length} queued`);
        } catch (error) {
          console.error(saved.directory, error);
          failures.push(saved.directory);
        }
      }
    }),
  );
  if (failures.length)
    throw new Error(`Incomplete runs: ${failures.join(", ")}`);
  const stats = {
    configurationKey,
    resolution: "cached",
    sampleSeed: 1,
    planned,
    projectedMinutes: minutes,
    statuses,
    caseRunSpanMilliseconds: Number.isFinite(firstRunMs)
      ? lastCheckpointMs - firstRunMs
      : 0,
    jobs,
    runs,
    resumed,
    wallMilliseconds: performance.now() - start,
  };
  writeSummary(cases, stats, historicalStatuses);
}

// Differences are ablated minus default. Positive values favor the default.
// Status precedes the combined count of routing and introduced wiring defects.
function priority(base, trial) {
  const severity = { completed: 0, refused: 1, threw: 2 };
  const status = severity[trial.status] - severity[base.status];
  if (!base.result || !trial.result) return [status, 0, 0, 0, 0, 0];
  const a = base.result,
    b = trial.result;
  const relativeChange = (before, after) => {
    const change = (after - before) / before;
    return Math.abs(change) + Number.EPSILON >= 0.1 ? change : 0;
  };
  return [
    status,
    defects.reduce((delta, key) => delta + b[key] - a[key], 0),
    b.crossings - a.crossings,
    Math.abs(b.bends - a.bends) >= 2 ? b.bends - a.bends : 0,
    relativeChange(a.aspectRatio, b.aspectRatio),
    relativeChange(a.area, b.area),
  ];
}

export function verdict(base, trial) {
  const first = priority(base, trial).find((value) => value !== 0) ?? 0;
  return first > 0 ? "default better" : first < 0 ? "ablated better" : "tie";
}

const geometry = ["crossings", "bends", "wireLength", "aspectRatio", "area"];

export function pareto(base, trial) {
  if (base.status !== trial.status) return verdict(base, trial);
  if (!base.result || !trial.result) return "equal";
  const deltas = [...defects, ...geometry].map(
    (key) => trial.result[key] - base.result[key],
  );
  const better = deltas.some((n) => n < 0),
    worse = deltas.some((n) => n > 0);
  if (better && worse) return "mixed";
  return worse ? "default better" : better ? "ablated better" : "equal";
}

export function classify(rows) {
  if (rows.every((r) => r.eligibleCases === 0)) return "not exercised";
  const total = (key) => rows.reduce((s, r) => s + r[key], 0);
  const measured = total("measuredCases");
  if (measured < 10) return "insufficient";
  if (100 * total("changed") < measured) return "inert";
  for (const [direction, classification] of [
    ["default better", "helps"],
    ["ablated better", "hurts"],
  ]) {
    if (
      ["dev", "val"].every((split) => {
        const part = rows.filter((r) => r.split === split);
        const n = part.reduce((s, r) => s + r.changed, 0);
        return (
          n > 0 &&
          3 * part.reduce((s, r) => s + r.verdicts[direction], 0) >= 2 * n
        );
      })
    )
      return classification;
  }
  return "mixed";
}

function median(values) {
  if (!values.length) return null;
  values.sort((a, b) => a - b);
  return (
    (values[Math.floor((values.length - 1) / 2)] +
      values[Math.floor(values.length / 2)]) /
    2
  );
}

function summarize(unit, cases, mode, split) {
  const deltas = Object.fromEntries(geometry.map((k) => [k, []]));
  const row = {
    unit,
    mode,
    split,
    cases: cases.length,
    eligible: 0,
    ran: 0,
    adopted: 0,
    eligibleCases: 0,
    ranCases: 0,
    observedAdoptedCases: 0,
    unknownCases: 0,
    measuredCases: 0,
    zeroAdoptionChanged: 0,
    changed: 0,
    verdicts: { "default better": 0, "ablated better": 0, tie: 0 },
    pareto: { "default better": 0, "ablated better": 0, mixed: 0, equal: 0 },
    statuses: { completed: 0, refused: 0, threw: 0 },
    wallDeltaMs: 0,
  };
  for (const c of cases) {
    const t = c.trace[unit];
    row.eligible += t.eligible;
    row.ran += t.ran;
    row.eligibleCases += Number(t.eligible > 0);
    row.ranCases += Number(t.ran > 0);
    row.observedAdoptedCases += Number(t.adopted > 0);
    if (t.adopted === null) row.unknownCases++;
    else row.adopted += t.adopted;
    const trial = c.trials.get(unit)?.trial;
    if (!trial) continue;
    row.statuses[trial.status]++;
    row.measuredCases++;
    row.wallDeltaMs += trial.milliseconds - c.base.milliseconds;
    if (!changed(c.base, trial)) continue;
    row.changed++;
    row.zeroAdoptionChanged += Number(t.adopted === 0);
    row.verdicts[verdict(c.base, trial)]++;
    row.pareto[pareto(c.base, trial)]++;
    if (trial.result && c.base.result)
      for (const key of geometry)
        deltas[key].push(trial.result[key] - c.base.result[key]);
  }
  if (row.unknownCases) row.adopted = null;
  if (!row.measuredCases) row.wallDeltaMs = null;
  return {
    ...row,
    coverage: row.eligibleCases ? row.measuredCases / row.eligibleCases : null,
    medianDeltas: Object.fromEntries(
      geometry.map((key) => [key, median(deltas[key])]),
    ),
  };
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function gallery(unit, cases) {
  const changedCases = cases
    .filter((c) => {
      const run = c.trials.get(unit);
      return run && changed(c.base, run.trial);
    })
    .map((c) => ({
      c,
      ...c.trials.get(unit),
      rank: priority(c.base, c.trials.get(unit).trial),
    }));
  changedCases.sort((a, b) => {
    for (let i = 0; i < a.rank.length; i++)
      if (a.rank[i] !== b.rank[i]) return b.rank[i] - a.rank[i];
    return a.c.mode.localeCompare(b.c.mode) || a.c.id.localeCompare(b.c.id);
  });
  const examples = [
    ...new Set([...changedCases.slice(0, 3), ...changedCases.slice(-3)]),
  ];
  return examples
    .map(({ c, directory, trial }) => {
      const baseline = join(root, "check-default", c.mode);
      const panels = [
        ["Human", baseline, "human"],
        [`Default (${c.base.status})`, baseline, "result"],
        [`Ablated (${trial.status})`, directory, "result"],
      ].map(([label, dir, side]) => {
        const path = join(dir, c.id + "-" + side + ".svg");
        const viewBox = readFileSync(path, "utf8").match(
          /\bviewBox="([^"]+)"/u,
        );
        if (!viewBox) throw new Error(`Missing SVG viewBox: ${path}`);
        return {
          label,
          path: relative(root, path),
          width: Number(viewBox[1].split(/\s+/u)[2]),
        };
      });
      const maxWidth = Math.max(...panels.map((p) => p.width));
      return `<h3>${escapeHtml(c.id)} · ${c.mode} / ${c.split} · ${verdict(c.base, trial)}</h3><div class="panels">${panels
        .map(
          (p) =>
            `<figure><figcaption>${p.label}</figcaption><img loading="lazy" alt="${p.label}" src="${escapeHtml(p.path)}" style="width:${(100 * p.width) / maxWidth}%"></figure>`,
        )
        .join("")}</div>`;
    })
    .join("\n");
}

function writeSummary(cases, stats, historicalStatuses) {
  const rows = [],
    units = {};
  for (const unit of ABLATABLE_UNITS) {
    const unitRows = modes.flatMap((mode) =>
      ["dev", "val"].map((split) =>
        summarize(
          unit,
          cases.filter((c) => c.mode === mode && c.split === split),
          mode,
          split,
        ),
      ),
    );
    const byMode = Object.fromEntries(
      modes.map((mode) => [
        mode,
        classify(unitRows.filter((r) => r.mode === mode)),
      ]),
    );
    units[unit] = { classification: classify(unitRows), byMode };
    rows.push(...unitRows);
  }
  const groupedCases = cases
    .filter((c) => c.group.length)
    .map(({ mode, split, id, groupEvidence }) => ({
      mode,
      split,
      id,
      ...groupEvidence,
    }));
  const groups = {
    unchanged: groupedCases.filter((c) => c.changed === false).length,
    changed: groupedCases.filter((c) => c.changed === true).length,
    missing: groupedCases.filter((c) => c.changed === null).length,
    casesWithUnresolvedGroups: groupedCases.filter((c) => c.unresolved.length)
      .length,
    unresolvedGroups: groupedCases.reduce((n, c) => n + c.unresolved.length, 0),
    interactions: groupedCases.reduce((n, c) => n + c.interactions.length, 0),
    missesByUnit: Object.fromEntries(
      ABLATABLE_UNITS.map((unit) => [
        unit,
        groupedCases.filter((c) => c.misses.includes(unit)).length,
      ]),
    ),
  };
  const groupDetails = groupedCases.flatMap((c) => [
    ...c.misses.map((unit) => ["Miss", c.mode, c.id, unit, ""]),
    ...c.interactions.map((units) => [
      "Interaction",
      c.mode,
      c.id,
      units.join(", "),
      "",
    ]),
    ...c.unresolved.map(({ units, missing }) => [
      "Unresolved",
      c.mode,
      c.id,
      units.join(", "),
      missing.map((part) => part.join(", ")).join(" / "),
    ]),
  ]);
  const markdownRow = (values) => "| " + values.join(" | ") + " |";
  writeFileSync(
    join(root, "summary.json"),
    JSON.stringify(
      {
        stats,
        units,
        rows,
        historicalGroups: {
          ...groups,
          statuses: historicalStatuses,
          cases: groupedCases,
        },
        cases: cases.map((c) => ({
          mode: c.mode,
          split: c.split,
          id: c.id,
          defaultStatus: c.base.status,
          neverEligible: ABLATABLE_UNITS.filter((u) => !c.trace[u].eligible),
          unchangedAlone: [...c.trials]
            .filter(([, run]) => !changed(c.base, run.trial))
            .map(([unit]) => unit)
            .sort(),
          changedAlone: Object.fromEntries(
            [...c.trials]
              .filter(([, run]) => changed(c.base, run.trial))
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([unit, run]) => [unit, verdict(c.base, run.trial)]),
          ),
        })),
      },
      null,
      2,
    ),
  );
  const header =
    "| Unit | Mode | Split | Eligible cases | Measured | Coverage | Eligible visits | Ran | Adopted | Changed | Default better | Ablated better | Tie | Refused | Threw | Class (mode) |";
  const md = rows.map((r) => [
    r.unit,
    r.mode,
    r.split,
    r.eligibleCases,
    r.measuredCases,
    r.coverage === null ? "—" : `${(100 * r.coverage).toFixed(1)}%`,
    r.eligible,
    r.ran,
    r.adopted ?? "?",
    r.changed,
    r.verdicts["default better"],
    r.verdicts["ablated better"],
    r.verdicts.tie,
    r.statuses.refused,
    r.statuses.threw,
    units[r.unit].byMode[r.mode],
  ]);
  writeFileSync(
    join(root, "summary.md"),
    [
      "# Rule ablation",
      "",
      "Classifications use measured single-unit pairs. Fewer than 10 measurements give insufficient evidence, and fewer than 1% changed gives inert. Both splits must meet the two-thirds threshold for helps or hurts.",
      "",
      header,
      "|" + "---|".repeat(16),
      ...md.map(markdownRow),
      "",
      "## Historical grouped checks",
      "",
      `${groups.unchanged} unchanged and ${groups.changed} changed root groups. ${groups.missing} root checkpoints missing. ${groups.unresolvedGroups} unresolved groups across ${groups.casesWithUnresolvedGroups} cases. ${groups.interactions} interactions and ${Object.values(groups.missesByUnit).reduce((sum, n) => sum + n, 0)} isolated attribution misses.`,
      "",
      "These checkpoints came from earlier builds. A zero-adoption trace counts observed retained edits. A changed group can reflect an individual zero-adoption effect or interaction. An interaction is a changed group with two unchanged cached halves. Current classifications and verdict counts use only single-unit trials from the current configuration.",
      "",
      "| Finding | Mode | Case | Group units | Missing cached halves |",
      "| --- | --- | --- | --- | --- |",
      ...groupDetails.map(markdownRow),
      "",
      "## Paired changes",
      "",
      "Medians use changed pairs with two completed layouts. Positive deltas favor the default. Wall-time deltas sum measured single-unit planning times minus their paired defaults. Pruned pairs have no timing observation.",
      "",
      "| Unit | Mode | Split | Single runs | Pareto default / ablated / mixed / equal | Δ crossings | Δ bends | Δ wire length | Δ aspect | Δ area | Δ time (ms) |",
      "|" + "---|".repeat(11),
      ...rows.map(
        (r) =>
          "| " +
          [
            r.unit,
            r.mode,
            r.split,
            r.measuredCases,
            [
              r.pareto["default better"],
              r.pareto["ablated better"],
              r.pareto.mixed,
              r.pareto.equal,
            ].join(" / "),
            ...geometry.map((key) => r.medianDeltas[key]?.toFixed(3) ?? "—"),
            r.wallDeltaMs?.toFixed(1) ?? "—",
          ].join(" | ") +
          " |",
      ),
      "",
    ].join("\n"),
  );
  writeFileSync(
    join(root, "index.html"),
    `<!doctype html><html lang="en"><meta charset="utf-8"><title>Rule ablation audit</title>
<style>body{font:16px system-ui;margin:2rem}section{border-top:1px solid #aaa}.panels{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:1rem}figure{margin:0;text-align:center}figcaption{padding:.4rem}img{height:auto}nav{line-height:1.8}</style>
<h1>Rule ablation audit</h1><p>Changed cases at the extremes of the verdict order. All three drawings in each row share a scale. A refusal shows the evaluator’s input.</p>
<nav>${ABLATABLE_UNITS.map((u) => `<a href="#${u}">${u}</a>`).join(" · ")}</nav>
${ABLATABLE_UNITS.map((u) => `<section id="${u}"><h2>${u} · ${units[u].classification}</h2>${gallery(u, cases) || "<p>No changed cases.</p>"}</section>`).join("\n")}</html>\n`,
  );
  console.log(`Wrote ${root}/summary.json, summary.md and index.html`);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const args = process.argv.slice(2);
  const usage =
    "Usage: node scripts/auto-layout-ablation.mjs [--jobs n] [--resolve cached]";
  let jobs = 8;
  for (let i = 0; i < args.length; i += 2) {
    const [option, value] = args.slice(i, i + 2);
    if (option === "--jobs") jobs = Number(value);
    else if (option !== "--resolve" || value !== "cached")
      throw new Error(usage);
  }
  if (!Number.isSafeInteger(jobs) || jobs < 1) throw new Error(usage);
  await run(jobs);
}
