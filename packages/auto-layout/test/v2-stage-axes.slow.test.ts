import { executeTransaction } from "@icm/edit-engine";
import { expect, it } from "vitest";
import {
  checkGate0Integrity,
  computeEnergyV2,
  planAutoLayout,
} from "../src/index.js";
import { netlistPresentation } from "../src/netlist-presentation.js";
import { differentialChain } from "./v2-stage-axes.test-support.js";

it("routes a ten-stage differential chain without a tall single column", async () => {
  const { document, resolver, project } = await differentialChain(10);
  const result = planAutoLayout(document, resolver, {
    engine: "v2",
    presentation: "netlist",
    search: { seed: 1, evaluations: 8 },
  });
  expect(
    result.diagnostics.filter(
      (d) => d.severity === "error" || d.code === "AUTO_LAYOUT_V2_FALLBACK",
    ),
  ).toEqual([]);
  const tx = executeTransaction(
    document,
    {
      transactionId: "stage-axes",
      documentId: document.id,
      expectedRevision: document.revision,
      actor: { kind: "agent", id: "test" },
      edits: result.edits,
    },
    { symbolResolver: resolver },
  );
  expect(tx.applied).toBe(true);
  const source = netlistPresentation(document, resolver).document ?? document;
  expect(
    checkGate0Integrity(source, tx.document, resolver, project),
  ).toMatchObject({ ok: true, reasons: [] });
  const metrics = computeEnergyV2(tx.document, resolver).details;
  expect(metrics).toMatchObject({ symmetryViolations: 0, brokenStacks: 0 });
  expect(metrics.aspectRatio).toBeGreaterThan(0.65);
  expect(metrics.aspectRatio).toBeLessThan(2.4);
  expect(metrics.crossings).toBeLessThan(85);
}, 120000);
