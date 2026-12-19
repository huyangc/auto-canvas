import { resolveDraftingObjectGeometry } from "@icm/derived";
import {
  createEmptyProject,
  routeEnd,
  createRoutePath,
  type Instance,
  type SchematicDocument,
} from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { expect, it } from "vitest";
import {
  computeEnergyV2,
  compareEnergyV2,
  checkGate0Integrity,
} from "../src/index.js";
import { parallelWireClearance } from "../src/parallel-wire-clearance.js";
import { preferOriginalDrawing } from "../src/drawing-guards.js";
import { preserveNotes } from "../src/v2/topology-notes.js";
import { finishIntentV2 } from "../src/v2/topology.js";
import { feedback } from "../src/v2/topology-graph.js";
import { feedbackLimit } from "../src/v2/functional-relations.js";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import { generatePlacementCandidatesV2 } from "../src/v2/parametric-placer.js";
import { routeLayoutV2 } from "../src/v2/pathfinder-router.js";
import { circuit } from "./document-fixture.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("test", "Test"),
  builtInSymbols,
);
type Position = [
  number,
  number,
  NonNullable<Instance["placement"]>["rotation"]?,
];
function place(doc: SchematicDocument, placements: Record<string, Position>) {
  for (const inst of doc.instances) {
    const [x, y, rotation = 0] = placements[inst.id]!;
    inst.placement = { position: { x, y }, rotation, mirror: "none" };
  }
}
function draw(doc: SchematicDocument, placements: Record<string, Position>) {
  place(doc, placements);
  return computeEnergyV2(doc, resolver);
}
function sampledPair(lower: Position, kind = "resistor") {
  return draw(
    circuit(
      {
        upper: kind,
        lower: kind,
        read: "nmos",
        reference: "ground",
        power: "vdd-port",
      },
      {
        divider: ["read.G", "upper.2", "lower.1"],
        high: ["power.P", "upper.1"],
        low: ["reference.0", "lower.2", "read.S"],
        result: ["read.D"],
      },
    ),
    {
      upper: [200, 100],
      lower,
      read: [350, 170],
      reference: [200, 340],
      power: [200, 30],
    },
  );
}
it("ranks a continuous tapped divider above two opposing but staggered elements", () => {
  const straight = sampledPair([200, 240]);
  const apart = sampledPair([60, 240]);
  expect(straight.details.splitDividers).toBe(0);
  expect(apart.details.splitDividers).toBe(1);
  expect(compareEnergyV2(straight, apart)).toBe(-1);
  expect(straight.total).toBeLessThan(apart.total);
});
it("does not call a channel tied to its own control a sensing input", () => {
  const score = draw(
    circuit(
      {
        a: "capacitor",
        b: "capacitor",
        wired: "nmos",
        reference: "ground",
        power: "vdd-port",
      },
      {
        join: ["a.2", "b.1", "wired.G", "wired.D"],
        high: ["power.P", "a.1"],
        low: ["reference.0", "b.2", "wired.S"],
      },
    ),
    {
      a: [200, 100],
      b: [90, 240],
      wired: [350, 160],
      reference: [90, 330],
      power: [200, 20],
    },
  );
  expect(score.details.splitDividers).toBe(0);
});

it("distinguishes a divider from two driven outputs sampled at a midpoint", () => {
  const score = draw(
    circuit(
      {
        a: "resistor",
        b: "resistor",
        read: "nmos",
        one: "nmos",
        two: "nmos",
        reference: "ground",
      },
      {
        sample: ["a.2", "b.1", "read.G"],
        left: ["one.D", "a.1"],
        right: ["two.D", "b.2"],
        ground: ["one.S", "two.S", "reference.0", "read.S"],
        v1: ["one.G"],
        v2: ["two.G"],
        bias: ["read.D"],
      },
    ),
    {
      a: [200, 100],
      b: [90, 240],
      read: [350, 160],
      reference: [90, 330],
      one: [150, 70],
      two: [60, 300],
    },
  );
  expect(score.details.splitDividers).toBe(0);
});
it("recognizes a tapped capacitor pair after both symbols turn sideways", () => {
  const result = (y: number) =>
    draw(
      circuit(
        { arm: "capacitor", mate: "capacitor", port: "opamp", zero: "ground" },
        {
          sample: ["arm.2", "mate.1", "port.IN-"],
          ref: ["port.IN+", "zero.0", "mate.2"],
          out: ["arm.1", "port.OUT"],
        },
      ),
      {
        arm: [220, 100, 90],
        mate: [100, y, 90],
        port: [320, 250],
        zero: [60, 260],
      },
    );
  const upright = result(100),
    split = result(200);
  expect([upright.details.splitDividers, split.details.splitDividers]).toEqual([
    0, 1,
  ]);
});

