import { diagnoseVisualQuality, visibleInstanceBounds } from "@icm/derived";
import {
  createEmptyProject,
  createRoutePath,
  type Instance,
  type Point,
  type RouteEndpoint,
  type SchematicDocument,
  type SymbolPrimitive,
} from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { describe, expect, it } from "vitest";
import { pinPoints } from "../src/geometry.js";
import {
  checkGate0Integrity,
  compareEnergyV2,
  compareWithHumanReference,
  computeEnergyV2,
} from "../src/v2/energy.js";
import {
  deriveEffectiveRails,
  deriveLogicalNetRolesV2,
} from "../src/v2/energy-device-roles.js";
import { countSignalEnvelopeBreachesV2 } from "../src/v2/energy-envelope.js";
import { extractRouteGeometryPairs } from "../src/v2/energy-routing.js";
import { signalFlowGraphV2 } from "../src/v2/energy-signal-flow.js";
import { circuit } from "./document-fixture.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("synthetic", "Synthetic"),
  builtInSymbols,
);
type Rotation = NonNullable<Instance["placement"]>["rotation"];

function place(
  document: SchematicDocument,
  positions: Record<string, readonly [number, number, Rotation?]>,
) {
  for (const instance of document.instances) {
    const [x, y, rotation = 0] = positions[instance.id]!;
    instance.placement = { position: { x, y }, rotation, mirror: "none" };
  }
  document.presentation.grid = 5;
  return document;
}

function terminal(instanceId: string, pinName: string): RouteEndpoint {
  return { kind: "terminal", instanceId, pinName };
}

function draw(
  document: SchematicDocument,
  netId: string,
  start: RouteEndpoint | Point,
  end: RouteEndpoint | Point,
  bends: Point[] = [],
) {
  const id = `wire-${document.routes.length}`;
  const endpoint = (
    value: Point | RouteEndpoint,
    side: string,
  ): RouteEndpoint => {
    if ("kind" in value) return value;
    const junctionId = `${id}-${side}`;
    document.junctions.push({
      id: junctionId,
      netId,
      position: value,
      role: "branch",
    });
    return { kind: "junction", junctionId };
  };
  if (!document.nets.some((net) => net.id === netId))
    document.nets.push({ id: netId, terminals: [] });
  document.routes.push(
    createRoutePath({
      id,
      netId,
      start: endpoint(start, "start"),
      end: endpoint(end, "end"),
      bends,
      modes: Array.from({ length: bends.length + 1 }, () => "manual"),
    }),
  );
}

function point(doc: SchematicDocument, id: string, name: string): Point {
  return pinPoints(doc, resolver).find(
    ({ instanceId, pinName }) => id === instanceId && name === pinName,
  )!.point;
}

const energy = (doc: SchematicDocument) => computeEnergyV2(doc, resolver);

function addCrossings(doc: SchematicDocument, count: number) {
  draw(doc, "trunk", { x: 100, y: 0 }, { x: 220, y: 0 });
  for (let i = 0; i < count; i++) {
    const x = 110 + 10 * i;
    draw(doc, `crossing-${i}`, { x, y: -20 }, { x, y: 20 });
  }
}

function addCorners(doc: SchematicDocument, count: number) {
  for (let i = 0; i < count; i++) {
    const x = 300 + 20 * i;
    draw(doc, `corner-${i}`, { x, y: 0 }, { x: x + 10, y: 10 }, [{ x, y: 10 }]);
  }
}

function flowContext(doc: SchematicDocument) {
  const { logicalRoles } = deriveLogicalNetRolesV2(doc, resolver);
  const rails = deriveEffectiveRails(doc, resolver, logicalRoles);
  return { roles: logicalRoles, rails };
}

function feedback(doc: SchematicDocument) {
  const { roles, rails } = flowContext(doc);
  return signalFlowGraphV2(doc, doc.instances, resolver, roles, rails);
}

