import {
  createEmptyProject,
  createRoutePath,
  type Point,
  type RouteEndpoint,
  type SchematicDocument,
} from "@icm/model";
import { resolveEndpointConnection } from "@icm/derived";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { describe, expect, it } from "vitest";
import {
  checkGate0Integrity,
  computeEnergyV2,
  planAutoLayout,
} from "../src/index.js";
import { replayEdits } from "../src/transaction.js";
import { routeNetOnGraph } from "../src/v2/pathfinder-router.js";
import {
  buildRoutingGrid,
  buildStaticEdgeTable,
  type CongestionMap,
  type ObstacleModel,
} from "../src/v2/router-grid.js";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import { polishSettledSteinerRoutesV2 } from "../src/v2/post-topology-steiner.js";
import { circuit } from "./document-fixture.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("steiner-ripup", "SteinerRipup"),
  builtInSymbols,
);

const terminal = (instanceId: string, pinName: string): RouteEndpoint => ({
  kind: "terminal",
  instanceId,
  pinName,
});

const junctionEp = (junctionId: string): RouteEndpoint => ({
  kind: "junction",
  junctionId,
});

function routeFromPoints(
  id: string,
  netId: string,
  start: RouteEndpoint,
  end: RouteEndpoint,
  points: readonly Point[],
) {
  const bends = points.slice(1, -1);
  return createRoutePath({
    id,
    netId,
    start,
    end,
    bends,
    modes: Array.from({ length: bends.length + 1 }, () => "manual" as const),
  });
}

function place(
  doc: SchematicDocument,
  id: string,
  x: number,
  y: number,
  rotation: 0 | 90 | 180 | 270 = 0,
  mirror: "none" | "horizontal" = "none",
) {
  const inst = doc.instances.find((item) => item.id === id);
  if (!inst) throw new Error(`Missing instance ${id}`);
  inst.placement = { position: { x, y }, rotation, mirror };
}

function pinContact(
  doc: SchematicDocument,
  instanceId: string,
  pinName: string,
): Point {
  const resolved = resolveEndpointConnection(
    doc,
    resolver,
    terminal(instanceId, pinName),
  );
  if (!resolved) throw new Error(`Missing pin ${instanceId}.${pinName}`);
  return resolved.contactPoint;
}

function totalPolylineLength(polylines: readonly (readonly Point[])[]): number {
  let sum = 0;
  for (const poly of polylines) {
    for (let i = 1; i < poly.length; i++) {
      const a = poly[i - 1];
      const b = poly[i];
      if (a && b) sum += Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
    }
  }
  return sum;
}

function coversHorizontalSpan(
  polylines: readonly (readonly Point[])[],
  y: number,
  x0: number,
  x1: number,
): boolean {
  const covered = new Set<number>();
  for (const poly of polylines) {
    for (let i = 1; i < poly.length; i++) {
      const a = poly[i - 1];
      const b = poly[i];
      if (a && b && a.y === y && b.y === y) {
        const lo = Math.min(a.x, b.x);
        const hi = Math.max(a.x, b.x);
        for (let x = lo; x < hi; x += 10) covered.add(x);
      }
    }
  }
  for (let x = x0; x < x1; x += 10) {
    if (!covered.has(x)) return false;
  }
  return true;
}