function outputPair(x: number, shared = false) {
  return draw(
    circuit(
      { up: "pmos", low: "nmos", supply: "vdd-port", zero: "ground" },
      {
        top: ["up.S", "supply.P"],
        bottom: ["low.S", "zero.0"],
        node: ["up.D", "low.D", ...(shared ? ["up.G"] : [])],
        ...(!shared ? { bias: ["up.G"] } : {}),
        drive: ["low.G"],
      },
    ),
    { up: [180, 90], low: [x, 250], zero: [x, 315], supply: [180, 20] },
  );
}
it("measures the continuity of a complementary output separately from gate heights", () => {
  const full = outputPair(180),
    split = outputPair(330);
  expect(full.details.splitOutputColumns).toBe(0);
  expect(split.details.splitOutputColumns).toBe(1);
  expect(outputPair(330, true).details.splitOutputColumns).toBe(0);
});

it("scores long internal returns separately from a compact series RC link", () => {
  const score = (x: number) =>
    draw(
      circuit(
        { r: "resistor", c: "capacitor", m: "nmos", zero: "ground" },
        {
          tap: ["r.2", "c.1"],
          input: ["r.1", "m.G"],
          output: ["m.D", "c.2"],
          low: ["zero.0", "m.S"],
        },
      ),
      { r: [160, 130], c: [x, 220], m: [340, 150], zero: [350, 300] },
    );
  expect(score(160).details.seriesSeparation).toBe(0);
  expect(score(580).details.seriesSeparation).toBeGreaterThan(0);
});

it("measures the spacing of parallel loads at both contacts, not every device sharing a supply", () => {
  function load(x: number, same: boolean) {
    return draw(
      circuit(
        { c: "capacitor", r: "resistor", d: "opamp", g: "ground" },
        {
          a: ["c.1", "d.OUT", ...(same ? ["r.1"] : [])],
          b: ["d.IN-", ...(!same ? ["r.1"] : [])],
          ref: ["g.0", "c.2", "r.2", "d.IN+"],
        },
      ),
      { c: [200, 120], r: [x, 120], g: [200, 290], d: [100, 120] },
    );
  }
  const compact = load(260, true),
    far = load(620, true);
  expect(far.details.parallelSeparation).toBeGreaterThan(
    compact.details.parallelSeparation,
  );
  expect(load(620, false).details.parallelSeparation).toBe(0);
});

it("pairs a shunt with a unique channel using both signal contacts exactly once", () => {
  const score = draw(
    circuit(
      { cap: "capacitor", shunt: "nmos" },
      {
        source: ["cap.2", "shunt.S"],
        load: ["cap.1", "shunt.D"],
        drive: ["shunt.G"],
      },
    ),
    { cap: [600, 150], shunt: [100, 150] },
  );
  expect(score.details.parallelSeparation).toBeGreaterThan(0.5);
  expect(score.details.parallelSeparation).toBeLessThan(1);
});

it("follows a block output to a single independent control, even with a compensation tap", () => {
  function drive(y: number, extra = false) {
    return draw(
      circuit(
        {
          driver: "opamp",
          gate: "pmos",
          sample: "nmos",
          cap: "capacitor",
          power: "vdd-port",
          g: "ground",
        },
        {
          signal: [
            "driver.OUT",
            "gate.G",
            "cap.1",
            ...(extra ? ["sample.G"] : []),
          ],
          result: ["gate.D", "cap.2", "sample.D"],
          reference: ["driver.IN-"],
          return: ["driver.IN+", ...(!extra ? ["sample.G"] : [])],
          hi: ["power.P", "gate.S"],
          lo: ["g.0", "sample.S"],
        },
      ),
      {
        driver: [140, 110],
        gate: [350, y],
        cap: [260, 220, 90],
        sample: [370, 360],
        power: [360, 35],
        g: [370, 440],
      },
    );
  }
  expect(drive(110).details.misalignedDrives).toBe(0);
  expect(drive(170).details.misalignedDrives).toBe(1);
  expect(drive(170, true).details.misalignedDrives).toBe(0);
});

