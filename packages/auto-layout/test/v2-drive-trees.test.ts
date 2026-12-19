import {
  deriveElectricalTopologyProjection,
  resolveEndpointConnection,
} from "@icm/derived";
import {
  createEmptyProject,
  createRoutePath,
  type Point,
  type RouteEndpoint,
  type SchematicDocument,
} from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { expect, it } from "vitest";
import { computeEnergyV2 } from "../src/index.js";
import { circuit } from "./document-fixture.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("test", "Test"),
  builtInSymbols,
);
function positions(d: SchematicDocument, at: Record<string, [number, number]>) {
  for (const part of d.instances) {
    const [x, y] = at[part.id]!;
    part.placement = { position: { x, y }, rotation: 0, mirror: "none" };
  }
}

function labelTrees(d: SchematicDocument) {
  for (const [netId, x] of [
    ["local", 145],
    ["remote", 560],
  ] as const) {
    const id = "label-" + netId;
    d.annotations.push({
      id,
      kind: "net-label",
      netId,
      binding: { kind: "net-name", netId },
      anchor: { kind: "free", position: { x, y: 50 } },
      alignment: "middle",
      rotation: 0,
      locked: false,
    });
    d.connectivityEvidence.push({
      id: "claim-" + netId,
      kind: "name-claim",
      netId,
      name: "bias",
      owner: { kind: "net-label", annotationId: id },
      scope: "local",
    });
  }
  const projection = deriveElectricalTopologyProjection(d, resolver);
  const logical = projection.logicalNetByBaseNet;
  expect(logical.get("local")).toBeDefined();
  expect(logical.get("remote")).toBe(logical.get("local"));
}

function stage(extra: "local" | "remote", height: number) {
  const d = circuit(
    { driver: "buffer", receiver: "buffer", probe: "buffer", c: "capacitor" },
    {
      local: [
        "driver.Y",
        "receiver.A",
        "c.1",
        ...(extra === "local" ? ["probe.A"] : []),
      ],
      ...(extra === "remote" ? { remote: ["probe.A"] } : {}),
      supply: ["driver.A"],
      result: ["receiver.Y", "c.2"],
      read: ["probe.Y"],
    },
  );
  positions(d, {
    driver: [100, 160],
    receiver: [350, height],
    probe: [570, 240],
    c: [350, 360],
  });
  if (extra === "remote") labelTrees(d);
  return computeEnergyV2(d, resolver).details;
}

it("checks a local drive even when another physical tree has a receiver with the same signal name", () => {
  expect(stage("local", 220).misalignedDrives).toBe(0);
  expect(stage("remote", 160).misalignedDrives).toBe(0);
  expect(stage("remote", 220).misalignedDrives).toBe(1);
});

it("locates a return on the actual owner's input and output trees", () => {
  expect(stage("local", 220).displacedBridges).toBe(0);
  expect(stage("remote", 220).displacedBridges).toBe(1);
});

it("does not infer a passive divider when a named tap is driven on another tree", () => {
  const d = circuit(
    {
      r: "resistor",
      s: "resistor",
      sink: "buffer",
      source: "buffer",
      ground: "ground",
    },
    {
      in: ["r.1"],
      local: ["r.2", "s.1", "sink.A"],
      remote: ["source.Y"],
      reference: ["ground.0", "s.2"],
      drive: ["source.A"],
      out: ["sink.Y"],
    },
  );
  positions(d, {
    r: [200, 100],
    s: [70, 260],
    sink: [350, 180],
    source: [550, 200],
    ground: [70, 350],
  });
  expect(computeEnergyV2(d, resolver).details.splitDividers).toBe(1);
  labelTrees(d);
  expect(computeEnergyV2(d, resolver).details.splitDividers).toBe(0);
});

function terminal(instanceId: string, pinName: string): RouteEndpoint {
  return { kind: "terminal", instanceId, pinName };
}
function lead(
  id: string,
  netId: string,
  start: RouteEndpoint,
  end: RouteEndpoint,
  bends: Point[],
) {
  return createRoutePath({
    id,
    netId,
    start,
    end,
    bends,
    modes: Array.from({ length: bends.length + 1 }, () => "manual" as const),
  });
}
function pair(offset: number) {
  const d = circuit(
    {
      amp: "opamp-differential-wide",
      top: "buffer",
      bottom: "buffer",
      g: "ground",
    },
    {
      ref: ["amp.VOCM", "g.0"],
      a: ["amp.IN+"],
      b: ["amp.IN-"],
      hi: ["amp.OUT-", "top.A"],
      lo: ["amp.OUT+", "bottom.A"],
      x: ["top.Y"],
      y: ["bottom.Y"],
    },
  );
  positions(d, {
    amp: [120, 220],
    top: [310, 220 - offset],
    bottom: [310, 220 + offset],
    g: [120, 350],
  });
  return d;
}

