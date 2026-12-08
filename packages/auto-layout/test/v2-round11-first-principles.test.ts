import { visibleInstanceBounds } from "@icm/derived";
import { executeTransaction } from "@icm/edit-engine";
import {
  createEmptyProject,
  createRoutePath,
  type Instance,
  type Point,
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
import { crossingsByNet } from "../src/routing-audit.js";
import { classifyPassSwitchesV2 } from "../src/v2/energy-conventions.js";
import {
  deriveEffectiveRails,
  deriveLogicalNetRolesV2,
  signalDistancesV2,
} from "../src/v2/energy-device-roles.js";
import {
  computeForwardFlowV2,
  v2StackPairs,
} from "../src/v2/energy-helpers.js";
import { signalFlowGraphV2 } from "../src/v2/energy-signal-flow.js";
import { circuit } from "./document-fixture.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("synthetic", "Synthetic"),
  builtInSymbols,
);
type Pose = NonNullable<Instance["placement"]>;

function place(
  doc: SchematicDocument,
  positions: Record<
    string,
    readonly [number, number, Pose["rotation"]?, Pose["mirror"]?]
  >,
) {
  for (const instance of doc.instances) {
    const [x, y, rotation = 0, mirror = "none"] = positions[instance.id]!;
    instance.placement = { position: { x, y }, rotation, mirror };
  }
  return doc;
}

function interfacePorts(
  doc: SchematicDocument,
  directions: Record<string, "input" | "output">,
) {
  doc.netlist = {
    name: "Synthetic",
    formalParameters: [],
    terminals: Object.entries(directions).map(([id, direction]) => ({
      id: `interface-${id}`,
      name: id,
      direction,
      netId: doc.nets.find(({ terminals }) =>
        terminals.some(({ instanceId }) => id === instanceId),
      )!.id,
      interfaceInstanceIds: [id],
    })),
  };
}

function point(doc: SchematicDocument, id: string, name: string): Point {
  return pinPoints(doc, resolver).find(
    ({ instanceId, pinName }) => instanceId === id && pinName === name,
  )!.point;
}

function connect(
  doc: SchematicDocument,
  netId: string,
  start: string,
  end: string,
  bends: Point[] = [],
) {
  const terminal = (key: string) => {
    const [instanceId, pinName] = key.split(".");
    if (!pinName) return { kind: "junction" as const, junctionId: key };
    return {
      kind: "terminal" as const,
      instanceId: instanceId!,
      pinName: pinName!,
    };
  };
  doc.routes.push(
    createRoutePath({
      id: `wire-${doc.routes.length}`,
      netId,
      start: terminal(start),
      end: terminal(end),
      bends,
      modes: Array.from({ length: bends.length + 1 }, () => "manual"),
    }),
  );
}

function context(doc: SchematicDocument) {
  const { logicalRoles: roles } = deriveLogicalNetRolesV2(doc, resolver);
  const rails = deriveEffectiveRails(doc, resolver, roles);
  const devices = doc.instances.filter(
    ({ symbolId }) =>
      !["port", "port-filled", "ground", "vdd-port"].includes(symbolId),
  );
  const centres = new Map(
    devices.map(({ id, placement }) => [id, placement!.position]),
  );
  return { roles, rails, devices, centres };
}

const details = (doc: SchematicDocument) =>
  computeEnergyV2(doc, resolver).details;

