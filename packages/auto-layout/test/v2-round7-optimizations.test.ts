import { executeTransaction } from "@icm/edit-engine";
import {
  createEmptyProject,
  type Point,
  type SchematicDocument,
} from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { describe, expect, it } from "vitest";
import { pinPoints } from "../src/geometry.js";
import {
  checkGate0Integrity,
  compareEnergyV2,
  computeEnergyV2,
  planAutoLayout,
} from "../src/index.js";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import { generatePlacementCandidatesV2 } from "../src/v2/parametric-placer.js";
import { routeLayoutV2 } from "../src/v2/pathfinder-router.js";
import { circuit } from "./document-fixture.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("layout-geometry", "Layout geometry"),
  builtInSymbols,
);

function declareTerminals(
  doc: SchematicDocument,
  inputs: string[],
  outputs: string[],
) {
  const terminals = (ports: string[], direction: "input" | "output") =>
    ports.map((port) => ({
      id: `terminal-${port}`,
      name: port,
      direction,
      netId: doc.nets.find((net) =>
        net.terminals.some((terminal) => terminal.instanceId === port),
      )!.id,
      interfaceInstanceIds: [port],
    }));
  doc.netlist = {
    name: "layout_geometry",
    formalParameters: [],
    terminals: [...terminals(inputs, "input"), ...terminals(outputs, "output")],
  };
}

function layout(doc: SchematicDocument) {
  const plan = planAutoLayout(doc, resolver, {
    engine: "v2",
    search: { seed: 1, evaluations: 16 },
  });
  expect(
    plan.diagnostics.filter(
      (d) => d.severity === "error" || d.code === "AUTO_LAYOUT_V2_FALLBACK",
    ),
  ).toEqual([]);
  const tx = executeTransaction(
    doc,
    {
      transactionId: "check-layout",
      documentId: doc.id,
      expectedRevision: doc.revision,
      actor: { kind: "agent", id: "layout-test" },
      edits: plan.edits,
    },
    { symbolResolver: resolver },
  );
  expect(tx.ok && tx.applied).toBe(true);
  const gate = checkGate0Integrity(doc, tx.document, resolver);
  expect(gate.ok, gate.reasons.join(", ")).toBe(true);
  const pins = pinPoints(tx.document, resolver);
  return {
    details: computeEnergyV2(tx.document, resolver).details,
    x: (id: string) =>
      tx.document.instances.find((inst) => inst.id === id)!.placement!.position
        .x,
    pin: (id: string, pin: string) =>
      pins.find((p) => p.instanceId === id && p.pinName === pin)!.point,
  };
}

