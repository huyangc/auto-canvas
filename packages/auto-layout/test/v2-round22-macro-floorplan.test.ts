import { createEmptyProject, type SchematicDocument } from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { describe, expect, it, vi } from "vitest";
import { emitAndPolishLayoutV2 } from "../src/v2/label-and-emit.js";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import { generatePlacementCandidatesV2 } from "../src/v2/parametric-placer.js";
import { routeLayoutV2 } from "../src/v2/pathfinder-router.js";
import { buildMacroClusterPlanV2 } from "../src/v2/placer-macro-floorplan.js";
import { coreDeviceCountV2 } from "../src/v2/component-semantics.js";
import { buildInitialState } from "../src/v2/placer-stages.js";
import { cascade } from "./v2-search-fixtures.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("macro-layout", "Macro layout"),
  builtInSymbols,
);
const quick = { search: { seed: 1, evaluations: 0 } };

function compile(document: SchematicDocument) {
  const ir = compileCircuitV2(document, resolver, quick);
  if ("error" in ir) throw new Error(ir.error.message);
  return ir;
}

function blockOf(id: string) {
  return Math.floor(Number(id.slice(1)) / 4);
}

describe("v2 macro floorplanning", () => {
  it("keeps weakly connected blocks contiguous in the routed one-row floorplan", () => {
    const ir = compile(cascade(8, 3));
    const candidates = generatePlacementCandidatesV2(ir, quick);
    expect(candidates).toHaveLength(6);
    const strip = candidates.find(({ tag }) => tag === "macro-1row");
    expect(strip).toBeDefined();
    if (!strip) return;
    const blocks = [...strip.placements]
      .filter(([id]) => /^[pn]\d+$/u.test(id))
      .sort(([, a], [, b]) => a.position.x - b.position.x)
      .map(([id]) => blockOf(id));
    expect(blocks).toEqual([
      ...Array<number>(8).fill(0),
      ...Array<number>(8).fill(1),
    ]);
    const routed = routeLayoutV2(ir, strip, resolver, quick);
    expect(routed.unroutedNets).toEqual([]);
    expect(
      emitAndPolishLayoutV2(ir, routed, resolver, quick)?.gate0,
    ).toMatchObject({ ok: true, reasons: [] });
  });

  it("splits only at the boundary between the two functional blocks", () => {
    const ir = compile(cascade(8, 3));
    const state = buildInitialState(ir, "flow");
    const plan = buildMacroClusterPlanV2(ir, state);
    expect(plan?.clusters).toHaveLength(2);
    expect(plan?.twoRow?.bandCount).toBe(2);
    const split = plan?.twoRow?.bandSplitStageIndex;
    const ordered = plan?.twoRow?.stageSections ?? [];
    expect(split).toBeGreaterThan(0);
    expect(split).toBeLessThan(ordered.length);
    expect(split).toBe(plan?.clusters[0]?.length);
    const blocks = (sections: typeof ordered) =>
      new Set(
        sections.flatMap(({ stageIndex, columns }) =>
          columns.flatMap(
            (column) =>
              ir.stages[stageIndex]?.columns[column]?.members.map(blockOf) ??
              [],
          ),
        ),
      );
    expect(blocks(ordered.slice(0, split))).toEqual(new Set([0]));
    expect(blocks(ordered.slice(split))).toEqual(new Set([1]));
  });

  it("realizes an uneven split without cutting either cluster", () => {
    const ir = compile(cascade(8, 2));
    const folded = generatePlacementCandidatesV2(ir, quick).find(
      ({ tag }) => tag === "macro-2row",
    );
    expect(folded).toBeDefined();
    if (!folded) return;
    const ys = (from: number, to: number) =>
      Array.from({ length: to - from }, (_, i) =>
        [`p${from + i}`, `n${from + i}`].map(
          (id) => folded.placements.get(id)?.position.y ?? NaN,
        ),
      ).flat();
    expect(Math.max(...ys(0, 3))).toBeLessThan(Math.min(...ys(3, 8)));
  });

  it("keeps the medium-circuit finalist budget with a wide interface", () => {
    const ir = compile(cascade(5, 1));
    expect(coreDeviceCountV2(ir)).toBe(10);
    expect(ir.instances.size).toBeGreaterThanOrEqual(16);
    const search = { seed: 1, evaluations: 24 };
    const finalists = generatePlacementCandidatesV2(ir, { search });
    expect(finalists).toHaveLength(14);
    expect(finalists.every(({ tag }) => !tag.startsWith("macro-"))).toBe(true);

    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
    try {
      expect(
        generatePlacementCandidatesV2(ir, {
          search: { ...search, deadline: Date.now() + 200 },
        }),
      ).toHaveLength(12);
    } finally {
      clock.mockRestore();
    }
  }, 15_000);
});
