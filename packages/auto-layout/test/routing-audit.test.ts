import { executeTransaction, type SchematicEdit } from "@icm/edit-engine";
import { resolveEndpointPoint } from "@icm/derived";
import {
  createRoutePath,
  SchematicDocumentSchema,
  type Point,
  type RouteEndpoint,
  type SchematicDocument,
} from "@icm/model";
import { builtInSymbols, InMemorySymbolResolver } from "@icm/symbols";
import { expect, it } from "vitest";
import { placement } from "../src/geometry.js";
import { auditRouting } from "../src/routing-audit.js";
import { circuit } from "./document-fixture.js";

const resolver = new InMemorySymbolResolver(builtInSymbols);
type Wire = {
  id: string;
  netId: string;
  points: [number, number][];
  connectTo?: { instanceId: string; pinName: string };
};

function draw(document: SchematicDocument, ...wires: Wire[]) {
  const edits: SchematicEdit[] = [];
  const junctions = new Set<string>();
  for (const { id, netId, points, connectTo } of wires) {
    const junction = ([x, y]: [number, number]) => {
      const junctionId = `${netId}-${x}-${y}`;
      if (!junctions.has(junctionId)) {
        edits.push({
          kind: "add_junction",
          netId,
          junctionId,
          position: { x, y },
          createNet: true,
        });
        junctions.add(junctionId);
      }
      return { kind: "junction", junctionId } as const;
    };
    const start = junction(points[0]!);
    const end = junction(points.at(-1)!);
    if (connectTo)
      edits.push({
        kind: "connect_endpoints",
        from: start,
        to: { kind: "terminal", ...connectTo },
      });
    edits.push({
      kind: "set_route_path",
      route: createRoutePath({
        id,
        netId,
        start,
        end,
        bends: points.slice(1, -1).map(([x, y]) => ({ x, y })),
        modes: points.slice(1).map(() => "manual"),
      }),
    });
  }
  return commitAndAudit(document, edits);
}

function commitAndAudit(document: SchematicDocument, edits: SchematicEdit[]) {
  const committed = executeTransaction(
    document,
    {
      transactionId: "audit-wire-contacts",
      documentId: document.id,
      expectedRevision: document.revision,
      actor: { kind: "agent", id: "test" },
      edits,
    },
    { symbolResolver: resolver },
  );
  if (!committed.ok) throw Error(JSON.stringify(committed.diagnostics));
  return auditRouting(committed.document, resolver);
}

const horizontal: Wire = {
  id: "horizontal",
  netId: "A",
  points: [
    [-40, 0],
    [40, 0],
  ],
};

it("reports a different-Net bend inside a segment once for the two Routes", () => {
  const audit = draw(circuit({}, {}), horizontal, {
    id: "bent",
    netId: "B",
    points: [
      [-20, -20],
      [0, 0],
      [0, 20],
    ],
  });
  expect(audit.unsafeProblems).toEqual([
    "Routes horizontal/bent of different Nets touch",
  ]);
});

it("reports two Routes on different Nets whose bends share a position", () => {
  // Both segments end at Bends so the coincident vertex has no electrical Junction.
  const audit = draw(
    circuit({}, {}),
    {
      ...horizontal,
      points: [
        [-40, 0],
        [40, 0],
        [40, 20],
      ],
    },
    {
      id: "extension",
      netId: "B",
      points: [
        [40, -20],
        [40, 0],
        [80, 0],
      ],
    },
  );
  expect(audit.unsafeProblems).toEqual([
    "Routes horizontal/extension of different Nets touch",
  ]);
});

it.each([false, true])(
  "counts overlap boundaries only as overlap (separate touch: %s)",
  (separateTouch) => {
    const detour: Wire = {
      id: "detour",
      netId: "B",
      points: [
        [-20, 20],
        [-20, 0],
        [0, 0],
        [0, 20],
      ],
    };
    if (separateTouch) detour.points.push([20, 20], [20, 0], [30, 10]);
    const audit = draw(circuit({}, {}), horizontal, detour);
    const problems = ["Routes horizontal/detour of different Nets overlap"];
    if (separateTouch)
      problems.push("Routes horizontal/detour of different Nets touch");
    expect(audit.unsafeProblems).toEqual(problems);
  },
);

