import { createEmptyProject } from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { expect, it } from "vitest";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import { connect, makePart, type Part } from "../src/v2/topology-graph.js";
import { functionalRelations } from "../src/v2/functional-relations.js";
import { measure } from "../src/v2/topology-cost.js";
import { movedParts, routes } from "../src/v2/topology-routes.js";
import { initialColumns, columnPlacements } from "../src/v2/intent-columns.js";
import { generatePlacementCandidatesV2 } from "../src/v2/parametric-placer.js";
import { circuit } from "./document-fixture.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("test", "Test"),
  builtInSymbols,
);

function fixture(
  symbols: Record<string, string>,
  nets: Record<string, string[]>,
) {
  const ir = compileCircuitV2(circuit(symbols, nets), resolver, {
    engine: "v2",
  });
  if ("error" in ir) throw new Error(ir.error.message);
  const part = (id: string, x: number, y: number, rotation: 0 | 90 = 0) => {
    const p = makePart(ir.instances.get(id)!, {
      position: { x, y },
      rotation,
      mirror: "none",
    });
    if (!p) throw new Error("No pose");
    return p;
  };
  const protect = (
    parts: Map<string, Part>,
    junction?: { x: number; y: number },
    retainSpan = false,
  ) => {
    const pins = ir.nets
      .get("signal")!
      .terminals.map((t) => parts.get(t.instanceId)!.pins.get(t.pinName)!);
    const graph = connect(ir, parts, [
      {
        netId: "signal",
        octilinear: [],
        junctions: junction ? [junction] : [],
        polylines: junction
          ? pins.map((p) => [p, junction])
          : pins.length === 2 &&
              pins[0] &&
              pins[1] &&
              pins[0].x !== pins[1].x &&
              pins[0].y !== pins[1].y
            ? [[pins[0], { x: pins[0].x, y: pins[1].y }, pins[1]]]
            : [pins],
      },
    ]);
    if (!graph) throw new Error("No connected tree");
    const group = functionalRelations(
      ir,
      graph,
      resolver,
      () => false,
      retainSpan ? "intent" : "checked",
    );
    if (!group) throw new Error("No constraints");
    expect(group.placement(parts)).toBe(true);
    return group.placement;
  };
  return { ir, part, protect };
}

it.each(["capacitor", "resistor"])(
  "retains the axis of a tapped %s pair even when an offset would shorten the tap",
  (kind) => {
    const { part, protect } = fixture(
      { u: kind, v: kind, load: "nmos", zero: "ground" },
      {
        signal: ["v.1", "load.G", "u.2"],
        side: ["u.1", "load.D"],
        GND: ["zero.0", "v.2", "load.S"],
      },
    );
    const parts = new Map([
      ["u", part("u", 100, 100)],
      ["v", part("v", 100, 260)],
      ["load", part("load", 220, 180)],
    ]);
    const accepts = protect(parts, { x: 100, y: 180 });
    expect(accepts(new Map(parts).set("v", part("v", 130, 200)))).toBe(false);
    expect(accepts(new Map(parts).set("v", part("v", 100, 200)))).toBe(true);
    // Rigid translation preserves the relationship.
    expect(
      accepts(
        new Map(parts)
          .set("u", part("u", 120, 100))
          .set("v", part("v", 120, 260)),
      ),
    ).toBe(true);
  },
);

it("does not pull the middle of an unbranched series link apart", () => {
  const { part, protect } = fixture(
    { u: "resistor", v: "capacitor", m: "nmos", zero: "ground" },
    {
      signal: ["u.2", "v.1"],
      drive: ["u.1", "m.G"],
      sense: ["v.2", "m.D"],
      GND: ["zero.0", "m.S"],
    },
  );
  const parts = new Map([
    ["u", part("u", 100, 100)],
    ["v", part("v", 100, 180)],
  ]);
  const accepts = protect(parts);
  expect(accepts(new Map(parts).set("v", part("v", 100, 300)))).toBe(false);
});

it.each([true, false])(
  "distinguishes sharing one driven terminal from sharing both load terminals (same return %s)",
  (same) => {
    const { part, protect } = fixture(
      { cap: "capacitor", sw: "nmos", zero: "ground", tail: "resistor" },
      {
        signal: ["cap.1", "sw.D"],
        GND: ["zero.0", "cap.2", "tail.2", ...(same ? ["sw.S"] : [])],
        other: ["tail.1", ...(!same ? ["sw.S"] : [])],
        ctl: ["sw.G"],
      },
    );
    const parts = new Map([
      ["cap", part("cap", 100, 100)],
      ["sw", part("sw", 170, 100)],
    ]);
    const a = parts.get("cap")!.pins.get("1")!,
      b = parts.get("sw")!.pins.get("D")!;
    const accepts = protect(parts);
    expect(a.y).toBe(b.y);
    expect(accepts(new Map(parts).set("sw", part("sw", 600, 100)))).toBe(!same);
  },
);

