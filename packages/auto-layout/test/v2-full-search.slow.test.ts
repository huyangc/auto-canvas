import { executeTransaction } from "@icm/edit-engine";
import { createEmptyProject } from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { describe, expect, it } from "vitest";
import { planAutoLayout } from "../src/auto-layout.js";
import { checkGate0Integrity, computeEnergyV2 } from "../src/v2/energy.js";
import { analogLogic, cascade, clockBooster } from "./v2-search-fixtures.js";

describe("v2 macro floorplanning", () => {
  const resolver = createProjectSymbolResolver(
    createEmptyProject("macro-layout", "Macro layout"),
    builtInSymbols,
  );
  it("plans a compact, Gate-0-valid large cascade in under twelve seconds", () => {
    const document = cascade(8);
    const start = performance.now();
    const result = planAutoLayout(document, resolver, { engine: "v2" });
    // A loaded CI runner took up to 9.7 s on this full search. Keep a
    // separate bound on planning before transaction replay and Gate 0.
    expect(performance.now() - start).toBeLessThan(12_000);
    expect(result.diagnostics).toEqual([]);
    const applied = executeTransaction(
      document,
      {
        transactionId: "macro-layout",
        documentId: document.id,
        expectedRevision: document.revision,
        actor: { kind: "agent", id: "layout-test" },
        edits: result.edits,
      },
      { symbolResolver: resolver },
    );
    expect(applied.applied).toBe(true);
    expect(
      checkGate0Integrity(document, applied.document, resolver),
    ).toMatchObject({ ok: true, reasons: [] });
    const { aspectRatio } = computeEnergyV2(applied.document, resolver).details;
    expect(aspectRatio).toBeGreaterThan(0.5);
    expect(aspectRatio).toBeLessThan(3);
  }, 15_000);
});

it("returns byte-identical plans for a fixed seed and evaluation budget", () => {
  const resolver = createProjectSymbolResolver(
    createEmptyProject("crossing-reduction", "Crossing reduction"),
    builtInSymbols,
  );
  const search = { seed: 1, evaluations: 16 };

  const document = analogLogic();
  const plan = () =>
    JSON.stringify(
      planAutoLayout(document, resolver, { engine: "v2", search }),
    );
  expect(plan()).toBe(plan());
}, 20_000);

it("produces byte-identical layouts with a fixed seed and evaluation count", () => {
  const resolver = createProjectSymbolResolver(
    createEmptyProject("corners-and-calibration", "Corners and calibration"),
    builtInSymbols,
  );
  const options = {
    engine: "v2",
    search: { seed: 1, evaluations: 16 },
  } as const;

  const document = clockBooster();
  const plan = () => planAutoLayout(document, resolver, options);
  const first = plan();
  expect(
    first.diagnostics.filter(({ severity }) => severity === "error"),
  ).toEqual([]);
  expect(first.edits.length).toBeGreaterThan(0);
  expect(first.diagnostics).not.toContainEqual(
    expect.objectContaining({ code: "AUTO_LAYOUT_V2_FALLBACK" }),
  );
  expect(JSON.stringify(plan())).toBe(JSON.stringify(first));
}, 30_000);
