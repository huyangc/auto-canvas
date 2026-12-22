import { importSpiceSources } from "@icm/spice";
import { deviceRegistry } from "@icm/devices";
import {
  CircuitProjectSchema,
  createEmptyProject,
  createRoutePath,
  type Instance,
  type RouteEndpoint,
  type SchematicDocument,
} from "@icm/model";
import {
  builtInSymbols,
  createProjectSymbolResolver,
  hierarchicalSymbolId,
} from "@icm/symbols";
import { expect, it } from "vitest";
import { computeEnergyV2, compareEnergyV2 } from "../src/index.js";
import { routingEnergyV2 } from "../src/v2/energy.js";
import { circuit } from "./document-fixture.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("functional", "Functional"),
  builtInSymbols,
);
const score = (doc: SchematicDocument) => computeEnergyV2(doc, resolver);
type Pose = NonNullable<Instance["placement"]>;
function place(
  doc: SchematicDocument,
  id: string,
  x: number,
  y: number,
  rotation: Pose["rotation"] = 0,
  mirror: Pose["mirror"] = "none",
) {
  doc.instances.find((i) => i.id === id)!.placement = {
    position: { x, y },
    rotation,
    mirror,
  };
}
const terminal = (instanceId: string, pinName: string): RouteEndpoint => ({
  kind: "terminal",
  instanceId,
  pinName,
});

const line = (
  id: string,
  netId: string,
  start: RouteEndpoint,
  end: RouteEndpoint,
) => createRoutePath({ id, netId, start, end, bends: [], modes: ["manual"] });

function mirror(y: number, kind: "npn" | "nmos") {
  const [control, source, drain] =
    kind === "npn" ? ["B", "E", "C"] : ["G", "S", "D"];
  const d = circuit(
    { a: kind, b: kind, low: "ground" },
    {
      drive: ["a." + control, "a." + drain, "b." + control],
      low: ["a." + source, "b." + source, "low.0"],
      output: ["b." + drain],
    },
  );
  place(d, "a", 0, 0, 0, "horizontal");
  place(d, "b", 150, y);
  place(d, "low", 0, 300);
  return d;
}

it.each(["nmos", "npn"] as const)(
  "keeps a two-leg %s mirror readable when a copy drifts beyond the original gate row",
  (kind) => {
    const aligned = score(mirror(0, kind));
    const displaced = mirror(160, kind);
    const split = score(displaced);
    expect(aligned.details.splitMirrorPairs).toBe(0);
    expect(split.details.unalignedMirrorGates).toBe(0);
    expect(split.details.splitMirrorPairs).toBe(1);
    expect(compareEnergyV2(aligned, split)).toBe(-1);
    const proposal = routingEnergyV2(displaced, resolver);
    expect(split.route - proposal.route).toBeCloseTo(720 / 2);
    expect(proposal.details).not.toHaveProperty("splitMirrorPairs");
    const offset = score(mirror(2 * displaced.presentation.grid, kind));
    expect(offset.details.unalignedMirrorGates).toBe(1);
    expect(offset.details.splitMirrorPairs).toBe(0);
  },
);

it("does not treat a mirrored current bank or a shared bias input as a two-device mirror", () => {
  const bank = mirror(160, "nmos");
  bank.instances.push({ id: "c", symbolId: "nmos", placement: null });
  place(bank, "c", 300, 0);
  bank.nets[0]!.terminals.push({ instanceId: "c", pinName: "G" });
  bank.nets[1]!.terminals.push({ instanceId: "c", pinName: "S" });
  bank.nets.push({
    id: "other",
    terminals: [{ instanceId: "c", pinName: "D" }],
  });
  expect(score(bank).details.splitMirrorPairs).toBe(0);
  const bias = mirror(160, "npn");
  bias.nets[0]!.terminals = bias.nets[0]!.terminals.filter(
    (t) => t.pinName !== "C",
  );
  bias.nets.push({
    id: "other",
    terminals: [{ instanceId: "a", pinName: "C" }],
  });
  expect(score(bias).details.splitMirrorPairs).toBe(0);
});