it("counts a single detour on a two-output stage when the pins themselves line up", () => {
  const d = pair(20);
  const out = terminal("amp", "OUT-"),
    input = terminal("top", "A");
  d.routes = [
    lead("upper", "hi", out, input, []),
    lead("lower", "lo", terminal("amp", "OUT+"), terminal("bottom", "A"), []),
  ];
  expect(computeEnergyV2(d, resolver).details.misalignedDrives).toBe(0);
  d.routes[0] = lead("upper", "hi", out, input, [
    { x: 180, y: 200 },
    { x: 180, y: 140 },
    { x: 240, y: 140 },
    { x: 240, y: 200 },
  ]);
  expect(computeEnergyV2(d, resolver).details.misalignedDrives).toBe(1);
});

it("compares the reflected drive paths across taps, route splits and reversed segments", () => {
  const d = pair(80);
  const split = { kind: "junction" as const, junctionId: "tap" };
  d.junctions.push({
    id: "tap",
    role: "branch",
    netId: "hi",
    position: { x: 220, y: 180 },
  });
  d.instances.push({
    id: "load",
    symbolId: "resistor",
    placement: { position: { x: 350, y: 200 }, rotation: 0, mirror: "none" },
  });
  d.nets
    .find((n) => n.id === "hi")!
    .terminals.push({ instanceId: "load", pinName: "1" });
  d.nets.push({
    id: "extra",
    terminals: [{ instanceId: "load", pinName: "2" }],
  });
  const bottom = terminal("bottom", "A"),
    out = terminal("amp", "OUT+");
  const lower = (x: number) =>
    lead("lower", "lo", bottom, out, [
      { x, y: 300 },
      { x, y: 240 },
    ]);
  d.routes = [
    lead("end", "hi", terminal("top", "A"), split, [{ x: 220, y: 140 }]),
    lower(220),
    lead("spur", "hi", split, terminal("load", "1"), []),
    lead("start", "hi", terminal("amp", "OUT-"), split, [{ x: 220, y: 200 }]),
  ];
  expect(computeEnergyV2(d, resolver).details.misalignedDrives).toBe(0);
  d.routes[1] = lower(190);
  expect(computeEnergyV2(d, resolver).details.misalignedDrives).toBe(2);
  d.routes.reverse();
  expect(computeEnergyV2(d, resolver).details.misalignedDrives).toBe(2);
});

it("distinguishes a collinear split from a reversal in a mirrored path", () => {
  const d = pair(80);
  const upper = (x: number) =>
    lead("u", "hi", terminal("amp", "OUT-"), terminal("top", "A"), [
      { x, y: 200 },
      { x: 220, y: 200 },
      { x: 220, y: 140 },
    ]);
  const lower = lead(
    "l",
    "lo",
    terminal("amp", "OUT+"),
    terminal("bottom", "A"),
    [
      { x: 220, y: 240 },
      { x: 220, y: 300 },
    ],
  );
  d.routes = [upper(180), lower];
  expect(computeEnergyV2(d, resolver).details.misalignedDrives).toBe(0);
  d.routes.pop();
  expect(computeEnergyV2(d, resolver).details.misalignedDrives).toBe(2);
  d.routes = [upper(250), lower];
  expect(computeEnergyV2(d, resolver).details.misalignedDrives).toBe(2);
});

// Keep the channel fixed. The MOS symbol origin is offset from the
// drain and source, so mirroring it also needs an origin adjustment.
it.each([
  ["nmos", 0, "G", "D", "S", 10],
  ["npn", 0, "B", "C", "E", 0],
  ["nmos", 90, "G", "D", "S", 10],
  ["npn", 90, "B", "C", "E", 0],
] as const)(
  "judges the control side from the conducting pins of a %s, rotated %i",
  (symbol, rotation, gate, drain, source, shift) => {
    const score = (offset: number, flip = false) => {
      const d = circuit(
        { input: symbol, load: symbol, zero: "ground" },
        {
          in: ["input." + gate],
          control: ["input." + drain, "load." + gate],
          link: ["input." + source, "load." + drain],
          low: ["load." + source, "zero.0"],
        },
      );
      const position = (x: number, y: number) =>
        rotation === 0 ? { x, y } : { x: 500 - y, y: x };
      for (const inst of d.instances) {
        const isLoad = inst.id === "load";
        const mirror =
          flip && isLoad
            ? rotation === 0
              ? "horizontal"
              : "vertical"
            : "none";
        const point = isLoad
          ? position(200 + (flip ? shift : -shift), 300)
          : inst.id === "input"
            ? position(200 + offset - shift, 130)
            : position(200, 410);
        inst.placement = { position: point, rotation, mirror };
      }
      return computeEnergyV2(d, resolver).details.reverseControls;
    };
    // An on-axis return has to fan out on either side. Near the
    // channel, a driver can lie between the gate and the conduction line.
    expect([score(0), score(0, true)]).toEqual([0, 0]);
    expect([score(-10), score(-10, true)]).toEqual([0, 1]);
    expect([score(120), score(120, true)]).toEqual([1, 0]);
  },
);

