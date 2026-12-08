import { describe, expect, it } from "vitest";
import {
  CircuitProjectSchema,
  createEmptyProject,
  type Point,
  type RouteEndpoint,
  type SchematicDocument,
} from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { computeEnergyV2 } from "../src/index.js";
import {
  classifyCrossingsV2,
  countGeometricBendsV2,
  extractRouteGeometryPairs,
} from "../src/v2/energy-routing.js";
import {
  buildMergedNetWires,
  buildSubdividedWireGraph,
  deduplicatedBaseNetWireLengths,
} from "../src/v2/energy-wire-merge.js";
import { deriveEffectiveRails } from "../src/v2/energy-device-roles.js";
import { classifyNets } from "../src/net-roles.js";

function shiftPoint(p: Point, dx: number, dy: number): Point {
  return { x: p.x + dx, y: p.y + dy };
}

function oneLeg(
  id: string,
  netId: string,
  start: RouteEndpoint,
  end: RouteEndpoint,
) {
  return {
    id,
    netId,
    start,
    legs: [
      {
        id: `${id}-leg`,
        to: { kind: "endpoint" as const, endpoint: end },
        mode: "manual" as const,
      },
    ],
  };
}

function translateDocument(
  doc: SchematicDocument,
  dx: number,
  dy: number,
): SchematicDocument {
  const next = structuredClone(doc);
  for (const inst of next.instances) {
    if (inst.placement) {
      inst.placement.position = shiftPoint(inst.placement.position, dx, dy);
    }
  }
  for (const j of next.junctions) {
    j.position = shiftPoint(j.position, dx, dy);
  }
  for (const r of next.routes) {
    for (const leg of r.legs) {
      if (leg.to.kind === "bend") {
        leg.to.position = shiftPoint(leg.to.position, dx, dy);
      }
    }
  }
  return next;
}