it("retains the far endpoint of a long Route starting at a fractional pin", () => {
  const document = circuit({ R: "resistor" }, { A: ["R.1"], B: [] });
  document.instances[0]!.placement = placement(-1_000_000, 0, "none", 45);
  const junction = (id: string, netId: string, x: number) => {
    document.junctions.push({ id, netId, position: { x, y: -2_000_000 } });
    return { kind: "junction", junctionId: id } as const;
  };
  const routes = [
    createRoutePath({
      id: "diagonal",
      netId: "A",
      start: { kind: "terminal", instanceId: "R", pinName: "1" },
      end: junction("diagonal-end", "A", 1_000_000),
      bends: [],
      modes: ["manual"],
    }),
    createRoutePath({
      id: "horizontal",
      netId: "B",
      start: junction("horizontal-start", "B", 1_000_000),
      end: junction("horizontal-end", "B", 2_000_000),
      bends: [],
      modes: ["manual"],
    }),
  ];
  const audit = commitAndAudit(
    document,
    routes.map((route) => ({ kind: "set_route_path", route })),
  );
  expect(audit.unsafeProblems).toEqual([
    "Routes diagonal/horizontal of different Nets touch",
  ]);
});

it("counts a proper orthogonal crossing", () => {
  const audit = draw(circuit({}, {}), horizontal, {
    id: "vertical",
    netId: "B",
    points: [
      [0, -20],
      [0, 20],
    ],
  });
  expect(audit.crossings).toBe(1);
  expect(audit.unsafeProblems).toEqual([]);
});

it("accepts three same-Net Routes meeting at a T junction", () => {
  const audit = draw(
    circuit({}, {}),
    horizontal,
    {
      id: "extension",
      netId: "A",
      points: [
        [40, 0],
        [80, 0],
      ],
    },
    {
      id: "branch",
      netId: "A",
      points: [
        [40, 0],
        [40, 40],
      ],
    },
  );
  expect(audit.unsafeProblems).toEqual([]);
});

function pinContact(netId: string, variant: string) {
  const document = circuit({ amp: "opamp" }, { A: ["amp.VDD"] });
  document.instances[0]!.placement = placement(0, 30);
  document.instances[0]!.symbolVariantId = variant;
  return draw(document, {
    ...horizontal,
    netId,
    ...(netId === "A"
      ? { connectTo: { instanceId: "amp", pinName: "VDD" } }
      : {}),
  });
}

it("reports a Route passing through another Net's visible pin", () => {
  expect(pinContact("B", "supply-pins").unsafeProblems).toEqual([
    "Route horizontal touches pin amp.VDD of another Net",
  ]);
});

it("accepts a Route passing through a visible pin of its own Net", () => {
  expect(pinContact("A", "supply-pins").unsafeProblems).toEqual([]);
});

it("accepts a Route passing over another Net's variant-hidden pin", () => {
  expect(pinContact("B", "signal-pins").unsafeProblems).toEqual([]);
});

function busDocument() {
  const document = circuit({ port: "port" }, {});
  document.instances[0]!.placement = placement(0, 0);
  const members = [3, 2, 1, 0].map((bit) => ({
    id: `bit-${bit}`,
    name: `DATA<${bit}>`,
    netId: `net-${bit}`,
  }));
  const port = { kind: "terminal", instanceId: "port", pinName: "P" } as const;
  document.netlist!.terminals.push({
    id: "data",
    name: "DATA<3:0>",
    netId: "net-3",
    direction: "input",
    interfaceInstanceIds: ["port"],
    signal: { expression: "DATA<3:0>", members },
  });
  document.nets = members.map(({ id, netId }) => ({
    id: netId,
    terminals: [{ instanceId: "port", pinName: "P", memberId: id }],
  }));
  document.junctions.push({
    id: "bus-end",
    position: { x: 100, y: 0 },
    role: "route-anchor",
    netId: "net-3",
    members: members.map(({ id, netId }) => ({ id, netId })),
  });
  document.routes.push(
    createRoutePath({
      id: "bus",
      netId: "net-3",
      start: port,
      end: { kind: "junction", junctionId: "bus-end" },
      members: members.map(({ id, netId }) => ({
        id: `lane-${id}`,
        netId,
        startMemberId: id,
        endMemberId: id,
      })),
      bends: [],
      modes: ["manual"],
    }),
  );
  return document;
}

