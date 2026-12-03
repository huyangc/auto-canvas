import { createRoutePath, type Point } from "@icm/model";
import { InMemorySymbolResolver, builtInSymbols } from "@icm/symbols";
import { expect, it } from "vitest";
import { inputRcStagePlacements } from "../src/input-rc-stage.js";
import {
  seriesRcBranches,
  seriesRcAlignment,
} from "../src/series-rc-layout.js";
import { pinPoints, placement, withPlacements } from "../src/geometry.js";
import { circuit } from "./document-fixture.js";

const resolver = new InMemorySymbolResolver(builtInSymbols);
// Distinct feedback nodes return from the folded drains to the corresponding
// gate. The two private chains use exchanged, electrically equivalent R/C pins.
function pair() {
  const doc = circuit(
    {
      qa: "nmos",
      qb: "nmos",
      pa: "pmos",
      pb: "pmos",
      ra: "resistor",
      rb: "resistor",
      ca: "capacitor",
      cb: "capacitor",
      fa: "resistor",
      fb: "resistor",
      tail: "current-source",
      a: "port",
      b: "port",
      supply: "gnd",
    },
    {
      ana: ["qa.G", "ra.1", "fa.1"],
      anb: ["qb.G", "rb.2", "fb.2"],
      left: ["ra.2", "ca.1"],
      right: ["rb.1", "cb.2"],
      pos: ["ca.2", "a.P"],
      neg: ["cb.1", "b.P"],
      common: ["qa.S", "qb.S", "tail.+"],
      low: ["tail.-", "supply.P", "qa.B", "qb.B"],
      da: ["qa.D", "pa.S"],
      db: ["qb.D", "pb.S"],
      positive: ["pa.D", "fa.2"],
      negative: ["pb.D", "fb.1"],
      bias: ["pa.G", "pb.G"],
    },
  );
  doc.netlist = {
    name: "input-stage",
    formalParameters: [],
    terminals: [
      ["pos", "a", "p"],
      ["neg", "b", "n"],
      ["low", "supply", "VSS"],
    ].map(([netId, id, name]) => ({
      id: id!,
      name: name!,
      netId: netId!,
      interfaceInstanceIds: [id!],
      direction: "inout",
    })),
  };
  const at = (id: string, x: number, y: number, flipped = false) =>
    (doc.instances.find((i) => i.id === id)!.placement = placement(
      x,
      y,
      flipped ? "horizontal" : "none",
    ));
  for (const [k, i] of doc.instances.entries()) at(i.id, 200 + k * 60, 100);
  at("qa", 400, 300);
  at("qb", 680, 300, true);
  at("tail", 540, 400);
  at("ra", 320, 180);
  at("ca", 260, 180);
  at("rb", 750, 180);
  at("cb", 810, 180);
  doc.instances.reverse();
  doc.nets.reverse();
  return doc;
}
it("assigns both private feedback branches by their pins and leaves folded devices at their seats", () => {
  const doc = pair(),
    [plan] = inputRcStagePlacements(doc, resolver);
  expect(plan).toBeDefined();
  for (const id of ["pa", "pb", "supply"])
    expect(plan!.seats.get(id)).toEqual(
      doc.instances.find((i) => i.id === id)!.placement,
    );
  const xy = (id: string) => plan!.seats.get(id)!.position;
  expect(xy("ra").x).toBe(xy("ca").x);
  expect(xy("rb").x).toBe(xy("cb").x);
  expect(xy("qa").x).toBeLessThan(xy("tail").x);
  expect(xy("qb").x).toBeGreaterThan(xy("tail").x);
  expect(plan!.accepts(doc)).toBe(false);
});
it.each(["open", "crossed"])("declines %s feedback paths", (variation) => {
  const doc = pair();
  const left = doc.nets.find((n) => n.id === "positive")!,
    right = doc.nets.find((n) => n.id === "negative")!;
  const leftPin = left.terminals.find((t) => t.instanceId === "fa")!;
  left.terminals = left.terminals.filter((t) => t !== leftPin);
  if (variation === "crossed") {
    const rightPin = right.terminals.find((t) => t.instanceId === "fb")!;
    right.terminals = right.terminals.filter((t) => t !== rightPin);
    left.terminals.push(rightPin);
    right.terminals.push(leftPin);
  }
  expect([...inputRcStagePlacements(doc, resolver)]).toEqual([]);
});