function buildDiagonalForkProject(options: {
  grid: number;
  forkOrigin: Point;
  branchA: Point;
  branchB: Point;
  crossStart: Point;
  crossEnd: Point;
}) {
  const project = createEmptyProject("proj-diag-fork", "DiagFork");
  const doc = project.documents[0]!;
  doc.presentation.grid = options.grid;
  doc.netlist = {
    name: "diag_fork",
    formalParameters: [],
    terminals: [
      {
        id: "term-fork",
        name: "FORK",
        direction: "input",
        netId: "n_fork",
        interfaceInstanceIds: ["P_F0"],
      },
      {
        id: "term-vert",
        name: "VERT",
        direction: "input",
        netId: "n_vert",
        interfaceInstanceIds: ["P_V1"],
      },
    ],
  };

  const rNet = { parameters: { value: "1k" } };
  const portXA = options.forkOrigin.x - 100 * options.grid;
  const rightX =
    Math.max(options.branchA.x, options.branchB.x) + 100 * options.grid;
  const gndRightX = rightX + 120 * options.grid;

  doc.instances.push(
    {
      id: "P_F0",
      symbolId: "port",
      placement: {
        position: { x: portXA, y: options.forkOrigin.y },
        rotation: 0,
        mirror: "none",
      },
    },
    {
      id: "R_F1",
      symbolId: "resistor",
      reference: "R1",
      netlist: rNet,
      placement: {
        position: { x: rightX, y: options.branchA.y },
        rotation: 270,
        mirror: "none",
      },
    },
    {
      id: "GND_F1",
      symbolId: "ground",
      placement: {
        position: { x: gndRightX, y: options.branchA.y + 40 * options.grid },
        rotation: 0,
        mirror: "none",
      },
    },
    {
      id: "R_F2",
      symbolId: "resistor",
      reference: "R2",
      netlist: rNet,
      placement: {
        position: { x: rightX, y: options.branchB.y + 80 * options.grid },
        rotation: 270,
        mirror: "none",
      },
    },
    {
      id: "GND_F2",
      symbolId: "ground",
      placement: {
        position: { x: gndRightX, y: options.branchB.y + 120 * options.grid },
        rotation: 0,
        mirror: "none",
      },
    },
    {
      id: "P_V1",
      symbolId: "port",
      placement: {
        position: {
          x: options.crossStart.x,
          y: options.crossStart.y - 40 * options.grid,
        },
        rotation: 90,
        mirror: "none",
      },
    },
    {
      id: "R_V2",
      symbolId: "resistor",
      reference: "R3",
      netlist: rNet,
      placement: {
        position: {
          x: options.crossEnd.x,
          y: options.crossEnd.y + 80 * options.grid,
        },
        rotation: 0,
        mirror: "none",
      },
    },
    {
      id: "GND_V2",
      symbolId: "ground",
      placement: {
        position: {
          x: options.crossEnd.x,
          y: options.crossEnd.y + 180 * options.grid,
        },
        rotation: 0,
        mirror: "none",
      },
    },
  );

  doc.junctions.push(
    { id: "J0", netId: "n_fork", position: options.forkOrigin, role: "branch" },
    { id: "J1", netId: "n_fork", position: options.branchA, role: "branch" },
    { id: "J2", netId: "n_fork", position: options.branchB, role: "branch" },
    {
      id: "JV1",
      netId: "n_vert",
      position: options.crossStart,
      role: "branch",
    },
    { id: "JV2", netId: "n_vert", position: options.crossEnd, role: "branch" },
  );

  doc.nets.push(
    {
      id: "n_fork",
      terminals: [
        { instanceId: "P_F0", pinName: "P" },
        { instanceId: "R_F1", pinName: "1" },
        { instanceId: "R_F2", pinName: "1" },
      ],
    },
    {
      id: "n_vert",
      terminals: [
        { instanceId: "P_V1", pinName: "P" },
        { instanceId: "R_V2", pinName: "1" },
      ],
    },
    {
      id: "gnd",
      terminals: [
        { instanceId: "R_F1", pinName: "2" },
        { instanceId: "R_F2", pinName: "2" },
        { instanceId: "R_V2", pinName: "2" },
        { instanceId: "GND_F1", pinName: "0" },
        { instanceId: "GND_F2", pinName: "0" },
        { instanceId: "GND_V2", pinName: "0" },
      ],
    },
  );

  doc.routes.push(
    oneLeg(
      "r_f_in",
      "n_fork",
      { kind: "terminal", instanceId: "P_F0", pinName: "P" },
      { kind: "junction", junctionId: "J0" },
    ),
    oneLeg(
      "r_f_a",
      "n_fork",
      { kind: "junction", junctionId: "J0" },
      { kind: "junction", junctionId: "J1" },
    ),
    oneLeg(
      "r_f_a_out",
      "n_fork",
      { kind: "junction", junctionId: "J1" },
      { kind: "terminal", instanceId: "R_F1", pinName: "1" },
    ),
    oneLeg(
      "r_f_b",
      "n_fork",
      { kind: "junction", junctionId: "J0" },
      { kind: "junction", junctionId: "J2" },
    ),
    oneLeg(
      "r_f_b_out",
      "n_fork",
      { kind: "junction", junctionId: "J2" },
      { kind: "terminal", instanceId: "R_F2", pinName: "1" },
    ),
    oneLeg(
      "r_v_in",
      "n_vert",
      { kind: "terminal", instanceId: "P_V1", pinName: "P" },
      { kind: "junction", junctionId: "JV1" },
    ),
    oneLeg(
      "r_v_cross",
      "n_vert",
      { kind: "junction", junctionId: "JV1" },
      { kind: "junction", junctionId: "JV2" },
    ),
    oneLeg(
      "r_v_out",
      "n_vert",
      { kind: "junction", junctionId: "JV2" },
      { kind: "terminal", instanceId: "R_V2", pinName: "1" },
    ),
    oneLeg(
      "r_g_1",
      "gnd",
      { kind: "terminal", instanceId: "R_F1", pinName: "2" },
      { kind: "terminal", instanceId: "GND_F1", pinName: "0" },
    ),
    oneLeg(
      "r_g_2",
      "gnd",
      { kind: "terminal", instanceId: "R_F2", pinName: "2" },
      { kind: "terminal", instanceId: "GND_F2", pinName: "0" },
    ),
    oneLeg(
      "r_g_3",
      "gnd",
      { kind: "terminal", instanceId: "R_V2", pinName: "2" },
      { kind: "terminal", instanceId: "GND_V2", pinName: "0" },
    ),
  );

  return project;
}

