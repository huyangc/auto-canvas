import { executeTransaction } from "@icm/edit-engine";
import { createEmptyProject, type SchematicDocument } from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { describe, expect, it } from "vitest";
import { pinPoints } from "../src/geometry.js";
import {
  checkGate0Integrity,
  computeEnergyV2,
  planAutoLayout,
} from "../src/index.js";
import { topologicalOrderNodesV2 } from "../src/v2/dc-spine-compaction.js";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import { buildInitialState, getPose } from "../src/v2/placer-stages.js";
import { circuit } from "./document-fixture.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("geometry", "Geometry"),
  builtInSymbols,
);

function declareTerminals(
  doc: SchematicDocument,
  input: string | undefined,
  output: string,
) {
  doc.netlist = {
    name: "geometry",
    formalParameters: [],
    terminals: (
      [
        ["input", input],
        ["output", output],
      ] as const
    ).flatMap(([direction, id]) =>
      id
        ? [
            {
              id: `terminal-${direction}`,
              name: direction,
              direction,
              netId: doc.nets.find(({ terminals }) =>
                terminals.some(({ instanceId }) => instanceId === id),
              )!.id,
              interfaceInstanceIds: [id],
            },
          ]
        : [],
    ),
  };
}

function compile(doc: SchematicDocument) {
  const ir = compileCircuitV2(doc, resolver, {});
  if ("error" in ir) throw new Error(ir.error.message);
  return ir;
}

function layout(doc: SchematicDocument) {
  const plan = planAutoLayout(doc, resolver, {
    engine: "v2",
    search: { seed: 1, evaluations: 16 },
  });
  expect(
    plan.diagnostics.filter(
      ({ severity, code }) =>
        severity === "error" || code === "AUTO_LAYOUT_V2_FALLBACK",
    ),
  ).toEqual([]);
  const tx = executeTransaction(
    doc,
    {
      transactionId: "generalization",
      documentId: doc.id,
      expectedRevision: doc.revision,
      actor: { kind: "agent", id: "test" },
      edits: plan.edits,
    },
    { symbolResolver: resolver },
  );
  expect(tx.ok && tx.applied).toBe(true);
  const gate = checkGate0Integrity(doc, tx.document, resolver);
  expect(gate.ok, gate.reasons.join(", ")).toBe(true);
  const pins = pinPoints(tx.document, resolver);
  return {
    document: tx.document,
    details: computeEnergyV2(tx.document, resolver).details,
    pin: (id: string, name: string) =>
      pins.find((pin) => pin.instanceId === id && pin.pinName === name)!.point,
  };
}

