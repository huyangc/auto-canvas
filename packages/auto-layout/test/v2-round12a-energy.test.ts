import {
  createEmptyProject,
  type Instance,
  type SchematicDocument,
} from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { describe, expect, it } from "vitest";
import { computeEnergyV2 } from "../src/index.js";
import { circuit } from "./document-fixture.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("synthetic", "Synthetic"),
  builtInSymbols,
);
type Pose = NonNullable<Instance["placement"]>;

function drawing(
  symbols: Record<string, string>,
  nets: Record<string, string[]>,
  placements: Record<string, [number, number, Pose["rotation"]?]>,
  terminals: Record<string, "input" | "output" | "inout"> = {},
) {
  const doc = circuit(symbols, nets);
  for (const instance of doc.instances) {
    const [x, y, rotation = 0] = placements[instance.id]!;
    instance.placement = { position: { x, y }, rotation, mirror: "none" };
  }
  doc.netlist = {
    name: "Synthetic",
    formalParameters: [],
    terminals: Object.entries(terminals).map(([name, direction]) => ({
      id: name,
      name,
      direction,
      netId: name,
      interfaceInstanceIds: [],
    })),
  };
  return doc;
}

const details = (doc: SchematicDocument) =>
  computeEnergyV2(doc, resolver).details;
const pose = (doc: SchematicDocument, id: string) =>
  doc.instances.find((instance) => instance.id === id)!.placement!;

describe("DC layout conventions", () => {
  it.each([
    { transistor: "pmos", marker: "vdd-port", pin: "P", y: -120 },
    { transistor: "nmos", marker: "ground", pin: "0", y: 120 },
  ])(
    "checks canonical orientation through a current source with one rail ($transistor)",
    ({ transistor, marker, pin, y }) => {
      const doc = drawing(
        {
          stage: transistor,
          tail: "current-source",
          rail: marker,
          drive: "port",
        },
        {
          rail: [`rail.${pin}`, "tail.+"],
          feed: ["tail.-", "stage.S"],
          Vin: ["drive.P", "stage.G"],
          output: ["stage.D"],
        },
        { stage: [0, 0], tail: [0, y / 2], rail: [0, y], drive: [-100, 0] },
        { Vin: "input" },
      );
      expect(details(doc).transistorOrientationViolations).toBe(0);
      pose(doc, "stage").rotation = 180;
      expect(details(doc).transistorOrientationViolations).toBe(1);
      pose(doc, "stage").rotation = 90;
      expect(details(doc).transistorOrientationViolations).toBe(1);
    },
  );

  it("orders supply and negative rails, including when both markers are above the core", () => {
    const doc = drawing(
      { high: "vdd-port", low: "port", load: "resistor" },
      { high: ["high.P", "load.1"], VSS: ["low.P", "load.2"] },
      { high: [0, -120], low: [100, 120], load: [0, 0] },
      { VSS: "inout" },
    );
    expect(details(doc).potentialInversions).toBe(0);
    pose(doc, "low").position.y = -160;
    expect(details(doc).potentialInversions).toBe(2);
    pose(doc, "low").position.y = 160;
    pose(doc, "high").position.y = 200;
    expect(details(doc).potentialInversions).toBe(2);
  });

  it("treats a horizontal MOS with a shorted channel as a capacitor", () => {
    const doc = drawing(
      { cap: "nmos", rail: "ground" },
      { reference: ["rail.0", "cap.D", "cap.S"], control: ["cap.G"] },
      { cap: [0, 0, 90], rail: [0, 120] },
    );
    expect(details(doc)).toMatchObject({
      transistorOrientationViolations: 0,
      potentialInversions: 0,
    });
  });

  it("accepts a horizontal rail-to-midpoint feedback transistor in a complementary stack", () => {
    const doc = drawing(
      {
        top: "pmos",
        mid: "nmos",
        bottom: "nmos",
        feedback: "nmos",
        high: "vdd-port",
        low: "ground",
      },
      {
        supply: ["high.P", "top.S"],
        ground: ["low.0", "bottom.S", "feedback.S"],
        middle: ["mid.S", "bottom.D", "feedback.D"],
        input: ["top.G", "mid.G", "bottom.G"],
        output: ["top.D", "mid.D", "feedback.G"],
      },
      {
        top: [0, -100],
        mid: [0, 0],
        bottom: [0, 100],
        feedback: [140, 50, 90],
        high: [0, -180],
        low: [0, 180],
      },
    );
    expect(details(doc).transistorOrientationViolations).toBe(0);
    doc.nets.find(({ id }) => id === "middle")!.terminals.pop();
    doc.nets
      .find(({ id }) => id === "output")!
      .terminals.push({
        instanceId: "feedback",
        pinName: "D",
      });
    expect(details(doc).transistorOrientationViolations).toBe(1);
  });

  it("ignores Y offsets across separate rail-connected stages and keeps collinear inversions", () => {
    const doc = drawing(
      { upper: "pmos", lower: "nmos", high: "vdd-port", low: "ground" },
      {
        high: ["high.P", "upper.S"],
        low: ["low.0", "lower.S"],
        signal: ["upper.D", "lower.D"],
        control: ["upper.G", "lower.G"],
      },
      { upper: [0, 40], lower: [180, 0], high: [0, -120], low: [0, 160] },
    );
    expect(details(doc).potentialInversions).toBe(0);
    pose(doc, "lower").position.x = 0;
    expect(details(doc).potentialInversions).toBe(1);
  });
});