it.each([
  ["opamp", "IN+", 0],
  ["njfet", "G", 0],
  ["npn", "B", 0],
  ["voltage-controlled-switch", "CP", 0],
  ["voltage-controlled-switch", "CN", 0],
  ["externally-controlled-switch", "CTRL", 0],
  ["voltage-controlled-switch", "P", 1],
  ["resistor", "1", 1],
] as const)(
  "recognizes the role of a shared mirror tap at %s.%s",
  (symbolId, pinName, expected) => {
    const d = mirror(160, "nmos");
    d.instances.push({ id: "load", symbolId, placement: null });
    place(d, "load", 300, 60);
    d.nets[0]!.terminals.push({ instanceId: "load", pinName });
    expect(score(d).details.splitMirrorPairs).toBe(expected);
  },
);

it("excludes a mirror bias used by an implicit controlled source", () => {
  const d = mirror(160, "nmos");
  d.instances.push({
    id: "source",
    symbolId: "vcvs",
    placement: null,
    netlist: {
      parameters: {},
      control: {
        kind: "voltage",
        positiveNetId: "drive",
        negativeNetId: "low",
      },
    },
  });
  place(d, "source", 300, 60);
  expect(score(d).details.splitMirrorPairs).toBe(0);
});

it("measures project-defined channels using resolved pin geometry", () => {
  const project = createEmptyProject("custom", "Custom mirror");
  const symbol = structuredClone(builtInSymbols.find((s) => s.id === "nmos")!);
  const descriptor = deviceRegistry.bySymbolId("nmos")!;
  const turn = {
    north: "east",
    south: "west",
    west: "north",
    east: "south",
  } as const;
  symbol.id = "horizontal-mos";
  for (const pin of symbol.pins) {
    pin.at = { x: -pin.at.y, y: pin.at.x };
    pin.direction = turn[pin.direction];
  }
  project.componentDefinitions = [
    {
      symbol,
      electrical: {
        id: symbol.id,
        symbolId: symbol.id,
        deviceClass: "mos",
        mosBulkClass: "nmos",
        referencePrefix: "M",
        targetPolicy: "required-model",
        capabilities: descriptor.capabilities,
        pinOrder: [...descriptor.pinOrder],
        parameters: [],
        dialects: ["spice", "spectre"],
      },
    },
  ];
  expect(CircuitProjectSchema.safeParse(project).success).toBe(true);
  const custom = createProjectSymbolResolver(project, builtInSymbols);
  const d = mirror(160, "nmos");
  for (const inst of d.instances)
    if (inst.symbolId === "nmos") inst.symbolId = symbol.id;
  place(d, "a", 0, 0);
  place(d, "b", 0, 160);
  expect(computeEnergyV2(d, custom).details.splitMirrorPairs).toBe(0);
  place(d, "b", 160, 0);
  expect(computeEnergyV2(d, custom).details.splitMirrorPairs).toBe(1);
});

it("compares gate tracks in device coordinates and only on a shared control tree", () => {
  const d = mirror(160, "nmos");
  place(d, "a", 0, 0, 180);
  place(d, "b", 150, 160, 180, "horizontal");
  expect(score(d).details.splitMirrorPairs).toBe(1);
  place(d, "a", 0, 0, 90);
  place(d, "b", 0, 160, 90, "horizontal");
  expect(score(d).details.splitMirrorPairs).toBe(0);
  place(d, "b", 150, 160, 90, "horizontal");
  expect(score(d).details.splitMirrorPairs).toBe(1);
  const separate = mirror(160, "nmos");
  separate.routes.push(
    line("tie", "drive", terminal("a", "D"), terminal("a", "G")),
  );
  expect(score(separate).details.splitMirrorPairs).toBe(0);
});

it("requires the mirror control wire once an otherwise routed diagram is available", () => {
  const d = mirror(160, "nmos");
  d.routes.push(
    createRoutePath({
      id: "power",
      netId: "low",
      start: terminal("a", "S"),
      end: terminal("b", "S"),
      bends: [{ x: -10, y: 180 }],
      modes: ["manual", "manual"],
    }),
  );
  expect(score(d).details.splitMirrorPairs).toBe(0);
  d.routes.push(
    createRoutePath({
      id: "diode",
      netId: "drive",
      start: terminal("a", "D"),
      end: terminal("a", "G"),
      bends: [{ x: 20, y: -20 }],
      modes: ["manual", "manual"],
    }),
    createRoutePath({
      id: "copy",
      netId: "drive",
      start: terminal("a", "G"),
      end: terminal("b", "G"),
      bends: [
        { x: 60, y: 0 },
        { x: 60, y: 160 },
      ],
      modes: ["manual", "manual", "manual"],
    }),
  );
  expect(score(d).details.splitMirrorPairs).toBe(1);
});