describe("Round 11 first-principles layout", () => {
  it("keeps mirrored outer inputs local and excludes the floating reservoir from signal flow", () => {
    const human = place(
      circuit(
        {
          upperLeft: "pmos",
          upperRight: "pmos",
          lowerLeft: "nmos",
          lowerRight: "nmos",
          prechargeHigh: "ideal-switch",
          prechargeLow: "ideal-switch",
          reservoir: "capacitor",
          high: "vdd-port",
          low: "ground",
          leftInput: "port",
          rightInput: "port",
          leftOutput: "port-filled",
          rightOutput: "port-filled",
        },
        {
          driveLeft: ["leftInput.P", "upperLeft.G", "lowerLeft.G"],
          driveRight: ["rightInput.P", "upperRight.G", "lowerRight.G"],
          senseLeft: ["leftOutput.P", "upperLeft.D", "lowerLeft.D"],
          senseRight: ["rightOutput.P", "upperRight.D", "lowerRight.D"],
          reservoirHigh: [
            "reservoir.1",
            "upperLeft.S",
            "upperRight.S",
            "prechargeHigh.2",
          ],
          reservoirLow: [
            "reservoir.2",
            "lowerLeft.S",
            "lowerRight.S",
            "prechargeLow.1",
          ],
          supplyRail: ["high.P", "prechargeHigh.1"],
          groundRail: ["low.0", "prechargeLow.2"],
        },
      ),
      {
        upperLeft: [0, -60],
        upperRight: [180, -60, 0, "horizontal"],
        lowerLeft: [0, 60],
        lowerRight: [180, 60, 0, "horizontal"],
        prechargeHigh: [80, -150, 90],
        prechargeLow: [80, 150, 90],
        reservoir: [370, 0],
        high: [90, -220],
        low: [90, 220],
        leftInput: [-70, 0],
        rightInput: [250, 0, 0, "horizontal"],
        leftOutput: [40, 0, 0, "horizontal"],
        rightOutput: [140, 0],
      },
    );
    interfacePorts(human, {
      leftInput: "input",
      rightInput: "input",
      leftOutput: "output",
      rightOutput: "output",
    });
    const { roles, devices, rails } = context(human);
    const distances = signalDistancesV2(
      human,
      devices,
      resolver,
      roles,
      undefined,
      rails,
    );
    for (const net of ["reservoirHigh", "reservoirLow"]) {
      expect(distances.isPower(net)).toBe(true);
      expect(distances.nets.has(net)).toBe(false);
    }
    const sensedRail = structuredClone(human);
    sensedRail.nets
      .find(({ id }) => id === "reservoirHigh")!
      .terminals.push({ instanceId: "lowerLeft", pinName: "G" });
    const leftDrive = sensedRail.nets.find(({ id }) => id === "driveLeft")!;
    leftDrive.terminals = leftDrive.terminals.filter(
      ({ instanceId }) => instanceId !== "lowerLeft",
    );
    const sensed = context(sensedRail);
    expect(
      signalDistancesV2(
        sensedRail,
        sensed.devices,
        resolver,
        sensed.roles,
      ).isPower("reservoirHigh"),
    ).toBe(false);
    const branch = (netId: string, x: number, y: number) => {
      const id = `join-${human.junctions.length}`;
      human.junctions.push({ id, netId, position: { x, y }, role: "branch" });
      return id;
    };
    for (const [side, inputX, outputX] of [
      ["Left", -50, 10],
      ["Right", 230, 170],
    ] as const) {
      const drive = `drive${side}`;
      const input = branch(drive, inputX, 0);
      for (const [row, y] of [
        ["upper", -60],
        ["lower", 60],
      ] as const) {
        connect(human, drive, `${row}${side}.G`, input, [{ x: inputX, y }]);
      }
      connect(human, drive, `${side.toLowerCase()}Input.P`, input);

      const sense = `sense${side}`;
      const output = branch(sense, outputX, 0);
      connect(human, sense, `upper${side}.D`, output);
      connect(human, sense, `lower${side}.D`, output);
      connect(human, sense, `${side.toLowerCase()}Output.P`, output);
    }
    for (const [rail, y, row, railPin, reservoirPin] of [
      ["High", -100, "upper", "2", "1"],
      ["Low", 100, "lower", "1", "2"],
    ] as const) {
      const net = `reservoir${rail}`;
      const charge = branch(net, 80, y);
      const supply = branch(net, 170, y);
      connect(human, net, `${row}Left.S`, charge, [{ x: 10, y }]);
      connect(human, net, `precharge${rail}.${railPin}`, charge);
      connect(human, net, `${row}Right.S`, supply);
      connect(human, net, charge, supply);
      connect(human, net, `reservoir.${reservoirPin}`, supply, [{ x: 370, y }]);
    }
    connect(human, "supplyRail", "prechargeHigh.1", "high.P", [
      { x: 80, y: -190 },
      { x: 90, y: -190 },
    ]);
    connect(human, "groundRail", "prechargeLow.2", "low.0", [
      { x: 80, y: 190 },
      { x: 90, y: 190 },
    ]);
    const humanGate = checkGate0Integrity(human, human, resolver);
    expect(humanGate.ok, humanGate.reasons.join(", ")).toBe(true);
    expect(details(human).crossings).toBe(0);
    expect(computeEnergyV2(human, resolver)).toMatchObject({
      topo: 0,
      struct: 0,
    });

    const plan = planAutoLayout(human, resolver, {
      engine: "v2",
      fixedInstanceIds: new Set(["reservoir"]),
      search: { seed: 1, evaluations: 16 },
    });
    expect(
      plan.diagnostics.filter(
        ({ severity, code }) =>
          severity === "error" || code === "AUTO_LAYOUT_V2_FALLBACK",
      ),
    ).toEqual([]);
    const tx = executeTransaction(
      human,
      {
        transactionId: "synthetic-layout",
        documentId: human.id,
        expectedRevision: human.revision,
        actor: { kind: "agent", id: "test" },
        edits: plan.edits,
      },
      { symbolResolver: resolver },
    );
    expect(tx.ok && tx.applied).toBe(true);
    const gate = checkGate0Integrity(human, tx.document, resolver);
    expect(gate.ok, gate.reasons.join(", ")).toBe(true);
    const rightInput = point(tx.document, "rightInput", "P");
    const leftInput = point(tx.document, "leftInput", "P");
    const rightOutput = point(tx.document, "rightOutput", "P");
    expect(rightInput.x).toBeGreaterThan(Math.max(leftInput.x, rightOutput.x));
    for (const inst of tx.document.instances) {
      if (inst.symbolId === "nmos" || inst.symbolId === "pmos") {
        expect(inst.placement!.rotation % 180).toBe(0);
      }
    }
    const inputNet = deriveLogicalNetRolesV2(
      tx.document,
      resolver,
    ).baseRoles.pinNet("rightInput", "P")!;
    expect(tx.document.routes.some(({ netId }) => netId === inputNet)).toBe(
      true,
    );
    expect(crossingsByNet(tx.document, resolver).get(inputNet) ?? 0).toBe(0);
  }, 15_000);

  it("keeps a gain-boost sensor in the cascode feedback SCC and exempts its same-column tap", () => {
    const doc = place(
      circuit(
        {
          lower: "nmos",
          upper: "nmos",
          sensor: "opamp",
          drive: "port",
          low: "ground",
          load: "resistor",
          high: "vdd-port",
        },
        {
          stimulus: ["drive.P", "lower.G"],
          sense: ["lower.D", "upper.S", "sensor.IN-"],
          regulation: ["sensor.OUT", "upper.G"],
          loaded: ["upper.D", "load.2"],
          supplyRail: ["load.1", "high.P"],
          groundRail: ["lower.S", "low.0"],
        },
      ),
      {
        lower: [200, 160],
        upper: [200, 40],
        sensor: [0, 100],
        drive: [80, 160],
        low: [210, 240],
        load: [210, -40],
        high: [210, -100],
      },
    );
    interfacePorts(doc, { drive: "input" });
    const { roles, rails, devices, centres } = context(doc);
    const graph = signalFlowGraphV2(doc, devices, resolver, roles, rails);
    expect(graph.topologyEdges).toEqual(
      expect.arrayContaining([
        { from: "upper", to: "sensor", net: "sense" },
        { from: "sensor", to: "upper", net: "regulation" },
      ]),
    );
    expect(graph.sccOf.get("upper")).toBeDefined();
    expect(graph.sccOf.get("sensor")).toBe(graph.sccOf.get("upper"));
    expect(graph.sccOf.has("lower")).toBe(false);
    const stacks = v2StackPairs(devices, resolver, roles, rails, [], new Set());
    expect(stacks.some(({ net }) => net === "sense")).toBe(true);
    const flow = (mates: typeof stacks) =>
      computeForwardFlowV2(
        doc,
        devices,
        resolver,
        roles,
        rails,
        [],
        new Map(),
        centres,
        mates,
      );
    expect(flow([]).violations).toBe(1);
    expect(flow(stacks).violations).toBe(0);
  });

  it("skips a ranked inversion at the same-column threshold", () => {
    const doc = place(
      circuit(
        { drive: "port", first: "inverter", second: "inverter" },
        {
          stimulus: ["drive.P", "first.A"],
          link: ["first.Y", "second.A"],
          result: ["second.Y"],
        },
      ),
      { drive: [-100, 0], first: [100, 0], second: [80, 120] },
    );
    interfacePorts(doc, { drive: "input" });
    const { roles, rails, devices } = context(doc);
    expect(
      signalFlowGraphV2(doc, devices, resolver, roles, rails).pairs,
    ).toMatchObject([{ net: "link", ranked: true }]);
    expect(details(doc).forwardFlowInversions).toBe(0);
    doc.instances.find(({ id }) => id === "second")!.placement!.position.x -=
      doc.presentation.grid;
    expect(details(doc).forwardFlowInversions).toBe(1);
  });

  it("ignores the horizontal order of parallel rail shunts at the drain of a common source stage", () => {
    const doc = place(
      circuit(
        {
          drive: "port",
          transistor: "nmos",
          coil: "inductor",
          load: "resistor",
          tank: "capacitor",
          high: "vdd-port",
          low: "ground",
        },
        {
          stimulus: ["drive.P", "transistor.G"],
          drainNode: ["transistor.D", "coil.2", "load.2", "tank.2"],
          supplyRail: ["high.P", "coil.1", "load.1", "tank.1"],
          groundRail: ["low.0", "transistor.S"],
        },
      ),
      {
        drive: [-80, 100],
        transistor: [200, 100],
        coil: [0, -40],
        load: [80, -40],
        tank: [150, -40],
        high: [80, -130],
        low: [210, 170],
      },
    );
    interfacePorts(doc, { drive: "input" });
    const { devices, roles, rails } = context(doc);
    expect(
      signalFlowGraphV2(doc, devices, resolver, roles, rails).pairs,
    ).toEqual([]);
    expect(details(doc).forwardFlowInversions).toBe(0);
    doc.instances.find(({ id }) => id === "transistor")!.placement!.rotation =
      90;
    expect(details(doc).transistorOrientationViolations).toBe(1);
  });

  it("recognizes buffered series switches, a diode-connected pseudo-resistor, and a switch feeding an LC filter", () => {
    const doc = place(
      circuit(
        {
          driver: "inverter",
          sampling: "nmos",
          pseudo: "nmos",
          convert: "pmos",
          high: "vdd-port",
          low: "ground",
          resistor: "resistor",
          coil: "inductor",
          filter: "capacitor",
          load: "resistor",
          loadSample: "resistor",
          stimulus: "port",
        },
        {
          drive: ["stimulus.P", "driver.A"],
          buffered: ["driver.Y", "sampling.G", "convert.G"],
          signal: ["sampling.D", "pseudo.D", "pseudo.G"],
          sample: ["sampling.S", "loadSample.1"],
          weakFeedback: ["pseudo.S", "loadSample.2"],
          inputFeed: ["resistor.2", "convert.S"],
          switched: ["convert.D", "coil.1"],
          filtered: ["coil.2", "filter.1", "load.1"],
          supplyRail: ["high.P", "resistor.1"],
          groundRail: ["low.0", "filter.2", "load.2"],
        },
      ),
      {
        driver: [0, 0],
        sampling: [120, 0, 90],
        pseudo: [220, 0, 90],
        convert: [120, 160, 90],
        high: [0, 110],
        low: [390, 260],
        resistor: [0, 160],
        coil: [240, 160, 90],
        filter: [350, 200],
        load: [420, 200],
        loadSample: [180, 90, 90],
        stimulus: [-80, 0],
      },
    );
    const { devices, roles, rails } = context(doc);
    expect(
      classifyPassSwitchesV2(doc, devices, resolver, roles, rails).ids,
    ).toEqual(new Set(["sampling", "pseudo", "convert"]));
    expect(details(doc).transistorOrientationViolations).toBe(0);
  });

  it("keeps ordinary rail-free amplifier terminals from implying a pass switch", () => {
    const doc = place(
      circuit(
        {
          transistor: "nmos",
          drainPort: "port",
          sourcePort: "port",
          gatePort: "port",
        },
        {
          drainNode: ["drainPort.P", "transistor.D"],
          sourceNode: ["sourcePort.P", "transistor.S"],
          gateNode: ["gatePort.P", "transistor.G"],
        },
      ),
      {
        transistor: [0, 0],
        drainPort: [10, -70],
        sourcePort: [10, 70],
        gatePort: [-80, 0],
      },
    );
    const { devices, roles, rails } = context(doc);
    expect(rails.size).toBe(0);
    expect(
      classifyPassSwitchesV2(doc, devices, resolver, roles, rails).ids.size,
    ).toBe(0);
  });

  it.each(["supply", "ground"] as const)(
    "exempts two feedback wraps around isolated %s markers only",
    (role) => {
      const north = role === "supply";
      const symbol = north ? "pmos" : "nmos";
      const marker = north ? "vdd-port" : "ground";
      const markerPin = north ? "P" : "0";
      const doc = place(
        circuit(
          {
            left: symbol,
            right: symbol,
            leftRail: marker,
            rightRail: marker,
            probe: "port",
          },
          {
            leftLocal: ["left.S", `leftRail.${markerPin}`],
            rightLocal: ["right.S", `rightRail.${markerPin}`],
            loopA: ["left.D", "right.G"],
            loopB: ["right.D", "left.G"],
            monitor: ["probe.P", "left.B"],
          },
        ),
        {
          left: [0, 0],
          right: [200, 0],
          leftRail: [10, north ? -100 : 100],
          rightRail: [210, north ? -100 : 100],
          probe: [-90, 0],
        },
      );
      connect(doc, "leftLocal", "left.S", `leftRail.${markerPin}`);
      connect(doc, "rightLocal", "right.S", `rightRail.${markerPin}`);
      const wrap = (
        drawing: SchematicDocument,
        net: string,
        a: string,
        b: string,
        y: number,
      ) => {
        const [from, fromPin] = a.split(".");
        const [to, toPin] = b.split(".");
        const pa = point(drawing, from!, fromPin!);
        const pb = point(drawing, to!, toPin!);
        connect(drawing, net, a, b, [
          { x: pa.x, y },
          { x: pb.x, y },
        ]);
      };
      wrap(doc, "loopA", "left.D", "right.G", north ? -150 : 150);
      wrap(doc, "loopB", "right.D", "left.G", north ? -180 : 180);
      expect(details(doc).envelopeBreaches).toBe(0);

      const bus = structuredClone(doc);
      bus.nets
        .find(({ id }) => id === "leftLocal")!
        .terminals.push(
          ...bus.nets.find(({ id }) => id === "rightLocal")!.terminals,
        );
      bus.nets = bus.nets.filter(({ id }) => id !== "rightLocal");
      bus.routes.find(({ netId }) => netId === "rightLocal")!.netId =
        "leftLocal";
      connect(
        bus,
        "leftLocal",
        `leftRail.${markerPin}`,
        `rightRail.${markerPin}`,
      );
      expect(details(bus).envelopeBreaches).toBe(2);

      const nonFeedback = structuredClone(doc);
      nonFeedback.nets.find(({ id }) => id === "monitor")!.terminals[1] = {
        instanceId: "monitorLoad",
        pinName: "1",
      };
      nonFeedback.instances.push({
        id: "monitorLoad",
        symbolId: "resistor",
        placement: { position: { x: -30, y: 0 }, rotation: 0, mirror: "none" },
      });
      wrap(
        nonFeedback,
        "monitor",
        "probe.P",
        "monitorLoad.1",
        north ? -200 : 200,
      );
      expect(details(nonFeedback).envelopeBreaches).toBe(1);
    },
  );

  it("allows a clean unity-gain return around its opamp body and still charges a longer detour", () => {
    const doc = place(
      circuit(
        { amplifier: "opamp" },
        {
          loop: ["amplifier.OUT", "amplifier.IN-"],
          stimulus: ["amplifier.IN+"],
        },
      ),
      { amplifier: [0, 0] },
    );
    doc.presentation.grid = 5;
    const body = visibleInstanceBounds(doc, resolver)[0]!.bounds;
    const out = point(doc, "amplifier", "OUT");
    const input = point(doc, "amplifier", "IN-");
    const margin = 2 * doc.presentation.grid;
    const y = body.y - margin;
    const detour = (height: number) => [
      { x: out.x + margin, y: out.y },
      { x: out.x + margin, y: height },
      { x: input.x - margin, y: height },
      { x: input.x - margin, y: input.y },
    ];
    expect(y).toBeLessThan(Math.min(out.y, input.y) - margin);
    connect(doc, "loop", "amplifier.OUT", "amplifier.IN-", detour(y));
    const gate = checkGate0Integrity(doc, doc, resolver);
    expect(gate.ok, gate.reasons.join(", ")).toBe(true);
    expect(details(doc).outOfCorridorGrids).toBe(0);
    doc.routes = [];
    connect(doc, "loop", "amplifier.OUT", "amplifier.IN-", detour(y - 60));
    expect(details(doc).outOfCorridorGrids).toBeGreaterThan(0);
  });

  it("allows an SCC return to clear both device bodies and charges the same detour without a cycle", () => {
    const doc = place(
      circuit(
        { first: "opamp", second: "opamp" },
        {
          forward: ["first.OUT", "second.IN-"],
          loop: ["second.OUT", "first.IN-"],
        },
      ),
      { first: [0, 0], second: [160, 0] },
    );
    doc.presentation.grid = 5;
    const firstOut = point(doc, "first", "OUT");
    const secondInput = point(doc, "second", "IN-");
    connect(doc, "forward", "first.OUT", "second.IN-", [
      { x: firstOut.x + 10, y: firstOut.y },
      { x: firstOut.x + 10, y: secondInput.y },
    ]);
    const out = point(doc, "second", "OUT");
    const input = point(doc, "first", "IN-");
    const y =
      Math.min(
        ...visibleInstanceBounds(doc, resolver).map(({ bounds }) => bounds.y),
      ) - 10;
    connect(doc, "loop", "second.OUT", "first.IN-", [
      { x: out.x + 10, y: out.y },
      { x: out.x + 10, y },
      { x: input.x - 10, y },
      { x: input.x - 10, y: input.y },
    ]);
    const { roles, rails, devices } = context(doc);
    expect(
      signalFlowGraphV2(doc, devices, resolver, roles, rails).feedbackNets,
    ).toEqual(new Set(["forward", "loop"]));
    const gate = checkGate0Integrity(doc, doc, resolver);
    expect(gate.ok, gate.reasons.join(", ")).toBe(true);
    expect(details(doc).outOfCorridorGrids).toBe(0);

    doc.routes = doc.routes.filter(({ netId }) => netId !== "forward");
    doc.nets = doc.nets.filter(({ id }) => id !== "forward");
    expect(details(doc).outOfCorridorGrids).toBeGreaterThan(0);
  });
});