function extraInput(doc: ReturnType<typeof pair>) {
  const extra = circuit(
    {
      qc: "nmos",
      pc: "pmos",
      rc: "resistor",
      cc: "capacitor",
      fc: "resistor",
      c: "port",
    },
    {
      gateC: ["qc.G", "rc.1", "fc.1"],
      privateC: ["rc.2", "cc.1"],
      inputC: ["cc.2", "c.P"],
      driveC: ["qc.D", "pc.S"],
      returnC: ["pc.D", "fc.2"],
    },
  );
  for (const [k, i] of extra.instances.entries())
    i.placement = placement(1000 + 80 * k, 400);
  doc.instances.unshift(...extra.instances);
  doc.nets.unshift(...extra.nets);
  doc.netlist!.terminals.push({
    id: "c",
    name: "extra",
    netId: "inputC",
    interfaceInstanceIds: ["c"],
    direction: "inout",
  });
  doc.nets
    .find((n) => n.id === "bias")!
    .terminals.push({ instanceId: "pc", pinName: "G" });
  return extra.instances;
}
it.each([false, true])(
  "an unrelated input RC retains its own seats; a third owner on the same tail is ambiguous (%s)",
  (sameTail) => {
    const doc = pair(),
      extra = extraInput(doc);
    if (sameTail)
      doc.nets
        .find((n) => n.id === "common")!
        .terminals.push({ instanceId: "qc", pinName: "S" });
    else
      doc.nets.push({
        id: "other-tail",
        terminals: [{ instanceId: "qc", pinName: "S" }],
      });
    expect(seriesRcBranches(doc, resolver)).toHaveLength(3);
    const plans = [...inputRcStagePlacements(doc, resolver)];
    expect(plans).toHaveLength(sameTail ? 0 : 1);
    for (const plan of plans)
      for (const i of extra) expect(plan.seats.get(i.id)).toEqual(i.placement);
  },
);

it.each([
  ["positive", "negative"],
  ["da", "db"],
])(
  "declines a pair whose %s and %s are one electrical node",
  (first, second) => {
    const doc = pair();
    const left = doc.nets.find((n) => n.id === first)!;
    const right = doc.nets.find((n) => n.id === second)!;
    left.terminals.push(...right.terminals);
    doc.nets = doc.nets.filter((n) => n !== right);
    expect([...inputRcStagePlacements(doc, resolver)]).toEqual([]);
  },
);

function claim(doc: ReturnType<typeof pair>, netId: string, name: string) {
  const id = "label-" + netId + "-" + name;
  doc.connectivityEvidence.push({
    id,
    kind: "name-claim",
    scope: "local",
    netId,
    name,
    owner: { kind: "net-label", annotationId: id },
  });
}

it.each([
  ["da", "db"],
  ["positive", "negative"],
  ["ana", "anb"],
  ["common", "remote"],
  ["bias", "remote"],
  ["pos", "remote"],
])("declines fragmented stage networks %s and %s", (first, second) => {
  const doc = pair();
  if (second === "remote") doc.nets.push({ id: second, terminals: [] });
  const name = first === "pos" ? "p" : "shared";
  claim(doc, first, name);
  claim(doc, second, name);
  expect([...inputRcStagePlacements(doc, resolver)]).toEqual([]);
});

it("allows distinct named drain and feedback nodes but declines conflicting names on one fragment", () => {
  const doc = pair();
  for (const net of ["da", "db", "positive", "negative"]) claim(doc, net, net);
  expect([...inputRcStagePlacements(doc, resolver)]).toHaveLength(1);
  const conflicting = structuredClone(doc);
  claim(conflicting, "da", "other");
  expect([...inputRcStagePlacements(conflicting, resolver)]).toEqual([]);
});

it("declines a feedback node that is also a published bus member", () => {
  const doc = pair();
  doc.netlist!.terminals.push({
    id: "outs",
    name: "outs[1:0]",
    direction: "inout",
    netId: "positive",
    interfaceInstanceIds: [],
    signal: {
      expression: "outs[1:0]",
      members: [
        { id: "one", name: "outs[1]", netId: "positive" },
        { id: "zero", name: "outs[0]", netId: "negative" },
      ],
    },
  });
  expect([...inputRcStagePlacements(doc, resolver)]).toEqual([]);
});