function tappedBus(position: Point, bends: Point[] = []) {
  const document = busDocument();
  document.junctions.push({
    id: "tap-end",
    netId: "net-2",
    role: "route-anchor",
    position,
  });
  document.routes.push(
    createRoutePath({
      id: "tap",
      netId: "net-2",
      start: { kind: "junction", junctionId: "bus-end", memberId: "bit-2" },
      end: { kind: "junction", junctionId: "tap-end" },
      bends,
      modes: Array(bends.length + 1).fill("manual"),
    }),
  );
  return auditRouting(document, resolver);
}

it("accepts a bus Route starting on its aggregate port pin", () => {
  expect(auditRouting(busDocument(), resolver).unsafeProblems).toEqual([]);
});

it("accepts a scalar Route connected to an interior member of the aggregate pin", () => {
  const document = busDocument();
  document.routes = [
    createRoutePath({
      id: "bit-wire",
      netId: "net-2",
      start: {
        kind: "terminal",
        instanceId: "port",
        pinName: "P",
        memberId: "bit-2",
      },
      end: { kind: "junction", junctionId: "bus-end", memberId: "bit-2" },
      bends: [],
      modes: ["manual"],
    }),
  ];
  expect(auditRouting(document, resolver).unsafeProblems).toEqual([]);
});

it("accepts a member tap at the bus Route's end Junction", () => {
  expect(tappedBus({ x: 100, y: 40 }).unsafeProblems).toEqual([]);
});

it("reports a member tap touching the bus again away from their shared Junction", () => {
  const audit = tappedBus({ x: 50, y: 0 }, [
    { x: 100, y: 40 },
    { x: 50, y: 40 },
  ]);
  expect(audit.unsafeProblems).toEqual([
    "Routes bus/tap of different Nets touch",
  ]);
});

function twoMemberRoutes(endForBit2: Point, bendsForBit2: Point[] = []) {
  const document = busDocument();
  document.routes = [];
  for (const [bit, end, bends] of [
    ["bit-3", { x: 100, y: 0 }, []],
    ["bit-2", endForBit2, bendsForBit2],
  ] as const) {
    const junctionId = `end-${bit}`;
    document.junctions.push({
      id: junctionId,
      netId: `net-${bit.slice(4)}`,
      position: end,
      role: "route-anchor",
    });
    document.routes.push(
      createRoutePath({
        id: `wire-${bit}`,
        netId: `net-${bit.slice(4)}`,
        start: {
          kind: "terminal",
          instanceId: "port",
          pinName: "P",
          memberId: bit,
        },
        end: { kind: "junction", junctionId },
        bends: [...bends],
        modes: Array(bends.length + 1).fill("manual"),
      }),
    );
  }
  return document;
}

it("accepts two member Routes leaving one aggregate pin in different directions", () => {
  expect(
    auditRouting(twoMemberRoutes({ x: 0, y: 100 }), resolver).unsafeProblems,
  ).toEqual([]);
});

it("reports a second contact between the same member Routes away from the pin", () => {
  const audit = auditRouting(
    twoMemberRoutes({ x: 50, y: 0 }, [
      { x: 0, y: 40 },
      { x: 50, y: 40 },
    ]),
    resolver,
  );
  expect(audit.unsafeProblems).toEqual([
    "Routes wire-bit-3/wire-bit-2 of different Nets touch",
  ]);
});

