import { expect, it } from "vitest";
import { checkGate0Integrity, computeEnergyV2 } from "../src/index.js";
import { layOutAmplifier } from "./v2-amplifier-fixture.js";

it("preserves bilateral amplifier connectivity in quick mode", () => {
  const { doc, layout, resolver } = layOutAmplifier(false, 0);
  expect(checkGate0Integrity(doc, layout, resolver)).toMatchObject({
    ok: true,
    reasons: [],
  });
  expect(computeEnergyV2(layout, resolver).details.symmetryViolations).toBe(0);
}, 15_000);