describe("v2 DC and signal compaction", () => {
  it("orders a divider and MOS channel across tapped DC columns", () => {
    const doc = circuit(
      {
        supply: "vdd-port",
        ground: "ground",
        upper: "resistor",
        drop: "resistor",
        lower: "resistor",
        active: "nmos",
        sense: "npn",
      },
      {
        vdd: ["supply.P", "upper.1", "sense.C"],
        tap: ["upper.2", "drop.1", "active.G"],
        drain: ["drop.2", "active.D", "sense.B"],
        drainReturn: ["active.S", "lower.1"],
        gnd: ["ground.0", "lower.2", "sense.E"],
      },
    );
    const ir = compile(doc);
    const state = buildInitialState(ir, "flow");
    const drop = ir.instances.get("drop")!;
    expect(drop.conductingChannel).toEqual(["1", "2"]);
    const pose = getPose(ir, state, "drop");
    expect(pose.pinOffsets.get("1")!.contact.y).toBeLessThan(
      pose.pinOffsets.get("2")!.contact.y,
    );
    const { details, pin } = layout(doc);
    expect(details.potentialInversions).toBe(0);
    expect(pin("drop", "1").y).toBeLessThan(pin("drop", "2").y);
  });

  it("stacks a tapped rail load and aligns the stimulus path", () => {
    const doc = circuit(
      {
        supply: "vdd-port",
        ground: "ground",
        drive: "voltage-source",
        series: "resistor",
        coupling: "capacitor",
        active: "nmos",
        load: "resistor",
        outputCoupling: "capacitor",
        outputPort: "port",
      },
      {
        vdd: ["supply.P", "load.1"],
        gnd: ["ground.0", "drive.-", "active.S"],
        stimulus: ["drive.+", "series.1"],
        inputCoupling: ["series.2", "coupling.1"],
        gate: ["coupling.2", "active.G"],
        drain: ["load.2", "active.D", "outputCoupling.1"],
        out: ["outputCoupling.2", "outputPort.P"],
      },
    );
    declareTerminals(doc, undefined, "outputPort");
    const ir = compile(doc);
    expect(ir.columnAlignmentStacks.some(({ net }) => net === "drain")).toBe(
      true,
    );
    const { pin } = layout(doc);
    expect(pin("load", "2").x).toBe(pin("active", "D").x);
    expect(pin("load", "2").y).toBeLessThan(pin("active", "D").y);
    const y = pin("active", "G").y;
    expect([
      pin("drive", "+").y,
      pin("series", "1").y,
      pin("series", "2").y,
      pin("coupling", "1").y,
      pin("coupling", "2").y,
    ]).toEqual(Array<number>(5).fill(y));
  });

  it("adds a placement-only stack on a channel node tapped by a two-pin block", () => {
    const doc = circuit(
      {
        supply: "vdd-port",
        returnMarker: "ground",
        transistor: "nmos",
        load: "resistor",
        observer: "voltage-amplifier",
      },
      {
        vdd: ["supply.P", "load.1"],
        gnd: ["returnMarker.0", "transistor.S"],
        sensed: ["transistor.D", "load.2", "observer.IN"],
      },
    );
    const ir = compile(doc);
    expect(ir.stacks.some(({ net }) => net === "sensed")).toBe(false);
    expect(ir.columnAlignmentStacks.some(({ net }) => net === "sensed")).toBe(
      true,
    );
    expect(
      ir.stages.some(({ columns }) =>
        columns.some(
          ({ members }) =>
            members.includes("transistor") && members.includes("load"),
        ),
      ),
    ).toBe(true);
  });

  it("aligns a two-stage block cascade without an inter-stage jog", () => {
    const doc = circuit(
      {
        first: "opamp",
        second: "voltage-amplifier",
        drive: "port",
        referenceMarker: "ground",
        outputPort: "port",
      },
      {
        input: ["drive.P", "first.IN+"],
        reference: ["referenceMarker.0", "first.IN-"],
        signal: ["first.OUT", "second.IN"],
        output: ["second.OUT", "outputPort.P"],
      },
    );
    declareTerminals(doc, "drive", "outputPort");
    const { pin, document } = layout(doc);
    expect(pin("first", "OUT").y).toBe(pin("second", "IN").y);
    const routes = document.routes.filter(({ netId }) => netId === "signal");
    expect(routes).toHaveLength(1);
    expect(routes[0]!.legs.every(({ to }) => to.kind !== "bend")).toBe(true);
  });

  it("starts a mixed-signal DAG in forward order", () => {
    const doc = circuit(
      {
        supply: "vdd-port",
        ground: "ground",
        drive: "port",
        outputPort: "port",
        inputGate: "inverter",
        active: "nmos",
        dcLoad: "resistor",
        outputGate: "inverter",
      },
      {
        vdd: ["supply.P", "dcLoad.1"],
        gnd: ["ground.0", "active.S"],
        input: ["drive.P", "inputGate.A"],
        gateDrive: ["inputGate.Y", "active.G"],
        drain: ["dcLoad.2", "active.D", "outputGate.A"],
        output: ["outputGate.Y", "outputPort.P"],
      },
    );
    declareTerminals(doc, "drive", "outputPort");
    const ir = compile(doc);
    expect(ir.flowPairs.length).toBeGreaterThan(0);
    const state = buildInitialState(ir, "flow");
    const stageOf = new Map(
      state.stageOrder.flatMap((idx, position) =>
        ir.stages[idx]!.memberIds.map((id) => [id, position] as const),
      ),
    );
    for (const { aId, bId, sign } of ir.flowPairs) {
      expect(
        (stageOf.get(bId)! - stageOf.get(aId)!) * sign,
      ).toBeGreaterThanOrEqual(0);
    }
    const { details } = layout(doc);
    expect(details.forwardFlowOpportunities).toBeGreaterThan(0);
    expect(details.forwardFlowInversions).toBe(0);
  });

  it("drops the weak edge in a cycle and preserves its downstream edge", () => {
    const order = topologicalOrderNodesV2(
      [0, 1, 2, 3],
      [
        { from: 0, to: 1, weight: 5 },
        { from: 1, to: 2, weight: 4 },
        { from: 2, to: 0, weight: 2 },
        { from: 2, to: 3, weight: 1 },
      ],
      (id) => -id,
    );
    expect(order).toEqual([0, 1, 2, 3]);
  });
});

