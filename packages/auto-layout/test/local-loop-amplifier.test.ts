import * as conventionRelations from "../src/convention-relations.js";
import * as selection from "../src/finished-selection.js";
import * as relocations from "../src/device-relocation-search.js";
import * as ports from "../src/port-seat-search.js";
import * as rails from "../src/rail-seat-search.js";
import { expect, it, vi } from "vitest";
import { InMemorySymbolResolver, builtInSymbols } from "@icm/symbols";
import { localLoopAmplifiers } from "../src/local-loop-amplifier.js";
import { classifyNets } from "../src/net-roles.js";
import { planAutoLayout } from "../src/index.js";
import { circuit } from "./document-fixture.js";

const resolver = new InMemorySymbolResolver(builtInSymbols);
function regulator(cascode = true) {
  const d = cascode
    ? circuit(
        { m: "nmos", bottom: "nmos", a: "opamp", r: "resistor" },
        {
          vdd: ["r.1"],
          out: ["r.2", "m.D"],
          sense: ["m.S", "bottom.D", "a.IN-"],
          gnd: ["bottom.S"],
          input: ["bottom.G", "a.IN+"],
          control: ["a.OUT", "m.G"],
        },
      )
    : circuit(
        { m: "nmos", a: "opamp", r: "resistor", ref: "resistor" },
        {
          vdd: ["m.D"],
          sense: ["m.S", "r.1", "a.IN-"],
          gnd: ["r.2", "ref.2"],
          input: ["ref.1", "a.IN+"],
          control: ["a.OUT", "m.G"],
        },
      );
  for (const net of ["vdd", "gnd"])
    d.connectivityEvidence.push(
      {
        id: net + "-source",
        kind: "spice-source",
        netId: net,
        sourceNetId: net,
      },
      {
        id: net + "-claim",
        kind: "name-claim",
        netId: net,
        name: net === "vdd" ? "VDD" : "GND",
        scope: "global",
        powerDomain: net === "vdd" ? "vdd" : "ground",
        owner: { kind: "global-declaration", sourceNetId: net },
      },
    );
  return d;
}

it("recognizes feedback through the DC branch, but never through a rail or capacitor", () => {
  const d = regulator();
  d.nets.find((n) => n.id === "sense")!.terminals = d.nets
    .find((n) => n.id === "sense")!
    .terminals.filter((t) => t.instanceId !== "a");
  d.nets
    .find((n) => n.id === "gnd")!
    .terminals.push({ instanceId: "a", pinName: "IN-" });
  expect(localLoopAmplifiers(d, resolver, classifyNets(d, resolver))).toEqual(
    [],
  );
  d.connectivityEvidence = d.connectivityEvidence.filter(
    (e) => e.netId !== "gnd",
  );
  expect(
    localLoopAmplifiers(d, resolver, classifyNets(d, resolver)),
  ).toHaveLength(1);
  d.instances.find((i) => i.id === "bottom")!.symbolId = "capacitor";
  for (const net of d.nets)
    for (const t of net.terminals)
      if (t.instanceId === "bottom") t.pinName = t.pinName === "D" ? "1" : "2";
  expect(localLoopAmplifiers(d, resolver, classifyNets(d, resolver))).toEqual(
    [],
  );
});

