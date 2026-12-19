import { createEmptyProject, type SchematicDocument } from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { expect, it, vi } from "vitest";
import type { Placement } from "../src/types.js";
import * as search from "../src/v2/topology-search.js";
import { computeEnergyV2, checkGate0Integrity } from "../src/index.js";
import { replayEdits } from "../src/transaction.js";
import { emitAndPolishLayoutV2 } from "../src/v2/label-and-emit.js";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import {
  feedbackLimit,
  functionalRelations,
} from "../src/v2/functional-relations.js";
import {
  makePart,
  connect,
  guideGraph,
  type Part,
} from "../src/v2/topology-graph.js";
import { generatePlacementCandidatesV2 } from "../src/v2/parametric-placer.js";
import { routeLayoutV2 } from "../src/v2/pathfinder-router.js";
import { jointPlacements } from "../src/v2/functional-branches.js";
import { constraints } from "../src/v2/topology-constraints.js";
import { measure, symmetry } from "../src/v2/topology-cost.js";
import {
  sameSupplyGroups,
  topologyLayoutsV2,
  prepareBranchesV2,
  finishBranchSpacingV2,
} from "../src/v2/topology.js";
import { paths } from "../src/v2/topology-trees.js";
import { circuit } from "./document-fixture.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("test", "Test"),
  builtInSymbols,
);
const stop = () => false;
const options = { engine: "v2" as const, search: { seed: 1, evaluations: 2 } };
function compile(doc: SchematicDocument) {
  const ir = compileCircuitV2(doc, resolver, options);
  if ("error" in ir) throw new Error(ir.error.message);
  return ir;
}

function feedbackStage() {
  return circuit(
    {
      driver: "opamp",
      tap: "resistor",
      capacitor: "capacitor",
      bias: "ground",
    },
    {
      minus: ["driver.IN-", "tap.1"],
      series: ["tap.2", "capacitor.1"],
      out: ["capacitor.2", "driver.OUT"],
      GND: ["bias.0", "driver.IN+"],
    },
  );
}

function guideOf(doc: SchematicDocument) {
  const ir = compile(doc);
  const seed = generatePlacementCandidatesV2(ir, options)[0];
  if (!seed) throw new Error("No guide");
  const guide = routeLayoutV2(ir, seed, resolver, options);
  const graph = guideGraph(ir, guide);
  if (!graph) throw new Error("No orthogonal graph");
  return { ir, guide, graph };
}

it("rejects a detour in a local return even when the pin placements are unchanged", () => {
  const { ir, guide, graph } = guideOf(feedbackStage());
  const accepts = feedbackLimit(ir, graph, resolver, stop);
  expect(accepts?.(graph)).toBe(true);
  const next = structuredClone(guide);
  const line = next.routes.find((t) => t.netId === "series")?.polylines[0];
  if (!line || line.length < 2) throw new Error("Missing compensation link");
  const [a, b] = line;
  if (!a || !b) throw new Error("Missing contacts");
  const axis = a.x === b.x ? "x" : "y";
  line.splice(
    1,
    0,
    { ...a, [axis]: a[axis] + ir.grid },
    { ...b, [axis]: b[axis] + ir.grid },
  );
  const shifted = guideGraph(ir, next);
  if (!shifted) throw new Error("Expected a connected reroute");
  expect(accepts?.(shifted)).toBe(false);
  expect(feedbackLimit(ir, graph, resolver, () => true)).toBeUndefined();
});

it("keeps the gate level of corresponding mirror branches across different orientations", () => {
  const ir = compile(
    circuit(
      {
        rail: "vdd-port",
        g: "ground",
        s: "current-source",
        a: "nmos",
        b: "nmos",
        load: "resistor",
      },
      {
        VDD: ["rail.P", "s.+", "load.1"],
        GND: ["g.0", "a.S", "b.S"],
        bias: ["a.D", "a.G", "b.G", "s.-"],
        out: ["load.2", "b.D"],
      },
    ),
  );
  const part = (
    id: string,
    x: number,
    y: number,
    mirror: "none" | "horizontal",
  ) => {
    const p = makePart(ir.instances.get(id)!, {
      position: { x, y },
      rotation: 0,
      mirror,
    });
    if (!p) throw new Error("Missing upright pose");
    return p;
  };
  const a = part("a", 100, 100, "horizontal"),
    b = part("b", 220, 100, "none");
  const parts = new Map([
    ["a", a],
    ["b", b],
  ]);
  const graph = connect(ir, parts, []);
  if (!graph) throw new Error("No graph");
  const groups = functionalRelations(ir, graph, resolver, stop);
  expect(groups?.pairs).toHaveLength(1);
  expect(groups?.placement(parts)).toBe(true);
  const lower = new Map(parts).set("b", part("b", 220, 120, "none"));
  expect(groups?.placement(lower)).toBe(false);
  lower.set("a", part("a", 100, 120, "horizontal"));
  expect(groups?.placement(lower)).toBe(true);
});

