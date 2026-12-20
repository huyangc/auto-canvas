import { expect, it } from "vitest";
import { readabilityWeights } from "../packages/auto-layout/dist/readability-selection-weights.js";
import {
  accepts,
  buildDataset,
  evaluate,
  fit,
  noWorse,
  splitCases,
} from "./acceptance-calibration.mjs";

const v2 = "fable-acceptance-v2-cc056a86c526";
const v4 = "fable-acceptance-v4-033156a4e2cb";
const v5 = "fable-acceptance-v5-903eda7cc61e";
const oldHash = "a".repeat(64),
  newHash = "b".repeat(64);
const erc = {
  danglingWires: [],
  touchingNotConnected: [],
  unconnectedPins: [],
};
function measurement(id, planHash, bends) {
  const metrics = {
    bends,
    crossings: 0,
    wireLength: 100,
    layoutWidth: 20,
    layoutHeight: 10,
    aspectRatio: 2,
    missingConnections: 0,
    floatingPins: [],
    visibleIntegrity: { erc },
    seriesRC: {
      opportunities: 0,
      measuredTraces: 0,
      totalBends: null,
      totalSpacingGrid: null,
    },
    readingProfile: { pairGrouping: { violations: 0 } },
    parallelWires: { closeOverlapGrid: 0 },
    readabilityMetrics: Object.fromEntries(
      Object.keys(readabilityWeights).map((key) => [
        key,
        { violations: key === "crossings" ? 1 : 0 },
      ]),
    ),
    legacyScore: 5,
    readabilityScore: 999,
  };
  return {
    id,
    planHash,
    status: "completed",
    result: metrics,
    human: { ...metrics, bends: 2 },
    integrity: { introduced: erc },
  };
}
const answer = (id, planHash, verdict = "acceptable") => ({
  id,
  planHash,
  verdict,
  tags: [],
  comment: "",
});

it("matches both identities, counts exclusions, and uses the planner's selection weights", () => {
  const labels = [
    {
      batchId: v2,
      answers: [
        answer("a", oldHash),
        answer("b", newHash),
        answer("c", oldHash, null),
        answer("d", oldHash, "cannot-judge"),
      ],
    },
  ];
  const cases = ["a", "b", "c", "d", "other"].map((id) =>
    measurement(id, id === "other" ? newHash : oldHash, 3),
  );
  const { rows, batches } = buildDataset(labels, [
    { commit: "af3a8e7f", cases },
  ]);
  expect(batches[0]).toMatchObject({
    matched: 3,
    total: 4,
    excluded: 2,
    unmatched: ["b"],
    commits: { af3a8e7f: 3 },
  });
  expect(rows.map((r) => r.excluded)).toEqual([false, true, true]);
  expect(rows[0].ratios).toMatchObject({ bends: 1.5, crossings: null });
  expect(rows[0].result.selectionReadability).toBe(
    readabilityWeights.crossings.weight / readabilityWeights.crossings.scale,
  );
  expect(noWorse(rows[0])).toBe(false);
  expect(noWorse({ ...rows[0], result: rows[0].human })).toBe(true);
  expect(
    noWorse({ ...rows[0], result: { ...rows[0].human, floating: 1 } }),
  ).toBe(false);
});

it("evaluates the shown comparison, including a v5 carry-over, only with both exact drawings", () => {
  const ids = Array.from({ length: 10 }, (_, i) => String(i));
  const older = ids.map((id) => answer(id, oldHash));
  const later = ids.map((id) => ({ ...answer(id, newHash), versus: "better" }));
  const runs = [
    { commit: "af3a8e7f", cases: ids.map((id) => measurement(id, oldHash, 6)) },
    { commit: "fcd8fc4a", cases: ids.map((id) => measurement(id, newHash, 2)) },
  ];
  const labels = [
    { batchId: v2, answers: older },
    { batchId: v4, answers: later },
  ];
  const { rows } = buildDataset(labels, runs);
  const analysis = evaluate(rows);
  expect(analysis.heldOut.t224).toMatchObject({
    eligible: 4,
    n: 4,
    agreement: 1,
    falseAccepts: 0,
    falseRejects: 0,
  });
  expect(
    buildDataset(labels, runs.slice(1)).rows.every((r) => r.previous === null),
  ).toBe(true);
  // v5's previous panel must have been reproduced by T140 even if an older
  // batch label has the same hash.
  const v5Labels = [labels[0], { batchId: v5, answers: later }];
  expect(buildDataset(v5Labels, runs).rows.at(-1).previous).toBeNull();
  const carried = [
    runs[0],
    { ...runs[1], commit: "c116f553" },
    { commit: "fcd8fc4a", cases: [measurement("9", oldHash, 6)] },
  ];
  expect(buildDataset(v5Labels, carried).rows.at(-1).previous).toMatchObject({
    commit: "fcd8fc4a",
    planHash: oldHash,
  });
});

function sample(id, bends, crossings, verdict) {
  return {
    id,
    verdict,
    tags: [],
    comment: "",
    result: { routedScore: bends, selectionReadability: crossings },
    human: {},
    features: { bends, crossings },
  };
}

it("fits monotone rules, favors a false reject on a cost tie, and omits excluded labels", () => {
  const rows = [
    sample("one", 0, 0, "acceptable"),
    sample("two", 1, 0, "acceptable"),
    sample("three", 2, 0, "needs-improvement"),
    sample("four", 0, 1, "needs-improvement"),
    { ...sample("five", 2, 1, "acceptable"), excluded: true },
  ];
  const model = fit(rows);
  expect(model.acceptance.cuts).toHaveLength(2);
  expect(
    rows.slice(0, 4).map((r) => accepts(model.acceptance, r.features)),
  ).toEqual([true, true, false, false]);
  const tie = fit([
    sample("a", 0, 0, "acceptable"),
    sample("b", 0, 0, "acceptable"),
    sample("c", 0, 0, "needs-improvement"),
  ]);
  expect(accepts(tie.acceptance, { bends: 0, crossings: 0 })).toBe(false);
  expect(accepts(tie.routedScore, { routedScore: 0 })).toBe(true);
});

it("keeps repeated cases together, with a stable split and a fit independent of held-out verdicts", () => {
  const rows = Array.from({ length: 10 }, (_, i) =>
    sample(String(i), i, 0, i < 5 ? "acceptable" : "needs-improvement"),
  );
  rows.push({ ...rows[2] });
  const { calibration, heldOut } = splitCases(rows);
  const ids = (part) => [...new Set(part.map((r) => r.id))].sort();
  expect(ids(calibration)).toHaveLength(6);
  expect(ids(heldOut)).toHaveLength(4);
  expect(ids(heldOut).some((id) => ids(calibration).includes(id))).toBe(false);
  expect(ids(splitCases(rows.toReversed()).heldOut)).toEqual(ids(heldOut));
  const before = evaluate(rows);
  const after = evaluate([
    ...calibration,
    ...heldOut.map((r) => ({
      ...r,
      verdict: r.verdict === "acceptable" ? "needs-improvement" : "acceptable",
    })),
  ]);
  expect(after.models).toEqual(before.models);
  expect(
    after.heldOut.acceptance.correct + before.heldOut.acceptance.correct,
  ).toBe(heldOut.length);
});
