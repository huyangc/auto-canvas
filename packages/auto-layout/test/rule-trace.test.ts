import { builtInSymbols, InMemorySymbolResolver } from "@icm/symbols";
import { expect, it } from "vitest";
import { circuit } from "./document-fixture.js";
import { ABLATABLE_UNITS, planAutoLayout, ruleTrace } from "../src/index.js";

const resolver = new InMemorySymbolResolver(builtInSymbols);
const fixture = () => circuit({ m: "nmos" }, {});

it("validates ablation IDs before planning", () => {
  expect(() =>
    planAutoLayout(fixture(), resolver, { ablate: new Set(["R_typo"]) }),
  ).toThrow(/Unknown ablation unit: R_typo/);
});

it("keeps empty and omitted ablations byte-identical and traces separate", () => {
  for (const doc of [
    fixture(),
    circuit({ a: "capacitor", b: "capacitor" }, {}),
  ]) {
    const normal = planAutoLayout(doc, resolver);
    const empty = planAutoLayout(doc, resolver, { ablate: new Set() });
    expect(JSON.stringify(empty)).toBe(JSON.stringify(normal));
    expect(ruleTrace(empty)).toEqual(ruleTrace(normal));
    expect(ruleTrace(empty)).not.toBe(ruleTrace(normal));
    expect(ruleTrace(normal)?.["R63-template"].ran).toBeGreaterThan(0);
  }
});

it("runs the public planner with each individual gate disabled", () => {
  for (const id of ABLATABLE_UNITS) {
    const result = planAutoLayout(fixture(), resolver, {
      ablate: new Set([id]),
    });
    expect(
      result.diagnostics.filter((d) => d.severity === "error"),
      id,
    ).toEqual([]);
    const trace = ruleTrace(result)!;
    expect(Object.keys(trace)).toEqual([...ABLATABLE_UNITS]);
    expect(trace[id].ran, id).toBe(0);
    for (const counts of Object.values(trace)) {
      expect(counts.ran).toBeLessThanOrEqual(counts.eligible);
      if (counts.adopted !== null)
        expect(counts.adopted).toBeLessThanOrEqual(counts.ran);
    }
  }
}, 60000);

it("reports the missing starting portfolio if grouped ablation disables every draft", () => {
  const result = planAutoLayout(fixture(), resolver, {
    ablate: new Set(["R63-template", "R63-layered", "R55", "R163"]),
  });
  expect(result.edits).toEqual([]);
  expect(result.diagnostics).toContainEqual(
    expect.objectContaining({ code: "AUTO_LAYOUT_NO_ENABLED_DRAFT" }),
  );
});