it("preserves a repeated row and its bit order only on a signal tree", () => {
  const doc = circuit(
    {
      a: "capacitor",
      b: "capacitor",
      c: "capacitor",
      d: "capacitor",
      g: "ground",
    },
    {
      common: ["a.1", "b.1", "c.1", "d.1"],
      GND: ["a.2", "b.2", "c.2", "d.2", "g.0"],
    },
  );
  const ir = compile(doc);
  const at = (id: string, x: number, y = 100) => {
    const p = makePart(ir.instances.get(id)!, {
      position: { x, y },
      rotation: 0,
      mirror: "none",
    });
    if (!p) throw new Error("Missing upright pose");
    return p;
  };
  const parts = new Map<string, Part>(
    ["a", "b", "c", "d"].map((id, i) => [id, at(id, 100 + 80 * i)]),
  );
  function relations(rail: boolean) {
    const name = rail ? "2" : "1";
    const tips = [...parts.values()].map((p) => p.pins.get(name)!);
    const taps = tips.map((p) => ({ x: p.x, y: p.y + (rail ? 30 : -30) }));
    const netId = rail ? "GND" : "common";
    expect(ir.nets.get(netId)?.isRail).toBe(rail);
    const next = new Map(parts);
    const extra = [];
    if (rail) {
      const ground = at("g", 180, 200);
      next.set("g", ground);
      extra.push([ground.pins.get("0")!, taps[1]!]);
    }
    const graph = connect(ir, next, [
      {
        netId,
        polylines: [
          ...extra,
          ...tips.map((p, i) => [p, taps[i]!]),
          ...taps.slice(1).map((p, i) => [taps[i]!, p]),
        ],
        junctions: taps,
        octilinear: [],
      },
    ]);
    if (!graph) throw new Error("Missing array");
    return functionalRelations(ir, graph, resolver, stop);
  }
  const signal = relations(false);
  expect(signal?.pairs).toHaveLength(3);
  expect(signal?.placement(new Map(parts).set("b", at("b", 180, 120)))).toBe(
    false,
  );
  expect(signal?.placement(new Map(parts).set("c", at("c", 120)))).toBe(false);
  expect(signal?.placement(parts)).toBe(true);
  expect(relations(true)?.pairs).toHaveLength(0);
});

it("does not start a joint placement for quick, timed, fixed or partitioned guides", () => {
  const { ir, guide } = guideOf(feedbackStage());
  const snapshot = structuredClone(guide);
  for (const o of [
    { ...options, search: { seed: 1, evaluations: 1 } },
    {
      ...options,
      search: { seed: 1, evaluations: 2, deadline: Date.now() + 100000 },
    },
    { ...options, fixedInstanceIds: new Set(["driver"]) },
    { ...options, partition: { blocks: [] } },
  ]) {
    expect(prepareBranchesV2(ir, guide, resolver, o, stop)).toBeUndefined();
  }
  let ticks = 0;
  expect(
    prepareBranchesV2(ir, guide, resolver, options, () => ++ticks >= 5),
  ).toBeUndefined();
  expect(ticks).toBeGreaterThanOrEqual(5);
  expect(guide).toEqual(snapshot);
});

