import { createEmptyProject, type SchematicDocument } from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { expect, it } from "vitest";
import {
  computeEnergyV2,
  checkGate0Integrity,
  planAutoLayout,
} from "../src/index.js";
import { replayEdits } from "../src/transaction.js";
import { circuit } from "./document-fixture.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("p", "Test"),
  builtInSymbols,
);
const options = { engine: "v2" as const, search: { seed: 1, evaluations: 2 } };

function coupledStages() {
  const doc = circuit(
    {
      g: "ground",
      v: "vdd-port",
      i: "port",
      z: "port",
      a0: "nmos",
      b0: "pmos",
      rs0: "resistor",
      l0: "capacitor",
      a1: "nmos",
      b1: "pmos",
      rs1: "resistor",
      l1: "capacitor",
      c: "capacitor",
      r: "resistor",
    },
    {
      GND: ["g.0", "rs0.2", "l0.2", "rs1.2", "l1.2"],
      VDD: ["v.P", "b0.S", "b1.S"],
      IN: ["i.P", "a0.G", "b0.G"],
      OUT: ["z.P", "a1.D", "b1.D", "l1.1", "c.2"],
      n1: ["a0.D", "b0.D", "l0.1", "a1.G", "b1.G", "r.1"],
      p0: ["a0.S", "rs0.1"],
      p1: ["a1.S", "rs1.1"],
      fb: ["c.1", "r.2"],
    },
  );
  doc.netlist = {
    name: "two stages",
    formalParameters: [],
    terminals: [
      {
        id: "in-pin",
        name: "i",
        netId: "IN",
        interfaceInstanceIds: ["i"],
        direction: "input",
      },
      {
        id: "out-pin",
        name: "z",
        netId: "OUT",
        interfaceInstanceIds: ["z"],
        direction: "output",
      },
    ],
  };
  return doc;
}
function layout(doc: SchematicDocument) {
  const plan = planAutoLayout(doc, resolver, options);
  expect(
    plan.diagnostics.some(
      (d) => d.severity === "error" || d.code === "AUTO_LAYOUT_V2_FALLBACK",
    ),
    JSON.stringify(plan.diagnostics),
  ).toBe(false);
  const tx = replayEdits(doc, resolver, plan.edits);
  if (!tx.ok) throw new Error("Could not apply the plan");
  expect(checkGate0Integrity(doc, tx.document, resolver).ok).toBe(true);
  return computeEnergyV2(tx.document, resolver).details;
}
it("seats a series return between two loaded stages as one local branch", () => {
  const final = layout(coupledStages());
  expect(final.seriesSeparation).toBe(0);
  expect(final.crossings).toBeLessThanOrEqual(1);
  expect(final.visibleCorners).toBeLessThanOrEqual(11);
}, 30_000);

it("keeps a sensed tap together with a direct control line", () => {
  const d = circuit(
    {
      root: "vdd-port",
      return: "ground",
      core: "opamp",
      sense: "port",
      out: "port",
      pass: "pmos",
      u: "resistor",
      l: "resistor",
      bridge: "capacitor",
      load: "capacitor",
    },
    {
      v: ["root.P", "pass.S"],
      g: ["return.0", "l.2", "load.2"],
      input: ["sense.P", "core.IN-"],
      output: ["out.P", "u.1", "bridge.2", "pass.D", "load.1"],
      tap: ["u.2", "l.1", "core.IN+"],
      control: ["core.OUT", "pass.G", "bridge.1"],
    },
  );
  d.netlist = {
    name: "regulated stage",
    formalParameters: [],
    terminals: [
      {
        id: "in-pin",
        name: "ref",
        netId: "input",
        interfaceInstanceIds: ["sense"],
        direction: "input",
      },
      {
        id: "out-pin",
        name: "out",
        netId: "output",
        interfaceInstanceIds: ["out"],
        direction: "output",
      },
    ],
  };
  const e = layout(d);
  expect(e.splitDividers).toBe(0);
  expect(e.misalignedDrives).toBe(0);
  expect(e.crossings).toBe(0);
}, 30_000);

it("uses the sampled branch itself as the axis when the sense signal returns to the left", () => {
  const d = circuit(
    {
      root: "vdd-port",
      return: "ground",
      core: "opamp",
      sense: "port",
      out: "port",
      pass: "pmos",
      u: "resistor",
      l: "resistor",
    },
    {
      v: ["root.P", "pass.S"],
      g: ["return.0", "l.2"],
      input: ["sense.P", "core.IN-"],
      output: ["out.P", "pass.D", "u.1"],
      control: ["core.OUT", "pass.G"],
      tap: ["u.2", "l.1", "core.IN+"],
    },
  );
  d.netlist = {
    name: "amplifier",
    formalParameters: [],
    terminals: [
      {
        id: "port-sense",
        name: "ref",
        netId: "input",
        interfaceInstanceIds: ["sense"],
        direction: "input",
      },
      {
        id: "port-out",
        name: "out",
        netId: "output",
        interfaceInstanceIds: ["out"],
        direction: "output",
      },
    ],
  };
  const e = layout(d);
  expect(e.splitDividers).toBe(0);
  expect(e.crossings).toBe(0);
  expect(e.visibleCorners).toBeLessThanOrEqual(2);
}, 30_000);

it("groups parallel rail loads on a single level above a driver", () => {
  const d = circuit(
    {
      g: "ground",
      v: "vdd-port",
      i: "port",
      o: "port",
      head: "nmos",
      drop: "resistor",
      storage: "capacitor",
    },
    {
      power: ["v.P", "drop.1", "storage.1"],
      common: ["g.0", "head.S"],
      entry: ["i.P", "head.G"],
      output: ["o.P", "head.D", "drop.2", "storage.2"],
    },
  );
  d.netlist = {
    name: "stage",
    formalParameters: [],
    terminals: [
      {
        id: "in",
        name: "i",
        netId: "entry",
        interfaceInstanceIds: ["i"],
        direction: "input",
      },
      {
        id: "out",
        name: "o",
        netId: "output",
        interfaceInstanceIds: ["o"],
        direction: "output",
      },
    ],
  };
  const e = layout(d);
  expect(e.misalignedLoads).toBe(0);
  expect(e.crossings).toBe(0);
});
