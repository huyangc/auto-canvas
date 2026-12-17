import {
  createEmptyProject,
  createRoutePath,
  freezeSnapshot,
  type Point,
} from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { expect, it, vi } from "vitest";
import {
  checkGate0Integrity,
  computeEnergyV2,
  planAutoLayout,
} from "../src/index.js";
import { replayEdits } from "../src/transaction.js";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import { moduleFlowCandidatesV2 } from "../src/v2/module-flow.js";
import { reusePlanning } from "../src/planning-reuse.js";
import * as phase from "../src/v2/energy-phase.js";
import { electricalDefinitionsEqual } from "../src/v2/energy-helpers.js";
import * as routing from "../src/v2/joint-routing.js";
import { projectedCrossings } from "../src/v2/joint-routing.js";
import { circuit } from "./document-fixture.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("tracks", "Tracks"),
  builtInSymbols,
);
const options = { engine: "v2" as const, search: { seed: 1, evaluations: 8 } };

it("straightens the shared leads of two parallel drivers without adding crossings", () => {
  const doc = circuit(
    { nl: "inverter", rl: "resistor", nr: "inverter", rr: "resistor" },
    {
      v0: ["nl.Y", "rl.1", "nr.Y", "rr.1"],
      v1: ["nl.A", "nr.A"],
      feed: ["rl.2", "rr.2"],
    },
  );
  const before = structuredClone(doc);
  const plan = planAutoLayout(doc, resolver, options);
  expect(
    plan.diagnostics.filter(
      (d) => d.severity === "error" || d.code === "AUTO_LAYOUT_V2_FALLBACK",
    ),
  ).toEqual([]);
  expect(planAutoLayout(doc, resolver, options).edits).toEqual(plan.edits);
  expect(doc).toEqual(before);
  const tx = replayEdits(doc, resolver, plan.edits);
  if (!tx.ok) throw Error("transaction failed");
  expect(checkGate0Integrity(doc, tx.document, resolver).reasons).toEqual([]);
  const { details } = computeEnergyV2(tx.document, resolver);
  // The packed drawing starts with ten visible corners and 560 units of wire.
  expect(details.visibleCorners).toBeLessThan(10);
  expect(details.wireLength).toBeLessThanOrEqual(560);
  expect(details.crossings).toBe(0);
}, 15_000);

function crossing() {
  const doc = circuit(
    { west: "port", east: "port", north: "port", south: "port" },
    { signal: ["west.P", "east.P"], bar: ["north.P", "south.P"] },
  );
  doc.netlist = {
    name: "crossing",
    formalParameters: [],
    terminals: doc.nets.flatMap(({ id, terminals }) =>
      terminals.map(({ instanceId }) => ({
        id: "cell-" + instanceId,
        name: instanceId,
        netId: id,
        direction: "input" as const,
        interfaceInstanceIds: [instanceId],
      })),
    ),
  };
  doc.presentation.grid = 10;
  // Compile the input before adding the routed geometry under test.
  const ir = compileCircuitV2(doc, resolver, options);
  if ("error" in ir) throw Error(ir.error.message);

  const place = (id: string, position: Point, rotation: 0 | 90 | 180 | 270) => {
    const inst = doc.instances.find((i) => i.id === id);
    if (!inst) throw Error(id);
    inst.placement = { position, rotation, mirror: "none" };
    return { kind: "terminal" as const, instanceId: id, pinName: "P" };
  };
  doc.routes.push(
    createRoutePath({
      id: "signal-line",
      netId: "signal",
      start: place("west", { x: -80, y: 0 }, 0),
      end: place("east", { x: 80, y: 0 }, 180),
      bends: [],
      modes: ["auto"],
    }),
    createRoutePath({
      id: "bar-line",
      netId: "bar",
      start: place("north", { x: 0, y: -20 }, 90),
      end: place("south", { x: 0, y: 20 }, 270),
      bends: [],
      modes: ["locked"],
    }),
  );
  const proposals = (stop = () => false) =>
    moduleFlowCandidatesV2(ir, doc, resolver, stop);
  return { doc, proposals };
}

it("moves a complete branch past a locked bar without touching its endpoints", () => {
  const { doc, proposals } = crossing();
  const old = structuredClone(doc);
  const change = proposals().find((p) => p.prefix.length === 2);
  if (!change) throw Error("missing corridor");
  expect(change.prefix.map((e) => e.kind)).toEqual([
    "move_instance",
    "move_instance",
  ]);
  expect(change.routes.map((w) => w.id)).toEqual(["signal-line"]);
  const tx = replayEdits(doc, resolver, [
    ...change.prefix,
    ...change.routes.map((route) => ({
      kind: "set_route_path" as const,
      route,
    })),
  ]);
  if (!tx.ok) throw Error(JSON.stringify(tx.diagnostics));
  expect(doc).toEqual(old);
  expect(tx.document.instances.slice(2)).toEqual(doc.instances.slice(2));
  expect(checkGate0Integrity(doc, tx.document, resolver).reasons).toEqual([]);
  const before = computeEnergyV2(doc, resolver).details;
  expect(before.crossings).toBe(1);
  expect(computeEnergyV2(tx.document, resolver).details).toMatchObject({
    crossings: 0,
    visibleCorners: 0,
    wireLength: before.wireLength,
  });
});