function localPort() {
  const d = circuit(
    { p: "port", m: "nmos", other: "resistor" },
    { inlet: ["p.P", "m.G"] },
  );
  d.netlist = {
    name: "Stage",
    formalParameters: [],
    terminals: [
      {
        id: "input",
        name: "In",
        direction: "input",
        netId: "inlet",
        interfaceInstanceIds: ["p"],
      },
    ],
  };
  place(d, "p", 0, 0);
  place(d, "m", 100, 0);
  place(d, "other", -80, 120);
  d.routes.push(line("lead", "inlet", terminal("p", "P"), terminal("m", "G")));
  return d;
}

it("recognizes a straight entrance to a local stage inside the bounds of a different row", () => {
  const d = localPort();
  expect(score(d).details).toMatchObject({
    interiorSignalPorts: 1,
    openInteriorPorts: 1,
  });
  place(d, "other", -80, 0);
  expect(score(d).details).toMatchObject({
    interiorSignalPorts: 1,
    openInteriorPorts: 0,
  });
  place(d, "other", -80, 120);
  place(d, "p", 0, 0, 180);
  expect(score(d).details.openInteriorPorts).toBe(0);
  d.routes = [];
  expect(score(d).details.openInteriorPorts).toBe(0);
});

it("retains the interior cost when unrelated wires cross behind an otherwise open port", () => {
  const d = localPort();
  d.instances.push({ id: "far", symbolId: "resistor", placement: null });
  place(d, "far", -80, -100);
  d.nets.push({
    id: "foreign",
    terminals: [
      { instanceId: "other", pinName: "1" },
      { instanceId: "far", pinName: "2" },
    ],
  });
  d.routes.push(
    line("wire", "foreign", terminal("other", "1"), terminal("far", "2")),
  );
  expect(score(d).details).toMatchObject({
    interiorSignalPorts: 1,
    enclosedSignalPorts: 1,
    openInteriorPorts: 0,
  });
});

function tappedDrive() {
  const d = localPort();
  d.instances.push(
    { id: "top", symbolId: "port", placement: null },
    { id: "bottom", symbolId: "port", placement: null },
  );
  place(d, "top", 60, -60, 90);
  place(d, "bottom", 60, 60, 270);
  place(d, "other", 30, 120);
  d.nets[0]!.terminals.push({ instanceId: "other", pinName: "1" });
  d.nets.push({
    id: "sense",
    terminals: [
      { instanceId: "top", pinName: "P" },
      { instanceId: "bottom", pinName: "P" },
    ],
  });
  const tap = { kind: "junction", junctionId: "split" } as const;
  d.junctions.push({
    id: tap.junctionId,
    netId: "inlet",
    role: "branch",
    position: { x: 30, y: 0 },
  });
  d.routes = [
    line("left", "inlet", terminal("p", "P"), tap),
    line("right", "inlet", terminal("m", "G"), tap),
    line("tap", "inlet", terminal("other", "1"), tap),
    line("cross", "sense", terminal("top", "P"), terminal("bottom", "P")),
  ];
  return d;
}

it("follows the actual control path past a passive tap", () => {
  const d = tappedDrive();
  expect(score(d).details).toMatchObject({
    signalCrossings: 1,
    controlCrossings: 1,
  });
  d.routes.reverse();
  expect(score(d).details.controlCrossings).toBe(1);
  place(d, "top", -50, 60);
  place(d, "bottom", 110, 60, 180);
  expect(score(d).details).toMatchObject({
    signalCrossings: 1,
    controlCrossings: 0,
  });
});