describe("signal direction", () => {
  it("recognizes a multi-hop passive return while still charging a reversed feed-forward stage", () => {
    const doc = drawing(
      {
        input: "port",
        first: "opamp",
        next: "inverter",
        r: "resistor",
        c: "capacitor",
      },
      {
        Vin: ["input.P", "first.IN+"],
        cascade: ["first.OUT", "next.A"],
        drive: ["next.Y", "r.1"],
        division: ["r.2", "c.1"],
        sense: ["c.2", "first.IN-"],
      },
      {
        input: [-100, 0],
        first: [160, 0],
        next: [0, 0],
        r: [240, 100],
        c: [320, 100],
      },
      { Vin: "input" },
    );
    expect(details(doc).forwardFlowInversions).toBe(0);
    doc.nets.find(({ id }) => id === "sense")!.terminals.pop();
    expect(details(doc).forwardFlowInversions).toBeGreaterThan(0);
  });

  it("skips inter-device flow opportunities in passive meshes", () => {
    const doc = drawing(
      { input: "port", r: "resistor", c: "capacitor", l: "inductor" },
      {
        Vin: ["input.P", "r.1"],
        middle: ["r.2", "c.1"],
        far: ["c.2", "l.1"],
        return: ["l.2"],
      },
      { input: [-100, 0], r: [180, 0, 90], c: [80, 0, 90], l: [0, 0, 90] },
      { Vin: "input" },
    );
    expect(details(doc)).toMatchObject({
      forwardFlowInversions: 0,
      forwardFlowOpportunities: 0,
    });
  });

  it("leaves vertical series loads to DC ordering", () => {
    const doc = drawing(
      {
        input: "port",
        active: "nmos",
        load: "resistor",
        high: "vdd-port",
        low: "ground",
      },
      {
        Vin: ["input.P", "active.G"],
        high: ["high.P", "load.1"],
        low: ["low.0", "active.S"],
        series: ["active.D", "load.2"],
      },
      {
        input: [-100, 70],
        active: [0, 70],
        load: [10, -70],
        high: [10, -160],
        low: [0, 160],
      },
      { Vin: "input" },
    );
    expect(details(doc).forwardFlowInversions).toBe(0);
  });

  it("charges a single input and output at equal X", () => {
    const doc = drawing(
      { input: "port", out: "port" },
      { Vin: ["input.P"], Vout: ["out.P"] },
      { input: [0, 0], out: [0, 100] },
      { Vin: "input", Vout: "output" },
    );
    expect(details(doc).forwardFlowInversions).toBe(1);
    pose(doc, "out").position.x = 10;
    expect(details(doc).forwardFlowInversions).toBe(0);
  });

  it.each([
    { net: "Vin", direction: "input", pin: "A", wrongX: 120 },
    { net: "Vout", direction: "output", pin: "Y", wrongX: -120 },
  ] as const)(
    "checks the side of a block's $direction port on its own",
    ({ net, direction, pin, wrongX }) => {
      const doc = drawing(
        { block: "inverter", port: "port" },
        { [net]: ["port.P", `block.${pin}`] },
        { block: [0, 0], port: [wrongX, 80] },
        { [net]: direction },
      );
      expect(details(doc).forwardFlowInversions).toBe(1);
      pose(doc, "port").position.x = -wrongX;
      expect(details(doc).forwardFlowInversions).toBe(0);
    },
  );
  it("checks an output port relative to its own driver in a multi-port drawing", () => {
    const doc = drawing(
      { first: "inverter", second: "inverter", a: "port", b: "port" },
      { VoutA: ["a.P", "first.Y"], VoutB: ["b.P", "second.Y"] },
      { first: [0, 0], second: [320, 160], a: [120, 0], b: [200, 160] },
      { VoutA: "output", VoutB: "output" },
    );
    expect(details(doc).forwardFlowInversions).toBe(1);
    pose(doc, "b").position.x = 440;
    expect(details(doc).forwardFlowInversions).toBe(0);
  });
});

