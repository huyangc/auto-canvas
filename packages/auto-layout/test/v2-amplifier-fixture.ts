import { executeTransaction } from "@icm/edit-engine";
import { createEmptyProject } from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { expect } from "vitest";
import { planAutoLayout } from "../src/index.js";
import { circuit } from "./document-fixture.js";

function amplifier(localRails = false) {
  const symbols: Record<string, string> = {};
  const nets: Record<string, string[]> = {};
  const device = (symbol: string) => {
    const id = `device-${Object.keys(symbols).length}`;
    symbols[id] = symbol;
    return (pin: string) => `${id}.${pin}`;
  };
  const connect = (...pins: string[]) => {
    const id = `connection-${Object.keys(nets).length}`;
    nets[id] = pins;
    return id;
  };
  const halves = Array.from({ length: 2 }, () => ({
    diode: device("pmos"),
    load: device("pmos"),
    inner: device("nmos"),
    outer: device("nmos"),
    capacitor: device("capacitor"),
    input: device("port"),
    output: device("port"),
  }));
  const tails = [device("current-source"), device("current-source")];
  const outputNets = halves.map(({ load, inner, capacitor, output }) =>
    connect(load("D"), inner("D"), capacitor("1"), output("P")),
  );
  const inputNets = halves.map(({ diode, load, inner, outer, input }, idx) => {
    connect(diode("D"), diode("G"), load("G"), halves[1 - idx]!.outer("D"));
    return connect(inner("G"), outer("G"), input("P"));
  });
  tails.forEach((tail, idx) =>
    connect(
      tail("+"),
      ...halves.map((half) => (idx === 0 ? half.inner : half.outer)("S")),
    ),
  );
  const supply = connect(
    ...halves.flatMap(({ diode, load }) => [diode("S"), load("S")]),
    ...(localRails ? [device("vdd-port")("P")] : []),
  );
  const ground = connect(
    ...tails.map((tail) => tail("-")),
    ...halves.map(({ capacitor }) => capacitor("2")),
    ...Array.from({ length: localRails ? 4 : 1 }, () => device("ground")("0")),
  );
  const doc = circuit(symbols, nets);
  doc.mosBulkDefaults = { nmosNetId: ground, pmosNetId: supply };
  doc.netlist = {
    name: "amplifier",
    formalParameters: [],
    terminals: halves.flatMap((half, i) =>
      (["input", "output"] as const).map((direction) => ({
        id: `terminal-${direction}-${i}`,
        name: `${direction}-${i}`,
        netId: (direction === "input" ? inputNets : outputNets)[i]!,
        direction,
        interfaceInstanceIds: [half[direction]("P").split(".")[0]!],
      })),
    ),
  };
  if (localRails) {
    doc.annotations = doc.netlist.terminals
      .filter((terminal) => terminal.direction === "input")
      .map((terminal, index) => ({
        id: `label-${terminal.id}`,
        kind: "net-label",
        binding: { kind: "cell-terminal-name", terminalId: terminal.id },
        netId: terminal.netId,
        anchor: {
          kind: "object",
          objectId: terminal.interfaceInstanceIds[0]!,
          localOffset: { x: 0, y: 20 },
          fallbackPosition: { x: 0, y: 20 },
        },
        alignment: "start",
        rotation: index === 0 ? 180 : 270,
        locked: false,
      }));
  }
  for (const [netId, name, powerDomain] of [
    [supply, "VDD", "vdd"],
    [ground, "GND", "ground"],
  ] as const) {
    doc.connectivityEvidence.push(
      {
        id: `source-${netId}`,
        kind: "spice-source",
        netId,
        sourceNetId: netId,
      },
      {
        id: `claim-${netId}`,
        kind: "name-claim",
        netId,
        name,
        scope: "global",
        powerDomain,
        owner: { kind: "global-declaration", sourceNetId: netId },
      },
    );
  }
  return {
    doc,
    outputNets,
    shiftedIds: new Set(
      [halves[0]!.capacitor("1"), halves[0]!.outer("G")].map(
        (pin) => pin.split(".")[0],
      ),
    ),
  };
}

export function layOutAmplifier(localRails = false, evaluations = 8) {
  const { doc, outputNets, shiftedIds } = amplifier(localRails);
  const resolver = createProjectSymbolResolver(
    createEmptyProject("synthetic-amplifier", "Synthetic amplifier"),
    builtInSymbols,
  );
  const options = {
    engine: "v2",
    search: { seed: 19, evaluations },
  } as const;
  const plan = planAutoLayout(doc, resolver, options);
  expect(
    plan.diagnostics.filter(
      (d) => d.severity === "error" || d.code === "AUTO_LAYOUT_V2_FALLBACK",
    ),
  ).toEqual([]);
  const tx = executeTransaction(
    doc,
    {
      transactionId: "draw-amplifier",
      documentId: doc.id,
      expectedRevision: doc.revision,
      actor: { kind: "agent", id: "symmetry-test" },
      edits: plan.edits,
    },
    { symbolResolver: resolver },
  );
  expect(tx.ok && tx.applied).toBe(true);
  return {
    doc,
    outputNets,
    shiftedIds,
    resolver,
    options,
    plan,
    layout: tx.document,
  };
}