it.each(["direct", "unrelated", "shared", "aliased"])(
  "rotates a blocked gate port only for its two matched direct loads (%s)",
  (ownership) => {
    const doc = pair();
    const loads = circuit(
      { la: "pmos", lb: "pmos", marker: "port", vdd: "vdd-port" },
      {
        loadBias: ["marker.P", "la.G", "lb.G"],
        high: ["vdd.P", "la.S", "lb.S", "la.B", "lb.B"],
      },
    );
    const poses = {
      la: placement(300, 100, "horizontal"),
      lb: placement(680, 100),
      marker: placement(280, 100),
      vdd: placement(460, 20),
    };
    for (const i of loads.instances)
      i.placement = poses[i.id as keyof typeof poses];
    doc.instances.push(...loads.instances);
    doc.nets.push(...loads.nets);
    for (const [instanceId, drain] of [
      ["la", "da"],
      ["lb", "db"],
    ] as const) {
      const t = { instanceId, pinName: "D" };
      if (ownership === "unrelated")
        doc.nets.push({ id: instanceId + "out", terminals: [t] });
      else doc.nets.find((n) => n.id === drain)!.terminals.push(t);
    }
    if (ownership === "shared") {
      doc.instances.push({
        id: "other",
        symbolId: "pmos",
        placement: placement(900, 100),
      });
      doc.nets
        .find((n) => n.id === "loadBias")!
        .terminals.push({ instanceId: "other", pinName: "G" });
    }
    if (ownership === "aliased") {
      doc.nets.push({ id: "remote-bias", terminals: [] });
      claim(doc, "remote-bias", "BIAS");
    }
    doc.netlist!.terminals.push({
      id: "marker",
      name: "BIAS",
      netId: "loadBias",
      interfaceInstanceIds: ["marker"],
      direction: "inout",
    });
    const [plan] = inputRcStagePlacements(doc, resolver);
    expect(plan).toBeDefined();
    expect(plan!.ports.has("marker")).toBe(ownership === "direct");
    expect(plan!.seats.get("marker")).toEqual({
      ...poses.marker,
      rotation: ownership === "direct" ? 270 : poses.marker.rotation,
    });
  },
);

it.each(["left", "right"])(
  "accepts a five-grid straight wire but rejects a detour on the %s private RC",
  (badNet) => {
    const before = pair();
    for (const [id, x] of [
      ["ca", 230],
      ["cb", 840],
    ] as const) {
      before.instances.find((i) => i.id === id)!.placement = placement(x, 180);
    }
    const [plan] = inputRcStagePlacements(before, resolver);
    const drawing = withPlacements(before, plan!.seats);
    const pins = pinPoints(drawing, resolver);
    function wire(netId: string, first: number, last: number, detour = false) {
      const ends = drawing.nets.find((n) => n.id === netId)!.terminals;
      const a = ends[first]!,
        b = ends[last]!;
      const point = (pin: typeof a) =>
        pins.find(
          (p) => p.instanceId === pin.instanceId && p.pinName === pin.pinName,
        )!.point;
      const start = point(a),
        end = point(b);
      let bends: Point[] = [];
      if (detour)
        bends = [
          { x: start.x + 20, y: start.y },
          { x: start.x + 20, y: end.y },
        ];
      return createRoutePath({
        id: netId + first,
        netId,
        start: { kind: "terminal", ...a },
        end: { kind: "terminal", ...b },
        bends,
        modes: [...bends.map(() => "manual" as const), "manual"],
      });
    }
    drawing.routes = ["left", "right", "pos", "neg", "ana", "anb"].map((n) =>
      wire(n, 0, 1),
    );
    const common = drawing.nets.find((n) => n.id === "common")!;
    const source = pins.find(
      (p) => p.instanceId === "qa" && p.pinName === "S",
    )!.point;
    const tail = pins.find(
      (p) => p.instanceId === "tail" && p.pinName === "+",
    )!.point;
    drawing.junctions = [
      { id: "tee", netId: common.id, position: { x: tail.x, y: source.y } },
    ];
    for (const pin of common.terminals) {
      drawing.routes.push(
        createRoutePath({
          id: "tail-" + pin.instanceId,
          netId: common.id,
          start: { kind: "terminal", ...pin },
          end: { kind: "junction", junctionId: "tee" },
          bends: [],
          modes: ["manual"],
        }),
      );
    }
    // Both straight wires exceed the short-gap alignment metric.
    expect(seriesRcAlignment(drawing, resolver)).toEqual({
      opportunities: 2,
      aligned: 0,
    });
    expect(plan!.accepts(drawing)).toBe(true);
    const diverted = {
      ...drawing,
      routes: drawing.routes.map((r) =>
        r.netId === badNet ? wire(badNet, 0, 1, true) : r,
      ),
    };
    expect(
      seriesRcAlignment(diverted, resolver).aligned,
    ).toBeGreaterThanOrEqual(seriesRcAlignment(before, resolver).aligned);
    expect(plan!.accepts(diverted)).toBe(false);
  },
);