it("does not trade a detour in one feedback component for a saving in another", () => {
  const { ir, guide, graph } = guideOf(
    circuit(
      {
        u: "opamp",
        v: "opamp",
        a: "resistor",
        b: "resistor",
        c: "capacitor",
        d: "capacitor",
        g: "ground",
      },
      {
        GND: ["g.0", "u.IN+", "v.IN+"],
        left: ["u.IN-", "a.1"],
        seriesA: ["a.2", "c.1"],
        outA: ["c.2", "u.OUT"],
        right: ["v.IN-", "b.1"],
        seriesB: ["b.2", "d.1"],
        outB: ["d.2", "v.OUT"],
      },
    ),
  );
  function detour(net: string, steps: number) {
    const copy = structuredClone(guide);
    const line = copy.routes.find((t) => t.netId === net)?.polylines[0];
    const a = line?.[0],
      b = line?.[1];
    if (!line || !a || !b) throw new Error("Missing series connection");
    const axis = a.x === b.x ? "x" : "y";
    const delta = steps * ir.grid;
    line.splice(
      1,
      0,
      { ...a, [axis]: a[axis] + delta },
      { ...b, [axis]: b[axis] + delta },
    );
    const next = guideGraph(ir, copy);
    if (!next) throw new Error("Expected a connected guide");
    return next;
  }
  const longer = detour("seriesA", 3);
  const accepts = feedbackLimit(ir, longer, resolver, stop);
  expect(accepts?.(graph)).toBe(true);
  expect(accepts?.(longer)).toBe(true);
  expect(accepts?.(detour("seriesB", 1))).toBe(false);
});

it("preserves each forward or vertical signal relation independently", () => {
  const ir = compile(
    circuit(
      { left: "inverter", right: "inverter", output: "inverter" },
      {
        in: ["left.A"],
        first: ["left.Y", "right.A"],
        second: ["right.Y", "output.A"],
        result: ["output.Y"],
      },
    ),
  );
  function place(id: string, x: number, y: number) {
    const instance = ir.instances.get(id);
    const part =
      instance &&
      makePart(instance, { position: { x, y }, mirror: "none", rotation: 0 });
    if (!part) throw new Error("Missing inverter");
    return part;
  }
  const parts = new Map([
    ["left", place("left", 0, 0)],
    ["right", place("right", 200, 0)],
    ["output", place("output", 200, 200)],
  ]);
  const graph = connect(ir, parts, []);
  if (!graph) throw new Error("No graph");
  const relations = functionalRelations(
    {
      ...ir,
      flowPairs: [
        { aId: "left", bId: "right", sign: 1 },
        { aId: "output", bId: "right", sign: -1 },
      ],
    },
    graph,
    resolver,
    stop,
  );
  expect(relations?.placement(parts)).toBe(true);
  expect(
    relations?.placement(new Map(parts).set("left", place("left", 200, 100))),
  ).toBe(false);
  expect(
    relations?.placement(
      new Map(parts).set("output", place("output", 100, 200)),
    ),
  ).toBe(false);
  expect(
    relations?.placement(
      new Map(parts).set("output", place("output", 300, 200)),
    ),
  ).toBe(true);
});

