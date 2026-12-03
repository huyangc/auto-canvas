import { createRoutePath } from "@icm/model";
import { InMemorySymbolResolver, builtInSymbols } from "@icm/symbols";
import { expect, it } from "vitest";
import { flankingStagePlacements } from "../src/flanking-stage.js";
import { placement, withPlacements, transformPoint } from "../src/geometry.js";
import { circuit } from "./document-fixture.js";

const res = new InMemorySymbolResolver(builtInSymbols);
function stage(dual = false) {
  const input = dual ? "pmos" : "nmos",
    load = dual ? "nmos" : "pmos";
  const doc = circuit(
    {
      aq: input,
      bq: input,
      al: load,
      bl: load,
      ad: load,
      bd: load,
      as: input,
      bs: input,
      t: input,
      ra: "resistor",
      rb: "resistor",
      ca: "capacitor",
      cb: "capacitor",
      other: "resistor",
      enter: "port",
      leave: "port",
      signal: "port",
      top: dual ? "port" : "vdd-port",
      bottom: "port",
    },
    {
      a: ["aq.D", "al.D", "ad.G", "ra.1"],
      b: ["bq.D", "bl.D", "bd.G", "rb.2"],
      ja: ["ra.2", "ca.2"],
      jb: ["rb.1", "cb.1"],
      o: ["ca.1", "cb.2", "ad.D", "bd.D", "as.D", "bs.D", "signal.P"],
      h: ["al.S", "bl.S", "ad.S", "bd.S", "top.P"],
      l: ["as.S", "bs.S", "t.S", "bottom.P"],
      c: ["aq.S", "bq.S", "t.D"],
      bias: ["as.G", "bs.G", "t.G"],
      control: ["al.G", "bl.G"],
      ea: ["aq.G", "enter.P"],
      eb: ["bq.G", "leave.P"],
    },
  );
  doc.netlist = {
    name: "unit",
    formalParameters: [],
    terminals: [
      ["ea", "enter", "s1"],
      ["eb", "leave", "s2"],
      ["o", "signal", "sum"],
      ["h", "top", dual ? "VSS" : "VDD"],
      ["l", "bottom", dual ? "VDD" : "VSS"],
    ].map(([netId, id, name]) => ({
      id: id!,
      name: name!,
      netId: netId!,
      interfaceInstanceIds: [id!],
      direction: "inout",
    })),
  };
  for (const [k, i] of doc.instances.entries())
    i.placement = placement(k * 30, 90);
  doc.instances.reverse();
  doc.nets.reverse();
  return doc;
}
const plans = (doc: ReturnType<typeof stage>) => [
  ...flankingStagePlacements(doc, res),
];
it.each([false, true])(
  "uses real terminals for each polarity and exchanged private R/C pin order (%s)",
  (dual) => {
    const doc = stage(dual),
      plan = plans(doc)[0]!;
    expect(plan).toBeDefined();
    const drawing = withPlacements(doc, plan.seats);
    const pose = (id: string) => plan.seats.get(id)!;
    const tip = (id: string, name: string) => {
      const i = drawing.instances.find((i) => i.id === id)!;
      const pin = res
        .resolve(i.symbolId)!
        .definition.pins.find((p) => p.name === name)!;
      return transformPoint(pin.at, pose(id).position, pose(id));
    };
    expect([tip("ad", "S").x, tip("bd", "S").x]).toContain(tip("top", "P").x);
    if (!dual) {
      expect(pose("top").rotation).toBe(0);
      expect(pose("top").mirror).toBe("none");
    }
    for (const [sign, gate, driver, cap, capPin, capInner, r, rPin] of [
      [-1, "aq", "ad", "ca", "1", "2", "ra", "2"],
      [1, "bq", "bd", "cb", "2", "1", "rb", "1"],
    ] as const) {
      expect(
        sign * (pose(driver).position.x - pose(gate).position.x),
      ).toBeGreaterThan(0);
      const a = tip(cap, capPin),
        d = tip(driver, "D");
      expect(a.x).toBe(d.x);
      expect(a.y - d.y).toBe((dual ? -1 : 1) * 3 * doc.presentation.grid);
      const ci = tip(cap, capInner),
        ri = tip(r, rPin);
      expect(ci.y).toBe(ri.y);
      expect(sign * (ci.x - ri.x)).toBeGreaterThanOrEqual(0);
      drawing.routes.push(
        createRoutePath({
          id: driver,
          netId: "o",
          start: { kind: "terminal", instanceId: cap, pinName: capPin },
          end: { kind: "terminal", instanceId: driver, pinName: "D" },
          bends: [],
          modes: ["manual"],
        }),
      );
    }
    expect(plan.accepts(drawing)).toBe(true);
    expect(pose("other")).toEqual(
      doc.instances.find((i) => i.id === "other")!.placement,
    );
    drawing.routes.pop();
    expect(plan.accepts(drawing)).toBe(false);
    // Keep a side with an existing short routed connection while its peer is poor.
    expect(plans(drawing)).toHaveLength(0);
  },
);
it("leaves unequal passives, unequal bulk networks and a third output owner alone", () => {
  const unequal = stage();
  unequal.instances.find((i) => i.id === "rb")!.netlist = {
    parameters: { value: "1k" },
  };
  expect(plans(unequal)).toHaveLength(0);
  const bulk = stage();
  bulk.nets[0]!.terminals.push({ instanceId: "as", pinName: "B" });
  expect(plans(bulk)).toHaveLength(0);
  const ambiguous = stage();
  ambiguous.instances.push({
    ...ambiguous.instances.find((i) => i.id === "ad")!,
    id: "extra",
  });
  for (const n of ambiguous.nets)
    n.terminals.push(
      ...n.terminals
        .filter((t) => t.instanceId === "ad")
        .map((t) => ({ ...t, instanceId: "extra" })),
    );
  expect(plans(ambiguous)).toHaveLength(0);
});