it("recognizes crossings on a stage drive without an external input and counts a shared crossing once", () => {
  const d = tappedDrive();
  d.instances.find((i) => i.id === "p")!.symbolId = "nmos";
  place(d, "p", -10, 20);
  delete d.netlist;
  d.nets[0]!.terminals[0]!.pinName = "D";
  d.routes[0]!.start = terminal("p", "D");
  expect(score(d).details).toMatchObject({
    signalCrossings: 1,
    controlCrossings: 1,
  });
  d.instances.find((i) => i.id === "bottom")!.symbolId = "npn";
  place(d, "bottom", 60, 90, 90);
  d.instances.find((i) => i.id === "top")!.symbolId = "npn";
  d.nets[1]!.terminals[0]!.pinName = "C";
  place(d, "top", 60, -80, 180);
  d.nets[1]!.terminals[1]!.pinName = "B";
  d.routes[3] = line(
    "opposite",
    "sense",
    terminal("top", "C"),
    terminal("bottom", "B"),
  );
  expect(score(d).details).toMatchObject({
    signalCrossings: 1,
    controlCrossings: 1,
  });
  // Removing the first receiver leaves the other control trace.
  d.instances.find((i) => i.id === "m")!.symbolId = "resistor";
  d.nets[0]!.terminals[1]!.pinName = "1";
  place(d, "m", 100, 0, 270);
  d.routes[1]!.start = terminal("m", "1");
  expect(score(d).details).toMatchObject({
    signalCrossings: 1,
    controlCrossings: 1,
  });
});

it("skips a control with an ambiguous source", () => {
  const d = tappedDrive();
  d.instances.find((i) => i.id === "other")!.symbolId = "nmos";
  d.nets[0]!.terminals[2]!.pinName = "S";
  d.routes[2]!.start = terminal("other", "S");
  place(d, "other", 20, 80);
  expect(score(d).details).toMatchObject({
    signalCrossings: 1,
    controlCrossings: 0,
  });
});

function contactPort() {
  const d = localPort();
  place(d, "p", 80, 0);
  d.instances.push({ id: "last", symbolId: "resistor", placement: null });
  place(d, "last", -80, 220);
  d.nets.push({
    id: "branch",
    terminals: [
      { instanceId: "other", pinName: "2" },
      { instanceId: "last", pinName: "1" },
    ],
  });
  d.routes = [
    line("wire", "branch", terminal("other", "2"), terminal("last", "1")),
  ];
  return d;
}
it("recognizes an exposed input in direct physical contact with its gate", () => {
  const d = contactPort();
  expect(score(d).details).toMatchObject({
    interiorSignalPorts: 1,
    openInteriorPorts: 1,
  });
  place(d, "other", -80, 0);
  expect(score(d).details.openInteriorPorts).toBe(0);
  place(d, "other", -80, 120);
  place(d, "p", 70, 0);
  expect(score(d).details.openInteriorPorts).toBe(0);
  place(d, "p", 80, 0, 180);
  expect(score(d).details.openInteriorPorts).toBe(0);
});

it("recognizes a port with a straight approach to a visible T even when neither load is on the approach", () => {
  const d = tappedDrive();
  d.routes.pop();
  place(d, "m", 30, -100, 270);
  d.instances.find((i) => i.id === "top")!.symbolId = "resistor";
  d.nets[1]!.terminals[0]!.pinName = "2";
  place(d, "top", -100, -160);
  place(d, "bottom", -100, -60, 270);
  d.routes.push(
    line("leftSide", "sense", terminal("top", "2"), terminal("bottom", "P")),
  );
  expect(score(d).details).toMatchObject({
    interiorSignalPorts: 1,
    openInteriorPorts: 1,
  });
});

it.each([
  ["CP", -20, 1],
  ["CN", -20, 1],
  ["P", 10, 0],
  ["N", 10, 0],
] as const)(
  "checks the physical control branch at a voltage-controlled switch's %s pin",
  (pin, y, expected) => {
    const d = tappedDrive();
    d.instances.find((i) => i.id === "m")!.symbolId =
      "voltage-controlled-switch";
    place(
      d,
      "m",
      120,
      y,
      0,
      pin === "CN" || pin === "N" ? "horizontal" : "none",
    );
    d.nets[0]!.terminals[1]!.pinName = pin;
    d.routes[1]!.start = terminal("m", pin);
    expect(score(d).details).toMatchObject({
      signalCrossings: 1,
      controlCrossings: expected,
    });
    // A crossing on the passive tap still has no control-path cost.
    place(d, "top", -50, 60);
    place(d, "bottom", 110, 60, 180);
    expect(score(d).details.controlCrossings).toBe(0);
  },
);

