import { describe, expect, it } from "vitest";
import { executeTransaction } from "@icm/edit-engine";
import { checkGate0Integrity, planAutoLayout } from "../src/index.js";
import { corpusCases, loadCorpusFixture } from "./corpus-fixture.js";
import { checkHistoryRoundTrip } from "./v2-history.js";

describe("First-principles Auto-Layout Engine v2 (full corpus)", () => {
  it("plans all 10 corpus circuits natively with Gate 0 integrity and zero fallbacks", () => {
    for (const fixture of corpusCases) {
      const { document, resolver } = loadCorpusFixture(fixture);
      const result = planAutoLayout(document, resolver, {
        engine: "v2",
        search: { seed: 1, evaluations: 8 },
      });
      const errors = result.diagnostics.filter((d) => d.severity === "error");
      expect(errors, `errors on ${fixture.id}`).toEqual([]);
      expect(
        result.diagnostics.some((d) => d.code === "AUTO_LAYOUT_V2_FALLBACK"),
        `fallback triggered on ${fixture.id}`,
      ).toBe(false);
      expect(result.edits.length).toBeGreaterThan(0);

      const tx = executeTransaction(
        document,
        {
          transactionId: `test-v2-${fixture.id}`,
          documentId: document.id,
          expectedRevision: document.revision,
          actor: { kind: "agent", id: "v2-test" },
          edits: result.edits,
        },
        { symbolResolver: resolver },
      );
      expect(tx.ok, `tx failed on ${fixture.id}`).toBe(true);
      expect(tx.applied).toBe(true);

      const gate0 = checkGate0Integrity(document, tx.document, resolver);
      expect(
        gate0.ok,
        `Gate 0 failed on ${fixture.id}: ${gate0.reasons.join("; ")}`,
      ).toBe(true);
    }
  }, 60_000);
});

describe("First-principles Auto-Layout Engine v2", () => {
  it("is strictly deterministic for a fixed seed and supports DocumentHistory undo/redo", () => {
    checkHistoryRoundTrip(12);
  }, 30_000);
});