it("does not mistake an actively driven junction for a voltage-sensing midpoint", () => {
  const e = draw(
    circuit(
      {
        a: "resistor",
        b: "resistor",
        drive: "opamp",
        c: "nmos",
        p: "vdd-port",
        g: "ground",
      },
      {
        read: ["a.2", "b.1", "c.G", "drive.OUT"],
        supply: ["a.1", "p.P"],
        zero: ["b.2", "g.0", "c.S"],
        drain: ["c.D", "drive.IN+"],
        input: ["drive.IN-"],
      },
    ),
    {
      a: [240, 100],
      b: [120, 240],
      drive: [70, 150],
      c: [340, 180],
      p: [240, 20],
      g: [120, 310],
    },
  );
  expect(e.details.splitDividers).toBe(0);
});

it("follows the actual conducting line between collinear output contacts", () => {
  function leg(via: boolean) {
    const d = circuit(
      { p: "pmos", n: "nmos", zero: "ground", power: "vdd-port" },
      {
        hi: ["power.P", "p.S"],
        lo: ["zero.0", "n.S"],
        junction: ["p.D", "n.D"],
        positive: ["p.G"],
        negative: ["n.G"],
      },
    );
    const a = { kind: "terminal" as const, instanceId: "p", pinName: "D" };
    const b = { kind: "terminal" as const, instanceId: "n", pinName: "D" };
    if (via) {
      d.routes.push(
        createRoutePath({
          id: "loop",
          netId: "junction",
          start: a,
          end: b,
          bends: [
            { x: 210, y: 150 },
            { x: 280, y: 150 },
            { x: 280, y: 220 },
            { x: 210, y: 220 },
          ],
          modes: ["manual", "manual", "manual", "manual", "manual"],
        }),
      );
    } else {
      const mid = { kind: "junction" as const, junctionId: "join" };
      d.junctions.push({
        id: "join",
        position: { x: 210, y: 190 },
        netId: "junction",
        role: "branch",
      });
      d.routes.push(
        createRoutePath({
          id: "first",
          netId: "junction",
          start: a,
          end: mid,
          bends: [],
          modes: ["manual"],
        }),
        createRoutePath({
          id: "second",
          netId: "junction",
          start: b,
          end: mid,
          bends: [],
          modes: ["manual"],
        }),
      );
    }
    return draw(d, {
      p: [200, 110],
      n: [200, 260],
      power: [210, 40],
      zero: [210, 320],
    });
  }
  expect(leg(false).details.splitOutputColumns).toBe(0);
  expect(leg(true).details.splitOutputColumns).toBe(1);
});

it("recognizes a control facing away from its drivers while excluding a return tied at the gate", () => {
  const sample = (side: "horizontal" | "none", tie = false) => {
    const d = circuit(
      {
        source: "nmos",
        sink: "pmos",
        load: "nmos",
        zero: "ground",
        supply: "vdd-port",
      },
      {
        in: ["source.G"],
        bias: ["sink.G"],
        drive: ["source.D", "sink.D", "load.G", ...(tie ? ["load.D"] : [])],
        low: ["zero.0", "source.S", "load.S"],
        high: ["supply.P", "sink.S"],
        ...(!tie ? { out: ["load.D"] } : {}),
      },
    );
    draw(d, {
      source: [100, 240],
      sink: [100, 100],
      load: [300, 170],
      zero: [110, 330],
      supply: [110, 30],
    });
    d.instances.find((i) => i.id === "load")!.placement!.mirror = side;
    return computeEnergyV2(d, resolver).details;
  };
  expect(sample("none").reverseControls).toBe(0);
  expect(sample("horizontal").reverseControls).toBe(1);
  expect(sample("horizontal", true).reverseControls).toBe(0);
});

it("accepts a coupling capacitor in line with a stage input and a shunt at their tap", () => {
  function pass(x: number, downstream = true) {
    const d = circuit(
      {
        series: "capacitor",
        shunt: "capacitor",
        drive: "opamp",
        amp: "nmos",
        zero: "ground",
      },
      {
        in: ["drive.IN+"],
        ref: ["drive.IN-", "zero.0", "amp.S", "shunt.2"],
        sense: ["series.2", "shunt.1", "amp.G"],
        signal: ["series.1", ...(downstream ? ["drive.OUT"] : ["amp.D"])],
        out: [downstream ? "amp.D" : "drive.OUT"],
      },
    );
    return draw(d, {
      series: [230, 150, 270],
      shunt: [300, 260],
      drive: [100, 150],
      amp: [x, 150],
      zero: [300, 340],
    }).details;
  }
  expect(pass(440).splitDividers).toBe(0);
  expect(pass(440, false).splitDividers).toBe(1);
});