// A CMOS output may carry a passive load in addition to the two drains.
// The pin alignment, not equality of symbol origins, forms the column.
it("keeps the common output column of complementary channels on opposite rails", () => {
  const { part, protect } = fixture(
    { up: "pmos", down: "nmos", ground: "ground", supply: "vdd-port" },
    {
      VDD: ["up.S", "supply.P"],
      GND: ["down.S", "ground.0"],
      signal: ["up.D", "down.D"],
      a: ["up.G"],
      b: ["down.G"],
    },
  );
  const parts = new Map([
    ["up", part("up", 100, 100)],
    ["down", part("down", 100, 240)],
  ]);
  expect(parts.get("up")!.pins.get("D")!.x).toBe(
    parts.get("down")!.pins.get("D")!.x,
  );
  // A shorter tree must not spread two already staggered drains further apart.
  const shifted = new Map(parts).set("down", part("down", 130, 240));
  const restore = protect(shifted, undefined, true);
  expect(restore(new Map(parts).set("down", part("down", 160, 190)))).toBe(
    false,
  );
  expect(restore(new Map(parts).set("down", part("down", 120, 190)))).toBe(
    true,
  );
  const spanning = protect(parts, undefined, true);
  expect(spanning(new Map(parts).set("down", part("down", 100, 280)))).toBe(
    false,
  );
  expect(spanning(new Map(parts).set("down", part("down", 100, 180)))).toBe(
    true,
  );
  const accepts = protect(parts);
  expect(accepts(new Map(parts).set("down", part("down", 100, 180)))).toBe(
    true,
  );
  expect(accepts(new Map(parts).set("down", part("down", 130, 180)))).toBe(
    false,
  );
});

it("allows rotation of an entire tapped branch when the tap drives a gate", () => {
  const { part, protect } = fixture(
    { a: "resistor", b: "resistor", p: "nmos", lo: "ground", hi: "vdd-port" },
    {
      signal: ["a.2", "b.1", "p.G"],
      GND: ["lo.0", "b.2", "p.S"],
      VDD: ["a.1", "hi.P"],
      drain: ["p.D"],
    },
  );
  const parts = new Map([
    ["a", part("a", 100, 100)],
    ["b", part("b", 100, 260)],
    ["p", part("p", 250, 180)],
  ]);
  const accepts = protect(parts, { x: 100, y: 180 });
  const turned = part("a", 100, 100, 90);
  const x = 100 + 100 * turned.pins.get("2")!.outward.x;
  const next = new Map(parts).set("a", turned).set("b", part("b", x, 100, 90));
  expect(accepts(next)).toBe(true);
});

it("does not infer a direct series link from unlike loads with an extra tap", () => {
  const { part, protect } = fixture(
    { u: "resistor", v: "capacitor", load: "nmos", zero: "ground" },
    {
      signal: ["v.1", "load.G", "u.2"],
      side: ["u.1", "load.D"],
      GND: ["zero.0", "v.2", "load.S"],
    },
  );
  const parts = new Map([
    ["u", part("u", 100, 100)],
    ["v", part("v", 100, 260)],
    ["load", part("load", 220, 180)],
  ]);
  const accepts = protect(parts, { x: 100, y: 180 });
  expect(accepts(new Map(parts).set("v", part("v", 260, 260)))).toBe(true);
});

it("keeps both ends of aligned parallel loads level, including across local ground markers", () => {
  const { part, protect } = fixture(
    { a: "resistor", b: "capacitor", left: "ground", right: "ground" },
    { signal: ["a.1", "b.1"], GND: ["a.2", "left.0", "b.2", "right.0"] },
  );
  const parts = new Map([
    ["a", part("a", 100, 100)],
    ["b", part("b", 260, 100)],
  ]);
  const accepts = protect(parts);
  expect(accepts(new Map(parts).set("b", part("b", 180, 140)))).toBe(false);
  expect(accepts(new Map(parts).set("b", part("b", 180, 100)))).toBe(true);
});

