import { executeTransaction } from "@icm/edit-engine";
import {
  createEmptyProject,
  createRoutePath,
  reflectOrientation,
  type Instance,
  type Point,
  type RouteEndpoint,
  type SchematicDocument,
} from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { describe, expect, it } from "vitest";
import { pinPoints } from "../src/geometry.js";
import {
  checkGate0Integrity,
  computeEnergyV2,
  planAutoLayout,
} from "../src/index.js";
import { symmetryTopology } from "../src/symmetry.js";
import {
  deriveLogicalNetRolesV2,
  signalDistancesV2,
} from "../src/v2/energy-device-roles.js";
import {
  computeForwardFlowV2,
  isSymmetryPairOrientationMirrored,
  v2StackHolds,
  v2StackPairs,
} from "../src/v2/energy-helpers.js";
import {
  detectHorizontalMirrorSymmetryV2,
  localSymmetryAxesV2,
  sharesSeriesChannelV2,
} from "../src/v2/energy-symmetry.js";
import { recognizeStructures } from "../src/recognize.js";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import { buildInitialState, getPose } from "../src/v2/placer-stages.js";
import { circuit } from "./document-fixture.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("calibration", "Calibration"),
  builtInSymbols,
);

function placed(
  doc: SchematicDocument,
  positions: Record<
    string,
    readonly [
      number,
      number,
      NonNullable<Instance["placement"]>["rotation"]?,
      NonNullable<Instance["placement"]>["mirror"]?,
    ]
  >,
  names: Record<string, string> = {},
) {
  for (const inst of doc.instances) {
    const [x, y, rotation = 0, mirror = "none"] = positions[inst.id]!;
    inst.placement = { position: { x, y }, rotation, mirror };
    const reference = names[inst.id];
    if (
      reference &&
      inst.symbolId !== "port" &&
      inst.symbolId !== "port-filled"
    )
      inst.reference = reference;
  }
  for (const net of doc.nets) {
    if (doc.instances.some(({ id }) => id === net.id)) net.id = `net-${net.id}`;
  }
  const ports = doc.instances.filter(
    ({ symbolId }) => symbolId === "port" || symbolId === "port-filled",
  );
  doc.netlist = {
    name: "calibration",
    formalParameters: [],
    terminals: ports.map((port) => {
      const name = names[port.id] ?? port.id;
      return {
        id: `interface-${port.id}`,
        name,
        direction: /^v_?out/iu.test(name) ? "output" : "passive",
        netId: doc.nets.find(({ terminals }) =>
          terminals.some(({ instanceId }) => instanceId === port.id),
        )!.id,
        interfaceInstanceIds: [port.id],
      };
    }),
  };
  return doc;
}

function route(
  doc: SchematicDocument,
  netId: string,
  start: RouteEndpoint,
  end: RouteEndpoint,
  bends: Point[] = [],
) {
  doc.routes.push(
    createRoutePath({
      id: `wire-${doc.routes.length}`,
      netId,
      start,
      end,
      bends,
      modes: Array.from({ length: bends.length + 1 }, () => "manual"),
    }),
  );
}

function terminal(instanceId: string, pinName: string): RouteEndpoint {
  return { kind: "terminal", instanceId, pinName };
}

function pin(doc: SchematicDocument, id: string, name: string): Point {
  return pinPoints(doc, resolver).find(
    ({ instanceId, pinName }) => instanceId === id && pinName === name,
  )!.point;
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
      transactionId: "calibration",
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
  return tx.document;
}

const details = (doc: SchematicDocument) =>
  computeEnergyV2(doc, resolver).details;