it("distinguishes side-by-side loads from a compact pair with perpendicular axes", () => {
  function measure(cap: Position) {
    return draw(
      circuit(
        { r: "resistor", c: "capacitor", amp: "opamp", zero: "ground" },
        {
          z: ["r.1", "c.1", "amp.OUT"],
          input: ["amp.IN+"],
          low: ["r.2", "c.2", "zero.0", "amp.IN-"],
        },
      ),
      { r: [180, 190], c: cap, amp: [60, 120], zero: [210, 330] },
    ).details;
  }
  const vertical = measure([260, 190]),
    rotated = measure([260, 190, 90]);
  expect(vertical.misalignedLoads).toBe(0);
  expect(rotated.misalignedLoads).toBe(1);
});

it("measures a common source return relative to both members of the differential pair", () => {
  function tail(x: number, shared = false, extra = false) {
    return draw(
      circuit(
        {
          a: "nmos",
          b: "nmos",
          tail: "nmos",
          g: "ground",
          ...(extra ? { t2: "nmos" } : {}),
        },
        {
          left: ["a.D"],
          right: ["b.D"],
          source: ["a.S", "b.S", "tail.D", ...(extra ? ["t2.D"] : [])],
          ground: ["tail.S", "g.0", ...(extra ? ["t2.S"] : [])],
          bias: ["tail.G", ...(extra ? ["t2.G"] : [])],
          pos: ["a.G", ...(shared ? ["b.G"] : [])],
          ...(!shared ? { neg: ["b.G"] } : {}),
        },
      ),
      {
        a: [100, 100],
        b: [300, 100],
        tail: [x, 250],
        g: [x + 10, 350],
        t2: [320, 250],
      },
    ).details.tailOffset;
  }
  expect(tail(200)).toBe(0);
  expect(tail(240)).toBeGreaterThan(0);
  expect(tail(240)).toBeLessThan(tail(300));
  expect(tail(240, true)).toBe(0);
  expect(tail(240, false, true)).toBe(0);
});

it("follows an unbranched feed into a shunted input and stops at an active load", () => {
  function read(extra: boolean, fork?: "driver" | "entry") {
    const d = circuit(
      {
        src: "opamp",
        feed: "resistor",
        ac: "capacitor",
        shunt: "capacitor",
        load: "nmos",
        zero: "ground",
        ...(extra ? { other: "nmos" } : {}),
        ...(fork ? { spur: "resistor" } : {}),
      },
      {
        driven: ["src.OUT", "feed.1", ...(fork === "driver" ? ["spur.1"] : [])],
        in: ["src.IN-"],
        against: [
          "src.IN+",
          "zero.0",
          "shunt.2",
          ...(fork ? ["spur.2"] : []),
          "load.S",
          ...(extra ? ["other.S"] : []),
        ],
        entry: [
          "feed.2",
          "ac.1",
          ...(fork === "entry" ? ["spur.1"] : []),
          ...(extra ? ["other.G"] : []),
        ],
        sense: ["ac.2", "shunt.1", "load.G"],
        observed: ["load.D", ...(extra ? ["other.D"] : [])],
      },
    );
    return draw(d, {
      src: [90, 120],
      feed: [200, 120, 270],
      ac: [300, 120, 270],
      load: [490, 120],
      shunt: [400, 200],
      zero: [400, 300],
      other: [260, 270],
      spur: [160, 240],
    }).details;
  }
  expect(read(false).splitDividers).toBe(0);
  expect(read(true).splitDividers).toBe(1);
  // An extra passive at either end of the feed is still a branch.
  expect(read(false, "entry").splitDividers).toBe(1);
  expect(read(false, "driver").splitDividers).toBe(1);
});

it("excludes a return tied to either conduction pin from a differential tail", () => {
  const d = circuit(
    { l: "nmos", r: "nmos", tail: "nmos", zero: "ground" },
    {
      low: ["tail.S", "zero.0"],
      bias: ["tail.G"],
      source: ["tail.D", "l.S", "r.S"],
      reference: ["l.G", "l.D"],
      signal: ["r.G"],
      output: ["r.D"],
    },
  );
  const score = draw(d, {
    l: [90, 100],
    r: [290, 100],
    tail: [290, 280],
    zero: [300, 360],
  });
  expect(score.details.tailOffset).toBe(0);
});