it("finds a return and parallel loads before routing without changing the initial placements", () => {
  const doc = circuit(
    {
      p: "vdd-port",
      n: "ground",
      input: "port",
      stage: "nmos",
      feedback: "capacitor",
      a: "capacitor",
      b: "resistor",
      bias: "resistor",
    },
    {
      power: ["p.P", "a.1", "b.1", "bias.1"],
      common: ["n.0", "stage.S"],
      drive: ["input.P", "stage.G", "feedback.2", "bias.2"],
      output: ["stage.D", "feedback.1", "a.2", "b.2"],
    },
  );
  const options = {
    engine: "v2" as const,
    search: { evaluations: 2, seed: 1 },
  };
  const ir = compileCircuitV2(doc, resolver, options);
  if ("error" in ir) throw new Error(ir.error.message);
  const seeds = generatePlacementCandidatesV2(ir, options);
  const before = structuredClone(seeds);
  const plans = initialColumns(ir, seeds, options);
  expect(plans).toContainEqual(
    expect.objectContaining({
      bridge: "feedback",
      owner: "stage",
      near: "2",
      far: "1",
    }),
  );
  const banks = plans.flatMap((p) =>
    "bank" in p ? [p.bank.map((i) => i.id).sort()] : [],
  );
  expect(banks.length).toBeGreaterThan(0);
  for (const members of banks) expect(members).toEqual(["a", "b"]);
  expect(initialColumns(ir, seeds, options)).toEqual(plans);
  for (const disabled of [
    { ...options, search: { ...options.search, evaluations: 1 } },
    { ...options, search: { ...options.search, deadline: Date.now() + 10000 } },
    { ...options, search: { ...options.search, signal: AbortSignal.abort() } },
    { ...options, fixedInstanceIds: new Set(["stage"]) },
    { ...options, partition: { blocks: [] } },
  ])
    expect(initialColumns(ir, seeds, disabled)).toEqual([]);
  expect(seeds).toEqual(before);
});

function localReturn(
  side: "input" | "output",
  shunt = false,
  peer?: "other" | "shared",
) {
  const separate = peer === "other";
  const shared = peer === "shared";
  const driven = side === "output";
  const { part, protect } = fixture(
    {
      stage: "opamp",
      first: driven ? "capacitor" : "resistor",
      second: driven ? "resistor" : "capacitor",
      load: driven ? "capacitor" : "resistor",
      ground: "ground",
      input: "port",
      output: "port",
      ...(peer ? { next: "opamp" } : {}),
    },
    {
      signal: driven
        ? ["first.1", "stage.OUT", "load.1", ...(shared ? ["next.OUT"] : [])]
        : ["first.1", "stage.IN-", "load.1"],
      middle: ["first.2", "second.1"],
      across: [
        "second.2",
        (separate ? "next" : "stage") + (driven ? ".IN-" : ".OUT"),
        "output.P",
        ...(shared ? ["next.IN-"] : []),
      ],
      GND: [
        "ground.0",
        "stage.IN+",
        ...(shared ? ["next.IN+"] : []),
        ...(shunt ? ["load.2"] : []),
      ],
      source: ["input.P", ...(shunt ? [] : ["load.2"])],
      ...(separate
        ? {
            free: ["next.IN+"],
            far: [driven ? "stage.IN-" : "stage.OUT"],
            other: [driven ? "next.OUT" : "next.IN-"],
          }
        : {}),
    },
  );
  const parts = new Map([
    ["stage", part("stage", driven ? 0 : 200, 100)],
    ["first", part("first", 80, 160)],
    ["second", part("second", 80, 240)],
    ["load", part("load", 140, 160)],
  ]);
  if (shared) parts.set("next", part("next", -80, 40));
  const accepts = protect(parts, { x: 110, y: 100 });
  return accepts(new Map(parts).set("load", part("load", 220, 160)));
}

it("does not tie a staggered input arm to the end of a local return", () => {
  expect(localReturn("input")).toBe(true);
  expect(localReturn("input", true)).toBe(false);
});

it("can separate a shunt at a driven output from a staggered return", () => {
  expect(localReturn("output", true)).toBe(true);
  expect(localReturn("output", true, "other")).toBe(false);
});

it("leaves a return shared by two blocks ambiguous", () => {
  expect(localReturn("output", true, "shared")).toBe(false);
});