it("honours cancellation and excludes locked branches from every proposal", () => {
  const { doc, proposals } = crossing();
  let polls = 0;
  expect(proposals(() => ++polls >= 8)).toEqual([]);
  expect(polls).toBe(8);
  const leg = doc.routes[0]?.legs[0];
  if (!leg) throw Error("missing leg");
  leg.mode = "locked";
  expect(proposals()).toEqual([]);
});

function probeRoutes(position: Point) {
  const doc = circuit({ r: "resistor" }, { upper: ["r.1"], lower: ["r.2"] });
  doc.presentation.grid = 10;
  const ir = compileCircuitV2(doc, resolver, options);
  if ("error" in ir) throw Error(ir.error.message);
  const resistor = doc.instances[0];
  if (!resistor) throw Error("missing resistor");
  resistor.placement = { position, rotation: 0, mirror: "none" };
  const tap = (id: string, netId: string, x: number, y: number) => {
    doc.junctions.push({ id, netId, position: { x, y } });
    return { kind: "junction" as const, junctionId: id };
  };
  return {
    doc,
    tap,
    propose: () => moduleFlowCandidatesV2(ir, doc, resolver, () => false),
    joint: (stop = () => false, deadline?: number) =>
      moduleFlowCandidatesV2(ir, doc, resolver, stop, "joint", deadline),
  };
}

it.each(["body", "crossing", "contact"])(
  "keeps the clear elbow when a vertical-first route has a %s in the way",
  (obstacle) => {
    const { doc, tap, propose } = probeRoutes({
      x: obstacle === "body" ? 120 : 300,
      y: 30,
    });
    if (obstacle !== "body") {
      doc.routes.push(
        createRoutePath({
          id: "obstacle",
          netId: "lower",
          start: tap("c", "lower", 100, 30),
          end: tap("d", "lower", obstacle === "crossing" ? 140 : 120, 30),
          bends: [],
          modes: ["locked"],
        }),
      );
    }
    doc.routes.push(
      createRoutePath({
        id: "jog",
        netId: "upper",
        start: tap("a", "upper", 0, 0),
        end: tap("b", "upper", 160, 100),
        bends: [
          { x: 0, y: 60 },
          { x: 120, y: 60 },
          { x: 120, y: 100 },
        ],
        modes: ["auto", "auto", "auto", "auto"],
      }),
    );
    const candidate = propose().find(
      ({ prefix: [e] }) =>
        e?.kind === "move_junction" &&
        e.junctionId === "a" &&
        e.position.x === 120 &&
        e.position.y === 0,
    );
    expect(candidate?.routes[0]?.legs).toHaveLength(2);
    expect(candidate?.routes[0]?.legs[0]?.to).toMatchObject({
      kind: "bend",
      position: { x: 160, y: 0 },
    });
  },
);

it("counts an intersection between two moving leads even without a corner or length saving", () => {
  const { doc, tap, propose } = probeRoutes({ x: 0, y: 0 });
  // Both leads head right. Moving the resistor down by 80 shortens
  // the upper lead by 80 and lengthens the lower one by exactly 80.
  for (const [netId, pinName, x, y, end] of [
    ["upper", "1", 100, -20, 80],
    ["lower", "2", 200, 20, -100],
  ] as const) {
    doc.routes.push(
      createRoutePath({
        id: netId + "-line",
        netId,
        start: { kind: "terminal", instanceId: "r", pinName },
        end: tap(netId + "-end", netId, x, end),
        bends: [{ x, y }],
        modes: ["auto", "auto"],
      }),
    );
  }
  const change = propose().find(
    ({ prefix }) =>
      prefix.length === 1 &&
      prefix[0]?.kind === "move_instance" &&
      prefix[0].position.x === 0 &&
      prefix[0].position.y === 80,
  );
  if (!change) throw Error("missing paired move");
  const tx = replayEdits(doc, resolver, [
    ...change.prefix,
    ...change.routes.map((route) => ({
      kind: "set_route_path" as const,
      route,
    })),
  ]);
  if (!tx.ok) throw Error(JSON.stringify(tx.diagnostics));
  const before = computeEnergyV2(doc, resolver).details;
  expect(before.crossings).toBe(1);
  expect(computeEnergyV2(tx.document, resolver).details).toMatchObject({
    crossings: 0,
    visibleCorners: before.visibleCorners,
    wireLength: before.wireLength,
  });
});