it("evaluates a parallel pair independently of instance order and the choice of the shared end", () => {
  function compare(reverse: boolean) {
    const d = circuit(
      { a: "capacitor", b: "resistor", i: "opamp" },
      {
        left: ["a.2", "b.2", "i.IN-"],
        right: ["a.1", "b.1", "i.OUT"],
        in: ["i.IN+"],
      },
    );
    if (reverse) {
      d.instances.reverse();
      d.nets.reverse();
      for (const n of d.nets) n.terminals.reverse();
    }
    return draw(d, { a: [140, 170], b: [380, 100, 90], i: [240, 340] }).details;
  }
  const a = compare(true),
    b = compare(false);
  expect(a.parallelSeparation).toBeGreaterThan(0);
  expect(a.parallelSeparation).toBe(b.parallelSeparation);
  expect(a.misalignedLoads).toBe(1);
  expect(a.misalignedLoads).toBe(b.misalignedLoads);
});

it("does not infer an undriven sense tap from a junction with an independent stimulus", () => {
  const d = circuit(
    {
      u: "resistor",
      l: "resistor",
      stim: "voltage-source",
      ref: "ground",
      rail: "vdd-port",
      load: "nmos",
    },
    {
      high: ["rail.P", "u.1"],
      low: ["ref.0", "l.2", "load.S", "stim.-"],
      tap: ["u.2", "l.1", "load.G", "stim.+"],
      out: ["load.D"],
    },
  );
  const e = draw(d, {
    u: [250, 70],
    l: [80, 220],
    stim: [390, 160],
    rail: [250, 10],
    ref: [80, 300],
    load: [550, 130],
  });
  expect(e.details.splitDividers).toBe(0);
});

it("keeps a mirror leg out of the complementary output diagnostic", () => {
  const doc = circuit(
    { driver: "nmos", load: "pmos", ref: "ground", top: "vdd-port" },
    {
      high: ["load.S", "top.P"],
      low: ["driver.S", "ref.0"],
      sense: ["driver.G", "load.D", "driver.D"],
      bias: ["load.G"],
    },
  );
  const e = draw(doc, {
    driver: [50, 250],
    load: [190, 100],
    ref: [60, 350],
    top: [200, 30],
  });
  expect(e.details.splitOutputColumns).toBe(0);
  expect(e.details.reverseControls).toBe(0);
});

it("aligns all parallel elements, including a third branch and its rail contact", () => {
  const bank = (y: number, reverse = false) => {
    const d = circuit(
      {
        r: "resistor",
        c: "capacitor",
        l: "inductor",
        stage: "nmos",
        source: "vdd-port",
        g: "ground",
      },
      {
        positive: ["r.1", "c.1", "l.1", "source.P"],
        output: ["r.2", "c.2", "l.2", "stage.D"],
        input: ["stage.G"],
        zero: ["g.0", "stage.S"],
      },
    );
    if (reverse) {
      d.instances.reverse();
      d.nets.reverse();
    }
    return draw(d, {
      r: [180, 120],
      l: [90, 120],
      c: [270, y],
      source: [180, 30],
      stage: [180, 300],
      g: [190, 390],
    });
  };
  const aligned = bank(120),
    shifted = bank(210);
  expect(aligned.details.misalignedLoads).toBe(0);
  expect(shifted.details.misalignedLoads).toBe(1);
  expect(bank(210, true).details.misalignedLoads).toBe(1);
  expect(compareEnergyV2(aligned, shifted)).toBe(-1);
});

it("requires both channel contacts to match before scoring a parallel switch pair", () => {
  function switches(height: number, separate = false) {
    const d = circuit(
      {
        a: "nmos",
        b: "nmos",
        u: "resistor",
        positive: "vdd-port",
        negative: "ground",
      },
      {
        out: ["a.D", "b.D", "u.2"],
        supply: ["positive.P", "u.1"],
        common: ["a.S", "negative.0", ...(!separate ? ["b.S"] : [])],
        ...(separate ? { mid: ["b.S"] } : {}),
        one: ["a.G"],
        two: ["b.G"],
      },
    );
    return draw(d, {
      a: [120, 220],
      b: [260, height],
      u: [190, 110],
      positive: [190, 10],
      negative: [190, 350],
    }).details;
  }
  expect(switches(220).misalignedLoads).toBe(0);
  expect(switches(270).misalignedLoads).toBe(1);
  expect(switches(270, true).misalignedLoads).toBe(0);
});

