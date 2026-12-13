import {
  planAutoLayout,
  computeEnergyV2,
  checkGate0Integrity,
} from "../src/index.js";
import { replayEdits } from "../src/transaction.js";
import { createEmptyProject } from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { expect, it } from "vitest";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import { generateFunctionalCandidatesV2 } from "../src/v2/placer-functional.js";
import { circuit } from "./document-fixture.js";
const resolver = createProjectSymbolResolver(
  createEmptyProject("branches", "Branches"),
  builtInSymbols,
);
const options = { search: { seed: 1, evaluations: 8 } };
function parallel(paired = false, depth = 3, sharedInput = false) {
  const symbols: Record<string, string> = {},
    nets: Record<string, string[]> = {};
  function connect(net: string, ...pins: string[]) {
    (nets[net] ??= []).push(...pins);
  }
  for (let i = 0; i < depth; i++)
    for (let j = 0; j < 2; j++) {
      const k = i + "_" + j,
        n = "n" + k,
        p = "p" + k;
      if (!paired) {
        symbols[n] = "inverter";
        connect(sharedInput && i === 0 ? "input" : "v" + k, n + ".A");
        connect("v" + (i + 1) + "_" + j, n + ".Y");
        continue;
      }
      symbols[n] = "nmos";
      symbols[p] = "pmos";
      connect("GND", n + ".S");
      connect("VDD", p + ".S");
      connect("v" + k, n + ".G", p + ".G");
      connect("v" + (i + 1) + "_" + j, n + ".D", p + ".D");
    }
  return circuit(symbols, nets);
}
function branches(paired = false) {
  const ir = compileCircuitV2(parallel(paired), resolver, options);
  if ("error" in ir) throw Error(ir.error.message);
  return ir;
}
it("places parallel signal paths in separate rows without breaking their driver columns", () => {
  const ir = branches();
  const choices = generateFunctionalCandidatesV2(ir, options, []);
  const rows = choices.find((c) => c.bandByInstance)?.bandByInstance;
  expect(rows?.size).toBe(6);
  for (let j = 0; j < 2; j++)
    for (let i = 0; i < 3; i++)
      expect(rows?.get("n" + i + "_" + j)).toBe(rows?.get("n0_" + j));
  expect(rows?.get("n0_0")).not.toBe(rows?.get("n0_1"));
  expect(choices).toEqual(generateFunctionalCandidatesV2(ir, options, []));
});
it("keeps the columns of a symmetric stage together", () => {
  const ir = branches(true);
  expect(ir.stages.some((s) => s.symmetry)).toBe(true);
  expect(
    generateFunctionalCandidatesV2(ir, options, []).some(
      (c) => c.bandByInstance?.size,
    ),
  ).toBe(false);
});
it("honors cancellation, quick budgets and already selected placements", () => {
  const ir = branches();
  for (const search of [
    { evaluations: 0 },
    { evaluations: 1 },
    { evaluations: 8, deadline: 0 },
    { evaluations: 8, signal: AbortSignal.abort() },
  ]) {
    expect(
      generateFunctionalCandidatesV2(
        ir,
        { search: { seed: 1, ...search } },
        [],
      ),
    ).toEqual([]);
  }
  const seeds = generateFunctionalCandidatesV2(ir, options, []);
  expect(generateFunctionalCandidatesV2(ir, options, [], seeds)).toEqual([]);
});
it("shortens a shared input fork without adding bends or crossings", () => {
  const doc = parallel(false, 2, true);
  const plan = planAutoLayout(doc, resolver, { ...options, engine: "v2" });
  expect(
    plan.diagnostics.filter(
      (d) => d.severity === "error" || d.code === "AUTO_LAYOUT_V2_FALLBACK",
    ),
  ).toEqual([]);
  const tx = replayEdits(doc, resolver, plan.edits);
  if (!tx.ok) throw Error("preview failed");
  expect(checkGate0Integrity(doc, tx.document, resolver).reasons).toEqual([]);
  const { details } = computeEnergyV2(tx.document, resolver);
  expect(details.crossings).toBe(0);
  expect(details.visibleCorners).toBeLessThanOrEqual(2);
  // The same search on the original seed pool needed 110 units.
  expect(details.wireLength).toBeLessThan(110);
});
it("skips pinned drawings and caps small budgets", () => {
  const ir = branches();
  const instances = new Map(ir.instances);
  const first = instances.get("n0_0")!;
  instances.set(first.id, { ...first, fixed: true });
  expect(
    generateFunctionalCandidatesV2({ ...ir, instances }, options, []),
  ).toEqual([]);
  const limited = generateFunctionalCandidatesV2(
    ir,
    { search: { seed: 1, evaluations: 2 } },
    [],
  );
  expect(limited.length).toBe(1);
});