it("follows a matched pair to unique control loads even when the next branches are asymmetric", () => {
  const ir = compile(
    circuit(
      {
        x: "nmos",
        y: "nmos",
        u: "pmos",
        v: "pmos",
        r: "resistor",
        z: "pmos",
        g: "ground",
        p: "vdd-port",
      },
      {
        VDD: ["p.P", "u.S", "v.S", "z.S", "r.1"],
        GND: ["g.0", "x.S", "y.S"],
        left: ["x.G"],
        right: ["y.G"],
        out1: ["x.D", "u.G"],
        out2: ["y.D", "v.G"],
        a: ["u.D", "r.2"],
        b: ["v.D"],
        other: ["z.D"],
      },
    ),
  );
  const at = (id: string, x: number, y: number) => {
    const device = ir.instances.get(id);
    const part =
      device &&
      makePart(device, { position: { x, y }, rotation: 0, mirror: "none" });
    if (!part) throw new Error("Missing device");
    return part;
  };
  const parts = new Map([
    ["x", at("x", 100, 260)],
    ["y", at("y", 400, 260)],
    ["u", at("u", 200, 100)],
    ["v", at("v", 500, 140)],
    ["z", at("z", 100, 0)],
  ]);
  const pin = (id: string, name: string) => {
    const contact = parts.get(id)?.pins.get(name);
    if (!contact) throw new Error("Missing contact");
    return contact;
  };
  function links(mode: "separate" | "rail" | "shared" | "fanout" | "alias") {
    const nets = new Map(ir.nets);
    const a = nets.get("out1"),
      b = nets.get("out2");
    if (!a || !b) throw new Error("Missing signal");
    const fanout = mode === "fanout";
    const terminals = fanout
      ? [...a.terminals, { instanceId: "z", pinName: "G", role: "gate" }]
      : a.terminals;
    nets.set("out1", { ...a, terminals, isRail: mode === "rail" });
    if (mode === "shared")
      nets.set("out2", { ...b, logicalNetId: a.logicalNetId });
    if (mode === "alias") {
      const other = nets.get("other");
      if (!other) throw new Error("No second tree");
      nets.set("other", {
        ...other,
        logicalNetId: a.logicalNetId,
        terminals: [
          ...other.terminals,
          { instanceId: "z", pinName: "G", role: "gate" },
        ],
      });
    }
    // Isolate the one-hop rule from any pairing of the receivers by the compiler.
    const local: typeof ir = {
      ...ir,
      nets,
      stages: [],
      mirrorGroups: [],
      flowPairs: [],
      groups: [{ id: "inputs", kind: "matched-pair", members: ["x", "y"] }],
    };
    const tap = { x: pin("x", "D").x, y: pin("u", "G").y };
    const graph = connect(local, parts, [
      {
        netId: "out1",
        polylines: fanout
          ? [
              [pin("x", "D"), tap],
              [tap, pin("u", "G")],
              [tap, { x: tap.x, y: pin("z", "G").y }, pin("z", "G")],
            ]
          : [[pin("x", "D"), tap, pin("u", "G")]],
        junctions: fanout ? [tap] : [],
        octilinear: [],
      },
      {
        netId: "out2",
        polylines: [
          [
            pin("y", "D"),
            { x: pin("y", "D").x, y: pin("v", "G").y },
            pin("v", "G"),
          ],
        ],
        junctions: [],
        octilinear: [],
      },
    ]);
    if (!graph) throw new Error("No graph");
    return functionalRelations(local, graph, resolver, stop);
  }
  const branches = links("separate");
  expect(branches?.pairs).toHaveLength(2);
  const further = new Map(parts).set("v", at("v", 500, 200));
  const aligned = new Map(parts).set("v", at("v", 500, 100));
  expect(branches?.placement(parts)).toBe(true);
  expect(branches?.placement(further)).toBe(false);
  expect(branches?.placement(aligned)).toBe(true);
  for (const mode of ["rail", "shared", "fanout", "alias"] as const) {
    const unrelated = links(mode);
    expect(unrelated?.pairs).toHaveLength(1);
    expect(unrelated?.placement(further)).toBe(true);
  }
});

it("splits an opening batch if a cross-coupled crossing leaves its exempt zone", () => {
  const ir = compile(
    circuit(
      { l: "nmos", r: "nmos", ref: "ground", l0: "resistor", l1: "capacitor" },
      {
        a: ["l.G", "r.D"],
        b: ["r.G", "l.D"],
        GND: ["ref.0", "l1.2", "r.S"],
        linkl0: ["l.S", "l0.1"],
        linkl1: ["l0.2", "l1.1"],
      },
    ),
  );
  const guide = routeLayoutV2(
    ir,
    {
      tag: "cross-coupled",
      placements: new Map<string, Placement>([
        ["l", { position: { x: 20, y: 20 }, rotation: 0, mirror: "none" }],
        [
          "r",
          { position: { x: 120, y: 20 }, rotation: 0, mirror: "horizontal" },
        ],
        ["l0", { position: { x: 190, y: 20 }, rotation: 180, mirror: "none" }],
        ["l1", { position: { x: 260, y: 40 }, rotation: 0, mirror: "none" }],
        ["ref", { position: { x: 260, y: 100 }, rotation: 0, mirror: "none" }],
      ]),
      addedMarkers: [],
      reservedLabelBoxes: [],
      proxyEnergy: 0,
    },
    resolver,
    options,
  );
  expect(guide.crossings).toBe(0);
  const graph = guideGraph(ir, guide);
  if (!graph) throw new Error("Missing guide");
  expect(measure(ir, graph).crossings).toBeGreaterThan(guide.crossings);

  // Pass the real proposals and the real decisions through unchanged.
  // A later sweep can hide an incorrectly accepted opening batch.
  const opening: { crossings: number; accepted: boolean }[] = [];
  const generate = search.initialLayouts;
  const observe = vi
    .spyOn(search, "initialLayouts")
    .mockImplementation(function* (
      ...args: Parameters<typeof generate>
    ): search.LayoutSearch {
      const steps = generate(...args);
      let step = steps.next();
      while (!step.done) {
        const accepted = yield step.value;
        opening.push({ crossings: step.value.crossings, accepted });
        step = steps.next(accepted);
      }
    });
  try {
    const [winner] =
      prepareBranchesV2(ir, guide, resolver, options, stop) ?? [];
    expect(opening[0]?.crossings).toBeGreaterThan(guide.crossings);
    expect(opening[0]?.accepted).toBe(false);
    expect(winner?.crossings).toBe(guide.crossings);
    expect(winner?.bends).toBeLessThan(guide.bends);
  } finally {
    observe.mockRestore();
  }
});