describe("Round 10 electrical conventions", () => {
  it("keeps a grounded input source and common-gate bias distinct through placement", () => {
    const doc = placed(
      circuit(
        {
          source: "voltage-source",
          series: "resistor",
          transistor: "nmos",
          load: "resistor",
          bias: "port",
          output: "port-filled",
          low: "ground",
          high: "vdd-port",
        },
        {
          drive: ["source.+", "series.1"],
          signal: ["series.2", "transistor.S"],
          bias: ["bias.P", "transistor.G"],
          out: ["transistor.D", "load.2", "output.P"],
          ground: ["low.0", "source.-"],
          supply: ["high.P", "load.1"],
        },
      ),
      {
        source: [0, 140],
        series: [120, 140, 90],
        transistor: [250, 80],
        load: [250, -20],
        bias: [160, 80],
        output: [360, 30],
        low: [0, 230],
        high: [250, -100],
      },
      { source: "Vin", bias: "V_B", output: "Vout" },
    );
    const { logicalRoles } = deriveLogicalNetRolesV2(doc, resolver);
    expect(logicalRoles.byNet.get("drive")).toBe("input");
    expect(logicalRoles.byNet.get("net-bias")).toBe("internal");
    expect(
      signalDistancesV2(doc, doc.instances, resolver, logicalRoles).roots,
    ).toEqual(new Set(["drive"]));
    expect(details(doc).forwardFlowInversions).toBe(0);
    expect(compile(doc).passSwitches.ids.has("transistor")).toBe(false);
    const sideways = structuredClone(doc);
    sideways.instances.find(
      ({ id }) => id === "transistor",
    )!.placement!.rotation = 90;
    expect(details(sideways).transistorOrientationViolations).toBe(1);
    const generated = layout(doc);
    expect(pin(generated, "source", "+").x).toBeLessThan(
      pin(generated, "transistor", "S").x,
    );
    expect(pin(generated, "transistor", "D").x).toBeLessThan(
      pin(generated, "output", "P").x,
    );
  });

  it("uses the outward pin of an upward Norton input and leaves the output current source downstream", () => {
    const doc = placed(
      circuit(
        {
          injection: "current-source",
          inputLoad: "resistor",
          coupling: "resistor",
          gm: "current-source",
          outputLoad: "resistor",
          out: "port",
          ground: "ground",
        },
        {
          inputSignal: ["injection.-", "inputLoad.1", "coupling.1"],
          out: ["coupling.2", "gm.+", "outputLoad.1", "out.P"],
          ground: [
            "ground.0",
            "injection.+",
            "gm.-",
            "inputLoad.2",
            "outputLoad.2",
          ],
        },
      ),
      {
        injection: [0, 80, 180],
        inputLoad: [75, 80],
        coupling: [140, 10, 90],
        gm: [220, 80],
        outputLoad: [290, 80],
        out: [370, 10],
        ground: [0, 160],
      },
      { injection: "I_in", gm: "I_gm", out: "V_out" },
    );
    const { logicalRoles } = deriveLogicalNetRolesV2(doc, resolver);
    expect(
      signalDistancesV2(doc, doc.instances, resolver, logicalRoles)
        .stimulusNets,
    ).toEqual(new Map([["injection", "inputSignal"]]));
    expect(details(doc)).toMatchObject({
      transistorOrientationViolations: 0,
      forwardFlowInversions: 0,
    });
    const generated = layout(doc);
    expect(pin(generated, "injection", "-").x).toBeLessThan(
      pin(generated, "out", "P").x,
    );
  }, 15_000);

  it.each([2, 3])(
    "exempts one return path in a %i-stage loop only with local ground",
    (count) => {
      const symbols: Record<string, string> = {};
      const nets: Record<string, string[]> = {};
      const positions: Record<string, [number, number]> = {};
      for (let index = 0; index < count; index++) {
        const x = index * 160;
        symbols[`amp${index}`] = "nmos";
        symbols[`ground${index}`] = "ground";
        positions[`amp${index}`] = [x, 0];
        positions[`ground${index}`] = [x, 100];
        nets[`ground${index}`] = [`amp${index}.S`, `ground${index}.0`];
        nets[`stage${index}`] = [
          `amp${index}.D`,
          `amp${(index + 1) % count}.G`,
        ];
      }
      symbols.start = "port";
      positions.start = [-100, -100];
      const feedback = `stage${count - 1}`;
      nets[feedback]!.push("start.P");
      const doc = placed(circuit(symbols, nets), positions, { start: "Vin" });
      for (let index = 0; index < count; index++) {
        const y = pin(doc, `ground${index}`, "0").y;
        route(
          doc,
          `net-ground${index}`,
          terminal(`amp${index}`, "S"),
          terminal(`ground${index}`, "0"),
          [{ x: pin(doc, `amp${index}`, "S").x, y }],
        );
      }
      const a = pin(doc, `amp${count - 1}`, "D");
      const b = pin(doc, "amp0", "G");
      route(
        doc,
        feedback,
        terminal(`amp${count - 1}`, "D"),
        terminal("amp0", "G"),
        [
          { x: a.x, y: a.y - 20 },
          { x: a.x + 60, y: a.y - 20 },
          { x: a.x + 60, y: 180 },
          { x: b.x - 40, y: 180 },
          { x: b.x - 40, y: b.y },
        ],
      );
      expect(details(doc)).toMatchObject({
        forwardFlowInversions: 0,
        envelopeBreaches: 0,
      });
      const ir = compile(doc);
      expect([...ir.feedbackDevices].sort()).toEqual(
        Array.from({ length: count }, (_, i) => `amp${i}`),
      );
      expect(ir.flowPairs).toEqual([]);

      const bus = structuredClone(doc);
      const common = bus.nets.find(({ id }) => id === "net-ground0")!;
      for (let index = 1; index < count; index++) {
        common.terminals.push(
          ...bus.nets.find(({ id }) => id === `net-ground${index}`)!.terminals,
        );
        for (const wire of bus.routes.filter(
          ({ netId }) => netId === `net-ground${index}`,
        ))
          wire.netId = common.id;
      }
      bus.nets = bus.nets.filter(({ id }) => !/^net-ground[1-9]/u.test(id));
      route(
        bus,
        common.id,
        terminal("ground0", "0"),
        terminal(`ground${count - 1}`, "0"),
      );
      expect(details(bus).envelopeBreaches).toBeGreaterThan(0);
    },
  );

  it("allows horizontal channels with opposing gate exits for parallel CMOS switches", () => {
    const doc = placed(
      circuit(
        {
          n: "nmos",
          p: "pmos",
          input: "port",
          output: "port-filled",
          clock: "port",
          complement: "port",
        },
        {
          in: ["input.P", "n.D", "p.D"],
          out: ["output.P", "n.S", "p.S"],
          clock: ["clock.P", "n.G"],
          complement: ["complement.P", "p.G"],
        },
      ),
      {
        n: [160, 160, 90],
        p: [160, 0, 270],
        input: [0, 80],
        output: [320, 80],
        clock: [160, 250],
        complement: [160, -100],
      },
      { input: "Vin", output: "Vout", clock: "CLK", complement: "CLKB" },
    );
    expect(details(doc)).toMatchObject({
      transistorOrientationViolations: 0,
      potentialInversions: 0,
      brokenStacks: 0,
    });
    const ir = compile(doc);
    expect(ir.passSwitches.complements.get("n")).toBe("p");
    expect(
      ir.stages
        .flatMap((stage) => stage.columns)
        .some(({ members }) => members.includes("n") && members.includes("p")),
    ).toBe(true);
    const state = buildInitialState(ir, "flow");
    const n = getPose(ir, state, "n");
    const p = getPose(ir, state, "p");
    expect(n.pinOffsets.get("D")!.outward.x).toBe(
      p.pinOffsets.get("D")!.outward.x,
    );
    expect(Math.abs(n.pinOffsets.get("G")!.outward.y)).toBe(1);
    expect(n.pinOffsets.get("G")!.outward.y).toBe(
      -p.pinOffsets.get("G")!.outward.y,
    );
  });

  it("accepts the local axes of a side-by-side CML latch with a centered steering pair", () => {
    const doc = placed(
      circuit(
        {
          a: "nmos",
          b: "nmos",
          c: "nmos",
          d: "nmos",
          leftSteer: "nmos",
          rightSteer: "nmos",
          inP: "port",
          inN: "port",
          clk: "port",
          clkb: "port",
          ground: "ground",
        },
        {
          outP: ["a.D", "c.D", "d.G"],
          outN: ["b.D", "d.D", "c.G"],
          hold: ["c.S", "d.S", "rightSteer.D"],
          sample: ["a.S", "b.S", "leftSteer.D"],
          tail: ["leftSteer.S", "rightSteer.S", "ground.0"],
          clock: ["leftSteer.G", "clk.P"],
          complement: ["rightSteer.G", "clkb.P"],
          positive: ["a.G", "inP.P"],
          negative: ["b.G", "inN.P"],
        },
      ),
      {
        a: [0, 0],
        b: [80, 0, 0, "horizontal"],
        c: [300, 0],
        d: [380, 0, 0, "horizontal"],
        leftSteer: [150, 120],
        rightSteer: [230, 120, 0, "horizontal"],
        inP: [-100, 0],
        inN: [120, 0],
        clk: [30, 120],
        clkb: [340, 120],
        ground: [190, 220],
      },
      { inP: "Vinp", inN: "Vinn", clk: "CLK", clkb: "CLKB" },
    );
    const { logicalRoles } = deriveLogicalNetRolesV2(doc, resolver);
    const { components } = symmetryTopology(doc, resolver, logicalRoles);
    expect(components.some(({ pairs }) => pairs.length >= 2)).toBe(true);
    expect(details(doc).symmetryViolations, JSON.stringify(components)).toBe(0);
    doc.instances.find(({ id }) => id === "d")!.placement!.position.y += 60;
    expect(details(doc).symmetryViolations).toBeGreaterThan(0);
  });

  it("accepts a vertically mirrored differential PNP stage and ignores switch rail taps", () => {
    const doc = placed(
      circuit(
        {
          top: "pnp",
          bottom: "pnp",
          topRail: "vdd-port",
          bottomRail: "vdd-port",
          pos: "port",
          neg: "port",
          bridge: "closed-switch",
          biasTop: "port",
          biasBottom: "port",
        },
        {
          upper: ["top.E", "topRail.P"],
          lower: ["bottom.E", "bottomRail.P"],
          positive: ["top.C", "pos.P", "bridge.1"],
          negative: ["bottom.C", "neg.P"],
          upperBias: ["top.B", "biasTop.P"],
          lowerBias: ["bottom.B", "biasBottom.P"],
        },
      ),
      {
        top: [100, -150],
        bottom: [100, 150],
        topRail: [100, -240],
        bottomRail: [100, 240, 180],
        pos: [240, -60],
        neg: [240, 60],
        bridge: [160, 0, 180],
        biasTop: [0, -150],
        biasBottom: [0, 150],
      },
      { pos: "Voutp", neg: "Voutn", biasTop: "V_B1", biasBottom: "V_B2" },
    );
    const top = doc.instances.find(({ id }) => id === "top")!;
    const bottom = doc.instances.find(({ id }) => id === "bottom")!;
    Object.assign(
      bottom.placement!,
      reflectOrientation(top.placement!, "top-bottom"),
    );
    const tap = resolver.resolve("closed-switch")!.definition.pins[1]!.name;
    doc.nets
      .find(({ id }) => id === "upper")!
      .terminals.push({ instanceId: "bridge", pinName: tap });
    expect(details(doc)).toMatchObject({
      transistorOrientationViolations: 0,
      potentialInversions: 0,
      brokenStacks: 0,
    });
    doc.netlist!.terminals.find(({ id }) => id === "interface-neg")!.name =
      "Probe";
    expect(details(doc).transistorOrientationViolations).toBeGreaterThan(0);
  });

  it("keeps a drain-to-gate inductor, source capacitor and interior port out of structural penalties", () => {
    const doc = placed(
      circuit(
        {
          reference: "nmos",
          copy: "nmos",
          choke: "inductor",
          capacitor: "capacitor",
          feedback: "port",
          returnPort: "ground",
        },
        {
          return: ["returnPort.0", "reference.S", "capacitor.2"],
          copySource: ["copy.S", "capacitor.1"],
          bias: [
            "reference.D",
            "reference.G",
            "copy.G",
            "choke.1",
            "feedback.P",
          ],
          out: ["copy.D", "choke.2"],
        },
      ),
      {
        reference: [0, 0],
        copy: [240, 0, 0, "horizontal"],
        choke: [350, -100, 90],
        capacitor: [240, 150, 90],
        feedback: [120, 0],
        returnPort: [0, 170],
      },
      { feedback: "V_B" },
    );
    expect(details(doc)).toMatchObject({ brokenStacks: 0, motifIntrusions: 0 });
  });

  it("uses the free end of an authored lead when measuring its corridor", () => {
    const doc = placed(
      circuit({ a: "resistor", b: "resistor" }, { signal: ["a.2", "b.1"] }),
      { a: [0, 0, 90], b: [70, 0, 90] },
    );
    const a = pin(doc, "a", "2");
    const b = pin(doc, "b", "1");
    doc.junctions.push(
      { id: "tap", netId: "signal", position: { x: a.x, y: a.y } },
      { id: "lead", netId: "signal", position: { x: a.x, y: a.y + 120 } },
    );
    route(doc, "signal", terminal("a", "2"), {
      kind: "junction",
      junctionId: "tap",
    });
    route(
      doc,
      "signal",
      { kind: "junction", junctionId: "tap" },
      terminal("b", "1"),
      [{ x: b.x, y: a.y }],
    );
    route(
      doc,
      "signal",
      { kind: "junction", junctionId: "tap" },
      { kind: "junction", junctionId: "lead" },
    );
    expect(details(doc).outOfCorridorGrids).toBe(0);
  });
});

