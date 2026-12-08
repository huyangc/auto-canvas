import { resolveEndpointConnection } from "@icm/derived";
import { executeTransaction } from "@icm/edit-engine";
import {
  createEmptyProject,
  routeEnd,
  type Point,
  type SchematicDocument,
} from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { describe, expect, it } from "vitest";
import {
  checkGate0Integrity,
  compareEnergyV2,
  computeEnergyV2,
  planAutoLayout,
} from "../src/index.js";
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

function addSegment(
  doc: SchematicDocument,
  netId: string,
  start: Point,
  end: Point,
) {
  const endpoints = [start, end].map((position) => {
    const junctionId = `crossing-${doc.junctions.length}`;
    doc.junctions.push({ id: junctionId, position, netId, role: "branch" });
    return { kind: "junction" as const, junctionId };
  });
  const id = `segment-${netId}`;
  doc.routes.push({
    id,
    netId,
    start: endpoints[0]!,
    legs: [
      {
        id: `leg-${id}`,
        to: { kind: "endpoint", endpoint: endpoints[1]! },
        mode: "manual",
      },
    ],
  });
}

function layOutAmplifier(localRails = false) {
  const { doc, outputNets, shiftedIds } = amplifier(localRails);
  const resolver = createProjectSymbolResolver(
    createEmptyProject("synthetic-amplifier", "Synthetic amplifier"),
    builtInSymbols,
  );
  const options = {
    engine: "v2",
    search: { seed: 19, evaluations: 8 },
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

describe("v2 bilateral chirality", () => {
  it("lays out mirrored loads, two differential pairs and shunt capacitors deterministically", () => {
    const { doc, resolver, options, plan, layout } = layOutAmplifier();
    expect(checkGate0Integrity(doc, layout, resolver)).toMatchObject({
      ok: true,
      reasons: [],
    });
    expect(computeEnergyV2(layout, resolver).details).toMatchObject({
      symmetryViolations: 0,
      brokenStacks: 0,
      potentialInversions: 0,
    });
    expect(planAutoLayout(doc, resolver, options)).toEqual(plan);
  }, 15_000);

  it("ranks two symmetry violations above one signal crossing and exempts cross-half bridges", () => {
    const { doc, outputNets, shiftedIds, resolver, layout } = layOutAmplifier();
    const placements = new Map(
      layout.instances.map((i) => [i.id, i.placement]),
    );
    const symmetric = structuredClone(doc);
    for (const i of symmetric.instances) i.placement = placements.get(i.id)!;
    const asymmetric = structuredClone(symmetric);
    for (const i of asymmetric.instances) {
      if (shiftedIds.has(i.id)) i.placement!.position.y += 40;
    }
    const x =
      Math.max(...symmetric.instances.map((i) => i.placement!.position.x)) +
      100;
    addSegment(symmetric, outputNets[0]!, { x, y: 10 }, { x: x + 40, y: 10 });
    addSegment(
      symmetric,
      outputNets[1]!,
      { x: x + 20, y: 0 },
      { x: x + 20, y: 30 },
    );

    const kept = computeEnergyV2(symmetric, resolver);
    const broken = computeEnergyV2(asymmetric, resolver);
    expect(kept.details).toMatchObject({
      signalCrossings: 1,
      symmetryViolations: 0,
      brokenStacks: 0,
    });
    expect(broken.details).toMatchObject({
      signalCrossings: 0,
      symmetryViolations: 2,
      brokenStacks: 0,
    });
    expect(broken.struct).toBe(kept.struct);
    expect(broken.topo).toBe(kept.topo);
    expect(broken.route).toBeGreaterThan(kept.route);
    expect(compareEnergyV2(kept, broken)).toBe(-1);
  }, 15_000);
  it("routes four claimed ground markers as separate stubs and keeps signals inside the power envelope", () => {
    const { doc, layout, resolver, outputNets } = layOutAmplifier(true);
    expect(checkGate0Integrity(doc, layout, resolver)).toMatchObject({
      ok: true,
      missingConnections: 0,
      floatingPins: 0,
      lostNameClaim: undefined,
    });
    const energy = computeEnergyV2(layout, resolver);
    expect(energy.details).toMatchObject({
      envelopeBreaches: 0,
      upsideDownLabels: 0,
      symmetryViolations: 0,
      brokenStacks: 0,
      railCrossings: 0,
    });
    const markers = layout.instances.filter((i) => i.symbolId === "ground");
    const ground = layout.nets.find((n) =>
      n.terminals.some((t) => t.instanceId === markers[0]!.id),
    )!;
    const stubs = layout.routes.filter((r) => r.netId === ground.id);
    expect(stubs).toHaveLength(markers.length);
    for (const stub of stubs) {
      const a = resolveEndpointConnection(
        layout,
        resolver,
        stub.start,
      )!.contactPoint;
      const b = resolveEndpointConnection(
        layout,
        resolver,
        routeEnd(stub),
      )!.contactPoint;
      expect(a.x).toBe(b.x);
      expect(Math.abs(a.y - b.y)).toBe(2 * layout.presentation.grid);
    }
    for (const sourceLabel of doc.annotations) {
      const label = layout.annotations.find((a) => a.id === sourceLabel.id);
      expect(label?.rotation).toBeLessThan(180);
      expect(label?.anchor.kind).toBe("object");
    }
    const pairs = stubs.map((r) =>
      [r.start, routeEnd(r)].map((ep) => {
        expect(ep.kind).toBe("terminal");
        return ep.kind === "terminal" ? ep.instanceId : undefined;
      }),
    );
    const ids = new Set(markers.map((m) => m.id));
    expect(
      pairs.map(
        (ends) => ends.filter((id) => id !== undefined && ids.has(id)).length,
      ),
    ).toEqual([1, 1, 1, 1]);
    expect(
      new Set(pairs.flat().filter((id) => id !== undefined && ids.has(id))),
    ).toEqual(ids);

    const locations = layout.instances.map((i) => i.placement!.position);
    const x = Math.max(...locations.map((p) => p.x)) + 200;
    const ys = [
      Math.min(...locations.map((p) => p.y)) - 200,
      Math.max(...locations.map((p) => p.y)) + 200,
    ];
    for (const y of ys) {
      const outside = structuredClone(layout);
      addSegment(
        outside,
        outputNets[0]!,
        { x, y },
        { x: x + 4 * layout.presentation.grid, y },
      );
      const worse = computeEnergyV2(outside, resolver);
      expect(worse.details.envelopeBreaches).toBe(1);
      expect(worse.topo).toBe(energy.topo);
      expect(worse.route).toBeGreaterThan(energy.route);
    }
  }, 15_000);
});