it("keeps alternative placements of the same feedback branch after a rejected batch", () => {
  const { ir, guide, graph } = guideOf(feedbackStage());
  const related = functionalRelations(ir, graph, resolver, stop);
  if (!related) throw new Error("Missing branch constraints");
  const prior = structuredClone(guide);
  let cancelled = false;
  const layouts = search.initialLayouts(
    ir,
    graph,
    guide.candidate,
    resolver,
    () => cancelled,
    undefined,
    { goal: "branches", related },
  );
  const first = layouts.next();
  const next = layouts.next(false);
  if (first.done || next.done) throw new Error("Expected another placement");
  const changed = (proposed: typeof guide) =>
    [...proposed.candidate.placements]
      .flatMap(([id, loc]) => {
        const at = guide.candidate.placements.get(id);
        return at &&
          (at.position.x !== loc.position.x ||
            at.position.y !== loc.position.y ||
            at.rotation !== loc.rotation ||
            at.mirror !== loc.mirror)
          ? [id]
          : [];
      })
      .sort();
  expect(changed(first.value)).toEqual(["capacitor", "tap"]);
  expect(changed(next.value)).toEqual(changed(first.value));
  expect(next.value.candidate.placements).not.toEqual(
    first.value.candidate.placements,
  );
  expect(next.value.bends).toBeLessThan(guide.bends);
  expect(next.value.wireLength).toBeLessThanOrEqual(guide.wireLength);
  expect(next.value.crossings).toBeLessThanOrEqual(guide.crossings);
  cancelled = true;
  expect(layouts.next(false).done).toBe(true);
  expect(guide).toEqual(prior);
});

it.each([
  ["nmos", "G", "D", "S"],
  ["npn", "B", "C", "E"],
] as const)(
  "can reverse the control side of a %s without moving the conducting terminals",
  (symbol, gate, drain, source) => {
    const { ir, guide, graph } = guideOf(
      circuit(
        {
          input: "port",
          stage: symbol,
          load: "resistor",
          supply: "vdd-port",
          ref: "ground",
        },
        {
          IN: ["input.P", "stage." + gate],
          GND: ["ref.0", "stage." + source],
          VDD: ["supply.P", "load.1"],
          out: ["load.2", "stage." + drain],
        },
      ),
    );
    const original = graph.parts.get("stage");
    const before = original?.pins.get(gate);
    const related = functionalRelations(ir, graph, resolver, stop);
    if (!related || !original || !before?.outward.x)
      throw new Error("Missing control contact");
    const moves = jointPlacements(
      ir,
      measure(ir, graph),
      symmetry(ir, resolver),
      constraints(ir, graph, guide.candidate, resolver),
      related,
      stop,
    );
    for (const { move } of moves) {
      const [change] = move;
      if (
        move.length !== 1 ||
        !change ||
        !("id" in change) ||
        change.id !== "stage"
      )
        continue;
      const part = makePart(original.instance, change.at);
      const control = part?.pins.get(gate);
      if (!part || control?.outward.x !== -before.outward.x) continue;
      if (control.y !== before.y) continue;
      if (part.pins.get(drain)?.x !== original.pins.get(drain)?.x) continue;
      expect(part.pins.get(drain)).toEqual(original.pins.get(drain));
      expect(part.pins.get(source)).toEqual(original.pins.get(source));
      expect(control.x).not.toEqual(before.x);
      return;
    }
    throw new Error("Missing reflection about the conduction line");
  },
);