describe("Round 10b audit closure", () => {
  it("exempts a conducting stack from horizontal flow even when the spines have different body offsets", () => {
    const doc = placed(
      circuit(
        {
          driver: "nmos",
          upper: "nmos",
          input: "port",
          low: "ground",
          high: "vdd-port",
          load: "resistor",
        },
        {
          drive: ["input.P", "driver.G"],
          shared: ["driver.D", "upper.S"],
          control: ["driver.S", "upper.G"],
          output: ["upper.D", "load.2"],
          supply: ["load.1", "high.P"],
          ground: ["low.0"],
        },
      ),
      {
        driver: [100, 160, 0, "horizontal"],
        upper: [80, 40],
        load: [90, -60],
        high: [90, -140],
        low: [100, 240],
        input: [-40, 160],
      },
      { input: "Vin" },
    );
    const { logicalRoles: roles } = deriveLogicalNetRolesV2(doc, resolver);
    const devices = doc.instances.filter(({ id }) =>
      ["driver", "upper", "load"].includes(id),
    );
    const placements = new Map(devices.map((i) => [i.id, i.placement!]));
    const centres = new Map(devices.map((i) => [i.id, i.placement!.position]));
    const stacks = v2StackPairs(
      devices,
      resolver,
      roles,
      roles.rails,
      [],
      new Set(),
    );
    expect(
      stacks.some(
        (stack) => stack.net === "shared" && v2StackHolds(stack, placements),
      ),
    ).toBe(true);
    const flow = (mates: typeof stacks) =>
      computeForwardFlowV2(
        doc,
        devices,
        resolver,
        roles,
        roles.rails,
        [],
        new Map(),
        centres,
        mates,
      );
    expect(flow([]).violations).toBe(0);
    expect(flow(stacks).violations).toBe(0);
  });

  it("keeps a driven output out of the stimulus roots and stops compensation from back-ranking the channel", () => {
    const doc = placed(
      circuit(
        {
          input: "port",
          probe: "port",
          amp: "opamp",
          sense: "nmos",
          buffer: "nmos",
          cap: "capacitor",
          injection: "current-source",
          ground: "ground",
        },
        {
          drive: ["input.P", "amp.IN+"],
          result: ["amp.OUT", "probe.P", "cap.1", "injection.+"],
          internal: ["cap.2", "sense.D", "buffer.S"],
          ground: ["ground.0", "sense.S", "injection.-"],
        },
      ),
      {
        input: [0, 0],
        probe: [380, 0],
        amp: [160, 0],
        sense: [280, 200],
        buffer: [280, 80],
        cap: [220, 100],
        injection: [380, 110],
        ground: [280, 300],
      },
      { input: "Vinp", probe: "Vin", injection: "Iin" },
    );
    doc.netlist!.terminals.forEach((terminal) => {
      terminal.direction = "input";
    });
    const { logicalRoles: roles } = deriveLogicalNetRolesV2(doc, resolver);
    const distances = signalDistancesV2(doc, doc.instances, resolver, roles);
    expect(roles.byNet.get("result")).toBe("output");
    expect(distances.roots).toEqual(new Set(["drive"]));
    expect(distances.stimulusNets.size).toBe(0);
    expect(distances.nets.get("result")).toBe(1);
    expect(distances.nets.has("internal")).toBe(false);
    expect(distances.devices.get("cap")).toBe(Infinity);

    doc.nets
      .find(({ id }) => id === "result")!
      .terminals.push({ instanceId: "buffer", pinName: "G" });
    doc.netlist!.terminals.find(({ netId }) => netId === "result")!.direction =
      "output";
    const withControl = deriveLogicalNetRolesV2(doc, resolver).logicalRoles;
    const downstream = signalDistancesV2(
      doc,
      doc.instances,
      resolver,
      withControl,
    );
    expect(downstream.nets.get("internal")).toBe(2);
    expect(downstream.devices.get("cap")).toBe(2);
  });

  it("places a cascaded logic driver to the left of each receiving block", () => {
    const doc = placed(
      circuit(
        {
          input: "port",
          gate: "nor-gate",
          first: "inverter",
          second: "inverter",
          output: "port",
        },
        {
          drive: ["input.P", "gate.A", "gate.B"],
          stageA: ["gate.Y", "first.A"],
          stageB: ["first.Y", "second.A"],
          result: ["second.Y", "output.P"],
        },
      ),
      {
        input: [-80, 0],
        gate: [240, 0],
        first: [80, 0],
        second: [0, 0],
        output: [360, 0],
      },
      { input: "Vin", output: "Vout" },
    );
    expect(details(doc).forwardFlowInversions).toBe(2);
    const generated = layout(doc);
    const x = (id: string) =>
      generated.instances.find((i) => i.id === id)!.placement!.position.x;
    expect(x("gate")).toBeLessThan(x("first"));
    expect(x("first")).toBeLessThan(x("second"));
  });

  it("recognizes reflected PNP emitters feeding distinct differential inputs through passive and switch paths", () => {
    const doc = placed(
      circuit(
        {
          top: "pnp",
          bottom: "pnp",
          ground: "ground",
          amp: "opamp-differential",
          rTop: "resistor",
          rBottom: "resistor",
          cTop: "capacitor",
          cBottom: "capacitor",
          sTop: "closed-switch",
          sBottom: "closed-switch",
          topRail: "vdd-port",
          bottomRail: "vdd-port",
        },
        {
          ground: ["ground.0", "top.C", "bottom.C"],
          topBranch: ["top.E", "rTop.1"],
          bottomBranch: ["bottom.E", "rBottom.1"],
          topSample: ["rTop.2", "sTop.1"],
          bottomSample: ["rBottom.2", "sBottom.1"],
          topHold: ["sTop.2", "cTop.1"],
          bottomHold: ["sBottom.2", "cBottom.1"],
          positive: ["cTop.2", "amp.IN+"],
          negative: ["cBottom.2", "amp.IN-"],
          supply: ["topRail.P", "bottomRail.P"],
        },
      ),
      {
        top: [80, -160],
        bottom: [80, 160, 180, "horizontal"],
        ground: [0, 0],
        amp: [480, 0],
        rTop: [180, -160],
        rBottom: [180, 160],
        sTop: [280, -160],
        sBottom: [280, 160],
        cTop: [380, -160],
        cBottom: [380, 160],
        topRail: [80, -260],
        bottomRail: [80, 260, 180],
      },
    );
    const mirror = () => {
      const { logicalRoles: roles } = deriveLogicalNetRolesV2(doc, resolver);
      return detectHorizontalMirrorSymmetryV2(
        doc,
        resolver,
        roles,
        roles.rails,
      );
    };
    expect(mirror().axes).toEqual(new Set([0]));
    expect(mirror().lowerIds).toEqual(new Set(["bottom", "bottomRail"]));
    const negative = doc.nets.findIndex(({ id }) => id === "negative");
    doc.nets
      .find(({ id }) => id === "net-ground")!
      .terminals.push(...doc.nets.splice(negative, 1)[0]!.terminals);
    expect(mirror().lowerIds.size).toBe(0);
  });

  it("retains a distant parallel pair's local axis when it shares a load pair", () => {
    const doc = placed(
      circuit(
        {
          a: "nmos",
          b: "nmos",
          c: "nmos",
          d: "nmos",
          r: "resistor",
          s: "resistor",
        },
        { left: ["a.D", "c.D", "r.2"], right: ["b.D", "d.D", "s.2"] },
      ),
      {
        a: [0, 0],
        b: [80, 0],
        c: [160, 0],
        d: [240, 0],
        r: [0, -100],
        s: [100, -100],
      },
    );
    const { logicalRoles: roles } = deriveLogicalNetRolesV2(doc, resolver);
    const centres = new Map(
      doc.instances.map((i) => [i.id, i.placement!.position]),
    );
    const channels = new Map(
      doc.instances.map(({ id, symbolId }) => [
        id,
        symbolId === "resistor" ? ["1", "2"] : ["D", "S"],
      ]),
    );
    expect(
      localSymmetryAxesV2(
        [
          ["a", "b"],
          ["c", "d"],
          ["r", "s"],
        ],
        centres,
        channels,
        roles,
        roles.rails,
        [],
      ).axes,
    ).toEqual([45, 200, 45]);
  });

  it("matches named transistor pins across equivalent reflected poses", () => {
    const doc = placed(circuit({ a: "nmos", b: "nmos" }, {}), {
      a: [0, 0],
      b: [120, 0, 180, "vertical"],
    });
    const [a, b] = doc.instances;
    expect(isSymmetryPairOrientationMirrored(a!, b!, resolver)).toBe(true);
    b!.placement!.mirror = "horizontal";
    expect(isSymmetryPairOrientationMirrored(a!, b!, resolver)).toBe(false);
  });

  it("distinguishes a transistor series junction from a shared-control pair", () => {
    const doc = placed(
      circuit({ a: "nmos", b: "nmos" }, { series: ["a.D", "b.S"] }),
      { a: [0, 100], b: [0, 0] },
    );
    const [a, b] = doc.instances;
    const series = () => {
      const { logicalRoles: roles } = deriveLogicalNetRolesV2(doc, resolver);
      return sharesSeriesChannelV2(a!, b!, resolver, roles, roles.rails);
    };
    expect(series()).toBe(true);
    doc.nets.push({
      id: "control",
      terminals: [
        { instanceId: "a", pinName: "G" },
        { instanceId: "b", pinName: "G" },
      ],
    });
    expect(series()).toBe(false);
  });

  it("classifies both complementary switches even when one gate is tied to its channel", () => {
    const doc = placed(
      circuit(
        { n: "nmos", p: "pmos", en: "port", input: "port", output: "port" },
        {
          drive: ["input.P", "n.D", "p.D", "n.G"],
          signal: ["output.P", "n.S", "p.S"],
          control: ["en.P", "p.G"],
        },
      ),
      {
        n: [120, 180, 90],
        p: [120, 0, 270],
        en: [120, -120],
        input: [0, 80],
        output: [300, 80],
      },
      { input: "Vin", output: "Vout", en: "EN" },
    );
    const { ids, complements } = compile(doc).passSwitches;
    expect(ids).toEqual(new Set(["n", "p"]));
    expect(complements).toEqual(
      new Map([
        ["n", "p"],
        ["p", "n"],
      ]),
    );
  });

  it("exempts bilateral mirrored blocks only when their outputs occupy distinct nets", () => {
    const doc = placed(
      circuit(
        { left: "opamp", right: "opamp" },
        { leftOutput: ["left.OUT"], rightOutput: ["right.OUT"] },
      ),
      { left: [0, 0], right: [320, 0, 180, "vertical"] },
    );
    expect(details(doc).forwardFlowInversions).toBe(0);
    doc.nets[0]!.terminals.push(...doc.nets.pop()!.terminals);
    expect(details(doc).forwardFlowInversions).toBeGreaterThan(0);
  });

  it("exempts an interior mirror sibling while keeping an unrelated device intrusive", () => {
    const doc = placed(
      circuit(
        { ref: "npn", copy: "npn", sibling: "npn", ground: "ground" },
        {
          bias: ["ref.B", "ref.C", "copy.B", "sibling.B"],
          ground: ["ground.0", "ref.E", "copy.E", "sibling.E"],
          outA: ["copy.C"],
          outB: ["sibling.C"],
        },
      ),
      { ref: [0, 0], copy: [80, 0], sibling: [40, 0], ground: [40, 120] },
    );
    doc.layoutGroups.push({
      id: "reserved",
      kind: "custom",
      objectIds: ["sibling"],
      locked: false,
    });
    const { logicalRoles: roles } = deriveLogicalNetRolesV2(doc, resolver);
    expect(recognizeStructures(doc, roles)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "current-mirror",
          members: ["copy", "ref"],
        }),
      ]),
    );
    expect(details(doc).motifIntrusions).toBe(0);
    const bias = doc.nets.find(({ id }) => id === "bias")!;
    doc.nets.push({ id: "independent", terminals: [bias.terminals.pop()!] });
    expect(details(doc).motifIntrusions).toBe(1);
  });

  it("fills the shared coaxial slot with a conducting neighbour outside the DC stack candidates", () => {
    const doc = placed(
      circuit(
        {
          amp: "nmos",
          load: "resistor",
          bypass: "capacitor",
          high: "vdd-port",
          low: "ground",
        },
        {
          branch: ["amp.D", "load.2", "bypass.2"],
          supply: ["high.P", "load.1", "bypass.1"],
          ground: ["low.0", "amp.S"],
        },
      ),
      {
        amp: [100, 100],
        load: [240, 0],
        bypass: [110, 0],
        high: [240, -100],
        low: [100, 220],
      },
    );
    const bypass = doc.instances.find(({ id }) => id === "bypass")!;
    bypass.placement!.position.x +=
      pin(doc, "amp", "D").x - pin(doc, "bypass", "2").x;
    expect(details(doc).brokenStacks).toBe(0);
    bypass.placement!.position.x += 60;
    expect(details(doc).brokenStacks).toBe(1);
  });
});