describe("v2 library poses", () => {
  const poseFor = (symbol: string) => {
    const ir = compile(circuit({ item: symbol }, {}));
    const state = buildInitialState(ir, "flow");
    const pose = getPose(ir, state, "item");
    return {
      inst: ir.instances.get("item")!,
      pin: (name: string) => pose.pinOffsets.get(name)!.contact,
    };
  };

  it.each(["vccs", "vcvs", "cccs", "ccvs"])(
    "keeps %s polarity upright",
    (symbol) => {
      const { inst, pin } = poseFor(symbol);
      expect(inst.kind).toBe("source");
      expect(inst.poses.length).toBeLessThan(8);
      expect(pin("+").y).toBeLessThan(pin("-").y);
    },
  );

  it("orients a reverse-biased rail shunt with the cathode above the anode", () => {
    const doc = circuit(
      { shunt: "zener-diode", ret: "ground", outputPort: "port" },
      { signal: ["shunt.K", "outputPort.P"], gnd: ["shunt.A", "ret.0"] },
    );
    const ir = compile(doc);
    const state = buildInitialState(ir, "flow");
    const pose = getPose(ir, state, "shunt");
    expect(pose.pinOffsets.get("K")!.contact.y).toBeLessThan(
      pose.pinOffsets.get("A")!.contact.y,
    );
  });

  it("keeps chopper inputs on the left and differential polarity upright", () => {
    const { inst, pin } = poseFor("chopper");
    expect(inst.kind).toBe("passive");
    expect(Math.max(pin("INP").x, pin("INN").x)).toBeLessThan(
      Math.min(pin("OUTP").x, pin("OUTN").x),
    );
    expect(pin("INP").y).toBeLessThan(pin("INN").y);
    expect(pin("OUTP").y).toBeLessThan(pin("OUTN").y);
  });

  it("places the primary winding on the left with both dotted ends up", () => {
    const { inst, pin } = poseFor("xfmr");
    expect(inst.poses).toHaveLength(1);
    expect(pin("P+").x).toBeLessThan(pin("S+").x);
    expect(pin("P+").y).toBeLessThan(pin("P-").y);
    expect(pin("S+").y).toBeLessThan(pin("S-").y);
  });

  it.each(["tcoil", "center-tap-inductor"])(
    "keeps %s ends horizontal and its center tap down",
    (symbol) => {
      const { inst, pin } = poseFor(symbol);
      expect(inst.poses).toHaveLength(1);
      expect(pin("1").x).toBeLessThan(pin("3").x);
      expect(pin("3").x).toBeLessThan(pin("2").x);
      expect(pin("3").y).toBeGreaterThan(pin("1").y);
      expect(pin("1").y).toBe(pin("2").y);
    },
  );

  it.each(["ideal-switch", "simple-switch", "closed-switch", "crystal"])(
    "deduplicates %s and uses a horizontal series pose",
    (symbol) => {
      const { inst, pin } = poseFor(symbol);
      expect(inst.kind).toBe("passive");
      expect(inst.poses.length).toBeLessThan(8);
      expect(pin("1").y).toBe(pin("2").y);
      expect(pin("1").x).toBeLessThan(pin("2").x);
    },
  );
});

describe("v2 stage and pose boundaries", () => {
  it("keeps flow seeds in one band through 36 columns", () => {
    for (const size of [5, 6, 18, 19, 36, 37]) {
      const ir = compile(
        circuit(
          Object.fromEntries(
            Array.from({ length: size }, (_, i) => [
              `stage-${i}`,
              "voltage-amplifier",
            ]),
          ),
          {},
        ),
      );
      expect(buildInitialState(ir, "flow").bandCount).toBe(size > 36 ? 2 : 1);
      expect(buildInitialState(ir, "compact").bandCount).toBe(
        size > 18 ? 2 : 1,
      );
      expect(buildInitialState(ir, "folded").bandCount).toBe(size >= 6 ? 2 : 1);
    }
  });

  it("uses the rail direction for a controlled source with a grounded positive pin", () => {
    const ir = compile(
      circuit(
        { current: "vccs", ret: "ground" },
        {
          gnd: ["current.+", "ret.0"],
        },
      ),
    );
    const pose = getPose(ir, buildInitialState(ir, "flow"), "current");
    expect(pose.pinOffsets.get("-")!.contact.y).toBeLessThan(
      pose.pinOffsets.get("+")!.contact.y,
    );
  });

  it.each(["voltage-controlled-switch", "externally-controlled-switch"])(
    "keeps the %s channel horizontal with the control below",
    (symbol) => {
      const ir = compile(circuit({ item: symbol }, {}));
      const { pinOffsets } = getPose(ir, buildInitialState(ir, "flow"), "item");
      const p = pinOffsets.get("P")!.contact;
      const n = pinOffsets.get("N")!.contact;
      const control = pinOffsets.get("CP") ?? pinOffsets.get("CTRL")!;
      expect(p.x).toBeLessThan(n.x);
      expect(p.y).toBe(n.y);
      expect(control.contact.y).toBeGreaterThan(p.y);
    },
  );

  it.each(["spdt-switch", "simple-spdt-switch"])(
    "keeps the %s common terminal left of upright throws",
    (symbol) => {
      const ir = compile(circuit({ item: symbol }, {}));
      const { pinOffsets } = getPose(ir, buildInitialState(ir, "flow"), "item");
      const com = pinOffsets.get("COM")!.contact;
      const a = pinOffsets.get("A")!.contact;
      const b = pinOffsets.get("B")!.contact;
      expect(com.x).toBeLessThan(a.x);
      expect(a.x).toBe(b.x);
      expect(a.y).toBeLessThan(b.y);
    },
  );
});