it("reflects horizontal channels on one control together without moving either conduction path", () => {
  const ir = compile(
    circuit(
      {
        l: "nmos",
        r: "nmos",
        across: "nmos",
        shunt: "nmos",
        g: "ground",
        a: "resistor",
        b: "resistor",
        p: "vdd-port",
      },
      {
        first: ["l.D", "across.D", "shunt.D", "a.2"],
        second: ["r.D", "across.S", "shunt.S", "b.2"],
        vdd: ["p.P", "a.1", "b.1"],
        gnd: ["l.S", "r.S", "g.0"],
        left: ["l.G"],
        right: ["r.G"],
        enable: ["across.G", "shunt.G"],
      },
    ),
  );
  const seed = generatePlacementCandidatesV2(ir, options)[0];
  if (!seed) throw new Error("No guide");
  const controls = ["across", "shunt"];
  for (const [i, id] of controls.entries()) {
    seed.placements.set(id, {
      position: { x: -80, y: 50 + 100 * i },
      rotation: 90,
      mirror: i ? "none" : "horizontal",
    });
  }
  const guide = routeLayoutV2(ir, seed, resolver, options);
  const graph = guideGraph(ir, guide);
  if (!graph) throw new Error("Missing lateral channels");
  const related = functionalRelations(ir, graph, resolver, stop);
  if (!related) throw new Error("Missing control relationship");
  const moves = jointPlacements(
    ir,
    measure(ir, graph),
    symmetry(ir, resolver),
    constraints(ir, graph, seed, resolver),
    related,
    stop,
  );
  for (const { move } of moves) {
    if (move.length !== controls.length) continue;
    const reflected = controls.every((id) => {
      const change = move.find((m) => "id" in m && m.id === id);
      const before = graph.parts.get(id);
      if (!change || !("id" in change) || !before) return false;
      const after = makePart(before.instance, change.at);
      const pin = before.pins.get("G");
      const other = after?.pins.get("G");
      if (!after || !pin?.outward.y || other?.outward.y !== -pin.outward.y)
        return false;
      return ["D", "S"].every((name) => {
        const a = before.pins.get(name),
          b = after.pins.get(name);
        return (
          a &&
          b &&
          a.x === b.x &&
          a.y === b.y &&
          a.outward.x === b.outward.x &&
          a.outward.y === b.outward.y
        );
      });
    });
    if (reflected) return;
  }
  throw new Error("No coordinated fixed-contact reflection");
});

it("keeps the left-to-right order of level controls within a shared bias row", () => {
  const ir = compile(
    circuit(
      {
        g: "ground",
        rail: "vdd-port",
        current: "current-source",
        ref: "nmos",
        left: "nmos",
        right: "nmos",
        x: "resistor",
        y: "resistor",
      },
      {
        VDD: ["rail.P", "current.+", "x.1", "y.1"],
        GND: ["g.0", "ref.S", "left.S", "right.S"],
        control: ["current.-", "ref.D", "ref.G", "left.G", "right.G"],
        a: ["left.D", "x.2"],
        b: ["right.D", "y.2"],
      },
    ),
  );
  const at = (id: string, x: number, y = 100) => {
    const p = makePart(ir.instances.get(id)!, {
      position: { x, y },
      rotation: 0,
      mirror: "none",
    });
    if (!p) throw new Error("Missing control contact");
    return p;
  };
  const parts = new Map(
    ["ref", "left", "right"].map((id, i) => [id, at(id, 100 * (i + 1))]),
  );
  const graph = connect(ir, parts, []);
  if (!graph) throw new Error("No graph");
  const related = functionalRelations(ir, graph, resolver, stop);
  expect(related?.pairs).toHaveLength(3);
  expect(related?.placement(parts)).toBe(true);
  expect(related?.placement(new Map(parts).set("left", at("left", 220)))).toBe(
    true,
  );
  expect(related?.placement(new Map(parts).set("left", at("left", 420)))).toBe(
    false,
  );
  // A branch on a separate row need not keep this horizontal order.
  const rows = new Map(parts).set("left", at("left", 200, 220));
  const staggered = connect(ir, rows, []);
  if (!staggered) throw new Error("No staggered graph");
  const separate = functionalRelations(ir, staggered, resolver, stop);
  expect(
    separate?.placement(new Map(rows).set("left", at("left", 420, 220))),
  ).toBe(true);
});