it("opens a direct drive path by moving the intervening series column as a unit", () => {
  const { ir, part } = fixture(
    { first: "nmos", next: "nmos", hi: "resistor", lo: "resistor" },
    {
      signal: ["first.D", "next.G"],
      series: ["hi.2", "lo.1"],
    },
  );
  const parts = new Map([
    ["first", part("first", 0, 20)],
    ["next", part("next", 220, 0)],
    ["hi", part("hi", 80, 0)],
    ["lo", part("lo", 80, 90)],
  ]);
  const graph = connect(ir, parts, [
    {
      netId: "series",
      octilinear: [],
      junctions: [],
      polylines: [
        [
          { x: 80, y: 20 },
          { x: 80, y: 70 },
        ],
      ],
    },
    {
      netId: "signal",
      octilinear: [],
      junctions: [],
      polylines: [
        [
          { x: 10, y: 0 },
          { x: 10, y: -40 },
          { x: 160, y: -40 },
          { x: 160, y: 0 },
          { x: 200, y: 0 },
        ],
      ],
    },
  ]);
  if (!graph) throw new Error("Missing graph");
  const options = {
    engine: "v2" as const,
    search: { evaluations: 2, seed: 1 },
  };
  const [seed] = generatePlacementCandidatesV2(ir, options);
  if (!seed) throw new Error("Missing initial candidate");
  const placements = new Map([...parts].map(([id, p]) => [id, p.at]));
  const before = structuredClone(placements);
  const starts = initialColumns(ir, [{ ...seed, placements }], options);
  const state = measure(ir, graph);
  const stop = () => false;
  const clears = [...columnPlacements(graph, starts, stop)].some((move) => {
    const change = movedParts(ir, state, move, true);
    if (
      !change ||
      !change.changed.has("next") ||
      !change.changed.has("hi") ||
      !change.changed.has("lo")
    )
      return false;
    const top = change.parts.get("hi")!.at.position;
    const bottom = change.parts.get("lo")!.at.position;
    if (top.x !== bottom.x || bottom.y - top.y !== 90) return false;
    return [...routes(ir, state, change, stop, "explore", true)].some((trial) =>
      trial.trees.every(
        (t) => t.polylines.length === 1 && t.polylines[0]?.length === 2,
      ),
    );
  });
  expect(clears).toBe(true);
  expect(placements).toEqual(before);
  expect([...columnPlacements(graph, starts, () => true)]).toEqual([]);
});

it.each([false, true])(
  "checks both drain axes when an output route is reversed (%s)",
  (reversed) => {
    const d = circuit(
      { up: "pmos", down: "nmos", ground: "ground", supply: "vdd-port" },
      {
        VDD: ["up.S", "supply.P"],
        GND: ["down.S", "ground.0"],
        signal: ["up.D", "down.D"],
        a: ["up.G"],
        b: ["down.G"],
      },
    );
    // A free rail-connected channel is normally upright. Use a fixed
    // lateral device to exercise the guard with perpendicular contacts.
    const fixed = {
      position: { x: 210, y: 260 },
      rotation: 270 as const,
      mirror: "none" as const,
    };
    d.instances.find((v) => v.id === "down")!.placement = fixed;
    const ir = compileCircuitV2(d, resolver, {
      engine: "v2",
      fixedInstanceIds: new Set(["down"]),
    });
    if ("error" in ir) throw new Error(ir.error.message);
    const down = makePart(ir.instances.get("down")!, fixed)!;
    const device = ir.instances.get("up")!;
    const at = (x: number, y: number) =>
      new Map([
        [
          "up",
          makePart(device, {
            position: { x, y },
            rotation: 0,
            mirror: "none",
          })!,
        ],
        ["down", down],
      ]);
    const before = at(100, 100);
    const a = before.get("up")!.pins.get("D")!,
      b = down.pins.get("D")!;
    const line = [a, { x: a.x, y: b.y }, b];
    const graph = connect(ir, before, [
      {
        netId: "signal",
        polylines: [reversed ? line.reverse() : line],
        junctions: [],
        octilinear: [],
      },
    ]);
    if (!graph) throw new Error("No output branch");
    const related = functionalRelations(
      ir,
      graph,
      resolver,
      () => false,
      "intent",
    );
    if (!related) throw new Error("No output comparison");
    const keep = related.placement;
    expect(keep(before)).toBe(true);
    // Both of the first moves shorten the span but widen one offset.
    expect([keep(at(70, 150)), keep(at(160, 70)), keep(at(140, 150))]).toEqual([
      false,
      false,
      true,
    ]);
  },
);
