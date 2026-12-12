import { expect, it } from "vitest";
import { planAutoLayout } from "../src/index.js";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import { generatePlacementCandidatesV2 } from "../src/v2/parametric-placer.js";
import { placementSignatureV2 } from "../src/v2/placer-small-exact.js";
import { differentialChain } from "./v2-stage-axes.test-support.js";

async function compile(stages: number) {
  const { document, resolver } = await differentialChain(stages);
  const ir = compileCircuitV2(document, resolver, { presentation: "netlist" });
  if ("error" in ir) throw new Error(ir.error.message);
  return ir;
}

it("keeps the original axis and a split placement within two route slots", async () => {
  const ir = await compile(6);
  const original = [...ir.sharedStageAxes];
  expect(original).toHaveLength(6);
  const generate = () =>
    generatePlacementCandidatesV2(ir, { search: { seed: 1, evaluations: 2 } });
  const candidates = generate();
  expect(candidates).toHaveLength(2);
  const axes = candidates.map(({ placements }) => {
    const centers = new Set<number>();
    for (let i = 0; i < 6; i++) {
      const left = placements.get(`ML${i}`)!.position;
      const right = placements.get(`MR${i}`)!.position;
      expect(left.y).toBe(right.y);
      centers.add((left.x + right.x) / 2);
    }
    return centers.size;
  });
  expect(axes).toContain(1);
  expect(Math.max(...axes)).toBeGreaterThan(1);
  expect([...ir.sharedStageAxes]).toEqual(original);
  expect(generate().map(placementSignatureV2)).toEqual(
    candidates.map(placementSignatureV2),
  );
}, 15000);

it("keeps separate shared, grouped and folded placements within the route budget", async () => {
  const ir = await compile(6);
  const candidates = generatePlacementCandidatesV2(ir, {
    search: { seed: 1, evaluations: 5 },
  });
  expect(candidates).toHaveLength(5);
  const grouped = candidates.find((c) => c.tag === "split-axis");
  const folded = candidates.find((c) => c.tag === "folded-axis");
  expect(grouped?.requiredSeed).toBe(true);
  expect(folded?.requiredSeed).toBe(true);
  expect(grouped?.bandByInstance).toBeUndefined();
  const columns = Array.from(
    { length: 6 },
    (_, i) => grouped?.placements.get(`ML${i}`)?.position.x,
  );
  expect(columns).toEqual([
    columns[0],
    columns[0],
    columns[2],
    columns[2],
    columns[4],
    columns[4],
  ]);
  expect(new Set(columns).size).toBe(3);
  expect(new Set(folded?.bandByInstance?.values()).size).toBe(2);
  expect(new Set(candidates.map(placementSignatureV2)).size).toBe(5);
}, 15000);

it("skips short and pinned axes, quick planning and single trials", async () => {
  const short = await compile(3);
  const ir = await compile(4);
  const ordinary = (candidate: typeof ir, evaluations: number) =>
    generatePlacementCandidatesV2(candidate, {
      search: { seed: 1, evaluations },
    }).map((c) => c.tag);
  expect(short.sharedStageAxes.size).toBe(3);
  expect(ir.sharedStageAxes.size).toBe(4);
  const instances = new Map(ir.instances);
  const fixed = instances.get("ML0");
  if (!fixed) throw new Error("missing input transistor");
  instances.set(fixed.id, { ...fixed, fixed: true });
  for (const tags of [
    ordinary(short, 3),
    ordinary({ ...ir, instances }, 3),
    ordinary(ir, 0),
    ordinary(ir, 1),
  ]) {
    expect(tags).not.toContain("split-axis");
    expect(tags).not.toContain("folded-axis");
  }
}, 15000);

it("keeps short axes separate when their original owner moved to a longer axis", async () => {
  const ir = await compile(6);
  // Coupled chains can reassign ML0 while two other stages still share
  // the axis named ML0. A new group starting at ML0 needs its own key.
  const sharedStageAxes = new Map([
    ["ML0", "ML1"],
    ["ML1", "ML1"],
    ["ML2", "ML1"],
    ["ML3", "ML1"],
    ["ML4", "ML0"],
    ["ML5", "ML0"],
  ]);
  const candidates = generatePlacementCandidatesV2(
    { ...ir, sharedStageAxes },
    { search: { seed: 1, evaluations: 2 } },
  );
  const grouped = candidates.find((c) => c.tag === "split-axis");
  if (!grouped) throw new Error("expected a grouped placement");
  const center = (i: number) => {
    const left = grouped.placements.get(`ML${i}`);
    const right = grouped.placements.get(`MR${i}`);
    if (!left || !right) throw new Error("missing differential pair");
    return (left.position.x + right.position.x) / 2;
  };
  expect(center(4)).toBe(center(5));
  expect(center(0)).not.toBe(center(4));
}, 15000);