it("accepts a bus and a scalar wire whose lanes all sit on one Net", () => {
  const document = circuit({ port: "port" }, {});
  document.instances[0]!.placement = placement(0, 0);
  document.nets = [
    {
      id: "net-3",
      terminals: [
        { instanceId: "port", pinName: "P", memberId: "bit-a" },
        { instanceId: "port", pinName: "P", memberId: "bit-b" },
      ],
    },
  ];
  const lanes = [
    { id: "bit-a", netId: "net-3" },
    { id: "bit-b", netId: "net-3" },
  ];
  document.netlist!.terminals.push({
    id: "data",
    name: "DATA<1:0>",
    netId: "net-3",
    direction: "input",
    interfaceInstanceIds: ["port"],
    signal: {
      expression: "DATA<1:0>",
      members: [
        { id: "bit-a", name: "DATA<1>", netId: "net-3" },
        { id: "bit-b", name: "DATA<0>", netId: "net-3" },
      ],
    },
  });
  document.junctions.push(
    {
      id: "bus-end",
      netId: "net-3",
      position: { x: 100, y: 0 },
      role: "route-anchor",
      members: lanes,
    },
    {
      id: "tap",
      netId: "net-3",
      position: { x: 50, y: 0 },
      role: "route-anchor",
    },
    {
      id: "tap-end",
      netId: "net-3",
      position: { x: 50, y: 40 },
      role: "route-anchor",
    },
  );
  document.routes.push(
    createRoutePath({
      id: "bus",
      netId: "net-3",
      start: { kind: "terminal", instanceId: "port", pinName: "P" },
      end: { kind: "junction", junctionId: "bus-end" },
      members: lanes.map(({ id, netId }) => ({
        id: `lane-${id}`,
        netId,
        startMemberId: id,
        endMemberId: id,
      })),
      bends: [],
      modes: ["manual"],
    }),
    createRoutePath({
      id: "scalar",
      netId: "net-3",
      start: { kind: "junction", junctionId: "tap" },
      end: { kind: "junction", junctionId: "tap-end" },
      bends: [],
      modes: ["manual"],
    }),
  );
  SchematicDocumentSchema.parse(document);
  expect(auditRouting(document, resolver).unsafeProblems).toEqual([]);
});

it("reports overlapping buses whose lanes are the same set in another order", () => {
  const document = circuit({ port: "port" }, {});
  document.instances[0]!.placement = placement(0, 0);
  document.nets = [
    {
      id: "net-3",
      terminals: [{ instanceId: "port", pinName: "P", memberId: "bit-a" }],
    },
    {
      id: "net-2",
      terminals: [{ instanceId: "port", pinName: "P", memberId: "bit-b" }],
    },
  ];
  const a = { id: "bit-a", netId: "net-3" },
    b = { id: "bit-b", netId: "net-2" };
  document.netlist!.terminals.push({
    id: "data",
    name: "DATA<1:0>",
    netId: "net-3",
    direction: "input",
    interfaceInstanceIds: ["port"],
    signal: {
      expression: "DATA<1:0>",
      members: [
        { id: "bit-a", name: "DATA<1>", netId: "net-3" },
        { id: "bit-b", name: "DATA<0>", netId: "net-2" },
      ],
    },
  });
  for (const [endId, netId, members] of [
    ["end-3", "net-3", [a, b]],
    ["end-2", "net-2", [b, a]],
  ] as const)
    document.junctions.push({
      id: endId,
      netId,
      position: { x: 100, y: 0 },
      role: "route-anchor",
      members: [...members],
    });
  for (const [routeId, netId, lanes] of [
    ["bus-3", "net-3", [a, b]],
    ["bus-2", "net-2", [b, a]],
  ] as const)
    document.routes.push(
      createRoutePath({
        id: routeId,
        netId,
        start: { kind: "terminal", instanceId: "port", pinName: "P" },
        end: { kind: "junction", junctionId: `end-${netId.slice(4)}` },
        members: lanes.map(({ id, netId: laneNet }) => ({
          id: `lane-${routeId}-${id}`,
          netId: laneNet,
          startMemberId: id,
          endMemberId: id,
        })),
        bends: [],
        modes: ["manual"],
      }),
    );
  SchematicDocumentSchema.parse(document);
  expect(auditRouting(document, resolver).unsafeProblems).toEqual([
    "Routes bus-3/bus-2 of different Nets overlap",
  ]);
});

it("reports two Junctions on different Nets that only share a position", () => {
  const document = busDocument();
  document.junctions.push({
    id: "coincident",
    netId: "net-2",
    position: { x: 100, y: 0 },
    role: "route-anchor",
  });
  document.routes.push(
    createRoutePath({
      id: "stub",
      netId: "net-2",
      start: { kind: "junction", junctionId: "coincident" },
      end: { kind: "junction", junctionId: "tap-end" },
      bends: [],
      modes: ["manual"],
    }),
  );
  document.junctions.push({
    id: "tap-end",
    netId: "net-2",
    position: { x: 100, y: 40 },
    role: "route-anchor",
  });
  expect(auditRouting(document, resolver).unsafeProblems).toEqual([
    "Routes bus/stub of different Nets touch",
  ]);
});

