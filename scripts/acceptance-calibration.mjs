// Report-only analysis of exact drawings from the owner's review pages.
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { readabilityScore } from "../packages/auto-layout/dist/readability-metrics.js";
import { verdict } from "./auto-layout-ablation.mjs";

const v1 = "fable-acceptance-v1-37842068e5c2";
const v2 = "fable-acceptance-v2-cc056a86c526";
const v4 = "fable-acceptance-v4-033156a4e2cb";
const v5 = "fable-acceptance-v5-903eda7cc61e";
// The review builders name these sources. T119 (v1) was never committed.
const sources = { [v2]: "af3a8e7f", [v4]: "fcd8fc4a", [v5]: "c116f553" };
const erc = ["danglingWires", "unconnectedPins", "touchingNotConnected"];
const binary = ["acceptable", "needs-improvement"];
const directions = ["better", "same", "worse"];
const seed = "T228-round-1";
const hash = (value) => createHash("sha256").update(value).digest("hex");
const read = (path) => JSON.parse(readFileSync(path, "utf8"));

function drawing(m) {
  const values = {
    bends: m.bends,
    crossings: m.crossings,
    wireLength: m.wireLength,
    layoutWidth: m.layoutWidth,
    layoutHeight: m.layoutHeight,
    area: m.layoutWidth * m.layoutHeight,
    aspectRatio: m.aspectRatio,
    missing: m.missingConnections,
    floating: m.floatingPins.length,
    ...Object.fromEntries(
      erc.map((k) => [k, m.visibleIntegrity.erc[k].length]),
    ),
    pairGrouping: m.readingProfile.pairGrouping.violations,
    portOrder: m.readabilityMetrics.portOrder.violations,
    closeParallelLength: m.parallelWires.closeOverlapGrid,
    routedScore: m.legacyScore,
    selectionReadability: readabilityScore(m.readabilityMetrics),
  };
  for (const [name, value] of Object.entries(values))
    if (!Number.isFinite(value) || value < 0)
      throw new Error(`Invalid drawing metric ${name}: ${value}`);
  return values;
}

function profile(m) {
  const { opportunities, measuredTraces, totalBends, totalSpacingGrid } =
    m.seriesRC;
  return {
    readabilityMetrics: m.readabilityMetrics,
    readingProfile: m.readingProfile,
    parallelWires: m.parallelWires,
    seriesRC: { opportunities, measuredTraces, totalBends, totalSpacingGrid },
  };
}

function measure(c, commit) {
  const human = drawing(c.human);
  const result = drawing(c.result);
  const introduced = Object.fromEntries(
    erc.map((k) => [k, c.integrity.introduced[k].length]),
  );
  return {
    commit,
    human,
    result,
    introduced,
    profiles: { human: profile(c.human), result: profile(c.result) },
    ratios: Object.fromEntries(
      Object.keys(human).map((k) => [
        k,
        human[k] ? result[k] / human[k] : null,
      ]),
    ),
    features: {
      bends: result.bends,
      relativeBends: (1 + result.bends) / (1 + human.bends),
      crossings: result.crossings,
      aspectRatio: result.aspectRatio,
      pairGrouping: result.pairGrouping,
      portOrder: result.portOrder,
      closeParallelLength: result.closeParallelLength,
      defects:
        result.missing +
        result.floating +
        Object.values(introduced).reduce((a, b) => a + b, 0),
    },
  };
}

export function buildDataset(labels, runs) {
  const drawings = new Map();
  for (const { commit, cases } of runs) {
    for (const c of cases) {
      if (
        c.status !== "completed" ||
        !c.result ||
        !c.human ||
        !/^[a-f0-9]{64}$/u.test(c.planHash)
      )
        continue;
      const key = c.id + "/" + c.planHash;
      if (!drawings.has(key)) drawings.set(key, []);
      drawings.get(key).push({ c, commit });
    }
  }
  const answers = new Map(
    labels.map((b) => [b.batchId, new Map(b.answers.map((a) => [a.id, a]))]),
  );
  if (answers.size !== labels.length) throw new Error("Duplicate label batch");
  const rows = [];
  const batches = [];
  for (const { batchId, answers: batch } of labels) {
    if (answers.get(batchId).size !== batch.length)
      throw new Error(`Duplicate case in ${batchId}`);
    const summary = {
      batchId,
      total: batch.length,
      matched: 0,
      commits: {},
      unmatched: [],
      excluded: 0,
    };
    for (const a of batch) {
      if (!/^[a-f0-9]{64}$/u.test(a.planHash))
        throw new Error(`Invalid label planHash for ${batchId}/${a.id}`);
      const matches = drawings.get(a.id + "/" + a.planHash);
      if (!matches) {
        summary.unmatched.push(a.id);
        continue;
      }
      const { c, commit } =
        matches.find(
          (m) => sources[batchId] && m.commit.startsWith(sources[batchId]),
        ) ?? matches[0];
      const excluded = !binary.includes(a.verdict);
      if (excluded && a.verdict && a.verdict !== "cannot-judge")
        throw new Error(`Unknown verdict: ${a.verdict}`);
      summary.matched++;
      summary.commits[commit] = (summary.commits[commit] ?? 0) + 1;
      if (excluded) summary.excluded++;
      const row = {
        batchId,
        ...a,
        excluded,
        ...measure(c, commit),
        previous: null,
      };
      if (directions.includes(a.versus)) {
        // v4 showed the original v1/v2 panel. v5 showed the T140 panel,
        // including earlier answers explicitly carried over with the same hash.
        const priorBatches =
          batchId === v4 ? [v1, v2] : batchId === v5 ? [v4, v1, v2] : [];
        const prior = priorBatches
          .map((id) => answers.get(id)?.get(a.id))
          .find(Boolean);
        const candidates = prior && drawings.get(a.id + "/" + prior.planHash);
        const old =
          batchId === v5
            ? candidates?.find((m) => m.commit.startsWith(sources[v4]))
            : candidates?.[0];
        if (old) {
          const { result, introduced } = measure(old.c, old.commit);
          row.previous = {
            planHash: prior.planHash,
            commit: old.commit,
            result,
            introduced,
          };
        }
      }
      rows.push(row);
    }
    batches.push(summary);
  }
  return { rows, batches };
}

