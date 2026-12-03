import { InMemorySymbolResolver, builtInSymbols } from "@icm/symbols";
import { expect, it } from "vitest";
import { inputRcStagePlacements } from "../src/input-rc-stage.js";
import { seriesRcBranches } from "../src/series-rc-layout.js";
import { placement } from "../src/geometry.js";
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
