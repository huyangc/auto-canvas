import { expect, it } from "vitest";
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
    search: { seed: 1, evaluations: 3 },
  });
  expect(candidates).toHaveLength(3);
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
  expect(new Set(candidates.map(placementSignatureV2)).size).toBe(3);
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