describe("v2 placement and routing geometry", () => {
  it("prefers an interior supply drop over a DC inversion or a 20-bend detour", () => {
    const doc = circuit(
      {
        VDD: "vdd-port",
        GND: "ground",
        R: "resistor",
        load: "resistor",
        A: "port",
        B: "port",
      },
      {
        supply: ["VDD.P", "R.1"],
        series: ["R.2", "load.1"],
        return: ["load.2", "GND.0"],
        signal: ["A.P", "B.P"],
      },
    );
    const positions: Record<string, Point> = {
      VDD: { x: 160, y: 0 },
      GND: { x: 200, y: 560 },
      R: { x: 200, y: 410 },
      load: { x: 200, y: 500 },
      A: { x: 160, y: 290 },
      B: { x: 240, y: 290 },
    };
    for (const inst of doc.instances) {
      inst.placement = {
        position: positions[inst.id]!,
        rotation: inst.id === "B" ? 180 : 0,
        mirror: "none",
      };
    }
    const terminal = (instanceId: string, pinName: string) => ({
      kind: "terminal" as const,
      instanceId,
      pinName,
    });
    const route = (
      netId: string,
      start: ReturnType<typeof terminal>,
      end: ReturnType<typeof terminal>,
      bends: Point[] = [],
    ): SchematicDocument["routes"][number] => ({
      id: netId,
      netId,
      start,
      legs: [
        ...bends.map((position, i) => ({
          id: `${netId}-leg-${i}`,
          to: { kind: "bend" as const, bendId: `${netId}-bend-${i}`, position },
          mode: "manual" as const,
        })),
        {
          id: `${netId}-end`,
          to: { kind: "endpoint", endpoint: end },
          mode: "manual",
        },
      ],
    });
    const supplyRoute = (bends: Point[]) =>
      route("supply", terminal("VDD", "P"), terminal("R", "1"), bends);
    doc.routes = [
      supplyRoute([{ x: 200, y: 20 }]),
      route("signal", terminal("A", "P"), terminal("B", "P")),
      route("series", terminal("R", "2"), terminal("load", "1")),
      route("return", terminal("load", "2"), terminal("GND", "0")),
    ];
    const inverted = structuredClone(doc);
    inverted.instances.find((inst) => inst.id === "R")!.placement!.rotation =
      180;

    // The detour stays to the right of the signal until it is below the bus.
    const detour = structuredClone(doc);
    const tracks = Array.from({ length: 10 }, (_, i) => ({
      x: i === 9 ? 200 : 260 + (i % 2) * 20,
      y: i === 9 ? 330 : 40 + i * 30,
    }));
    detour.routes[0] = supplyRoute(
      tracks.flatMap(({ x, y }, i) => [
        { x: tracks[i - 1]?.x ?? 160, y },
        { x, y },
      ]),
    );

    const crossing = computeEnergyV2(doc, resolver);
    const inversion = computeEnergyV2(inverted, resolver);
    const scenic = computeEnergyV2(detour, resolver);
    expect(crossing.details.envelopeBreaches).toBe(0);
    expect(crossing.details.railCrossings).toBe(1);
    expect(crossing.topo).toBe(0);
    expect(inversion.details.potentialInversions).toBe(1);
    expect(scenic.details.railCrossings).toBe(0);
    expect(scenic.details.bends).toBe(20);
    expect(scenic.topo).toBe(0);
    expect(compareEnergyV2(crossing, inversion)).toBeLessThan(0);
    expect(compareEnergyV2(crossing, scenic)).toBeLessThan(0);
  });

  it("aligns a series input resistor and keeps a gate shunt vertical", () => {
    const doc = circuit(
      {
        stimulus: "voltage-source",
        inputR: "resistor",
        shuntC: "capacitor",
        amplifier: "nmos",
        loadR: "resistor",
        supply: "vdd-port",
        returnMarker: "ground",
      },
      {
        net_stimulus: ["stimulus.+", "inputR.1"],
        gate: ["inputR.2", "shuntC.1", "amplifier.G"],
        gnd: ["stimulus.-", "shuntC.2", "amplifier.S", "returnMarker.0"],
        drain: ["amplifier.D", "loadR.2"],
        vdd: ["supply.P", "loadR.1"],
      },
    );
    doc.connectivityEvidence.push(
      {
        id: "stimulus-source",
        kind: "spice-source",
        netId: "net_stimulus",
        sourceNetId: "net_stimulus",
      },
      {
        id: "stimulus-name",
        kind: "name-claim",
        netId: "net_stimulus",
        name: "DRIVE",
        scope: "global",
        owner: { kind: "global-declaration", sourceNetId: "net_stimulus" },
      },
    );
    const { details, pin, x } = layout(doc);
    expect(details.crossings).toBe(0);
    expect(x("stimulus")).toBeLessThan(x("inputR"));
    expect(x("inputR")).toBeLessThan(x("amplifier"));
    const r1 = pin("inputR", "1");
    const r2 = pin("inputR", "2");
    expect(r1.y).toBe(r2.y);
    expect(r1.x).not.toBe(r2.x);
    const c1 = pin("shuntC", "1");
    const c2 = pin("shuntC", "2");
    expect(c1.x).toBe(c2.x);
    expect(c1.y).toBeLessThan(c2.y);
  });

  it("keeps a cross-stage feedback capacitor horizontal", () => {
    const doc = circuit(
      {
        input: "port",
        output: "port",
        first: "voltage-amplifier",
        second: "voltage-amplifier",
        feedback: "capacitor",
      },
      {
        net_input: ["input.P", "first.IN", "feedback.1"],
        link: ["first.OUT", "second.IN"],
        net_output: ["output.P", "second.OUT", "feedback.2"],
      },
    );
    declareTerminals(doc, ["input"], ["output"]);
    const ir = compileCircuitV2(doc, resolver, {});
    if ("error" in ir) throw new Error(ir.error.message);
    expect(ir.feedbackModules.map((mod) => mod.memberIds)).toEqual([
      ["feedback"],
    ]);
    const candidates = generatePlacementCandidatesV2(ir, {
      search: { seed: 1, evaluations: 16 },
    });
    expect(candidates.length).toBeGreaterThan(0);
    for (const candidate of candidates) {
      const placement = candidate.placements.get("feedback")!;
      const pose = ir.instances
        .get("feedback")!
        .poses.find(
          (option) =>
            option.rotation === placement.rotation &&
            option.mirror === placement.mirror,
        )!;
      expect(pose.pinOffsets.get("1")!.contact.y).toBe(
        pose.pinOffsets.get("2")!.contact.y,
      );
    }
    const { details, pin, x } = layout(doc);
    expect(x("input")).toBeLessThan(x("first"));
    expect(x("first")).toBeLessThan(x("second"));
    expect(x("second")).toBeLessThan(x("output"));
    expect(pin("feedback", "1").y).toBe(pin("feedback", "2").y);
    expect(pin("feedback", "1").x).not.toBe(pin("feedback", "2").x);
    expect(details.signalCrossings).toBe(0);
  });

  it("keeps a terminal stage's output beyond its upstream feedback receiver", () => {
    const doc = circuit(
      {
        input: "port",
        output: "port",
        first: "opamp",
        second: "voltage-amplifier",
        feedback: "capacitor",
        stimulus: "voltage-source",
        reference: "ground",
      },
      {
        net_input: ["input.P", "first.IN+", "stimulus.+"],
        gnd: ["stimulus.-", "reference.0"],
        link: ["first.OUT", "second.IN", "feedback.1"],
        net_output: ["output.P", "second.OUT", "first.IN-", "feedback.2"],
      },
    );
    const ir = compileCircuitV2(doc, resolver, {});
    if ("error" in ir) throw new Error(ir.error.message);
    expect(ir.nets.get("net_output")?.role).toBe("internal");
    expect(ir.forwardRanks.get("first")).toBeLessThan(
      ir.forwardRanks.get("second")!,
    );
    expect(ir.feedbackModules.map((mod) => mod.memberIds)).toEqual([
      ["feedback"],
    ]);
    const [candidate] = generatePlacementCandidatesV2(ir, {
      search: { seed: 1, evaluations: 16 },
    });
    if (!candidate) throw new Error("Expected a placement candidate");
    const x = (id: string) => candidate.placements.get(id)!.position.x;
    expect(x("second")).toBeLessThan(x("output"));
    expect(x("input")).toBeLessThan(x("first"));
    expect(x("first")).toBeLessThan(x("second"));
    const { rotation, mirror } = candidate.placements.get("feedback")!;
    const pose = ir.instances
      .get("feedback")!
      .poses.find(
        (pose) => pose.rotation === rotation && pose.mirror === mirror,
      )!;
    expect(pose.pinOffsets.get("1")!.contact.y).toBe(
      pose.pinOffsets.get("2")!.contact.y,
    );
    // Port instances require formal ownership when committing schematic edits.
    const routed = routeLayoutV2(ir, candidate, resolver, {});
    expect(routed.unroutedNets).toEqual([]);
    expect(routed.crossings).toBe(0);
  });

  it("faces both gates upstream on each complementary stack", () => {
    const doc = circuit(
      {
        input: "port",
        output: "port",
        supply: "vdd-port",
        returnMarker: "ground",
        firstP: "pmos",
        firstN: "nmos",
        secondP: "pmos",
        secondN: "nmos",
      },
      {
        vdd: ["supply.P", "firstP.S", "secondP.S"],
        gnd: ["returnMarker.0", "firstN.S", "secondN.S"],
        net_input: ["input.P", "firstP.G", "firstN.G"],
        link: ["firstP.D", "firstN.D", "secondP.G", "secondN.G"],
        net_output: ["output.P", "secondP.D", "secondN.D"],
      },
    );
    declareTerminals(doc, ["input"], ["output"]);
    const { details, pin } = layout(doc);
    expect(details.signalCrossings).toBe(0);
    for (const id of ["firstP", "firstN", "secondP", "secondN"]) {
      expect(pin(id, "G").x).toBeLessThan(pin(id, "D").x);
    }
  });

  it("routes a mirror-loaded differential pair and drain tap with axial pin exits", () => {
    const doc = circuit(
      {
        inputP: "port",
        inputN: "port",
        bias: "port",
        output: "port",
        supply: "vdd-port",
        returnMarker: "ground",
        left: "nmos",
        right: "nmos",
        reference: "pmos",
        mirror: "pmos",
        tail: "nmos",
      },
      {
        vdd: ["supply.P", "reference.S", "mirror.S"],
        gnd: ["returnMarker.0", "tail.S"],
        net_inputP: ["inputP.P", "left.G"],
        net_inputN: ["inputN.P", "right.G"],
        net_bias: ["bias.P", "tail.G"],
        net_mirror: ["reference.G", "reference.D", "mirror.G", "left.D"],
        net_output: ["output.P", "mirror.D", "right.D"],
        net_tail: ["left.S", "right.S", "tail.D"],
      },
    );
    declareTerminals(doc, ["inputP", "inputN", "bias"], ["output"]);
    const { details } = layout(doc);
    expect(details.crossings).toBe(0);
    expect(details.sidewaysDepartures).toBe(0);
  });
});