it("distinguishes a bridge across a stage from a component in the input line", () => {
  function feedback(position: Position, swap = false) {
    const d = circuit(
      { feed: "resistor", stage: "opamp", return: "capacitor", zero: "ground" },
      {
        sample: ["stage.IN-", "feed.2", "return." + (swap ? "2" : "1")],
        out: ["stage.OUT", "return." + (swap ? "1" : "2")],
        source: ["feed.1"],
        low: ["zero.0", "stage.IN+"],
      },
    );
    return draw(d, {
      feed: [100, 210, 270],
      stage: [300, 220],
      return: position,
      zero: [260, 350],
    });
  }
  expect(feedback([300, 130, 270]).details.displacedBridges).toBe(0);
  expect(feedback([300, 130, 90], true).details.displacedBridges).toBe(0);
  expect(feedback([300, 720, 270]).details.displacedBridges).toBe(1);
  expect(feedback([180, 210, 270]).details.displacedBridges).toBe(1);
  expect(feedback([300, 130, 90]).details.displacedBridges).toBe(1);
});

it("compares corresponding stages at a two-output block without forcing a direct run to each gate", () => {
  function repeated(x: number, swap = false, other = false) {
    return draw(
      circuit(
        {
          split: "opamp-differential",
          first: "buffer",
          second: other ? "inverter" : "buffer",
          zero: "ground",
        },
        {
          common: ["split.VOCM", "zero.0"],
          p: ["split.IN+"],
          n: ["split.IN-"],
          a: ["split.OUT-", "first.A"],
          b: ["split.OUT+", "second.A"],
          upper: ["first.Y"],
          lower: ["second.Y"],
        },
      ),
      {
        split: [120, 220],
        first: [310, swap ? 300 : 140],
        second: [x, swap ? 140 : 300],
        zero: [120, 400],
      },
    );
  }
  const aligned = repeated(310),
    moved = repeated(550);
  expect(aligned.details.misalignedDrives).toBe(0);
  expect(moved.details.misalignedDrives).toBeGreaterThan(0);
  expect(repeated(310, true).details.misalignedDrives).toBeGreaterThan(0);
  expect(repeated(310, false, true).details.misalignedDrives).toBe(2);
  expect(compareEnergyV2(aligned, moved)).toBe(-1);
});

function teeDrawing(x: number, includeTap: boolean, endY: number) {
  const d = circuit(
    { left: "port", right: "port", top: "port", bottom: "port", tap: "port" },
    {
      track: ["left.P", "right.P", ...(includeTap ? ["tap.P"] : [])],
      vertical: ["top.P", "bottom.P"],
    },
  );
  const joint = { kind: "junction" as const, junctionId: "joint" };
  const port = (instanceId: string) => ({
    kind: "terminal" as const,
    instanceId,
    pinName: "P",
  });
  d.junctions.push({
    id: "joint",
    position: { x: 190, y: 170 },
    netId: "track",
    role: "branch",
  });
  const line = (
    id: string,
    netId: string,
    start: typeof joint | ReturnType<typeof port>,
    end: typeof joint | ReturnType<typeof port>,
  ) => createRoutePath({ id, netId, start, end, bends: [], modes: ["manual"] });
  d.routes.push(
    line("a", "track", port("left"), joint),
    line("b", "track", joint, port("right")),
    line("c", "vertical", port("top"), port("bottom")),
  );
  if (includeTap) d.routes.push(line("d", "track", joint, port("tap")));
  place(d, {
    left: [30, 170],
    right: [380, 170],
    tap: [190, 250],
    top: [x, 50],
    bottom: [x, endY],
  });
  return d;
}
function tee(x: number, includeTap = true, endY = 350) {
  return computeEnergyV2(teeDrawing(x, includeTap, endY), resolver);
}

it("charges a crossing close to a visible branch, independent of a dotless wire split", () => {
  const near = tee(200).details,
    far = tee(280).details;
  expect(near.crossings).toBe(1);
  expect(far.crossings).toBe(1);
  expect(far.crowdedCrossings).toBe(0);
  expect(near.crowdedCrossings).toBe(1);
  expect(tee(200, false).details.crowdedCrossings).toBe(0);
});

