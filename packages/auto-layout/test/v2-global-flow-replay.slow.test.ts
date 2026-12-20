import { createEmptyProject } from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { expect, it } from "vitest";
import {
  planAutoLayout,
  computeEnergyV2,
  checkGate0Integrity,
} from "../src/index.js";
import { executeTransaction } from "@icm/edit-engine";
import { circuit } from "./document-fixture.js";
import { namedPorts } from "./v2-search-fixtures.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("bias", "Bias"),
  builtInSymbols,
);

// A coupling capacitor is a tap on the bias network. It must not
// interrupt the resistive path or become one of its two arms.
function coupled(bipolar: boolean) {
  const [source, gate, drain] = bipolar
    ? (["E", "B", "C"] as const)
    : (["S", "G", "D"] as const);
  return namedPorts(
    circuit(
      {
        input: "port",
        supply: "vdd-port",
        ground: "ground",
        top: "resistor",
        bottom: "resistor",
        link: "capacitor",
        amp: bipolar ? "npn" : "nmos",
        load: "resistor",
        degeneration: "resistor",
        output: "port-filled",
      },
      {
        drive: ["input.P", "link.1"],
        power: ["supply.P", "top.1", "load.1"],
        common: ["ground.0", "bottom.2", "degeneration.2"],
        bias: ["top.2", "bottom.1", "link.2", "amp." + gate],
        feedback: ["amp." + source, "degeneration.1"],
        signal: ["amp." + drain, "load.2", "output.P"],
      },
    ),
    [
      ["drive", "input", "input"],
      ["signal", "output", "output"],
    ],
  );
}

function draw(doc: ReturnType<typeof circuit>) {
  const plan = planAutoLayout(doc, resolver, {
    engine: "v2",
    search: { seed: 1, evaluations: 4 },
  });
  expect(
    plan.diagnostics.filter(
      (d) => d.severity === "error" || d.code === "AUTO_LAYOUT_V2_FALLBACK",
    ),
  ).toEqual([]);
  const tx = executeTransaction(
    doc,
    {
      documentId: doc.id,
      expectedRevision: doc.revision,
      actor: { kind: "agent", id: "layout" },
      transactionId: "place",
      edits: plan.edits,
    },
    { symbolResolver: resolver },
  );
  expect(tx.ok && tx.applied).toBe(true);
  const result = tx.document;
  expect(checkGate0Integrity(doc, result, resolver)).toMatchObject({
    ok: true,
    terminalEquivalent: true,
    logicalTerminalEquivalent: true,
  });
  return result;
}

it.each([false, true])(
  "keeps a tapped divider and its driven branch readable through edit replay (BJT %s)",
  (bipolar) => {
    const result = draw(coupled(bipolar));
    const at = (id: string) =>
      result.instances.find((t) => t.id === id)!.placement!.position;
    expect(at("top").x).toBe(at("bottom").x);
    expect(at("top").y).toBeLessThan(at("bottom").y);
    expect(at("load").x).toBe(at("degeneration").x);
    expect(at("load").y).toBeLessThan(at("amp").y);
    expect(at("amp").y).toBeLessThan(at("degeneration").y);
    const { details } = computeEnergyV2(result, resolver);
    expect(details.crossings).toBe(0);
    expect(details.visibleCorners).toBeLessThan(6);
  },
  30_000,
);

it.each([false, true])(
  "centres both feedback paths on their own stage (reversed passives %s)",
  (reverse) => {
    const [a, b] = reverse ? ["2", "1"] : ["1", "2"];
    const result = draw(
      namedPorts(
        circuit(
          {
            drive: "port",
            common: "ground",
            left: "opamp",
            r: "resistor",
            first: "resistor",
            c: "capacitor",
            right: "opamp",
            s: "resistor",
            last: "resistor",
            d: "capacitor",
            read: "port-filled",
          },
          {
            input: ["drive.P", "r." + a],
            low: ["common.0", "left.IN+", "right.IN+"],
            x: ["left.IN-", "r." + b, "first." + a, "c." + a],
            connection: ["left.OUT", "first." + b, "c." + b, "s." + a],
            y: ["right.IN-", "s." + b, "last." + a, "d." + a],
            output: ["right.OUT", "last." + b, "d." + b, "read.P"],
          },
        ),
        [
          ["input", "input", "drive"],
          ["output", "output", "read"],
        ],
      ),
    );
    const x = (id: string) =>
      result.instances.find((p) => p.id === id)!.placement!.position.x;
    expect(x("first")).toBe(x("c"));
    expect(x("last")).toBe(x("d"));
    expect(x("c")).toBeLessThan(x("d"));
    const { details } = computeEnergyV2(result, resolver);
    expect(details.crossings).toBe(0);
    expect(details.visibleCorners).toBeLessThanOrEqual(6);
  },
  30_000,
);

it("keeps a shunt with the diode-connected load across its output", () => {
  const result = draw(
    namedPorts(
      circuit(
        {
          v: "vdd-port",
          g: "ground",
          drive: "port",
          read: "port-filled",
          bleed: "resistor",
          inputStage: "pmos",
          one: "nmos",
          two: "capacitor",
        },
        {
          power: ["v.P", "bleed.2", "inputStage.S"],
          ground: ["g.0", "one.S", "two.2"],
          out: ["read.P", "inputStage.D", "one.D", "one.G", "two.1"],
          a: ["drive.P", "bleed.1", "inputStage.G"],
        },
      ),
      [
        ["a", "input", "drive"],
        ["out", "output", "read"],
      ],
    ),
  );
  const { details } = computeEnergyV2(result, resolver);
  expect(details.parallelSeparation).toBe(0);
  expect(details.crossings).toBe(0);
}, 30_000);