it("keeps a repeated row intact across filled and outline port variants", () => {
  const { doc, proposals } = crossing();
  expect(proposals().some((p) => p.prefix.length === 2)).toBe(true);
  doc.instances.push({
    id: "third",
    symbolId: "port-filled",
    placement: { position: { x: 300, y: 0 }, rotation: 0, mirror: "none" },
  });
  for (const { prefix } of proposals()) {
    for (const edit of prefix)
      if (edit.kind === "move_instance") expect(edit.position.y).toBe(0);
  }
});

it("shares implicit signatures only for the same immutable input and source membership within one plan", () => {
  const doc = circuit({ a: "resistor" }, { net: ["a.1"] });
  const fixed = freezeSnapshot(structuredClone(doc));
  const empty = freezeSnapshot(circuit({}, {}));
  const spy = vi.spyOn(phase, "resolveDocumentImplicitNetlistSignatures");
  try {
    const compare = () => electricalDefinitionsEqual(fixed, fixed, resolver);
    reusePlanning(() => {
      expect(compare()).toBe(true);
      expect(compare()).toBe(true);
      expect(spy).toHaveBeenCalledTimes(1);
      electricalDefinitionsEqual(empty, fixed, resolver);
      expect(spy).toHaveBeenCalledTimes(3);
      expect(electricalDefinitionsEqual(doc, fixed, resolver)).toBe(true);
      const instance = doc.instances[0];
      if (!instance) throw Error("missing resistor");
      instance.reference = "R1";
      expect(electricalDefinitionsEqual(doc, fixed, resolver)).toBe(false);
      expect(spy).toHaveBeenCalledTimes(5);
      expect(electricalDefinitionsEqual(fixed, fixed, resolver, {})).toBe(true);
      expect(spy).toHaveBeenCalledTimes(7);
    });
    expect(reusePlanning(compare)).toBe(true);
    expect(spy).toHaveBeenCalledTimes(8);
  } finally {
    spy.mockRestore();
  }
});

it("keeps a clear splice when both shorter elbows cross locked conductors", () => {
  const { doc, tap, propose, joint } = probeRoutes({ x: 350, y: 200 });
  doc.routes.push(
    createRoutePath({
      id: "lead",
      netId: "upper",
      start: tap("start", "upper", 0, 0),
      end: tap("end", "upper", 200, 120),
      bends: [
        { x: 0, y: 40 },
        { x: 100, y: 40 },
        { x: 100, y: 120 },
      ],
      modes: ["auto", "auto", "auto", "auto"],
    }),
  );
  for (const [id, x, y, u, v] of [
    ["left", -20, 80, 20, 80],
    ["right", 160, 20, 160, 60],
  ] as const) {
    doc.routes.push(
      createRoutePath({
        id,
        netId: "lower",
        start: tap(id + "a", "lower", x, y),
        end: tap(id + "b", "lower", u, v),
        bends: [],
        modes: ["locked"],
      }),
    );
  }
  doc.routes.push(
    createRoutePath({
      id: "tail",
      netId: "upper",
      start: { kind: "junction", junctionId: "end" },
      end: tap("hold", "upper", 260, 120),
      bends: [],
      modes: ["locked"],
    }),
  );
  const splice = (options: ReturnType<typeof propose>) =>
    options.find(
      ({ prefix: [e] }) =>
        e?.kind === "move_junction" &&
        e.junctionId === "start" &&
        e.position.x === 0 &&
        e.position.y === 40,
    );
  expect(splice(propose())).toBeUndefined();
  const change = splice(joint());
  if (!change) throw Error("missing clear splice");
  expect(change.routes).toHaveLength(1);
  expect(change.routes[0]?.legs).toHaveLength(3);
  const tx = replayEdits(doc, resolver, [
    ...change.prefix,
    ...change.routes.map((route) => ({
      kind: "set_route_path" as const,
      route,
    })),
  ]);
  if (!tx.ok) throw Error(JSON.stringify(tx.diagnostics));
  const before = computeEnergyV2(doc, resolver).details;
  expect(computeEnergyV2(tx.document, resolver).details).toMatchObject({
    crossings: 0,
    visibleCorners: before.visibleCorners - 1,
    wireLength: before.wireLength - 40,
  });
  expect(tx.document.routes.slice(1)).toEqual(doc.routes.slice(1));
});
it("chooses the two elbows as a bundle without moving their endpoints", () => {
  const { doc, tap, joint } = probeRoutes({ x: 350, y: 200 });
  doc.routes.push(
    createRoutePath({
      id: "lead",
      netId: "upper",
      start: tap("start", "upper", 0, 0),
      end: tap("end", "upper", 100, 100),
      bends: [
        { x: 0, y: 120 },
        { x: 100, y: 120 },
      ],
      modes: ["auto", "auto", "auto"],
    }),
    createRoutePath({
      id: "other",
      netId: "lower",
      start: tap("c", "lower", 50, -20),
      end: tap("d", "lower", -40, 40),
      bends: [
        { x: 50, y: 50 },
        { x: -40, y: 50 },
      ],
      modes: ["auto", "auto", "auto"],
    }),
  );
  const snapshot = structuredClone(doc);
  const options = joint();
  expect(options).toEqual(joint());
  expect(doc).toEqual(snapshot);
  // Both vertical-first elbows would still intersect. At least the
  // lower wire has to take the alternative path for this to work.
  const moves = options.map((p) => JSON.stringify(p.prefix));
  const unique = new Set(moves);
  expect(unique.size).toBeGreaterThan(1);
  expect(new Set(moves.slice(0, unique.size)).size).toBe(unique.size);
  const change = options.find((p) => !p.prefix.length);
  if (!change) throw Error("no fixed-end pair");
  // Enter the replay reserve just after evaluating the crossed pair.
  const clock = vi.spyOn(Date, "now").mockReturnValue(800);
  const combine = routing.combinePaths;
  const expansion = vi
    .spyOn(routing, "combinePaths")
    .mockImplementationOnce((...args) => {
      const paths = combine(...args);
      clock.mockReturnValue(885);
      return paths;
    });
  try {
    expect(joint(() => false, 1000)).toContainEqual(change);
    expect(joint(() => false, 1000)).toEqual([]);
  } finally {
    expansion.mockRestore();
    clock.mockRestore();
  }
  expect(change.routes.map((r) => r.legs.length)).toEqual([2, 2]);
  const tx = replayEdits(
    doc,
    resolver,
    change.routes.map((route) => ({ kind: "set_route_path" as const, route })),
  );
  if (!tx.ok) throw Error(JSON.stringify(tx.diagnostics));
  expect(tx.document.junctions).toEqual(doc.junctions);
  expect(computeEnergyV2(doc, resolver).details).toMatchObject({
    crossings: 1,
    visibleCorners: 4,
    wireLength: 410,
  });
  expect(computeEnergyV2(tx.document, resolver).details).toMatchObject({
    crossings: 0,
    visibleCorners: 2,
    wireLength: 350,
  });
  let polls = 0;
  expect(joint(() => ++polls >= 8)).toEqual([]);
  expect(polls).toBe(8);
});