it("shortens an empty channel in a routed return without changing its turns or terminal partition", () => {
  const doc = feedbackStage();
  const { ir, guide } = guideOf(doc);
  const placements = new Map(guide.candidate.placements);
  const xs = [...placements.values()].map((p) => p.position.x);
  const middle = (Math.min(...xs) + Math.max(...xs)) / 2;
  for (const [id, at] of placements) {
    if (at.position.x > middle)
      placements.set(id, {
        ...at,
        position: { ...at.position, x: at.position.x + 18 * ir.grid },
      });
  }
  const seed = { ...guide.candidate, placements };
  const routed = routeLayoutV2(ir, seed, resolver, options);
  const output = emitAndPolishLayoutV2(ir, routed, resolver, options);
  if (!output?.gate0.ok) throw new Error("Expected a connected return");
  const prior = { result: output.result, final: output.finalDocument };
  const original = structuredClone(prior);
  for (const o of [
    {
      ...options,
      search: { ...options.search, deadline: Date.now() + 100000 },
    },
    { ...options, search: { ...options.search, evaluations: 1 } },
    { ...options, fixedInstanceIds: new Set(["driver"]) },
    { ...options, partition: { blocks: [] } },
  ]) {
    expect(finishBranchSpacingV2(ir, routed, prior, resolver, o, stop)).toBe(
      prior,
    );
  }
  let ticks = 0;
  expect(
    finishBranchSpacingV2(
      ir,
      routed,
      prior,
      resolver,
      options,
      () => ++ticks >= 10,
    ),
  ).toBe(prior);
  expect(ticks).toBeGreaterThanOrEqual(10);
  const next = finishBranchSpacingV2(
    ir,
    routed,
    prior,
    resolver,
    options,
    stop,
  );
  expect(next).not.toBe(prior);
  const tx = replayEdits(doc, resolver, next.result.edits);
  if (!tx.ok) throw new Error("Replay failed");
  expect(tx.document).toEqual(next.final);
  expect(checkGate0Integrity(doc, tx.document, resolver).ok).toBe(true);
  const before = computeEnergyV2(prior.final, resolver);
  const after = computeEnergyV2(next.final, resolver);
  expect(after.details.wireLength).toBeLessThan(before.details.wireLength);
  expect(after.details.crossings).toBe(before.details.crossings);
  expect(after.details.visibleCorners).toBe(before.details.visibleCorners);
  expect(after.total).toBeLessThan(before.total);
  expect(prior).toEqual(original);
});

it("compares both prepared branch placements when the ordinary drawing is already straight", () => {
  const doc = circuit(
    { top: "vdd-port", load: "resistor", bottom: "ground" },
    { VDD: ["top.P", "load.1"], GND: ["load.2", "bottom.0"] },
  );
  const ir = compile(doc);
  const base = generatePlacementCandidatesV2(ir, options)[0];
  if (!base) throw new Error("Missing placement");
  const route = (spacing: number, offset = 0) => {
    const placements = new Map(base.placements);
    for (const [index, id] of ["top", "load", "bottom"].entries()) {
      placements.set(id, {
        position: { x: index === 1 ? offset : 0, y: index * spacing },
        rotation: 0,
        mirror: "none",
      });
    }
    return routeLayoutV2(ir, { ...base, placements }, resolver, options);
  };
  const guide = route(200, 80);
  expect(guide.bends).toBeGreaterThan(0);
  const intermediate = route(150);
  const shorter = route(100);
  const initial = emitAndPolishLayoutV2(ir, route(200), resolver, options);
  if (!initial?.gate0.ok) throw new Error("Missing original drawing");
  const original = { final: initial.finalDocument, result: initial.result };
  const before = computeEnergyV2(original.final, resolver);
  expect(before.details.visibleCorners).toBe(0);
  expect(before.details.crossings).toBe(0);
  const seen: (typeof guide)[] = [];
  const winner = topologyLayoutsV2(
    ir,
    guide,
    [],
    original,
    resolver,
    options,
    (trial, check) => {
      seen.push(trial);
      return emitAndPolishLayoutV2(ir, trial, resolver, options, [], check);
    },
    (emitted) => ({ final: emitted.finalDocument, result: emitted.result }),
    stop,
    undefined,
    [intermediate, shorter],
  );
  expect(seen).toEqual([intermediate, shorter]);
  const tx = replayEdits(doc, resolver, winner.result.edits);
  if (!tx.ok) throw new Error("Failed to replay");
  expect(tx.document).toEqual(winner.final);
  expect(checkGate0Integrity(doc, winner.final, resolver).ok).toBe(true);
  const after = computeEnergyV2(winner.final, resolver);
  expect(after.details.visibleCorners).toBe(0);
  expect(after.details.crossings).toBe(0);
  expect(after.details.wireLength).toBeLessThan(before.details.wireLength);
  expect(after.total).toBeLessThan(before.total);
});