it("keeps an earlier clear crossing when wire savings alone put it against a junction", () => {
  const before = tee(280);
  const tighter = tee(200, true, 310);
  const shorter = tee(280, true, 310);
  expect(tighter.details.wireLength).toBeLessThan(before.details.wireLength);
  expect(tighter.details.visibleCorners).toBe(before.details.visibleCorners);
  expect(tighter.total).toBeGreaterThan(before.total);
  expect(preferOriginalDrawing(before, tighter)).toBe(true);
  expect(preferOriginalDrawing(before, shorter)).toBe(false);
  expect(preferOriginalDrawing(before, before)).toBe(false);
});

it("keeps local returns and parallel clearances when restoring a clear crossing", () => {
  function withReturn(x: number, y: number, noteX = 110) {
    const d = teeDrawing(x, true, y);
    d.drafting = {
      objects: [
        {
          id: "caption",
          kind: "text",
          zIndex: 0,
          locked: false,
          rotation: 0,
          alignment: "middle",
          typographyToken: "label",
          content: { runs: [{ kind: "text", value: "A" }] },
          anchor: { kind: "free", position: { x: noteX, y: 159 } },
        },
      ],
    };
    d.instances.find((i) => i.id === "left")!.placement!.position.x = 0;
    d.instances.find((i) => i.id === "right")!.placement!.mirror = "horizontal";
    const other = circuit(
      { start: "port", end: "port" },
      { second: ["start.P", "end.P"] },
    );
    place(other, { start: [320, 30], end: [320, 150] });
    d.instances.push(...other.instances);
    d.nets.push(...other.nets);
    d.routes.push(
      createRoutePath({
        id: "nearby",
        netId: "second",
        start: { kind: "terminal", instanceId: "start", pinName: "P" },
        end: { kind: "terminal", instanceId: "end", pinName: "P" },
        bends: [],
        modes: ["manual"],
      }),
    );
    const stage = circuit(
      { amp: "opamp", r: "resistor", c: "capacitor", ref: "port" },
      {
        inv: ["amp.IN-", "r.2"],
        series: ["r.1", "c.2"],
        out: ["c.1", "amp.OUT"],
        input: ["ref.P", "amp.IN+"],
      },
    );
    place(stage, {
      amp: [620, 340],
      r: [540, 170, 90],
      c: [700, 170, 90],
      ref: [490, 350],
    });
    d.instances.push(...stage.instances);
    d.nets.push(...stage.nets);
    d.netlist = {
      name: "crossing",
      formalParameters: [],
      terminals: d.nets.flatMap((n) =>
        n.terminals
          .filter((t) => t.pinName === "P")
          .map((t) => ({
            id: t.instanceId,
            name: t.instanceId,
            netId: n.id,
            direction: ["right", "bottom", "tap", "end"].includes(t.instanceId)
              ? ("output" as const)
              : ("input" as const),
            interfaceInstanceIds: [t.instanceId],
          })),
      ),
    };
    for (const { id, terminals } of stage.nets) {
      const [a, b] = terminals;
      if (!a || !b) throw new Error("Missing return pin");
      const bends =
        id === "inv"
          ? [
              { x: 460, y: 330 },
              { x: 460, y: 170 },
            ]
          : id === "out"
            ? [
                { x: 780, y: 170 },
                { x: 780, y: 340 },
              ]
            : [];
      d.routes.push(
        createRoutePath({
          id,
          netId: id,
          start: { kind: "terminal", ...a },
          end: { kind: "terminal", ...b },
          bends,
          modes: bends.length ? ["manual", "manual", "manual"] : ["manual"],
        }),
      );
    }
    return { final: d, result: { edits: [], diagnostics: [], groups: [] } };
  }
  // All three longer tracks clear the junction. Only the last one
  // crosses the amplifier's series RC connection.
  const current = withReturn(200, 250);
  const safe = withReturn(290, 270);
  const parallel = withReturn(310, 270);
  const moved = withReturn(500, 270);
  const options = {
    engine: "v2" as const,
    search: { seed: 1, evaluations: 2 },
  };
  const ir = compileCircuitV2(current.final, resolver, options);
  if ("error" in ir) throw new Error(ir.error.message);
  const seed = generatePlacementCandidatesV2(ir, options)[0];
  if (!seed) throw new Error("Missing placement");
  const guide = routeLayoutV2(ir, seed, resolver, options);
  const stop = () => false;
  const graphOf = (d: typeof current) => {
    const q = feedback(ir, seed, d.final, resolver, stop);
    if (!q) throw new Error("Missing feedback graph");
    return q;
  };
  const accepts = feedbackLimit(ir, graphOf(current), resolver, stop);
  expect(accepts?.(graphOf(safe))).toBe(true);
  expect(accepts?.(graphOf(moved))).toBe(false);
  const reconsider = (earlier: typeof current) => {
    expect(
      checkGate0Integrity(current.final, earlier.final, resolver).reasons,
    ).toEqual([]);
    const a = computeEnergyV2(earlier.final, resolver);
    const b = computeEnergyV2(current.final, resolver);
    expect(a.details.crowdedCrossings).toBe(0);
    expect(b.details.crowdedCrossings).toBe(1);
    expect(a.details.crossings).toBe(1);
    expect(b.details.crossings).toBe(1);
    expect(a.details.visibleCorners).toBe(b.details.visibleCorners);
    expect(a.details.wireLength).toBeGreaterThan(b.details.wireLength);
    expect(preferOriginalDrawing(a, b)).toBe(true);
    return finishIntentV2(
      ir,
      guide,
      { columns: [], layouts: [] },
      current,
      resolver,
      options,
      () => null,
      () => current,
      stop,
      undefined,
      earlier,
    );
  };
  expect(reconsider(safe)).toBe(safe);
  expect(reconsider(moved)).toBe(current);
  // The old crossing at x=310 clears the junction and both return
  // components, but it runs one grid step from another wire.
  expect(accepts?.(graphOf(parallel))).toBe(true);
  expect(
    parallelWireClearance(parallel.final, resolver).shortfallGrid2,
  ).toBeGreaterThan(
    parallelWireClearance(current.final, resolver).shortfallGrid2,
  );
  expect(reconsider(parallel)).toBe(current);
  const slipped = withReturn(290, 270, 130);
  expect(preserveNotes(current.final, resolver).readable(slipped.final)).toBe(
    true,
  );
  expect(
    preserveNotes(current.final, resolver, ir.source, stop, true).readable(
      slipped.final,
    ),
  ).toBe(false);
  expect(reconsider(slipped)).toBe(current);
  // Same centred geometry, different stem terminal on the same net.
  const exchanged = withReturn(290, 270);
  const left = exchanged.final.instances.find((i) => i.id === "left")!;
  const tap = exchanged.final.instances.find((i) => i.id === "tap")!;
  [left.placement, tap.placement] = [tap.placement, left.placement];
  for (const line of exchanged.final.routes)
    for (const pin of [line.start, routeEnd(line)]) {
      if (pin.kind !== "terminal") continue;
      if (pin.instanceId === "left") pin.instanceId = "tap";
      else if (pin.instanceId === "tap") pin.instanceId = "left";
    }
  expect(reconsider(exchanged) === current).toBe(true);
});