it("routes two loaded drivers with shared inputs through the public V2 planner", () => {
  const doc = circuit(
    { nl: "inverter", rl: "resistor", nr: "inverter", rr: "resistor" },
    {
      v0l: ["nl.Y", "rl.1"],
      v1: ["nl.A", "nr.A"],
      feed: ["rl.2", "rr.2"],
      v0r: ["nr.Y", "rr.1"],
    },
  );
  const before = structuredClone(doc);
  const plan = planAutoLayout(doc, resolver, options);
  expect(
    plan.diagnostics.filter(
      (d) => d.severity === "error" || d.code === "AUTO_LAYOUT_V2_FALLBACK",
    ),
  ).toEqual([]);
  expect(doc).toEqual(before);
  const tx = replayEdits(doc, resolver, plan.edits);
  if (!tx.ok) throw Error("transaction failed");
  expect(checkGate0Integrity(doc, tx.document, resolver).reasons).toEqual([]);
  const { details } = computeEnergyV2(tx.document, resolver);
  // The single-path pass leaves eight corners at the same wire length.
  expect(details.crossings).toBe(0);
  expect(details.visibleCorners).toBeLessThan(8);
  expect(details.wireLength).toBeLessThanOrEqual(240);
});

it("distinguishes a stationary diagonal from its bounding box", () => {
  const { doc } = crossing();
  const wire = doc.routes[0],
    other = doc.routes[1];
  if (!wire || !other) throw Error("missing tracks");
  const line = [
    { x: 30, y: 10 },
    { x: 50, y: 10 },
  ];
  for (const obstacle of [wire, other]) {
    const segment = {
      wire: obstacle,
      from: { x: 0, y: 0 },
      to: { x: 40, y: 40 },
    };
    expect(projectedCrossings(line, wire, [segment], "joint")).toBe(0);
    const joined = [
      { x: 0, y: 0 },
      { x: 20, y: 0 },
    ];
    expect(projectedCrossings(joined, wire, [segment], "joint")).toBe(
      obstacle === wire ? 0 : Infinity,
    );
    const cut = [
      { x: 0, y: 10 },
      { x: 30, y: 10 },
    ];
    expect(projectedCrossings(cut, wire, [segment], "joint")).toBe(
      obstacle === wire ? Infinity : 1,
    );
  }
});
