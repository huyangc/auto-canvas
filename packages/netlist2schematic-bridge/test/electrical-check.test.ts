import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseProject } from "@icm/project-protocol";
import { expect, it } from "vitest";
import { checkElectrical } from "../src/electrical-check.js";

const example = parseProject(
  readFileSync(
    join(
      import.meta.dirname,
      "../../../apps/editor/src/examples/two-stage-op-amp.icproj.json",
    ),
    "utf8",
  ),
);

it("can compare a moved built-in parameterized amplifier without flattening it", () => {
  const next = structuredClone(example);
  const amplifier = next.documents[0]!.instances.find(
    (i) => i.symbolId === "voltage-amplifier",
  )!;
  if (!amplifier.placement) throw new Error("Missing example amplifier pose");
  amplifier.placement.position.x += 10;
  expect(checkElectrical(example, next)).toMatchObject({
    equal: true,
    method: "ordered-ir",
    before: { status: "uncheckable" },
  });
});

it("rejects changed model and component values in an unflattenable drawing", () => {
  for (const [symbol, key, value] of [
    ["voltage-amplifier", "gain", "2"],
    ["capacitor", "value", "3p"],
  ] as const) {
    const next = structuredClone(example);
    const instance = next.documents[0]!.instances.find(
      (i) => i.symbolId === symbol,
    )!;
    instance.netlist!.parameters[key] = value;
    expect(checkElectrical(example, next).equal).toBe(false);
  }
});

it("rejects interface permutation and changed terminal membership", () => {
  const swapped = structuredClone(example);
  swapped.documents[0]!.netlist!.terminals.reverse();
  expect(checkElectrical(example, swapped).equal).toBe(false);
  const rewired = structuredClone(example);
  const doc = rewired.documents[0]!;
  const cap = doc.instances.find((i) => i.symbolId === "capacitor")!;
  const source = doc.nets.find((n) =>
    n.terminals.some((t) => t.instanceId === cap.id && t.pinName === "2"),
  )!;
  const target = doc.nets.find((n) =>
    n.terminals.every((t) => t.instanceId !== cap.id),
  )!;
  const idx = source.terminals.findIndex((t) => t.instanceId === cap.id);
  target.terminals.push(source.terminals.splice(idx, 1)[0]!);
  expect(checkElectrical(example, rewired).equal).toBe(false);
});