it("checks the resolved position of a note that kept its route and leg IDs", () => {
  const before = teeDrawing(280, true, 250);
  const route = before.routes[0]!;
  before.drafting = {
    objects: [
      {
        id: "anchored",
        kind: "text",
        locked: false,
        zIndex: 0,
        rotation: 0,
        alignment: "middle",
        typographyToken: "label",
        content: { runs: [{ kind: "text", value: "A" }] },
        anchor: {
          kind: "route",
          routeId: route.id,
          legId: route.legs[0]!.id,
          t: 0.5,
          normalOffset: -11,
          direction: "forward",
          orientation: "horizontal",
          fallbackPosition: { x: 110, y: 159 },
        },
      },
    ],
  };
  const after = structuredClone(before);
  for (const p of after.instances) p.placement!.position.x += 20;
  after.junctions[0]!.position.x += 20;
  const read = (d: SchematicDocument) =>
    resolveDraftingObjectGeometry(d, resolver, d.drafting!.objects[0]!);
  expect(read(before).diagnostics).toEqual([]);
  expect(read(after).bounds.x - read(before).bounds.x).toBe(20);
  expect(after.drafting).toEqual(before.drafting);
  expect(preserveNotes(before, resolver).readable(after)).toBe(true);
  const fixed = preserveNotes(before, resolver, before, () => false, true);
  expect(fixed.readable(structuredClone(before))).toBe(true);
  expect(fixed.readable(after)).toBe(false);
});