it.each([
  { stages: 6, loads: 6, incumbent: "macro-2row" },
  { stages: 5, loads: 4, incumbent: "macro-1row-polished" },
  { stages: 4, loads: 2, incumbent: "macro-1row-polished" },
])(
  "keeps an original finalist for $stages stages with loads on $loads stages",
  async ({ stages, loads, incumbent }) => {
    const { document, resolver } = await differentialChain(stages, loads);
    const ir = compileCircuitV2(document, resolver, {
      presentation: "netlist",
    });
    if ("error" in ir) throw new Error(ir.error.message);
    const candidates = generatePlacementCandidatesV2(ir, {
      search: { seed: 1, evaluations: 2 },
    });
    expect(candidates.map((c) => c.tag).sort()).toEqual([
      "folded-axis",
      incumbent,
    ]);
  },
  15000,
);

it("keeps the polished layout and the two-row macro when a loaded chain has three trials", async () => {
  const { document, resolver } = await differentialChain(5, 4);
  const ir = compileCircuitV2(document, resolver, { presentation: "netlist" });
  if ("error" in ir) throw new Error(ir.error.message);
  const candidates = generatePlacementCandidatesV2(ir, {
    search: { seed: 1, evaluations: 3 },
  });
  expect(candidates.map((c) => c.tag).sort()).toEqual([
    "folded-axis",
    "macro-1row-polished",
    "macro-2row",
  ]);
}, 15000);

it.each([3, 4, 5])(
  "keeps the crossing-reduced original placement for a partially loaded chain with %i trials",
  async (evaluations) => {
    const { document, resolver } = await differentialChain(4, 3);
    const ir = compileCircuitV2(document, resolver, {
      presentation: "netlist",
    });
    if ("error" in ir) throw new Error(ir.error.message);
    const candidates = generatePlacementCandidatesV2(ir, {
      search: { seed: 1, evaluations },
    });
    expect(candidates).toHaveLength(evaluations);
    expect(candidates.some((c) => c.tag === "b1" && c.requiredSeed)).toBe(true);
    expect(candidates.filter((c) => c.tag.endsWith("-axis"))).toHaveLength(
      evaluations === 5 ? 2 : 1,
    );
  },
  15000,
);

it("preserves the same loaded-chain finalists with an unexpired deadline", async () => {
  const { document, resolver } = await differentialChain(6, 6);
  const ir = compileCircuitV2(document, resolver, { presentation: "netlist" });
  if ("error" in ir) throw new Error(ir.error.message);
  const signatures = (deadline?: number) =>
    generatePlacementCandidatesV2(ir, {
      search: {
        seed: 1,
        evaluations: 2,
        ...(deadline === undefined ? {} : { deadline }),
      },
    }).map(placementSignatureV2);
  expect(signatures(Date.now() + 3600000)).toEqual(signatures());
}, 15000);

it("routes original finalists in proxy order before optional trials under a deadline", async () => {
  const { document, resolver } = await differentialChain(4, 4);
  const ir = compileCircuitV2(document, resolver, { presentation: "netlist" });
  if ("error" in ir) throw new Error(ir.error.message);
  const candidates = generatePlacementCandidatesV2(ir, {
    search: { seed: 1, evaluations: 3, deadline: Date.now() + 60000 },
  });
  expect(candidates.map((c) => c.tag)).toEqual([
    "macro-1row-polished",
    "macro-2row",
    "folded-axis",
  ]);
}, 15000);

it.each([
  { x: 300, y: 625, width: 600, height: 950, evaluations: 2 },
  { x: 250, y: 850, width: 700, height: 1500, evaluations: 3 },
])(
  "keeps a clear placement around locked drafting with $evaluations trials",
  async ({ x, y, width, height, evaluations }) => {
    const { document, resolver } = await differentialChain(4);
    const center = { x, y };
    document.drafting = {
      objects: [
        {
          id: "locked",
          kind: "rectangle",
          locked: true,
          zIndex: 0,
          anchor: { kind: "free", position: center },
          center,
          width,
          height,
          rotation: 0,
          lineStyle: "solid",
        },
      ],
    };
    const result = planAutoLayout(document, resolver, {
      engine: "v2",
      presentation: "netlist",
      search: { seed: 1, evaluations },
    });
    expect(
      result.diagnostics.filter(
        (d) => d.severity === "error" || d.code === "AUTO_LAYOUT_V2_FALLBACK",
      ),
    ).toEqual([]);
    expect(result.edits.length).toBeGreaterThan(0);
  },
  30_000,
);