describe("Round 13 objective evaluation", () => {
  it("trades one full flow inversion against crossings and corners, with hard polarity above both", () => {
    const clean = place(circuit({ block: "buffer" }, {}), {
      block: [0, 0, 180],
    });
    addCrossings(clean, 1);
    const tangled = place(circuit({ block: "buffer" }, {}), { block: [0, 0] });
    addCrossings(tangled, 10);
    addCorners(tangled, 30);
    const good = energy(clean);
    const bad = energy(tangled);
    expect(good.details).toMatchObject({
      signalCrossings: 1,
      visibleCorners: 0,
      forwardFlowInversions: 1,
    });
    expect(bad.details).toMatchObject({
      signalCrossings: 10,
      visibleCorners: 30,
      forwardFlowInversions: 0,
    });
    expect([good.topo, bad.topo, good.struct, bad.struct]).toEqual([
      0, 0, 0, 0,
    ]);
    expect(compareEnergyV2(good, bad)).toBe(-1);
    expect(good.total).toBe(good.topo + good.struct + good.route + good.space);

    const forward = structuredClone(clean);
    forward.instances[0]!.placement!.rotation = 0;
    expect(good.route - energy(forward).route).toBeCloseTo(480);

    clean.instances.push({
      id: "source",
      symbolId: "voltage-source",
      placement: { position: { x: -200, y: 0 }, rotation: 180, mirror: "none" },
    });
    const hardError = energy(clean);
    expect(hardError.details.transistorOrientationViolations).toBe(1);
    expect(hardError.route).toBeGreaterThan(energy(forward).route);
  });

  it.each(["current-source", "vccs", "cccs"])(
    "does not infer voltage headroom from a %s arrow on floating signal nets",
    (symbol) => {
      const doc = place(
        circuit(
          { upper: "resistor", bias: symbol, lower: "resistor" },
          {
            a: ["upper.2", "bias.+"],
            b: ["bias.-", "lower.1"],
          },
        ),
        { upper: [0, -100], bias: [0, 0], lower: [0, 100] },
      );
      expect(energy(doc).details.potentialInversions).toBe(0);
      doc.instances[1]!.placement!.rotation = 180;
      expect(energy(doc).details.potentialInversions).toBe(0);
    },
  );

  it("includes direct transistor self-feedback and exempts its bottom return beneath local grounds", () => {
    const doc = place(
      circuit(
        { gain: "nmos", reference: "ground" },
        { loop: ["gain.D", "gain.G"], ground: ["gain.S", "reference.0"] },
      ),
      { gain: [0, 0], reference: [10, 100] },
    );
    const drain = point(doc, "gain", "D");
    const gate = point(doc, "gain", "G");
    draw(doc, "ground", terminal("gain", "S"), terminal("reference", "0"));
    draw(doc, "loop", terminal("gain", "D"), terminal("gain", "G"), [
      { x: drain.x, y: -50 },
      { x: 75, y: -50 },
      { x: 75, y: 150 },
      { x: -75, y: 150 },
      { x: -75, y: gate.y },
    ]);
    expect(feedback(doc).sccOf.has("gain")).toBe(true);
    expect(feedback(doc).feedbackNets).toEqual(new Set(["loop"]));
    expect(energy(doc).details.envelopeBreaches).toBe(0);
    const envelope = () =>
      countSignalEnvelopeBreachesV2(
        doc,
        resolver,
        flowContext(doc).rails,
        extractRouteGeometryPairs(doc, resolver),
      );
    expect(envelope()).toBe(0);

    const dangling = structuredClone(doc);
    draw(dangling, "loop", { x: 100, y: 175 }, { x: 150, y: 175 });
    expect(feedback(dangling).feedbackNets.has("loop")).toBe(true);
    expect(energy(dangling).details.envelopeBreaches).toBe(1);

    doc.nets.find(({ id }) => id === "loop")!.terminals.pop();
    doc.routes.pop();
    draw(doc, "loop", terminal("gain", "D"), { x: -75, y: 150 }, [
      { x: drain.x, y: -50 },
      { x: 75, y: -50 },
      { x: 75, y: 150 },
    ]);
    expect(envelope()).toBe(1);
  });

  it("exempts a two-stage bottom return under local ground and recognizes a block tied to itself", () => {
    const doc = place(
      circuit(
        { first: "buffer", second: "buffer", reference: "ground" },
        {
          forward: ["first.Y", "second.A"],
          loop: ["second.Y", "first.A"],
          gnd: ["reference.0"],
        },
      ),
      { first: [0, 0], second: [160, 0], reference: [80, 100] },
    );
    draw(doc, "forward", terminal("first", "Y"), terminal("second", "A"));
    const from = point(doc, "second", "Y");
    const to = point(doc, "first", "A");
    draw(doc, "loop", terminal("second", "Y"), terminal("first", "A"), [
      { x: from.x + 20, y: from.y },
      { x: from.x + 20, y: 150 },
      { x: to.x - 20, y: 150 },
      { x: to.x - 20, y: to.y },
    ]);
    expect(feedback(doc).feedbackNets).toEqual(new Set(["forward", "loop"]));
    expect(energy(doc).details.envelopeBreaches).toBe(0);

    const self = place(
      circuit({ block: "buffer" }, { loop: ["block.A", "block.Y"] }),
      {
        block: [0, 0, 180],
      },
    );
    expect(feedback(self).sccOf.has("block")).toBe(true);
    expect(feedback(self).feedbackNets).toEqual(new Set(["loop"]));
    expect(energy(self).details.forwardFlowInversions).toBe(0);
  });

  it("detects a regulated return through passives and retains a forward edge outside the cycle", () => {
    const doc = place(
      circuit(
        {
          cascode: "nmos",
          sensor: "buffer",
          filter: "resistor",
          next: "buffer",
        },
        {
          sense: ["cascode.S", "sensor.A"],
          regulate: ["sensor.Y", "filter.1"],
          gate: ["filter.2", "cascode.G"],
          output: ["cascode.D", "next.A"],
        },
      ),
      {
        cascode: [0, 0],
        sensor: [120, 0, 180],
        filter: [120, -80],
        next: [240, 0],
      },
    );
    const graph = feedback(doc);
    expect(graph.sccOf.has("cascode")).toBe(true);
    expect(graph.sccOf.get("cascode")).toBe(graph.sccOf.get("sensor"));
    expect(graph.sccOf.has("next")).toBe(false);
    expect(graph.feedbackNets).toEqual(new Set(["sense", "regulate", "gate"]));
    expect(graph.topologyEdges).toContainEqual({
      from: "cascode",
      to: "next",
      net: "output",
    });
    expect(energy(doc).details.forwardFlowInversions).toBe(0);
    doc.nets.find(({ id }) => id === "gate")!.terminals.pop();
    expect(feedback(doc).feedbackNets.size).toBe(0);
    expect(energy(doc).details.forwardFlowInversions).toBeGreaterThan(0);
  });

  it("prices a buried supply and a strictly interior signal port at 1,200 per device each", () => {
    const doc = place(
      circuit(
        {
          left: "resistor",
          right: "resistor",
          supply: "vdd-port",
          probe: "port",
        },
        { input: ["probe.P", "left.1"], power: ["supply.P"] },
      ),
      {
        left: [0, 0],
        right: [100, 100],
        supply: [200, -100],
        probe: [200, 50],
      },
    );
    doc.netlist = {
      name: "Synthetic",
      formalParameters: [],
      terminals: [
        {
          id: "input-terminal",
          name: "Input",
          direction: "input",
          netId: "input",
          interfaceInstanceIds: ["probe"],
        },
      ],
    };
    const baseline = energy(doc);
    expect(baseline.details).toMatchObject({
      buriedSupplyMarkers: 0,
      interiorSignalPorts: 0,
    });
    const core = visibleInstanceBounds(doc, resolver);
    const top = core.find(({ id }) => id === "left")!.bounds;
    doc.instances[2]!.placement!.position.y = top.y + 2 * doc.presentation.grid;
    doc.instances[3]!.placement!.position.x = top.x;
    expect(energy(doc).details).toMatchObject({
      buriedSupplyMarkers: 0,
      interiorSignalPorts: 0,
    });
    doc.instances[2]!.placement!.position.x = 0;
    doc.instances[2]!.placement!.position.y = 50;
    doc.instances[3]!.placement!.position.x = 50;
    const interior = energy(doc);
    expect(interior.details).toMatchObject({
      buriedSupplyMarkers: 1,
      interiorSignalPorts: 1,
    });
    expect(interior.route - baseline.route).toBeCloseTo(1_000 / 2);
    expect(interior.topo).toBe(baseline.topo);
  });

  it("allows separate supply seats for vertically reflected signal halves", () => {
    const doc = place(
      circuit(
        {
          top: "pnp",
          bottom: "pnp",
          amp: "opamp-differential",
          upper: "vdd-port",
          lower: "vdd-port",
          return: "ground",
        },
        {
          plus: ["amp.IN+", "top.E"],
          minus: ["amp.IN-", "bottom.E"],
          gnd: ["return.0", "top.C", "bottom.C"],
          power: ["upper.P", "lower.P"],
        },
      ),
      {
        top: [0, -100],
        bottom: [0, 100, 180],
        amp: [150, 0],
        upper: [0, -180],
        lower: [0, 180, 180],
        return: [-100, 0],
      },
    );
    doc.instances[1]!.placement!.mirror = "horizontal";
    expect(energy(doc).details.buriedSupplyMarkers).toBe(0);
  });

  it("prices comparable differential passive branches once, across both input and output pairs", () => {
    const doc = place(
      circuit(
        {
          amp: "opamp-differential",
          top: "resistor",
          bottom: "resistor",
          loadTop: "capacitor",
          loadBottom: "capacitor",
        },
        {
          inTop: ["amp.IN-", "top.1"],
          inBottom: ["amp.IN+", "bottom.1"],
          outTop: ["amp.OUT-", "loadTop.1"],
          outBottom: ["amp.OUT+", "loadBottom.1"],
        },
      ),
      {
        amp: [0, 0],
        top: [-100, -85],
        bottom: [-100, 85],
        loadTop: [100, -85],
        loadBottom: [100, 85],
      },
    );
    const aligned = energy(doc);
    expect(aligned.details.diffPassiveAsymmetry).toBe(0);
    doc.instances[2]!.placement!.position.x -= 10;
    expect(energy(doc).details.diffPassiveAsymmetry).toBe(0);
    doc.instances[2]!.placement!.position.x -= 5;
    doc.instances[4]!.placement!.position.x += 15;
    const staggered = energy(doc);
    expect(staggered.details.diffPassiveAsymmetry).toBe(2);
    expect(staggered.route - aligned.route).toBeCloseTo((2 * 1_000) / 5);
    doc.instances[2]!.symbolId = "capacitor";
    expect(energy(doc).details.diffPassiveAsymmetry).toBe(1);
  });

  it("filters an empty triangular corner and detects a foreign segment crossing the drawn path", () => {
    const corner = place(circuit({ amp: "opamp" }, {}), { amp: [0, 0] });
    draw(corner, "probe", { x: 15, y: 20 }, { x: 25, y: 20 });
    expect(
      diagnoseVisualQuality(corner, resolver).map(({ code }) => code),
    ).toContain("VISUAL_WIRE_THROUGH_SYMBOL");
    const cornerGate = checkGate0Integrity(corner, corner, resolver);
    expect(cornerGate).toMatchObject({
      ok: true,
      unsafeProblems: 0,
      criticalVisualViolations: { VISUAL_WIRE_THROUGH_SYMBOL: 0 },
    });

    const crossing = place(circuit({ amp: "opamp" }, {}), { amp: [0, 0] });
    draw(crossing, "probe", { x: -15, y: 0 }, { x: -15, y: 25 });
    expect(checkGate0Integrity(crossing, crossing, resolver)).toMatchObject({
      ok: false,
      unsafeProblems: 1,
      criticalVisualViolations: { VISUAL_WIRE_THROUGH_SYMBOL: 1 },
    });
  });

  it.each<{
    description: string;
    primitive: SymbolPrimitive;
    hit: Point;
    empty: Point;
  }>([
    {
      description: "a diagonal polyline",
      primitive: {
        kind: "polyline",
        points: [
          { x: -20, y: -20 },
          { x: 0, y: 0 },
          { x: 20, y: 20 },
        ],
      },
      hit: { x: 0, y: 0 },
      empty: { x: 0, y: 15 },
    },
    {
      description: "an open circle",
      primitive: { kind: "circle", center: { x: 0, y: 0 }, radius: 20 },
      hit: { x: 0, y: 20 },
      empty: { x: 0, y: 0 },
    },
    {
      description: "the interior of a filled polygon",
      primitive: {
        kind: "polygon",
        fill: "foreground",
        stroke: "none",
        points: [
          { x: -30, y: -20 },
          { x: 30, y: -20 },
          { x: 0, y: 20 },
        ],
      },
      hit: { x: 0, y: 0 },
      empty: { x: 15, y: 15 },
    },
    {
      description: "a curved path with compact arc flags",
      primitive: {
        kind: "path",
        data: "M-20 0 a20 20 0 0120 -20 Q16 -20 20 0 T20 20",
        bounds: { x: -20, y: -20, width: 55, height: 40 },
      },
      hit: { x: 0, y: -20 },
      empty: { x: 0, y: 10 },
    },
  ])(
    "recognizes painted geometry of $description and ignores empty space",
    ({ primitive, hit, empty }) => {
      const project = createEmptyProject("geometry", "Geometry");
      project.componentDefinitions = [
        {
          symbol: {
            id: "ink-fixture",
            name: "Ink fixture",
            schemaVersion: 1,
            viewBox: { x: -35, y: -35, width: 70, height: 70 },
            pins: [
              {
                name: "P",
                role: "passive",
                at: { x: -30, y: 0 },
                direction: "west",
                presentation: { visibility: "visible", leadLength: 10 },
              },
            ],
            primitives: [
              { kind: "line", from: { x: -30, y: -30 }, to: { x: -30, y: 30 } },
              { kind: "line", from: { x: 30, y: -30 }, to: { x: 30, y: 30 } },
              { ...primitive, part: "sample" },
            ],
            variants: [
              {
                id: "hide-ink",
                hiddenPinNames: [],
                hiddenPrimitiveParts: ["sample"],
              },
            ],
          },
        },
      ];
      const custom = createProjectSymbolResolver(project, builtInSymbols);
      const gate = (point: Point, hide: boolean) => {
        const doc = place(circuit({ shape: "ink-fixture" }, {}), {
          shape: [0, 0, 90],
        });
        if (hide) doc.instances[0]!.symbolVariantId = "hide-ink";
        draw(
          doc,
          "wire",
          { x: -point.y, y: point.x - 5 },
          { x: -point.y, y: point.x + 5 },
        );
        return checkGate0Integrity(doc, doc, custom).criticalVisualViolations
          .VISUAL_WIRE_THROUGH_SYMBOL;
      };
      expect(gate(hit, false)).toBe(1);
      expect(gate(empty, false)).toBe(0);
      expect(gate(hit, true)).toBe(0);
    },
  );

  it("excludes a supply pin's own exit and still rejects foreign conductor overlap", () => {
    const doc = place(
      circuit(
        { amp: "opamp", supply: "vdd-port" },
        { power: ["amp.VDD", "supply.P"] },
      ),
      { amp: [0, 0], supply: [0, -100] },
    );
    draw(doc, "power", terminal("amp", "VDD"), terminal("supply", "P"));
    expect(checkGate0Integrity(doc, doc, resolver).ok).toBe(true);
    draw(doc, "foreign", { x: 0, y: -85 }, { x: 0, y: -65 });
    expect(checkGate0Integrity(doc, doc, resolver).unsafeProblems).toBe(1);
  });

  it("ranks a Gate 0 pass by energy even when the reference fails Gate 0", () => {
    const betweenResistors = (bends: Point[]) => {
      const doc = place(
        circuit(
          { amp: "opamp", left: "resistor", right: "resistor" },
          { signal: ["left.1", "right.2"] },
        ),
        { amp: [0, 0], left: [-150, 0, 90], right: [150, 0, 90] },
      );
      draw(doc, "signal", terminal("left", "1"), terminal("right", "2"), bends);
      return doc;
    };
    const human = betweenResistors([]);
    const candidate = betweenResistors([
      { x: -100, y: 0 },
      { x: -100, y: -80 },
      { x: 100, y: -80 },
      { x: 100, y: 0 },
    ]);
    expect(checkGate0Integrity(human, human, resolver).ok).toBe(false);
    const candidateGate = checkGate0Integrity(human, candidate, resolver);
    expect(candidateGate.ok, candidateGate.reasons.join(", ")).toBe(true);
    const comparison = compareWithHumanReference(human, candidate, resolver);
    expect(
      compareEnergyV2(comparison.resultEnergy, comparison.humanEnergy),
    ).toBe(1);
    expect(comparison.outcome).toBe("worse");
    expect(compareWithHumanReference(candidate, human, resolver).outcome).toBe(
      "worse",
    );
    expect(
      compareWithHumanReference(candidate, candidate, resolver).outcome,
    ).toBe("tie");
    const tangledHuman = betweenResistors([
      { x: -110, y: 0 },
      { x: -110, y: -200 },
      { x: -100, y: -200 },
      { x: -100, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 200 },
      { x: 110, y: 200 },
      { x: 110, y: 0 },
    ]);
    expect(checkGate0Integrity(tangledHuman, tangledHuman, resolver).ok).toBe(
      false,
    );
    expect(
      compareWithHumanReference(tangledHuman, candidate, resolver).outcome,
    ).toBe("better");
  });
});