describe("v2 routing geometric & crossing invariants", () => {
  it("preserves signal crossings, wire lengths, and total energy under global translation (Round 8 P2)", () => {
    const project = buildDiagonalForkProject({
      grid: 10,
      forkOrigin: { x: 0, y: 0 },
      branchA: { x: 10000, y: 10 },
      branchB: { x: 10010, y: 10 },
      crossStart: { x: 5000, y: -100 },
      crossEnd: { x: 5000, y: 200 },
    });
    const parsed0 = CircuitProjectSchema.safeParse(project);
    expect(parsed0.success, JSON.stringify(parsed0.error?.issues)).toBe(true);
    const shiftedX = {
      ...project,
      documents: [translateDocument(project.documents[0]!, 1000, 0)],
    };
    const shiftedXY = {
      ...project,
      documents: [translateDocument(project.documents[0]!, 1000, 500)],
    };
    expect(CircuitProjectSchema.safeParse(shiftedX).success).toBe(true);
    expect(CircuitProjectSchema.safeParse(shiftedXY).success).toBe(true);

    const resolver = createProjectSymbolResolver(project, builtInSymbols);
    const e0 = computeEnergyV2(project.documents[0]!, resolver);
    const eX = computeEnergyV2(shiftedX.documents[0]!, resolver);
    const eXY = computeEnergyV2(shiftedXY.documents[0]!, resolver);

    expect(e0.details.signalCrossings).toBe(2);
    expect(eX.details.signalCrossings).toBe(2);
    expect(eXY.details.signalCrossings).toBe(2);

    const pairs0 = extractRouteGeometryPairs(project.documents[0]!, resolver);
    const pairsX = extractRouteGeometryPairs(shiftedX.documents[0]!, resolver);
    const len0 = deduplicatedBaseNetWireLengths(pairs0).get("n_fork")!;
    const lenX = deduplicatedBaseNetWireLengths(pairsX).get("n_fork")!;
    expect(len0).toBeGreaterThan(20010);
    expect(Math.abs(len0 - lenX)).toBeLessThan(1e-9);

    expect(eX.details.wireLength).toBeCloseTo(e0.details.wireLength, 9);
    expect(eXY.details.wireLength).toBeCloseTo(e0.details.wireLength, 9);
    expect(eX.details.bends).toBe(e0.details.bends);
    expect(eXY.details.bends).toBe(e0.details.bends);
    expect(eX.total).toBeCloseTo(e0.total, 9);
    expect(eXY.total).toBeCloseTo(e0.total, 9);
  });

  it("keeps distinct crossings separated by 2.5e-7 without millionth-rounding collapse (Round 8 P2)", () => {
    const project = buildDiagonalForkProject({
      grid: 1,
      forkOrigin: { x: 1000, y: 0 },
      branchA: { x: 3001, y: 1 },
      branchB: { x: 3002, y: 1 },
      crossStart: { x: 1001, y: -20 },
      crossEnd: { x: 1001, y: 20 },
    });
    const parsed0 = CircuitProjectSchema.safeParse(project);
    expect(parsed0.success, JSON.stringify(parsed0.error?.issues)).toBe(true);

    const doc = project.documents[0]!;
    const resolver = createProjectSymbolResolver(project, builtInSymbols);
    const roles = classifyNets(doc, resolver);
    const rails = deriveEffectiveRails(doc, resolver, roles);
    const pairs = extractRouteGeometryPairs(doc, resolver);
    const crossings = classifyCrossingsV2(doc, resolver, roles, rails, pairs);
    const energy = computeEnergyV2(doc, resolver);

    expect(crossings.signalCrossings).toBe(2);
    expect(energy.details.signalCrossings).toBe(2);
  });

  it("retains crossings landing directly on an interior bend while rejecting same-side bounces (Round 9 P2)", () => {
    const project = buildDiagonalForkProject({
      grid: 10,
      forkOrigin: { x: 0, y: 0 },
      branchA: { x: 10000, y: 10 },
      branchB: { x: 10010, y: 10 },
      crossStart: { x: 5000, y: -100 },
      crossEnd: { x: 5000, y: 200 },
    });
    const bendDoc = project.documents[0]!;
    const routeFa = bendDoc.routes.find((r) => r.id === "r_f_a")!;
    routeFa.legs.unshift({
      id: "l_fa_bend",
      to: { kind: "bend", bendId: "b_fa", position: { x: 5000, y: 20 } },
      mode: "manual",
    });
    const shiftedBend = structuredClone(project);
    shiftedBend.documents[0]!.routes.find(
      (r) => r.id === "r_f_a",
    )!.legs[0]!.to = {
      kind: "bend",
      bendId: "b_fa",
      position: { x: 5010, y: 20 },
    };
    const translatedBend = {
      ...project,
      documents: [translateDocument(bendDoc, 1000, 500)],
    };

    expect(CircuitProjectSchema.safeParse(project).success).toBe(true);
    expect(CircuitProjectSchema.safeParse(shiftedBend).success).toBe(true);
    expect(CircuitProjectSchema.safeParse(translatedBend).success).toBe(true);

    const resolver = createProjectSymbolResolver(project, builtInSymbols);
    expect(computeEnergyV2(bendDoc, resolver).details.signalCrossings).toBe(2);
    expect(
      computeEnergyV2(shiftedBend.documents[0]!, resolver).details
        .signalCrossings,
    ).toBe(2);
    expect(
      computeEnergyV2(translatedBend.documents[0]!, resolver).details
        .signalCrossings,
    ).toBe(2);

    // Same-side bounce (0,0) -> (5000,20) -> (-1000,40) does NOT cross x=5000
    const bounceProj = structuredClone(project);
    const bounceDoc = bounceProj.documents[0]!;
    bounceDoc.junctions.find((j) => j.id === "J1")!.position = {
      x: -1000,
      y: 40,
    };
    bounceDoc.instances.find((i) => i.id === "R_F1")!.placement = {
      position: { x: -1100, y: 40 },
      rotation: 90,
      mirror: "none",
    };
    bounceDoc.instances.find((i) => i.id === "GND_F1")!.placement = {
      position: { x: -1220, y: 40 },
      rotation: 0,
      mirror: "none",
    };
    expect(CircuitProjectSchema.safeParse(bounceProj).success).toBe(true);
    expect(computeEnergyV2(bounceDoc, resolver).details.signalCrossings).toBe(
      1,
    );
  });

  it("keeps three concurrent integer-grid diagonals deduplicated to 1 crossing under translation (Round 9 P2)", () => {
    const project = createEmptyProject("proj-conc", "Concurrent");
    const doc = project.documents[0]!;
    doc.presentation.grid = 1;
    doc.netlist = {
      name: "concurrent",
      formalParameters: [],
      terminals: [
        {
          id: "t1",
          name: "N1",
          direction: "input",
          netId: "n1",
          interfaceInstanceIds: ["P1"],
        },
        {
          id: "t2",
          name: "N2",
          direction: "input",
          netId: "n2",
          interfaceInstanceIds: ["P2"],
        },
        {
          id: "t3",
          name: "N3",
          direction: "input",
          netId: "n3",
          interfaceInstanceIds: ["P3"],
        },
      ],
    };
    const rNet = { parameters: { value: "1k" } };
    // Exact common intersection at (-396001/3, 2/3) near x = -132000:
    // L1: (-132100,-99)->(-131900,101), L2: (-132060,120)->(-131940,-120), L3: (-132050,-198)->(-131950,202)
    doc.instances.push(
      {
        id: "P1",
        symbolId: "port",
        placement: {
          position: { x: -132200, y: -99 },
          rotation: 0,
          mirror: "none",
        },
      },
      {
        id: "R1",
        symbolId: "resistor",
        reference: "R1",
        netlist: rNet,
        placement: {
          position: { x: -131800, y: 101 },
          rotation: 270,
          mirror: "none",
        },
      },
      {
        id: "G1",
        symbolId: "ground",
        placement: {
          position: { x: -131700, y: 101 },
          rotation: 0,
          mirror: "none",
        },
      },
      {
        id: "P2",
        symbolId: "port",
        placement: {
          position: { x: -132200, y: 120 },
          rotation: 0,
          mirror: "none",
        },
      },
      {
        id: "R2",
        symbolId: "resistor",
        reference: "R2",
        netlist: rNet,
        placement: {
          position: { x: -131800, y: -120 },
          rotation: 270,
          mirror: "none",
        },
      },
      {
        id: "G2",
        symbolId: "ground",
        placement: {
          position: { x: -131700, y: -120 },
          rotation: 0,
          mirror: "none",
        },
      },
      {
        id: "P3",
        symbolId: "port",
        placement: {
          position: { x: -132200, y: -198 },
          rotation: 0,
          mirror: "none",
        },
      },
      {
        id: "R3",
        symbolId: "resistor",
        reference: "R3",
        netlist: rNet,
        placement: {
          position: { x: -131800, y: 202 },
          rotation: 270,
          mirror: "none",
        },
      },
      {
        id: "G3",
        symbolId: "ground",
        placement: {
          position: { x: -131700, y: 202 },
          rotation: 0,
          mirror: "none",
        },
      },
    );
    doc.junctions.push(
      {
        id: "JA1",
        netId: "n1",
        position: { x: -132100, y: -99 },
        role: "branch",
      },
      {
        id: "JB1",
        netId: "n1",
        position: { x: -131900, y: 101 },
        role: "branch",
      },
      {
        id: "JA2",
        netId: "n2",
        position: { x: -132060, y: 120 },
        role: "branch",
      },
      {
        id: "JB2",
        netId: "n2",
        position: { x: -131940, y: -120 },
        role: "branch",
      },
      {
        id: "JA3",
        netId: "n3",
        position: { x: -132050, y: -198 },
        role: "branch",
      },
      {
        id: "JB3",
        netId: "n3",
        position: { x: -131950, y: 202 },
        role: "branch",
      },
    );
    doc.nets.push(
      {
        id: "n1",
        terminals: [
          { instanceId: "P1", pinName: "P" },
          { instanceId: "R1", pinName: "1" },
        ],
      },
      {
        id: "n2",
        terminals: [
          { instanceId: "P2", pinName: "P" },
          { instanceId: "R2", pinName: "1" },
        ],
      },
      {
        id: "n3",
        terminals: [
          { instanceId: "P3", pinName: "P" },
          { instanceId: "R3", pinName: "1" },
        ],
      },
      {
        id: "gnd",
        terminals: [
          { instanceId: "R1", pinName: "2" },
          { instanceId: "G1", pinName: "0" },
          { instanceId: "R2", pinName: "2" },
          { instanceId: "G2", pinName: "0" },
          { instanceId: "R3", pinName: "2" },
          { instanceId: "G3", pinName: "0" },
        ],
      },
    );
    doc.routes.push(
      oneLeg(
        "r1a",
        "n1",
        { kind: "terminal", instanceId: "P1", pinName: "P" },
        { kind: "junction", junctionId: "JA1" },
      ),
      oneLeg(
        "r1b",
        "n1",
        { kind: "junction", junctionId: "JA1" },
        { kind: "junction", junctionId: "JB1" },
      ),
      oneLeg(
        "r1c",
        "n1",
        { kind: "junction", junctionId: "JB1" },
        { kind: "terminal", instanceId: "R1", pinName: "1" },
      ),
      oneLeg(
        "r2a",
        "n2",
        { kind: "terminal", instanceId: "P2", pinName: "P" },
        { kind: "junction", junctionId: "JA2" },
      ),
      oneLeg(
        "r2b",
        "n2",
        { kind: "junction", junctionId: "JA2" },
        { kind: "junction", junctionId: "JB2" },
      ),
      oneLeg(
        "r2c",
        "n2",
        { kind: "junction", junctionId: "JB2" },
        { kind: "terminal", instanceId: "R2", pinName: "1" },
      ),
      oneLeg(
        "r3a",
        "n3",
        { kind: "terminal", instanceId: "P3", pinName: "P" },
        { kind: "junction", junctionId: "JA3" },
      ),
      oneLeg(
        "r3b",
        "n3",
        { kind: "junction", junctionId: "JA3" },
        { kind: "junction", junctionId: "JB3" },
      ),
      oneLeg(
        "r3c",
        "n3",
        { kind: "junction", junctionId: "JB3" },
        { kind: "terminal", instanceId: "R3", pinName: "1" },
      ),
      oneLeg(
        "rg1",
        "gnd",
        { kind: "terminal", instanceId: "R1", pinName: "2" },
        { kind: "terminal", instanceId: "G1", pinName: "0" },
      ),
      oneLeg(
        "rg2",
        "gnd",
        { kind: "terminal", instanceId: "R2", pinName: "2" },
        { kind: "terminal", instanceId: "G2", pinName: "0" },
      ),
      oneLeg(
        "rg3",
        "gnd",
        { kind: "terminal", instanceId: "R3", pinName: "2" },
        { kind: "terminal", instanceId: "G3", pinName: "0" },
      ),
    );
    expect(CircuitProjectSchema.safeParse(project).success).toBe(true);
    const shifted = {
      ...project,
      documents: [translateDocument(doc, 1000, 500)],
    };
    expect(CircuitProjectSchema.safeParse(shifted).success).toBe(true);

    const resolver = createProjectSymbolResolver(project, builtInSymbols);
    expect(computeEnergyV2(doc, resolver).details.signalCrossings).toBe(1);
    expect(
      computeEnergyV2(shifted.documents[0]!, resolver).details.signalCrossings,
    ).toBe(1);
  });

  it("enforces Euclidean <= 1e-9 bridging on wire graph endpoints without rectangle corner inflation (Round 9 P2)", () => {
    const wiresOutside = buildMergedNetWires(
      [
        {
          netId: "n1",
          logicalNet: "n1",
          startNodeId: "a",
          endNodeId: "b",
          points: [],
          segments: [
            { from: { x: -10, y: 0 }, to: { x: 0, y: 0 } },
            { from: { x: 8e-10, y: 8e-10 }, to: { x: 8e-10, y: 10 } },
          ],
        },
      ],
      "logical",
    ).get("n1")!;
    const graphOutside = buildSubdividedWireGraph(wiresOutside);
    expect(graphOutside.every((n) => n.nbrs.length === 1)).toBe(true);

    const wiresInside = buildMergedNetWires(
      [
        {
          netId: "n1",
          logicalNet: "n1",
          startNodeId: "a",
          endNodeId: "b",
          points: [],
          segments: [
            { from: { x: -10, y: 0 }, to: { x: 0, y: 0 } },
            { from: { x: 6e-10, y: 6e-10 }, to: { x: 6e-10, y: 10 } },
          ],
        },
      ],
      "logical",
    ).get("n1")!;
    const graphInside = buildSubdividedWireGraph(wiresInside);
    expect(graphInside.some((n) => n.nbrs.length === 2)).toBe(true);

    // Direct countGeometricBendsV2 check via offset vs aligned port+route segments
    const emptyProj = createEmptyProject("proj-gap", "Gap");
    const emptyDoc = emptyProj.documents[0]!;
    const resolver = createProjectSymbolResolver(emptyProj, builtInSymbols);
    expect(
      countGeometricBendsV2(emptyDoc, resolver, [
        {
          netId: "n1",
          logicalNet: "n1",
          startNodeId: "a",
          endNodeId: "b",
          points: [],
          segments: [
            { from: { x: -10, y: 0 }, to: { x: 0, y: 0 } },
            { from: { x: 8e-10, y: 8e-10 }, to: { x: 8e-10, y: 10 } },
          ],
        },
      ]),
    ).toBe(0);
    expect(
      countGeometricBendsV2(emptyDoc, resolver, [
        {
          netId: "n1",
          logicalNet: "n1",
          startNodeId: "a",
          endNodeId: "b",
          points: [],
          segments: [
            { from: { x: -10, y: 0 }, to: { x: 0, y: 0 } },
            { from: { x: 6e-10, y: 6e-10 }, to: { x: 6e-10, y: 10 } },
          ],
        },
      ]),
    ).toBe(1);
  });

  it("counts shared-bend B-A-B-A crossing symmetrically regardless of net IDs (Round 10 P2 #1)", () => {
    const rNet = { parameters: { value: "1k" } };
    const rInst = (id: string, reference: string, x: number, y: number) => ({
      id,
      symbolId: "resistor",
      reference,
      netlist: rNet,
      placement: {
        position: { x, y },
        rotation: 0 as const,
        mirror: "none" as const,
      },
    });
    const bendRoute = (
      id: string,
      netId: string,
      sId: string,
      eId: string,
      bendId: string,
    ) => ({
      id,
      netId,
      start: { kind: "terminal" as const, instanceId: sId, pinName: "1" },
      legs: [
        {
          id: `${id}0`,
          to: { kind: "bend" as const, bendId, position: { x: 0, y: 0 } },
          mode: "manual" as const,
        },
        {
          id: `${id}1`,
          to: {
            kind: "endpoint" as const,
            endpoint: {
              kind: "terminal" as const,
              instanceId: eId,
              pinName: "2",
            },
          },
          mode: "manual" as const,
        },
      ],
    });
    const buildSharedBend = (netA: string, netB: string) => {
      const proj = createEmptyProject("proj-baba", "Baba");
      const doc = proj.documents[0]!;
      doc.presentation.grid = 1;
      doc.instances.push(
        rInst("RA1", "R1", 21, 3),
        rInst("RA2", "R2", -22, -3),
        rInst("RB1", "R3", 23, 1),
        rInst("RB2", "R4", -23, -2),
      );
      doc.nets.push(
        {
          id: netA,
          terminals: [
            { instanceId: "RA1", pinName: "1" },
            { instanceId: "RA2", pinName: "2" },
          ],
        },
        {
          id: netB,
          terminals: [
            { instanceId: "RB1", pinName: "1" },
            { instanceId: "RB2", pinName: "2" },
          ],
        },
      );
      doc.routes.push(
        bendRoute("ra", netA, "RA1", "RA2", "ba0"),
        bendRoute("rb", netB, "RB1", "RB2", "bb0"),
      );
      return proj;
    };

    const projAB = buildSharedBend("net_a", "net_b");
    const projBA = buildSharedBend("net_z", "net_a");
    expect(CircuitProjectSchema.safeParse(projAB).success).toBe(true);
    expect(CircuitProjectSchema.safeParse(projBA).success).toBe(true);
    const res = createProjectSymbolResolver(projAB, builtInSymbols);
    expect(
      computeEnergyV2(projAB.documents[0]!, res).details.signalCrossings,
    ).toBe(1);
    expect(
      computeEnergyV2(projBA.documents[0]!, res).details.signalCrossings,
    ).toBe(1);
  });

  it("preserves close distinct crossings under +1.1e9 translation and +5e7 rotation-45 pins (Round 10 P2 #2)", () => {
    const forkOpts = {
      grid: 1,
      forkOrigin: { x: 1000, y: 0 },
      branchA: { x: 3001, y: 1 },
      branchB: { x: 3002, y: 1 },
      crossStart: { x: 1001, y: -20 },
      crossEnd: { x: 1001, y: 20 },
    };
    const forkProj = buildDiagonalForkProject(forkOpts);
    const forkShifted = {
      ...forkProj,
      documents: [translateDocument(forkProj.documents[0]!, 1.1e9, 0)],
    };
    expect(CircuitProjectSchema.safeParse(forkShifted).success).toBe(true);
    const forkRes = createProjectSymbolResolver(forkProj, builtInSymbols);
    const crossCount = (doc: SchematicDocument) =>
      computeEnergyV2(doc, forkRes).details.signalCrossings;
    expect(crossCount(forkProj.documents[0]!)).toBe(2);
    expect(crossCount(forkShifted.documents[0]!)).toBe(2);

    const rotProj = buildDiagonalForkProject(forkOpts);
    const rotDoc = rotProj.documents[0]!;
    rotDoc.junctions = rotDoc.junctions.filter(
      (j) => j.id !== "JV1" && j.id !== "JV2",
    );
    rotDoc.instances.find((i) => i.id === "P_V1")!.placement = {
      position: { x: 1000, y: -40 },
      rotation: 45,
      mirror: "none",
    };
    rotDoc.instances.find((i) => i.id === "R_V2")!.placement = {
      position: { x: 1010, y: 60 },
      rotation: 45,
      mirror: "none",
    };
    rotDoc.routes = rotDoc.routes.filter((r) => !r.id.startsWith("r_v"));
    rotDoc.routes.push(
      oneLeg(
        "r_v_cross",
        "n_vert",
        { kind: "terminal", instanceId: "P_V1", pinName: "P" },
        { kind: "terminal", instanceId: "R_V2", pinName: "1" },
      ),
    );
    const rotShiftX = {
      ...rotProj,
      documents: [translateDocument(rotDoc, 5e7, 0)],
    };
    const rotShiftXY = {
      ...rotProj,
      documents: [translateDocument(rotDoc, 5e7, 5e7)],
    };
    expect(CircuitProjectSchema.safeParse(rotProj).success).toBe(true);
    expect(CircuitProjectSchema.safeParse(rotShiftX).success).toBe(true);
    expect(CircuitProjectSchema.safeParse(rotShiftXY).success).toBe(true);
    expect(crossCount(rotDoc)).toBe(2);
    expect(crossCount(rotShiftX.documents[0]!)).toBe(2);
    expect(crossCount(rotShiftXY.documents[0]!)).toBe(2);
  });

  it("does not bridge parallel segments separated by > 1e-9 Euclidean gap (Round 10 P2 #3)", () => {
    const emptyProj = createEmptyProject("proj-parallel-gap", "ParallelGap");
    const emptyDoc = emptyProj.documents[0]!;
    const resolver = createProjectSymbolResolver(emptyProj, builtInSymbols);
    const roles = classifyNets(emptyDoc, resolver);
    const rails = deriveEffectiveRails(emptyDoc, resolver, roles);
    const res = classifyCrossingsV2(emptyDoc, resolver, roles, rails, [
      {
        netId: "n1",
        logicalNet: "n1",
        startNodeId: "a",
        endNodeId: "b",
        points: [],
        segments: [
          { from: { x: -10, y: 0 }, to: { x: 0, y: 0 } },
          { from: { x: 8e-10, y: 8e-10 }, to: { x: 10, y: 8e-10 } },
        ],
      },
      {
        netId: "n2",
        logicalNet: "n2",
        startNodeId: "c",
        endNodeId: "d",
        points: [],
        segments: [{ from: { x: 4e-10, y: -5 }, to: { x: 4e-10, y: 5 } }],
      },
    ]);
    expect(res.signalCrossings).toBe(0);
  });
});