it("follows the connected port lead through route splits, ignoring unrelated aligned segments", () => {
  const d = localPort();
  const a = { kind: "junction", junctionId: "a" } as const;
  const b = { kind: "junction", junctionId: "b" } as const;
  for (const [junction, x] of [
    [a, 20],
    [b, 70],
  ] as const)
    d.junctions.push({
      id: junction.junctionId,
      netId: "inlet",
      role: "branch",
      position: { x, y: 0 },
    });
  const port = terminal("p", "P"),
    gate = terminal("m", "G");
  d.routes = [
    createRoutePath({
      id: "lead",
      netId: "inlet",
      start: port,
      end: gate,
      bends: [
        { x: 30, y: 0 },
        { x: 30, y: 40 },
        { x: 60, y: 40 },
        { x: 60, y: 0 },
      ],
      modes: ["manual", "manual", "manual", "manual", "manual"],
    }),
  ];
  expect(score(d).details.openInteriorPorts).toBe(0);
  d.routes.push(line("middle", "inlet", b, a));
  expect(score(d).details.openInteriorPorts).toBe(0);
  d.routes[0] = line("lead", "inlet", port, a);
  d.routes.push(line("last", "inlet", gate, b));
  expect(score(d).details.openInteriorPorts).toBe(1);
});

it.each([
  ["CLK", "input", 1],
  ["In", "output", 0],
  ["In", "inout", 0],
  ["In", "passive", 1],
  ["CLK", "passive", 0],
] as const)(
  "respects the declared %s %s direction before inferring a port driver",
  (name, direction, count) => {
    const d = tappedDrive();
    const t = d.netlist!.terminals[0]!;
    t.name = name;
    t.direction = direction;
    expect(score(d).details).toMatchObject({
      signalCrossings: 1,
      controlCrossings: count,
    });
  },
);

it("retains the interior cost for a rear obstruction on a different branch of the same net", () => {
  const d = localPort();
  d.instances.push({ id: "far", symbolId: "resistor", placement: null });
  place(d, "far", -80, -100);
  d.nets[0]!.terminals.push(
    { instanceId: "other", pinName: "1" },
    { instanceId: "far", pinName: "2" },
  );
  d.routes.push(
    line("behind", "inlet", terminal("other", "1"), terminal("far", "2")),
  );
  expect(score(d).details).toMatchObject({
    interiorSignalPorts: 1,
    enclosedSignalPorts: 0,
    openInteriorPorts: 0,
  });
  place(d, "far", -80, 260);
  expect(score(d).details.openInteriorPorts).toBe(1);
});

it("keeps diagonal control crossings when both routes move far from the page origin", () => {
  const d = tappedDrive();
  place(d, "m", 120, 50);
  const counted = { signalCrossings: 1, controlCrossings: 1 };
  expect(score(d).details).toMatchObject(counted);
  for (const { position } of [
    ...d.instances.map((i) => i.placement!),
    ...d.junctions,
  ]) {
    position.x += 40_000_000;
    position.y += 40_000_000;
  }
  expect(score(d).details).toMatchObject(counted);
});

it.each([
  ["trigger", "passive", 1],
  ["trigger", "output", 0],
  ["CLK", "passive", 0],
  ["Vout", "passive", 0],
] as const)(
  "infers a differential control from a lone %s %s port and its receiver",
  (name, direction, count) => {
    const d = tappedDrive();
    Object.assign(d.netlist!.terminals[0]!, { name, direction });
    d.instances.find((i) => i.id === "m")!.symbolId =
      "voltage-controlled-switch";
    place(d, "m", 120, -20);
    d.nets[0]!.terminals[1]!.pinName = "CP";
    d.routes[1]!.start = terminal("m", "CP");
    expect(score(d).details).toMatchObject({
      signalCrossings: 1,
      controlCrossings: count,
    });
  },
);