function twoBuses(each: (id: string) => string[]) {
  const document = busDocument();
  document.routes = [];
  const laneMembers = (nets: string[]) =>
    nets.map((netId) => ({ id: netId.replace("net-", "bit-"), netId }));
  const lanesA = each("bus-a"),
    lanesB = each("bus-b");
  // A whole-bus Route's Net is its first lane, and so is its Junctions'.
  const netOf = (lanes: string[]) => lanes[0]!;
  for (const [id, position, lanes] of [
    ["end-a", { x: 200, y: 0 }, lanesA],
    ["end-b", { x: 200, y: 0 }, lanesB],
    ["far-b", { x: 200, y: 40 }, lanesB],
  ] as const)
    document.junctions.push({
      id,
      netId: netOf(lanes),
      position,
      role: "route-anchor",
      members: laneMembers(lanes),
    });
  const route = (
    id: string,
    start: RouteEndpoint,
    end: RouteEndpoint,
    lanes: string[],
  ) =>
    createRoutePath({
      id,
      netId: netOf(lanes),
      start,
      end,
      members: lanes.map((netId) => ({
        id: `lane-${id}-${netId}`,
        netId,
        startMemberId: netId.replace("net-", "bit-"),
        endMemberId: netId.replace("net-", "bit-"),
      })),
      bends: [],
      modes: ["manual"],
    });
  document.routes.push(
    route(
      "bus-a",
      { kind: "terminal", instanceId: "port", pinName: "P" },
      { kind: "junction", junctionId: "end-a" },
      lanesA,
    ),
    route(
      "bus-b",
      { kind: "junction", junctionId: "end-b" },
      { kind: "junction", junctionId: "far-b" },
      lanesB,
    ),
  );
  // The model rejects duplicated Junction ids, so a fixture error surfaces here.
  SchematicDocumentSchema.parse(document);
  return document;
}

it("reports two buses whose first lane matches but whose lanes differ", () => {
  const document = twoBuses((id) =>
    id === "bus-a" ? ["net-3", "net-2"] : ["net-3", "net-1"],
  );
  expect(auditRouting(document, resolver).unsafeProblems).toEqual([
    "Routes bus-a/bus-b of different Nets touch",
  ]);
});

it("reports two buses carrying the same lanes in another order", () => {
  const document = twoBuses((id) =>
    id === "bus-a" ? ["net-3", "net-2"] : ["net-2", "net-3"],
  );
  expect(auditRouting(document, resolver).unsafeProblems).toEqual([
    "Routes bus-a/bus-b of different Nets touch",
  ]);
});

it("reports two buses sharing their first lane that overlap", () => {
  const document = busDocument();
  document.routes = [];
  const laneMembers = (nets: readonly string[]) =>
    nets.map((netId) => ({ id: netId.replace("net-", "bit-"), netId }));
  for (const [endId, lanes] of [
    ["end-b", ["net-3", "net-2"]],
    ["end-c", ["net-3", "net-1"]],
  ] as const) {
    document.junctions.push({
      id: endId,
      netId: "net-3",
      position: { x: 200, y: 0 },
      role: "route-anchor",
      members: laneMembers(lanes),
    });
    document.routes.push(
      createRoutePath({
        id: endId.replace("end-", "bus-"),
        netId: "net-3",
        start: { kind: "terminal", instanceId: "port", pinName: "P" },
        end: { kind: "junction", junctionId: endId },
        members: lanes.map((netId) => ({
          id: `${endId}-${netId}`,
          netId,
          startMemberId: netId.replace("net-", "bit-"),
          endMemberId: netId.replace("net-", "bit-"),
        })),
        bends: [],
        modes: ["manual"],
      }),
    );
  }
  expect(auditRouting(document, resolver).unsafeProblems).toEqual([
    "Routes bus-b/bus-c of different Nets overlap",
  ]);
});

it("accepts two buses carrying the same lanes", () => {
  const document = twoBuses(() => ["net-3", "net-2"]);
  expect(auditRouting(document, resolver).unsafeProblems).toEqual([]);
});