export function splitCases(rows) {
  const ids = [...new Set(rows.map((r) => r.id))].sort((a, b) =>
    hash(seed + "/" + a).localeCompare(hash(seed + "/" + b)),
  );
  const calibration = new Set(ids.slice(0, Math.round(0.6 * ids.length)));
  return {
    calibration: rows.filter((r) => calibration.has(r.id)),
    heldOut: rows.filter((r) => !calibration.has(r.id)),
  };
}

export function noWorse({ result, human }) {
  return [
    "bends",
    "crossings",
    "aspectRatio",
    "missing",
    "floating",
    ...erc,
  ].every((k) => result[k] <= human[k]);
}

function pairVerdict(row) {
  const compact = (r) => ({
    status: "completed",
    result: { ...r.result, ...r.introduced },
  });
  const decision = verdict(compact(row.previous), compact(row));
  return { "default better": "worse", "ablated better": "better", tie: "same" }[
    decision
  ];
}

function counts(rows, predict) {
  let falseAccepts = 0,
    falseRejects = 0;
  for (const r of rows) {
    const accept = predict(r);
    if (accept && r.verdict !== "acceptable") falseAccepts++;
    if (!accept && r.verdict === "acceptable") falseRejects++;
  }
  const correct = rows.length - falseAccepts - falseRejects;
  return {
    n: rows.length,
    correct,
    agreement: rows.length ? correct / rows.length : null,
    falseAccepts,
    falseRejects,
  };
}

// A lower penalty is better. Empty cuts accept all. rejectAll represents
// the other constant classifier without an infinite JSON threshold.
export function accepts(model, features) {
  return (
    !model.rejectAll &&
    model.cuts.every(({ feature, maximum }) => features[feature] <= maximum)
  );
}

function selectCuts(rows, names, depth, falseAcceptCost) {
  let best;
  let bestLoss = Infinity;
  let bestFalseAccepts = Infinity;
  let bestSize = Infinity;
  function consider(model) {
    const { falseAccepts, falseRejects } = counts(rows, (r) =>
      accepts(model, r.features),
    );
    const loss = falseAcceptCost * falseAccepts + falseRejects,
      size = model.cuts.length;
    if (
      loss < bestLoss ||
      (loss === bestLoss &&
        (falseAccepts < bestFalseAccepts ||
          (falseAccepts === bestFalseAccepts && size < bestSize)))
    ) {
      best = model;
      bestLoss = loss;
      bestFalseAccepts = falseAccepts;
      bestSize = size;
    }
  }
  consider({ cuts: [], rejectAll: true });
  consider({ cuts: [] });
  const cuts = names.flatMap((feature) => {
    const values = [...new Set(rows.map((r) => r.features[feature]))].sort(
      (a, b) => a - b,
    );
    return values.slice(0, -1).map((maximum) => ({ feature, maximum }));
  });
  for (const [i, cut] of cuts.entries()) {
    consider({ cuts: [cut] });
    if (depth === 2)
      for (let j = i + 1; j < cuts.length; j++)
        if (cuts[j].feature !== cut.feature) consider({ cuts: [cut, cuts[j]] });
  }
  return best;
}

export function fit(calibration) {
  const rows = calibration.filter((r) => !r.excluded);
  if (!rows.length) throw new Error("Empty calibration sample");
  const models = {};
  for (const name of ["routedScore", "selectionReadability"])
    models[name] = selectCuts(
      rows.map((r) => ({ ...r, features: r.result })),
      [name],
      1,
      1,
    );
  models.acceptance = selectCuts(rows, Object.keys(rows[0].features), 2, 2);
  return models;
}