it.each(["driver", "load"] as const)(
  "does not treat a diode-connected %s as a one-way connection",
  (which) => {
    const inputs = which === "driver",
      outputs = which === "load";
    const { ir, graph } = guideOf(
      circuit(
        {
          x: "nmos",
          y: "nmos",
          u: "pmos",
          v: "pmos",
          g: "ground",
          p: "vdd-port",
        },
        {
          VDD: ["p.P", "u.S", "v.S"],
          GND: ["g.0", "x.S", "y.S"],
          a: ["x.D", "u.G", inputs ? "x.G" : "u.D"],
          b: ["y.D", "v.G", inputs ? "y.G" : "v.D"],
          ...(inputs ? { uout: ["u.D"], vout: ["v.D"] } : {}),
          ...(outputs ? { xin: ["x.G"], yin: ["y.G"] } : {}),
        },
      ),
    );
    const onlySources: typeof ir = {
      ...ir,
      stages: [],
      mirrorGroups: [],
      flowPairs: [],
      groups: [{ id: "inputs", kind: "matched-pair", members: ["x", "y"] }],
    };
    const related = functionalRelations(onlySources, graph, resolver, stop);
    expect(related?.pairs.map(({ a, b }) => [a.id, b.id])).toEqual([
      ["x", "y"],
    ]);
  },
);

it("visits both direct elbows before deciding whether to generate detours", () => {
  const a = { x: 0, y: 0 },
    b = { x: 80, y: 60 };
  const old = [a, { x: 20, y: 0 }, { x: 20, y: 60 }, b];
  let consulted = false;
  const choices = paths(a, b, [], 10, () => {
    consulted = true;
    return false;
  });
  expect(choices.next().value).toEqual([a, { x: 0, y: 60 }, b]);
  expect(choices.next().value).toEqual([a, { x: 80, y: 0 }, b]);
  expect(consulted).toBe(false);
  expect(choices.next().done).toBe(true);
  expect(consulted).toBe(true);
  // Pruning fresh corridors still permits the retained channel.
  const retained = [...paths(a, b, old, 10, () => false)];
  expect(retained).toHaveLength(3);
  expect(retained.at(-1)).toEqual(old);
  const expanded = [...paths(a, b, old, 10, () => true)];
  expect(expanded.length).toBeGreaterThan(retained.length);
  expect(expanded.at(-1)).toEqual(old);
});

it("compares physical pin groups independently of traversal order", () => {
  const pin = (instanceId: string, pinName = "S") => ({
    instanceId,
    pinName,
    role: "source",
  });
  const a = pin("pass"),
    b = pin("bias"),
    c = pin("load"),
    d = pin("reference");
  const e = pin("sink"),
    f = pin("return");
  const before = new Map([
    [
      "upper",
      [
        [a, b],
        [c, d],
      ],
    ],
    ["lower", [[e, f]]],
  ]);
  const after = structuredClone(
    new Map([
      ["lower", [[f, e]]],
      [
        "upper",
        [
          [d, c],
          [b, a],
        ],
      ],
    ]),
  );
  const snapshots = structuredClone([before, after]);
  expect(sameSupplyGroups(before, after)).toBe(true);
  expect([before, after]).toEqual(snapshots);
  expect(sameSupplyGroups(undefined, new Map())).toBe(true);
  expect(sameSupplyGroups(new Map(), undefined)).toBe(true);
  expect(sameSupplyGroups(undefined, before)).toBe(false);
  after.set("upper", [
    [a, c],
    [b, d],
  ]);
  expect(sameSupplyGroups(before, after)).toBe(false);
  after.set("upper", [[a, b, c, d]]);
  expect(sameSupplyGroups(before, after)).toBe(false);
  after.delete("upper");
  after.set("other", [
    [a, b],
    [c, d],
  ]);
  expect(sameSupplyGroups(before, after)).toBe(false);
  const group = (p: typeof a) => new Map([["rail", [[p]]]]);
  expect(
    sameSupplyGroups(group(pin("arm:x", "y")), group(pin("arm", "x:y"))),
  ).toBe(false);
});