it("follows an unambiguous source end to a gate without treating a shared source as a driver", () => {
  const d = tappedDrive();
  delete d.netlist;
  d.instances.find((i) => i.id === "p")!.symbolId = "nmos";
  place(d, "p", -10, -20);
  d.nets[0]!.terminals[0]!.pinName = "S";
  d.routes[0]!.start = terminal("p", "S");
  d.nets.push(
    { id: "power", terminals: [{ instanceId: "p", pinName: "D" }] },
    { id: "control", terminals: [{ instanceId: "p", pinName: "G" }] },
  );
  expect(score(d).details).toMatchObject({
    signalCrossings: 1,
    controlCrossings: 1,
  });
  d.instances.find((i) => i.id === "other")!.symbolId = "nmos";
  d.nets[0]!.terminals[2]!.pinName = "S";
  d.routes[2]!.start = terminal("other", "S");
  expect(score(d).details).toMatchObject({
    signalCrossings: 1,
    controlCrossings: 0,
  });
});

it("counts the gate lead of a pass switch while keeping the conducting path ambiguous", () => {
  const d = tappedDrive();
  d.junctions = [];
  d.nets[0]!.terminals.pop();
  d.nets.push(
    { id: "left", terminals: [{ instanceId: "m", pinName: "D" }] },
    { id: "right", terminals: [{ instanceId: "m", pinName: "S" }] },
  );
  place(d, "p", 0, 0, 90);
  place(d, "m", 0, 120, 90);
  place(d, "top", -60, 50);
  place(d, "bottom", 60, 50, 180);
  d.routes = [
    line("drive", "inlet", terminal("p", "P"), terminal("m", "G")),
    d.routes[3]!,
  ];
  expect(score(d).details).toMatchObject({
    signalCrossings: 1,
    controlCrossings: 1,
    transistorOrientationViolations: 0,
    misalignedDrives: 0,
  });
  d.nets[0]!.terminals.push({ instanceId: "m", pinName: "D" });
  d.nets = d.nets.filter((n) => n.id !== "left");
  expect(score(d).details).toMatchObject({
    signalCrossings: 1,
    controlCrossings: 0,
  });
});

it("excludes a shared mirror reference when a drawn phase consumes its bias", () => {
  const d = mirror(160, "nmos");
  const load: Instance = {
    id: "load",
    symbolId: "ideal-switch",
    reference: "CLK",
    placement: null,
  };
  d.instances.push(load);
  place(d, "load", 300, 0);
  d.nets[1]!.terminals.push({ instanceId: "load", pinName: "1" });
  d.nets[2]!.terminals.push({ instanceId: "load", pinName: "2" });
  d.connectivityEvidence.push({
    id: "phase",
    kind: "name-claim",
    netId: "drive",
    name: "CLK",
    scope: "global",
    owner: { kind: "global-declaration", sourceNetId: "drive" },
  });
  expect(score(d).details.splitMirrorPairs).toBe(0);
  load.reference = "OTHER";
  expect(score(d).details.splitMirrorPairs).toBe(1);
});

it.each([
  ["voltage-controlled-switch", "P"],
  ["voltage-controlled-switch", "N"],
  ["externally-controlled-switch", "P"],
  ["ideal-switch", "2"],
] as const)(
  "avoids treating a control tree tapped at %s.%s as unambiguous",
  (symbolId, pinName) => {
    const d = tappedDrive();
    const load = d.instances.find((i) => i.id === "other")!;
    load.symbolId = symbolId;
    load.reference = "S1";
    d.nets[0]!.terminals[2]!.pinName = pinName;
    d.routes[2]!.start = terminal("other", pinName);
    expect(score(d).details).toMatchObject({
      signalCrossings: 1,
      controlCrossings: 0,
    });
  },
);