describe("T286 post-topology multi-root Steiner polish, dot-clearance, and pairwise crossing rip-up", () => {
  it("forms an unbroken end-to-end horizontal spine with spine-first Steiner order instead of centroid U-detour", () => {
    const doc = circuit({ R1: "resistor" }, { n1: ["R1.1", "R1.2"] });
    place(doc, "R1", 400, 400);
    const compiled = compileCircuitV2(doc, resolver, {});
    if ("error" in compiled) throw new Error(compiled.error.message);

    // Two upper drain contacts facing down at y=100 and one lower load contact facing up at (100, 120):
    // Centroid order seeds at M(100, 120) and drops both A and B down to y=120 (length 240);
    // Spine order connects A(0, 100) <-> B(200, 100) straight at y=100 and taps M straight up (length 220).
    const pins = [
      {
        instanceId: "A",
        pinName: "D",
        netId: "bus",
        contact: { x: 0, y: 100 },
        landing: { x: 0, y: 100 },
        outward: { x: 0, y: 1 },
      },
      {
        instanceId: "M",
        pinName: "1",
        netId: "bus",
        contact: { x: 100, y: 120 },
        landing: { x: 100, y: 120 },
        outward: { x: 0, y: -1 },
      },
      {
        instanceId: "B",
        pinName: "D",
        netId: "bus",
        contact: { x: 200, y: 100 },
        landing: { x: 200, y: 100 },
        outward: { x: 0, y: 1 },
      },
    ];
    const obstacles: ObstacleModel = {
      bodies: [],
      pins,
      labelBoxes: [],
      draftingBoxes: [],
      foreignPortExteriors: () => [],
    };
    const gridGraph = buildRoutingGrid(compiled, obstacles);
    const edgeTable = buildStaticEdgeTable(gridGraph, obstacles, 10);
    const makeCongestion = (): CongestionMap => ({
      edges: new Array(edgeTable.totalEdges),
      history: new Float64Array(edgeTable.totalEdges).fill(1),
      horizPass: new Map(),
      vertPass: new Map(),
      nodeTouch: new Map(),
      footprints: new Map(),
      localRailBases: new Map(),
      railCrossingCost: 96,
      railNets: new Set(),
      crossHistory: new Map(),
    });

    const centroidTree = routeNetOnGraph(
      "bus",
      false,
      pins,
      gridGraph,
      edgeTable,
      obstacles,
      makeCongestion(),
      10,
      1,
      true,
      undefined,
      undefined,
      undefined,
      true,
    );
    const spineTree = routeNetOnGraph(
      "bus",
      false,
      pins,
      gridGraph,
      edgeTable,
      obstacles,
      makeCongestion(),
      10,
      1,
      true,
      undefined,
      undefined,
      undefined,
      true,
      undefined,
      undefined,
      { treeOrder: "spine" },
    );

    expect(centroidTree.failed).toBe(false);
    expect(spineTree.failed).toBe(false);
    expect(coversHorizontalSpan(centroidTree.polylines, 100, 0, 200)).toBe(
      false,
    );
    expect(coversHorizontalSpan(spineTree.polylines, 100, 0, 200)).toBe(true);
    expect(totalPolylineLength(spineTree.polylines)).toBeLessThan(
      totalPolylineLength(centroidTree.polylines),
    );
    expect(totalPolylineLength(spineTree.polylines)).toBe(220);
  });

  it("shifts crossings away from T-junction dots to eliminate crowdedCrossings", () => {
    const doc = circuit(
      {
        rBusL: "resistor",
        rBusR: "resistor",
        rBusTap: "resistor",
        rTop: "resistor",
        rBot: "resistor",
        g1: "ground",
        g2: "ground",
        g3: "ground",
        vTop: "vdd-port",
        g5: "ground",
      },
      {
        bus: ["rBusL.2", "rBusR.1", "rBusTap.1"],
        sig: ["rTop.2", "rBot.1"],
        n1: ["rBusL.1", "g1.0"],
        n2: ["rBusR.2", "g2.0"],
        n3: ["rBusTap.2", "g3.0"],
        n4: ["rTop.1", "vTop.P"],
        n5: ["rBot.2", "g5.0"],
      },
    );
    // Horizontal resistors (rotation 270 puts pin 1 left, pin 2 right); vertical resistors (rotation 0 puts pin 1 top, pin 2 bottom)
    place(doc, "rBusL", 40, 140, 270);
    place(doc, "g1", 0, 160, 0);
    place(doc, "rBusR", 300, 140, 270);
    place(doc, "g2", 340, 160, 0);
    place(doc, "rBusTap", 170, 240, 0);
    place(doc, "g3", 170, 290, 0);
    place(doc, "rTop", 160, 60, 0);
    place(doc, "vTop", 160, 0, 0);
    place(doc, "rBot", 240, 240, 0);
    place(doc, "g5", 240, 290, 0);

    const cBusL = pinContact(doc, "rBusL", "2");
    const cBusR = pinContact(doc, "rBusR", "1");
    const cBusTap = pinContact(doc, "rBusTap", "1");
    const cTop = pinContact(doc, "rTop", "2");
    const cBot = pinContact(doc, "rBot", "1");
    const tapX = cBusTap.x;
    const busY = cBusL.y;

    doc.junctions.push({
      id: "j-bus",
      netId: "bus",
      position: { x: tapX, y: busY },
      role: "branch",
    });
    doc.routes.push(
      routeFromPoints(
        "r-bus-l",
        "bus",
        terminal("rBusL", "2"),
        junctionEp("j-bus"),
        [cBusL, { x: tapX, y: busY }],
      ),
      routeFromPoints(
        "r-bus-r",
        "bus",
        junctionEp("j-bus"),
        terminal("rBusR", "1"),
        [{ x: tapX, y: busY }, cBusR],
      ),
      routeFromPoints(
        "r-bus-t",
        "bus",
        junctionEp("j-bus"),
        terminal("rBusTap", "1"),
        [{ x: tapX, y: busY }, cBusTap],
      ),
      // Crosses bus at (cTop.x = tapX - 10, busY) = 1 grid from j-bus -> crowdedCrossings = 1
      routeFromPoints(
        "r-sig",
        "sig",
        terminal("rTop", "2"),
        terminal("rBot", "1"),
        [cTop, { x: cTop.x, y: busY + 30 }, { x: cBot.x, y: busY + 30 }, cBot],
      ),
      routeFromPoints(
        "r-g1",
        "n1",
        terminal("rBusL", "1"),
        terminal("g1", "0"),
        [
          pinContact(doc, "rBusL", "1"),
          {
            x: pinContact(doc, "g1", "0").x,
            y: pinContact(doc, "rBusL", "1").y,
          },
          pinContact(doc, "g1", "0"),
        ],
      ),
      routeFromPoints(
        "r-g2",
        "n2",
        terminal("rBusR", "2"),
        terminal("g2", "0"),
        [
          pinContact(doc, "rBusR", "2"),
          {
            x: pinContact(doc, "g2", "0").x,
            y: pinContact(doc, "rBusR", "2").y,
          },
          pinContact(doc, "g2", "0"),
        ],
      ),
      routeFromPoints(
        "r-g3",
        "n3",
        terminal("rBusTap", "2"),
        terminal("g3", "0"),
        [pinContact(doc, "rBusTap", "2"), pinContact(doc, "g3", "0")],
      ),
      routeFromPoints(
        "r-g4",
        "n4",
        terminal("rTop", "1"),
        terminal("vTop", "P"),
        [pinContact(doc, "rTop", "1"), pinContact(doc, "vTop", "P")],
      ),
      routeFromPoints(
        "r-g5",
        "n5",
        terminal("rBot", "2"),
        terminal("g5", "0"),
        [pinContact(doc, "rBot", "2"), pinContact(doc, "g5", "0")],
      ),
    );

    const beforeEnergy = computeEnergyV2(doc, resolver);
    expect(beforeEnergy.details.crowdedCrossings).toBe(1);

    const compiled = compileCircuitV2(doc, resolver, {});
    if ("error" in compiled) throw new Error(compiled.error.message);

    const polished = polishSettledSteinerRoutesV2(
      compiled,
      doc,
      resolver,
      { edits: [], groups: [], diagnostics: [] },
      doc,
      () => false,
    );

    expect(polished.final).not.toBe(doc);
    const afterEnergy = computeEnergyV2(polished.final, resolver);
    expect(checkGate0Integrity(doc, polished.final, resolver).ok).toBe(true);
    expect(afterEnergy.details.crowdedCrossings).toBe(0);
    expect(afterEnergy.total).toBeLessThan(beforeEnergy.total);
  });

  it("resolves mutually deadlocked 2-tree crossings via pairwise rip-up while preserving all placements", () => {
    const doc = circuit(
      {
        rA1: "resistor",
        rA2: "resistor",
        rB1: "resistor",
        rB2: "resistor",
        rWall: "resistor",
        gA1: "ground",
        gA2: "ground",
        gB1: "ground",
        gB2: "ground",
      },
      {
        netA: ["rA1.2", "rA2.1"],
        netB: ["rB1.2", "rB2.1"],
        wall: ["rWall.1", "rWall.2"],
        nA1: ["rA1.1", "gA1.0"],
        nA2: ["rA2.2", "gA2.0"],
        nB1: ["rB1.1", "gB1.0"],
        nB2: ["rB2.2", "gB2.0"],
      },
    );
    place(doc, "rA1", 40, 140, 270);
    place(doc, "gA1", 0, 160, 0);
    place(doc, "rA2", 240, 250, 0);
    place(doc, "gA2", 240, 300, 0);
    place(doc, "rB1", 160, 50, 0);
    place(doc, "gB1", 160, 0, 180);
    place(doc, "rB2", 330, 170, 270);
    place(doc, "gB2", 380, 190, 0);
    place(doc, "rWall", 240, 70, 0);

    const cA1 = pinContact(doc, "rA1", "2");
    const cA2 = pinContact(doc, "rA2", "1");
    const cB1 = pinContact(doc, "rB1", "2");
    const cB2 = pinContact(doc, "rB2", "1");
    const cW1 = pinContact(doc, "rWall", "1");
    const cW2 = pinContact(doc, "rWall", "2");

    doc.routes.push(
      routeFromPoints(
        "r-netA",
        "netA",
        terminal("rA1", "2"),
        terminal("rA2", "1"),
        [cA1, { x: cA2.x, y: cA1.y }, cA2],
      ),
      routeFromPoints(
        "r-netB",
        "netB",
        terminal("rB1", "2"),
        terminal("rB2", "1"),
        [
          cB1,
          { x: cB1.x, y: 220 },
          { x: 290, y: 220 },
          { x: 290, y: cB2.y },
          cB2,
        ],
      ),
      routeFromPoints(
        "r-wall",
        "wall",
        terminal("rWall", "1"),
        terminal("rWall", "2"),
        [cW1, { x: cW1.x + 20, y: cW1.y }, { x: cW2.x + 20, y: cW2.y }, cW2],
      ),
      routeFromPoints(
        "r-ga1",
        "nA1",
        terminal("rA1", "1"),
        terminal("gA1", "0"),
        [
          pinContact(doc, "rA1", "1"),
          {
            x: pinContact(doc, "gA1", "0").x,
            y: pinContact(doc, "rA1", "1").y,
          },
          pinContact(doc, "gA1", "0"),
        ],
      ),
      routeFromPoints(
        "r-ga2",
        "nA2",
        terminal("rA2", "2"),
        terminal("gA2", "0"),
        [pinContact(doc, "rA2", "2"), pinContact(doc, "gA2", "0")],
      ),
      routeFromPoints(
        "r-gb1",
        "nB1",
        terminal("rB1", "1"),
        terminal("gB1", "0"),
        [pinContact(doc, "rB1", "1"), pinContact(doc, "gB1", "0")],
      ),
      routeFromPoints(
        "r-gb2",
        "nB2",
        terminal("rB2", "2"),
        terminal("gB2", "0"),
        [
          pinContact(doc, "rB2", "2"),
          {
            x: pinContact(doc, "gB2", "0").x,
            y: pinContact(doc, "rB2", "2").y,
          },
          pinContact(doc, "gB2", "0"),
        ],
      ),
    );

    const beforePlacements = structuredClone(
      doc.instances.map((i) => ({ id: i.id, placement: i.placement })),
    );
    const beforeEnergy = computeEnergyV2(doc, resolver);
    expect(beforeEnergy.details.crossings).toBeGreaterThanOrEqual(1);

    const compiled = compileCircuitV2(doc, resolver, {
      fixedInstanceIds: new Set(doc.instances.map((i) => i.id)),
    });
    if ("error" in compiled) throw new Error(compiled.error.message);

    const polished = polishSettledSteinerRoutesV2(
      compiled,
      doc,
      resolver,
      { edits: [], groups: [], diagnostics: [] },
      doc,
      () => false,
    );

    expect(polished.final).not.toBe(doc);
    expect(
      polished.final.instances.map((i) => ({
        id: i.id,
        placement: i.placement,
      })),
    ).toEqual(beforePlacements);
    expect(checkGate0Integrity(doc, polished.final, resolver).ok).toBe(true);
    const afterEnergy = computeEnergyV2(polished.final, resolver);
    expect(afterEnergy.details.crossings).toBe(0);
    expect(afterEnergy.total).toBeLessThan(beforeEnergy.total);
  });

  it("integrates cleanly into planAutoLayout v2 while keeping locked fixedInstanceIds immobile", () => {
    const doc = circuit(
      {
        VDD: "vdd-port",
        GND: "ground",
        M1: "nmos",
        M2: "nmos",
        R1: "resistor",
        R2: "resistor",
        R3: "resistor",
      },
      {
        vdd: ["VDD.P", "R1.1", "R2.1", "R3.1"],
        gnd: ["GND.0", "M1.S", "M2.S"],
        bias: ["M1.G", "M1.D", "M2.G", "R1.2"],
        out: ["M2.D", "R2.2", "R3.2"],
      },
    );
    doc.connectivityEvidence.push(
      {
        id: "ev-vdd",
        kind: "name-claim",
        netId: "vdd",
        name: "VDD",
        scope: "global",
        powerDomain: "vdd",
        owner: { kind: "power-marker", objectId: "VDD" },
      },
      {
        id: "ev-gnd",
        kind: "name-claim",
        netId: "gnd",
        name: "GND",
        scope: "global",
        powerDomain: "ground",
        owner: { kind: "power-marker", objectId: "GND" },
      },
    );
    const first = planAutoLayout(doc, resolver, {
      engine: "v2",
      search: { seed: 1, evaluations: 8 },
    });
    expect(
      first.diagnostics.filter((d) => d.severity === "error"),
    ).toHaveLength(0);
    expect(first.edits.length).toBeGreaterThan(0);
    const firstTx = replayEdits(doc, resolver, first.edits);
    expect(firstTx.ok).toBe(true);
    if (!firstTx.ok) return;
    expect(checkGate0Integrity(doc, firstTx.document, resolver).ok).toBe(true);

    // Re-run on placed drawing with fixedInstanceIds locking M1 and M2 to verify lock invariance
    const lockedDoc = structuredClone(firstTx.document);
    const m1Before = structuredClone(
      lockedDoc.instances.find((i) => i.id === "M1")?.placement,
    );
    const second = planAutoLayout(lockedDoc, resolver, {
      engine: "v2",
      fixedInstanceIds: new Set(["M1", "M2"]),
      search: { seed: 1, evaluations: 8 },
    });
    expect(
      second.diagnostics.filter((d) => d.severity === "error"),
    ).toHaveLength(0);
    const secondTx = replayEdits(lockedDoc, resolver, second.edits);
    const afterLocked = secondTx.ok ? secondTx.document : lockedDoc;
    expect(afterLocked.instances.find((i) => i.id === "M1")?.placement).toEqual(
      m1Before,
    );
  }, 30_000);
});