it("measures a straight drive from the real pin contact through its grid landing", () => {
  const d = circuit(
    { a: "buffer", b: "buffer" },
    { drive: ["a.Y", "b.A"], input: ["a.A"], output: ["b.Y"] },
  );
  positions(d, { a: [100, 120], b: [240, 120] });
  const custom = createProjectSymbolResolver(
    createEmptyProject("offset", "Offset"),
    builtInSymbols.map((s) =>
      s.id === "buffer"
        ? {
            ...s,
            variants: [
              ...s.variants,
              {
                id: "offset",
                hiddenPinNames: ["Y", "VDD", "VSS"],
                auxiliaryPins: [
                  {
                    name: "Y",
                    at: { x: 10.4, y: 0 },
                    direction: "east" as const,
                    routing: {
                      escape: "outward" as const,
                      preferredLanding: { x: 20, y: 0 },
                    },
                  },
                ],
              },
            ],
          }
        : s,
    ),
  );
  d.instances[0]!.symbolVariantId = "offset";
  const from = terminal("a", "Y"),
    to = terminal("b", "A");
  d.routes = [lead("line", "drive", from, to, [])];
  expect(resolveEndpointConnection(d, custom, from)).toMatchObject({
    contactPoint: { x: 110.4, y: 120 },
    gridLanding: { x: 120, y: 120 },
  });
  const straight = computeEnergyV2(d, custom).details;
  expect(straight.visibleCorners).toBe(0);
  expect(straight.misalignedDrives).toBe(0);
  d.routes = [
    lead("line", "drive", from, to, [
      { x: 140, y: 120 },
      { x: 140, y: 150 },
      { x: 180, y: 150 },
      { x: 180, y: 120 },
    ]),
  ];
  expect(computeEnergyV2(d, custom).details.misalignedDrives).toBe(1);
});

it("uses distinct logical rails even if both are positive supplies", () => {
  const d = circuit(
    {
      a: "resistor",
      b: "resistor",
      read: "buffer",
      top: "vdd-port",
      bottom: "vdd-port",
    },
    {
      hi: ["top.P", "a.1"],
      lo: ["bottom.P", "b.2"],
      tap: ["a.2", "b.1", "read.A"],
      out: ["read.Y"],
    },
  );
  positions(d, {
    a: [150, 110],
    b: [80, 250],
    read: [300, 180],
    top: [150, 40],
    bottom: [80, 320],
  });
  for (const [netId, objectId, name] of [
    ["hi", "top", "VDD_A"],
    ["lo", "bottom", "VDD_B"],
  ] as const) {
    d.connectivityEvidence.push({
      id: "rail-" + netId,
      kind: "name-claim",
      netId,
      name,
      scope: "global",
      powerDomain: "vdd",
      owner: { kind: "power-marker", objectId },
    });
  }
  const logical = deriveElectricalTopologyProjection(
    d,
    resolver,
  ).logicalNetByBaseNet;
  expect(logical.get("hi")).not.toBe(logical.get("lo"));
  expect(computeEnergyV2(d, resolver).details.splitDividers).toBe(1);
  for (const e of d.connectivityEvidence)
    if (e.kind === "name-claim") e.name = "VDD";
  const tied = deriveElectricalTopologyProjection(
    d,
    resolver,
  ).logicalNetByBaseNet;
  expect(tied.get("hi")).toBe(tied.get("lo"));
  expect(computeEnergyV2(d, resolver).details.splitDividers).toBe(0);
});

it("does not borrow a sense pin across disconnected trees of one Base Net", () => {
  const d = circuit(
    { upper: "resistor", lower: "resistor", read: "buffer", ground: "ground" },
    {
      vin: ["upper.1"],
      tap: ["upper.2", "lower.1", "read.A"],
      ref: ["ground.0", "lower.2"],
      out: ["read.Y"],
    },
  );
  positions(d, {
    upper: [200, 100],
    lower: [70, 260],
    read: [350, 180],
    ground: [70, 350],
  });
  const tap = { kind: "junction" as const, junctionId: "tap" };
  const stub = { kind: "junction" as const, junctionId: "read" };
  d.junctions.push(
    { id: "tap", netId: "tap", position: { x: 200, y: 180 }, role: "branch" },
    {
      id: "read",
      netId: "tap",
      position: { x: 280, y: 180 },
      role: "route-anchor",
    },
  );
  d.routes.push(
    lead("up", "tap", terminal("upper", "2"), tap, []),
    lead("down", "tap", tap, terminal("lower", "1"), [{ x: 70, y: 180 }]),
    lead("sense", "tap", stub, terminal("read", "A"), []),
  );
  const parts = deriveElectricalTopologyProjection(d, resolver);
  expect(parts.endpointToBaseNet.get("terminal:read:A")).toBe(
    parts.endpointToBaseNet.get("terminal:upper:2"),
  );
  expect(parts.endpointToPhysicalComponent.get("terminal:read:A")).not.toBe(
    parts.endpointToPhysicalComponent.get("terminal:upper:2"),
  );
  expect(computeEnergyV2(d, resolver).details.splitDividers).toBe(0);
  d.routes.push(lead("join", "tap", tap, stub, []));
  expect(computeEnergyV2(d, resolver).details.splitDividers).toBe(1);
});