it.each([
  ["nmos", "S", 0],
  ["nmos", "D", 0],
  ["nmos", "G", 1],
  ["opamp", "OUT", 0],
  ["vcvs", "+", 0],
  ["vccs", "-", 0],
  ["ccvs", "+", 0],
  ["cccs", "-", 0],
  ["njfet", "S", 0],
  ["pjfet", "D", 0],
  ["njfet", "G", 1],
  ["externally-controlled-switch", "P", 0],
  ["externally-controlled-switch", "CTRL", 1],
  ["port", "P", 0],
] as const)(
  "checks logical drivers on other trees before inferring a port near %s.%s",
  (symbolId, pinName, expected) => {
    const d = tappedDrive();
    Object.assign(d.netlist!.terminals[0]!, {
      direction: "passive",
      name: "trigger",
    });
    d.instances.push({ id: "remote", symbolId, placement: null });
    place(d, "remote", -320, 250);
    d.nets.push({
      id: "island",
      terminals: [{ instanceId: "remote", pinName }],
    });
    if (symbolId === "port")
      d.netlist!.terminals.push({
        id: "external",
        name: "otherInput",
        direction: "input",
        netId: "island",
        interfaceInstanceIds: ["remote"],
      });
    expect(score(d).details.controlCrossings).toBe(1);
    if (symbolId === "port") d.netlist!.terminals[1]!.name = "trigger";
    for (const netId of ["inlet", "island"])
      d.connectivityEvidence.push({
        id: "alias-" + netId,
        kind: "name-claim",
        netId,
        name: "trigger",
        scope: "global",
        owner: { kind: "global-declaration", sourceNetId: netId },
      });
    expect(score(d).details).toMatchObject({
      signalCrossings: 1,
      controlCrossings: expected,
    });
    if (symbolId === "port") {
      d.netlist!.terminals[1]!.direction = "output";
      for (const order of [false, true]) {
        if (order) d.netlist!.terminals.reverse();
        expect(score(d).details.controlCrossings).toBe(0);
      }
    }
    d.instances.find((i) => i.id === "remote")!.placement = null;
    expect(score(d).details.controlCrossings).toBe(expected);
  },
);

it.each([
  ["njfet", "G"],
  ["pjfet", "G"],
  ["mesfet", "G"],
  ["igbt", "G"],
  ["d-flip-flop", "CK"],
  ["d-flip-flop-reset", "RST"],
] as const)(
  "traces the receiving %s.%s terminal by role",
  (symbolId, pinName) => {
    const d = tappedDrive();
    const receiver = d.instances.find((i) => i.id === "m")!;
    receiver.symbolId = symbolId;
    const pin = resolver
      .resolve(symbolId)!
      .definition.pins.find((p) => p.name === pinName)!;
    place(d, "m", 140 - pin.at.x, -pin.at.y);
    d.nets[0]!.terminals[1]!.pinName = pinName;
    d.routes[1]!.start = terminal("m", pinName);
    expect(score(d).details).toMatchObject({
      signalCrossings: 1,
      controlCrossings: 1,
    });
  },
);

it("traces one repeated formal input separately on each physical island", () => {
  const d = tappedDrive();
  for (const [id, symbolId] of [
    ["remote", "port"],
    ["second", "nmos"],
  ] as const)
    d.instances.push({ id, symbolId, placement: null });
  place(d, "remote", 0, 30);
  place(d, "second", 100, 30);
  d.nets.push({
    id: "island",
    terminals: [
      { instanceId: "remote", pinName: "P" },
      { instanceId: "second", pinName: "G" },
    ],
  });
  d.netlist!.terminals.push({
    id: "copy",
    name: "IN",
    direction: "input",
    netId: "island",
    interfaceInstanceIds: ["remote"],
  });
  expect(score(d).details.controlCrossings).toBe(1);
  d.routes.push(
    line(
      "second-lead",
      "island",
      terminal("remote", "P"),
      terminal("second", "G"),
    ),
  );
  expect(score(d).details).toMatchObject({
    signalCrossings: 2,
    controlCrossings: 2,
  });
  d.netlist!.terminals.reverse();
  d.instances.reverse();
  expect(score(d).details.controlCrossings).toBe(2);
  d.netlist!.terminals[0]!.name = "Other";
  for (const netId of ["inlet", "island"])
    d.connectivityEvidence.push({
      id: "alias-" + netId,
      kind: "name-claim",
      netId,
      name: "shared",
      scope: "global",
      owner: { kind: "global-declaration", sourceNetId: netId },
    });
  expect(score(d).details).toMatchObject({
    signalCrossings: 2,
    controlCrossings: 0,
  });
});

