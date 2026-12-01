import { it, expect } from "vitest";
import { createEmptyProject, createEmptyDocument } from "@icm/model";
import {
  deriveCircuitLibraryMetadata,
  knownTagsForCircuitGroup,
  sanitizeCircuitTags,
  circuitTagGroup,
  expandCircuitSearchTokens,
  parseCsvParam,
  requestedComponentRanges,
} from "./circuit-library-taxonomy.js";

it("counts placed parts in the top sheet, including custom symbols", () => {
  const p = createEmptyProject("p", "drawing");
  const doc = p.documents[0]!;
  p.documents.unshift(createEmptyDocument("other", "other"));
  for (const [i, symbolId] of [
    "resistor",
    "ground",
    "port",
    "custom",
    "capacitor",
  ].entries()) {
    doc.instances.push({
      id: String(i),
      reference: String(i),
      symbolId,
      placement:
        i === 4
          ? null
          : { position: { x: 0, y: 0 }, rotation: 0, mirror: "none" },
    });
  }
  expect(deriveCircuitLibraryMetadata(p)).toMatchObject({
    componentCount: 2,
    componentCountVersion: 1,
    netlistable: false,
    netlistableVersion: 15,
  });
});
it("cleans multilingual tags before limiting and deduplicating", () => {
  expect(
    sanitizeCircuitTags([" A!   B ", "a b", "差分+/-", "$", "🙂", "C"], 2),
  ).toEqual(["a b", "差分+/-"]);
  expect(sanitizeCircuitTags(["x".repeat(40)])).toEqual(["x".repeat(32)]);
  expect(sanitizeCircuitTags(null)).toEqual([]);
  expect(circuitTagGroup("BGR")).toBe("Bias & references");
  expect(circuitTagGroup("unknown")).toBe("Custom & legacy");
  // Duplicate taxonomy entries map consistently to their single primary group.
  expect(circuitTagGroup("switched capacitor")).toBe("Filters");
  expect(knownTagsForCircuitGroup("Filters")).toContain("switched capacitor");
  expect(knownTagsForCircuitGroup("Sampling")).not.toContain(
    "switched capacitor",
  );
  expect(expandCircuitSearchTokens("  BGR   bootstrapped CTS 甲 ")).toEqual([
    ["bgr", "bandgap"],
    ["bootstrapped", "charge transfer switch"],
    ["cts", "charge transfer switch"],
    ["甲"],
  ]);
  expect(
    requestedComponentRanges(parseCsvParam("26-,bad, 0-5,26-")).map(
      (r) => r.key,
    ),
  ).toEqual(["0-5", "26-"]);
});