function scoreSplit(split, models) {
  const rows = split.filter((r) => !r.excluded);
  const scores = { noWorse: counts(rows, noWorse) };
  for (const [name, model] of Object.entries(models))
    scores[name] = counts(rows, (r) =>
      accepts(model, name === "acceptance" ? r.features : r.result),
    );
  const eligible = rows.filter((r) => directions.includes(r.versus));
  const pairs = eligible.filter((r) => r.previous);
  const confusion = Object.fromEntries(
    directions.map((d) => [d, { better: 0, same: 0, worse: 0 }]),
  );
  for (const r of pairs) confusion[r.versus][pairVerdict(r)]++;
  const correct = directions.reduce((sum, d) => sum + confusion[d][d], 0);
  scores.t224 = {
    eligible: eligible.length,
    n: pairs.length,
    correct,
    agreement: pairs.length ? correct / pairs.length : null,
    falseAccepts: confusion.same.better + confusion.worse.better,
    falseRejects: confusion.better.same + confusion.better.worse,
    confusion,
  };
  return scores;
}

// Resample whole cases to keep repeated labels together in the interval.
function agreementInterval(rows, model) {
  const groups = new Map();
  for (const r of rows.filter((r) => !r.excluded)) {
    if (!groups.has(r.id)) groups.set(r.id, { correct: 0, n: 0 });
    const g = groups.get(r.id);
    g.n++;
    g.correct += Number(
      accepts(model, r.features) === (r.verdict === "acceptable"),
    );
  }
  const cases = [...groups.keys()].sort().map((id) => groups.get(id));
  if (!cases.length) return null;
  let state = 228;
  const samples = [];
  for (let i = 0; i < 10000; i++) {
    let correct = 0,
      n = 0;
    for (let j = 0; j < cases.length; j++) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      const g = cases[Math.floor((state / 2 ** 32) * cases.length)];
      correct += g.correct;
      n += g.n;
    }
    samples.push(correct / n);
  }
  samples.sort((a, b) => a - b);
  return [samples[249], samples[9749]];
}

function reason(r) {
  if (r.tags.length) return r.tags[0];
  const clues = [
    ["connectivity", /断|悬空|没连|短路/u],
    ["crossings", /交叉/u],
    ["bends or detours", /拐|弯|绕|长线/u],
    ["spacing or outline", /太近|很近|太远|宽|狭长|紧凑/u],
    ["alignment or symmetry", /齐|拉平|对称|翻转|水平|竖直|并排/u],
    ["ports or labels", /输入|输出|端口|标注|标签/u],
  ];
  return (
    clues.find(([, pattern]) => pattern.test(r.comment))?.[0] ??
    (r.comment ? "other owner comment" : "no reason recorded")
  );
}

export function evaluate(rows) {
  const { calibration, heldOut } = splitCases(rows);
  const models = fit(calibration);
  const misses = heldOut.filter(
    (r) =>
      !r.excluded &&
      accepts(models.acceptance, r.features) !== (r.verdict === "acceptable"),
  );
  return {
    seed,
    calibrationIds: [...new Set(calibration.map((r) => r.id))].sort(),
    heldOutIds: [...new Set(heldOut.map((r) => r.id))].sort(),
    models,
    calibration: scoreSplit(calibration, models),
    heldOut: scoreSplit(heldOut, models),
    heldOutAgreement95: agreementInterval(heldOut, models.acceptance),
    heldOutErrors: Object.groupBy(
      misses.map((r) => ({
        reason: reason(r),
        batchId: r.batchId,
        id: r.id,
        verdict: r.verdict,
        tags: r.tags,
        comment: r.comment,
      })),
      (r) => r.reason,
    ),
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const { values } = parseArgs({
    options: {
      labels: { type: "string" },
      reports: { type: "string" },
      out: { type: "string" },
    },
  });
  if (!values.labels || !values.reports || !values.out)
    throw new Error(
      "Usage: acceptance-calibration.mjs --labels DIR --reports DIR --out DIR",
    );
  const labels = readdirSync(values.labels)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => read(join(values.labels, f)));
  const runs = readdirSync(values.reports)
    .filter((d) => /^[a-f0-9]{8,40}$/u.test(d))
    .sort()
    .map((commit) => ({
      commit,
      cases: read(join(values.reports, commit, "report.json")).cases,
    }));
  const { batches, rows } = buildDataset(labels, runs);
  console.table(
    batches.map(({ batchId, total, matched, excluded }) => ({
      batchId,
      total,
      matched,
      excluded,
    })),
  );
  if (rows.length < 100)
    throw new Error(
      `Only ${rows.length} exact matches; calibration requires 100`,
    );
  const result = { batches, ...evaluate(rows) };
  mkdirSync(values.out, { recursive: true });
  writeFileSync(
    join(values.out, "dataset.json"),
    JSON.stringify(rows, null, 2) + "\n",
  );
  writeFileSync(
    join(values.out, "result.json"),
    JSON.stringify(result, null, 2) + "\n",
  );
  console.table(result.heldOut);
}