it("repeats the complete selected plan deterministically", () => {
  const d = regulator();
  const before = JSON.stringify(d);
  const options = { search: { seed: 1, evaluations: 0 } };
  const first = planAutoLayout(d, resolver, options);
  expect(first.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
  expect(planAutoLayout(d, resolver, options)).toEqual(first);
  expect(JSON.stringify(d)).toBe(before);
}, 60_000);

it("recognizes a comparator regulating a BJT emitter by its pin roles", () => {
  const d = regulator(false);
  d.instances.find((i) => i.id === "a")!.symbolId = "comparator";
  d.instances.find((i) => i.id === "m")!.symbolId = "npn";
  for (const net of d.nets)
    for (const pin of net.terminals)
      if (pin.instanceId === "m")
        pin.pinName = ({ D: "C", G: "B", S: "E" } as Record<string, string>)[
          pin.pinName
        ]!;
  const roles = classifyNets(d, resolver);
  expect(localLoopAmplifiers(d, resolver, roles)).toHaveLength(1);
});

it("retains a local loop when a capacitor loads its control output", () => {
  const d = regulator();
  d.instances.push({ id: "load", symbolId: "capacitor", placement: null });
  d.nets
    .find((n) => n.id === "control")!
    .terminals.push({ instanceId: "load", pinName: "1" });
  d.nets
    .find((n) => n.id === "gnd")!
    .terminals.push({ instanceId: "load", pinName: "2" });
  const roles = classifyNets(d, resolver);
  expect(localLoopAmplifiers(d, resolver, roles)).toHaveLength(1);
});

function receiverBank(series = false) {
  const d = regulator(false);
  d.instances.push({ id: "other", symbolId: "nmos", placement: null });
  d.nets
    .find((n) => n.id === "vdd")!
    .terminals.push({ instanceId: "other", pinName: "D" });
  d.nets.push({
    id: "other-source",
    terminals: [{ instanceId: "other", pinName: "S" }],
  });
  d.nets
    .find((n) => n.id === "control")!
    .terminals.push({ instanceId: "other", pinName: "G" });
  if (series) {
    d.instances.push({ id: "series", symbolId: "resistor", placement: null });
    d.nets.find((n) => n.id === "control")!.terminals = [
      { instanceId: "series", pinName: "2" },
      { instanceId: "m", pinName: "G" },
      { instanceId: "other", pinName: "G" },
    ];
    d.nets.push({
      id: "drive",
      terminals: [
        { instanceId: "a", pinName: "OUT" },
        { instanceId: "series", pinName: "1" },
      ],
    });
  }
  return d;
}

it.each([false, true])(
  "recognizes the whole receiver bank (series=%s)",
  (series) => {
    const d = receiverBank(series);
    const roles = classifyNets(d, resolver);
    const loops = localLoopAmplifiers(d, resolver, roles);
    expect(loops).toHaveLength(1);
    expect(loops[0]!.receivers.map((r) => r.host.id)).toEqual(["m", "other"]);
  },
);

it.each(["two-passives", "rail", "no-feedback", "active"])(
  "rejects a %s output path",
  (mode) => {
    const d = receiverBank(true);
    if (mode === "two-passives") {
      d.instances.push({ id: "second", symbolId: "resistor", placement: null });
      d.nets.find((n) => n.id === "drive")!.terminals = [
        { instanceId: "series", pinName: "1" },
        { instanceId: "second", pinName: "2" },
      ];
      d.nets.push({
        id: "drive-2",
        terminals: [
          { instanceId: "a", pinName: "OUT" },
          { instanceId: "second", pinName: "1" },
        ],
      });
    }
    if (mode === "rail") {
      d.nets
        .find((n) => n.id === "vdd")!
        .terminals.push(...d.nets.find((n) => n.id === "control")!.terminals);
      d.nets = d.nets.filter((n) => n.id !== "control");
    }
    if (mode === "no-feedback")
      d.nets.find((n) => n.id === "sense")!.terminals = d.nets
        .find((n) => n.id === "sense")!
        .terminals.filter((t) => t.instanceId !== "a");
    if (mode === "active") {
      d.instances.find((i) => i.id === "series")!.symbolId = "voltage-source";
      for (const net of d.nets)
        for (const terminal of net.terminals)
          if (terminal.instanceId === "series")
            terminal.pinName = terminal.pinName === "1" ? "+" : "-";
    }
    expect(localLoopAmplifiers(d, resolver, classifyNets(d, resolver))).toEqual(
      [],
    );
  },
  60_000,
);

it("finishes the runner at full budget and the attachment variant at half budget", () => {
  const d = regulator();
  // Keep R168 out of the finalist budget comparison.
  const eligible = vi
    .spyOn(conventionRelations, "conventionDraftEligible")
    .mockReturnValue(false);
  const rank = vi.spyOn(selection, "rankedFinalists");
  const choose = vi.spyOn(selection, "selectFinishedLayout");
  const portSearch = vi.spyOn(ports, "searchPortSeats");
  const railSearch = vi.spyOn(rails, "searchRailSeats");
  const relocationLimits: number[] = [];
  const relocate = relocations.searchDeviceRelocations;
  const relocationSearch = vi
    .spyOn(relocations, "searchDeviceRelocations")
    .mockImplementation((...args) => {
      if (args[5]?.phase === "alignment")
        relocationLimits.push(args[5].budget!.remaining);
      return relocate(...args);
    });
  try {
    const result = planAutoLayout(d, resolver);
    expect(rank).toHaveBeenCalledTimes(1);
    expect(rank.mock.calls[0]![0].available.size).toBeGreaterThan(1);
    // The incumbent and runner keep their full budgets; only the
    // T079 attachment variant is finished at half budget.
    expect(rank.mock.results[0]!.value).toEqual(["runner", "attachment"]);
    expect(choose).toHaveBeenCalledTimes(2);
    expect(relocationLimits).toEqual([10, 10, 5]);
    expect(portSearch.mock.calls.map((call) => call[5])).toEqual([12, 12, 6]);
    expect(railSearch.mock.calls.map((call) => call[5])).toEqual([8, 8, 4]);
    expect(result.diagnostics.some((d) => d.severity === "error")).toBe(false);
    expect(planAutoLayout(d, resolver)).toEqual(result);
  } finally {
    rank.mockRestore();
    choose.mockRestore();
    portSearch.mockRestore();
    railSearch.mockRestore();
    relocationSearch.mockRestore();
    eligible.mockRestore();
  }
}, 60_000);
