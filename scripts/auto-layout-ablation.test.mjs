import { expect, it } from "vitest";
import { classify, replayGroup, verdict } from "./auto-layout-ablation.mjs";

const base = {
  status: "completed",
  result: {
    missing: 0,
    floating: 0,
    crossings: 2,
    bends: 4,
    aspectRatio: 2,
    area: 100,
    wireLength: 30,
  },
};
const compare = (overrides) =>
  verdict(base, { ...base, result: { ...base.result, ...overrides } });

it("orders refusal, visible connectivity, crossings, bends, shape and area", () => {
  expect(verdict(base, { status: "refused", result: null })).toBe(
    "default better",
  );
  expect(compare({ floating: 1, crossings: 0 })).toBe("default better");
  expect(compare({ missing: 1, area: 2 })).toBe("default better");
  expect(compare({ crossings: 1, bends: 12 })).toBe("ablated better");
  expect(compare({ bends: 6, aspectRatio: 1 })).toBe("default better");
  expect(compare({ bends: 5, aspectRatio: 2.2, area: 80 })).toBe(
    "default better",
  );
  expect(compare({ aspectRatio: 1.8, area: 120 })).toBe("ablated better");
  expect(compare({ aspectRatio: 2.1, area: 90 })).toBe("ablated better");
  expect(compare({ bends: 3, area: 91, wireLength: 1 })).toBe("tie");
});

it("classifies coverage, strict one-percent cutoff and two-thirds on both splits", () => {
  const rows = (dev, val, changes = 3, measuredCases = 100) =>
    [dev, val].map(([d, a], i) => ({
      split: i ? "val" : "dev",
      eligibleCases: 200,
      measuredCases,
      changed: changes,
      verdicts: {
        "default better": d,
        "ablated better": a,
        tie: changes - d - a,
      },
    }));
  expect(classify([{ eligibleCases: 0 }])).toBe("not exercised");
  const sparse = rows([3, 0], [3, 0], 3, 5);
  expect(classify([{ ...sparse[0], measuredCases: 4 }, sparse[1]])).toBe(
    "insufficient",
  );
  expect(classify(sparse)).toBe("helps");
  expect(classify(rows([1, 0], [1, 0], 1, 101))).toBe("inert");
  expect(classify(rows([1, 0], [1, 0], 1))).toBe("helps");
  expect(classify(rows([2, 1], [2, 0]))).toBe("helps");
  expect(classify(rows([1, 2], [0, 2]))).toBe("hurts");
  expect(classify(rows([3, 0], [1, 2]))).toBe("mixed");
  expect(
    classify(
      rows([2, 1], [0, 0]).map((r) =>
        r.split === "val" ? { ...r, changed: 0 } : r,
      ),
    ),
  ).toBe("mixed");
});

it("replays available group halves and records missing branches and interactions", () => {
  const checks = new Map([
    ["A,B,C,D,E,F,G,H", true],
    ["A,B,C,D", true],
    ["A,B", true],
    ["A", true],
    ["C,D", true],
    ["C", false],
    ["D", false],
  ]);
  const read = (units) => checks.get(units.join(","));
  expect(replayGroup(["A", "B", "C", "D", "E", "F", "G", "H"], read)).toEqual({
    changed: true,
    misses: ["A"],
    interactions: [["C", "D"]],
    unresolved: [
      {
        units: ["A", "B", "C", "D", "E", "F", "G", "H"],
        missing: [["E", "F", "G", "H"]],
      },
      { units: ["A", "B"], missing: [["B"]] },
    ],
  });
  expect(replayGroup(["C"], read).changed).toBe(false);
  expect(replayGroup(["C", "E"], read).unresolved).toEqual([
    { units: ["C", "E"], missing: [["C", "E"]] },
  ]);
});