describe("mirror structure", () => {
  function mirror(span: number) {
    return drawing(
      { reference: "npn", copy: "npn", other: "npn", low: "ground" },
      {
        control: ["reference.B", "reference.C", "copy.B"],
        low: ["low.0", "reference.E", "copy.E", "other.E"],
        output: ["copy.C"],
        unrelated: ["other.B", "other.C"],
      },
      {
        reference: [0, 0],
        copy: [span, 0],
        other: [span / 2, 0],
        low: [0, 240],
      },
    );
  }

  it("tolerates a grid of gate offset and separates distinct mirror tiers", () => {
    const doc = mirror(320);
    const grid = doc.presentation.grid;
    expect(details(doc).unalignedMirrorGates).toBe(0);
    pose(doc, "copy").position.y = grid;
    expect(details(doc).unalignedMirrorGates).toBe(0);
    pose(doc, "copy").position.y = 2 * grid;
    expect(details(doc).unalignedMirrorGates).toBe(1);
    pose(doc, "copy").position.y = 160;
    expect(details(doc).unalignedMirrorGates).toBe(0);
  });

  it("accepts translated or reflected vertical cross-coupled pairs", () => {
    const doc = drawing(
      { a: "nmos", b: "nmos", low: "ground" },
      {
        left: ["a.G", "b.D"],
        right: ["a.D", "b.G"],
        return: ["a.S", "b.S", "low.0"],
      },
      { a: [0, -80], b: [20, 80], low: [0, 220] },
    );
    expect(details(doc).symmetryViolations).toBe(0);
    pose(doc, "b").mirror = "vertical";
    expect(details(doc).symmetryViolations).toBe(0);
    pose(doc, "b").position.x = 120;
    expect(details(doc).symmetryViolations).toBe(1);
  });

  it("checks the input-pair geometry while exempting an asymmetrically driven load pair", () => {
    const doc = drawing(
      {
        a: "nmos",
        b: "nmos",
        ref: "pmos",
        copy: "pmos",
        tail: "current-source",
        high: "vdd-port",
        low: "ground",
      },
      {
        inputA: ["a.G"],
        inputB: ["b.G"],
        tail: ["a.S", "b.S", "tail.+"],
        low: ["low.0", "tail.-"],
        reference: ["a.D", "ref.D", "ref.G", "copy.G"],
        output: ["b.D", "copy.D"],
        high: ["high.P", "ref.S", "copy.S"],
      },
      {
        a: [-100, 0],
        b: [100, 0],
        tail: [0, 110],
        high: [0, -290],
        low: [0, 220],
        ref: [-100, -200],
        copy: [100, -110],
      },
    );
    pose(doc, "b").mirror = "horizontal";
    expect(details(doc).symmetryViolations).toBe(0);
    pose(doc, "b").mirror = "none";
    expect(details(doc).symmetryViolations).toBe(1);
  });

  it("requires the same horizontal symmetry axis across paired tiers", () => {
    const doc = drawing(
      {
        a: "nmos",
        b: "nmos",
        loadA: "resistor",
        loadB: "resistor",
        high: "vdd-port",
        low: "ground",
      },
      {
        upper: ["a.D", "b.G", "loadA.2"],
        lower: ["b.D", "a.G", "loadB.2"],
        return: ["a.S", "b.S", "low.0"],
        supply: ["loadA.1", "loadB.1", "high.P"],
      },
      {
        a: [0, -70],
        b: [0, 70],
        loadA: [140, -70],
        loadB: [140, 70],
        high: [140, -200],
        low: [0, 200],
      },
    );
    expect(details(doc).symmetryViolations).toBe(0);
    pose(doc, "loadB").position.y += 100;
    expect(details(doc).symmetryViolations).toBeGreaterThan(0);
  });

  it("keeps the core of a wide cross-coupled pair clear", () => {
    const doc = drawing(
      { a: "nmos", b: "nmos", unrelated: "capacitor", low: "ground" },
      {
        left: ["a.G", "b.D"],
        right: ["a.D", "b.G"],
        return: ["a.S", "b.S", "low.0"],
      },
      { a: [-220, 0], b: [220, 0], unrelated: [0, 0, 90], low: [0, 140] },
    );
    expect(details(doc).motifIntrusions).toBe(1);
    pose(doc, "unrelated").position.y = 100;
    expect(details(doc).motifIntrusions).toBe(0);
  });

  it("charges only unrelated devices inside a compact mirror", () => {
    const compact = mirror(80);
    expect(details(compact).motifIntrusions).toBe(1);
    expect(details(mirror(520)).motifIntrusions).toBe(0);
    compact.nets
      .find(({ id }) => id === "output")!
      .terminals.push(
        compact.nets.find(({ id }) => id === "unrelated")!.terminals.pop()!,
      );
    expect(details(compact).motifIntrusions).toBe(0);
  });
});