it("accepts a member tap at a Junction anchored to the aggregate pin", () => {
  const document = busDocument();
  const pin = resolveEndpointPoint(document, resolver, {
    kind: "terminal",
    instanceId: "port",
    pinName: "P",
  })!;
  document.junctions.push(
    {
      id: "anchored",
      netId: "net-2",
      position: pin,
      role: "route-anchor",
      contactAnchor: {
        instanceId: "port",
        pinName: "P",
        memberId: "bit-2",
      },
    },
    {
      id: "anchored-end",
      netId: "net-2",
      position: { x: 0, y: 100 },
      role: "route-anchor",
    },
  );
  document.routes.push(
    createRoutePath({
      id: "member-tap",
      netId: "net-2",
      start: { kind: "junction", junctionId: "anchored" },
      end: { kind: "junction", junctionId: "anchored-end" },
      bends: [],
      modes: ["manual"],
    }),
  );
  SchematicDocumentSchema.parse(document);
  expect(auditRouting(document, resolver).unsafeProblems).toEqual([]);
});

it("reports coincident Junctions whose pin anchors are stale", () => {
  const document = busDocument();
  document.routes = [];
  const laneOf = (bit: string) => ({ id: bit, netId: `net-${bit.slice(4)}` });
  const lanes = [laneOf("bit-3"), laneOf("bit-2")].sort((left, right) =>
    left.id === "bit-3" ? -1 : right.id === "bit-3" ? 1 : 0,
  );
  // Both anchor the same pin but sit away from it, so the resolver draws each
  // Junction at its own stored position.
  for (const [bit, netId] of [
    ["bit-3", "net-3"],
    ["bit-2", "net-2"],
  ] as const) {
    document.junctions.push(
      {
        id: `stale-${bit}`,
        netId,
        position: { x: 60, y: 60 },
        role: "route-anchor",
        members: netId === "net-3" ? lanes : [lanes[1]!, lanes[0]!],
        contactAnchor: { instanceId: "port", pinName: "P", memberId: bit },
      },
      {
        id: `stale-end-${bit}`,
        netId,
        position: { x: 200, y: netId === "net-3" ? 0 : 100 },
        role: "route-anchor",
        members: netId === "net-3" ? lanes : [lanes[1]!, lanes[0]!],
      },
    );
    document.routes.push(
      createRoutePath({
        id: `stale-wire-${bit}`,
        netId,
        start: { kind: "junction", junctionId: `stale-${bit}`, memberId: bit },
        end: {
          kind: "junction",
          junctionId: `stale-end-${bit}`,
          memberId: bit,
        },
        bends: [],
        modes: ["manual"],
      }),
    );
  }
  SchematicDocumentSchema.parse(document);
  expect(auditRouting(document, resolver).unsafeProblems).toEqual([
    "Routes stale-wire-bit-3/stale-wire-bit-2 of different Nets touch",
  ]);
});

it("accepts two anchored member Routes leaving one aggregate pin", () => {
  const document = busDocument();
  document.routes = [];
  const pin = resolveEndpointPoint(document, resolver, {
    kind: "terminal",
    instanceId: "port",
    pinName: "P",
  })!;
  const anchored: [string, Point][] = [
    ["bit-3", { x: 100, y: 0 }],
    ["bit-2", { x: 0, y: 100 }],
  ];
  // A member Junction joins at least two lanes and names them for each Route;
  // the model requires its own lane first.
  const laneOf = (bit: string) => ({ id: bit, netId: `net-${bit.slice(4)}` });
  const ordered = (bit: string) =>
    anchored
      .map(([other]) => laneOf(other))
      .sort((left, right) => (left.id === bit ? -1 : right.id === bit ? 1 : 0));
  for (const [bit, end] of anchored) {
    const netId = `net-${bit.slice(4)}`,
      members = ordered(bit);
    document.junctions.push(
      {
        id: `anchor-${bit}`,
        netId,
        position: pin,
        role: "route-anchor",
        members,
        contactAnchor: { instanceId: "port", pinName: "P", memberId: bit },
      },
      {
        id: `end-${bit}`,
        netId,
        position: end,
        role: "route-anchor",
        members,
      },
    );
  }
  for (const [bit] of anchored) {
    const netId = `net-${bit.slice(4)}`;
    document.routes.push(
      createRoutePath({
        id: `wire-${bit}`,
        netId,
        start: { kind: "junction", junctionId: `anchor-${bit}`, memberId: bit },
        end: { kind: "junction", junctionId: `end-${bit}`, memberId: bit },
        bends: [],
        modes: ["manual"],
      }),
    );
  }
  SchematicDocumentSchema.parse(document);
  expect(auditRouting(document, resolver).unsafeProblems).toEqual([]);
});