it("counts a competing formal input even when its owner is a label", () => {
  const d = tappedDrive();
  d.annotations.push({
    id: "other-input",
    kind: "net-label",
    binding: { kind: "cell-terminal-name", terminalId: "additional" },
    netId: "inlet",
    anchor: { kind: "free", position: { x: 40, y: -20 } },
    alignment: "middle",
    rotation: 0,
    locked: false,
  });
  d.netlist!.terminals.push({
    id: "additional",
    name: "In",
    direction: "input",
    netId: "inlet",
    interfaceInstanceIds: [],
    interfaceAnnotationId: "other-input",
  });
  expect(score(d).details.controlCrossings).toBe(1);
  d.netlist!.terminals[1]!.name = "Another";
  expect(score(d).details).toMatchObject({
    signalCrossings: 1,
    controlCrossings: 0,
  });
});

function withChild(
  d: SchematicDocument,
  direction: "input" | "output" | "inout" | "passive",
) {
  const project = createEmptyProject("reading-child", "Reading child");
  const child = circuit({ p: "port" }, { wire: ["p.P"] });
  child.id = "child";
  child.netlist = {
    name: "child",
    formalParameters: [],
    terminals: [
      {
        id: "formal",
        direction,
        name: "Z",
        netId: "wire",
        interfaceInstanceIds: ["p"],
      },
    ],
  };
  d.instances.push({
    id: "child-call",
    symbolId: hierarchicalSymbolId("child"),
    reference: "X1",
    netlist: {
      parameters: {},
      binding: { kind: "subcircuit", childDocumentId: child.id },
    },
    placement: null,
  });
  place(d, "child-call", 400, 300);
  d.nets[0]!.terminals.push({ instanceId: "child-call", pinName: "Z" });
  project.documents = [d, child];
  project.topDocumentId = d.id;
  const local = createProjectSymbolResolver(project, builtInSymbols);
  expect(
    local.resolve(hierarchicalSymbolId("child"))!.definition.pins[0],
  ).toMatchObject({ name: "Z", role: "hierarchical-port" });
  return { project, local };
}

it.each([
  ["input", 1],
  ["output", 0],
  ["inout", 0],
  ["passive", 1],
] as const)(
  "uses the child Cell's %s direction on a tapped path",
  (direction, expected) => {
    const d = tappedDrive();
    const { project, local } = withChild(d, direction);
    for (const context of [project, undefined]) {
      expect(computeEnergyV2(d, local, context).details).toMatchObject({
        signalCrossings: 1,
        controlCrossings: expected,
      });
    }
  },
);

it("counts a child input as a consumer of the mirror bias", () => {
  const d = mirror(160, "nmos");
  const { project, local } = withChild(d, "input");
  expect(computeEnergyV2(d, local, project).details.splitMirrorPairs).toBe(0);
});

it("keeps a primitive gate behind a passive SPICE wrapper on a drive and a bias tap", async () => {
  const path = "wrapper.spi";
  const bytes = new TextEncoder().encode(
    [
      "* control path",
      ".subckt wrap D G S B params: W=20u L=1u",
      "Xinner D G S B sky130_fd_pr__nfet_g5v0d10v5 W={W} L={L}",
      ".ends",
      ".subckt top drain input source well",
      "Xcall drain input source well wrap W=12u L=2u",
      ".ends",
      ".end",
      "",
    ].join("\n"),
  );
  const { project, diagnostics } = await importSpiceSources(
    [{ path, bytes }],
    path,
  );
  if (!project) throw Error(JSON.stringify(diagnostics));
  const device = project.documents
    .find((d) => d.name === "top")!
    .instances.find((i) => i.reference === "Xcall")!;
  expect(device).toMatchObject({
    symbolId: "nmos",
    netlist: { binding: { kind: "subcircuit" } },
  });
  const local = createProjectSymbolResolver(project, builtInSymbols);
  const active = tappedDrive();
  const gate = active.instances.find((i) => i.id === "m")!;
  Object.assign(gate, device, { id: gate.id, placement: gate.placement });
  expect(computeEnergyV2(active, local, project).details.controlCrossings).toBe(
    1,
  );
  const bias = mirror(160, "nmos");
  bias.instances.push({ ...device, id: "consumer" });
  place(bias, "consumer", 320, 180);
  bias.nets[0]!.terminals.push({ instanceId: "consumer", pinName: "G" });
  expect(computeEnergyV2(bias, local, project).details.splitMirrorPairs).toBe(
    0,
  );
});
