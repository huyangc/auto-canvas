import { executeTransaction } from "@icm/edit-engine";
import {
  createEmptyProject,
  createRoutePath,
  transformPoint,
  type Point,
  type Rotation,
  type SchematicDocument,
} from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { describe, expect, it } from "vitest";
import { planAutoLayout } from "../src/index.js";
import {
  checkGate0Integrity,
  compareEnergyV2,
  computeEnergyV2,
} from "../src/v2/energy.js";
import { emitAndPolishLayoutV2 } from "../src/v2/label-and-emit.js";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import { routeNetOnGraph } from "../src/v2/pathfinder-router.js";
import { placementEscapeBoundsV2 } from "../src/v2/placer-scoring.js";
import {
  buildColumnBox,
  buildInitialState,
  getPose,
  layoutSymmetricStageColumns,
} from "../src/v2/placer-stages.js";
import { refineRoutedLayoutV2 } from "../src/v2/post-route-refine.js";
import {
  buildObstacleModel,
  buildStaticEdgeTable,
  countRoutingMetrics,
} from "../src/v2/router-grid.js";
import type {
  PlacementCandidateV2,
  RoutedNetResultV2,
  StageNodeV2,
} from "../src/v2/types.js";
import { circuit } from "./document-fixture.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("port-clearance", "Port clearance"),
  builtInSymbols,
);

function portWithWire(
  x: number,
  scale = 1,
  rotation: Rotation = 0,
  netId = "foreign",
): SchematicDocument {
  const document = circuit(
    { inputPort: "port", receiver: "resistor", load: "resistor" },
    { input: ["inputPort.P", "receiver.1"], foreign: [] },
  );
  document.netlist = {
    name: "port-with-wire",
    formalParameters: [],
    terminals: [
      {
        id: "input-terminal",
        name: "input",
        direction: "input",
        netId: "input",
        interfaceInstanceIds: ["inputPort"],
      },
    ],
  };
  const origin = { x: 0, y: 0 };
  const orientation = { rotation, mirror: "none" as const };
  const point = (x: number, y: number): Point =>
    transformPoint({ x: x * scale, y: y * scale }, origin, orientation);
  document.instances.forEach((instance, index) => {
    instance.placement = { ...orientation, position: point(200 * index, 0) };
  });
  document.presentation.grid = 5 * scale;
  document.junctions = [
    { id: "start", netId, position: point(x, -20), role: "branch" },
    { id: "end", netId, position: point(x, 20), role: "branch" },
  ];
  document.routes = [
    createRoutePath({
      id: "wire",
      netId,
      start: { kind: "junction", junctionId: "start" },
      end: { kind: "junction", junctionId: "end" },
      bends: [],
      modes: ["manual"],
    }),
  ];
  return document;
}

describe("v2 exterior port clearance", () => {
  it.each<Rotation>([0, 90, 180, 270])(
    "penalizes foreign wire across the exterior of a port rotated %d degrees",
    (rotation) => {
      const exterior = computeEnergyV2(
        portWithWire(-40, 1, rotation),
        resolver,
      );
      const interior = computeEnergyV2(portWithWire(40, 1, rotation), resolver);
      expect(exterior.details.enclosedSignalPorts).toBe(1);
      expect(interior.details.enclosedSignalPorts).toBe(0);
      expect(exterior.route - interior.route).toBeCloseTo(600 / 2);
    },
  );

  it("ignores the same logical net, rail ports, and ports without a connection", () => {
    const sameNet = portWithWire(-40, 1, 0, "input");
    const disconnected = portWithWire(-40);
    disconnected.nets.find(({ id }) => id === "input")!.terminals.pop();
    const rail = portWithWire(-40);
    rail.instances.push({
      id: "supply",
      symbolId: "vdd-port",
      placement: null,
    });
    rail.nets
      .find(({ id }) => id === "input")!
      .terminals.push({
        instanceId: "supply",
        pinName: "P",
      });
    for (const document of [sameNet, disconnected, rail])
      expect(
        computeEnergyV2(document, resolver).details.enclosedSignalPorts,
      ).toBe(0);
  });

  it("preserves port counts and route energy when coordinates and grid scale together", () => {
    const energy = (x: number, scale: number) =>
      computeEnergyV2(portWithWire(x, scale), resolver);
    const outside = energy(-40, 1);
    const inside = energy(40, 1);
    const scaledOutside = energy(-40, 3);
    const scaledInside = energy(40, 3);
    expect(scaledOutside.details.enclosedSignalPorts).toBe(1);
    expect(scaledInside.details.enclosedSignalPorts).toBe(0);
    expect(scaledOutside.route).toBeGreaterThan(scaledInside.route);
    expect(scaledOutside.route).toBeCloseTo(outside.route);
    expect(scaledInside.route).toBeCloseTo(inside.route);
  });

  it("prefers an interior routing track and still routes when only the exterior track is available", () => {
    const document = portWithWire(-40);
    const ir = compileCircuitV2(document, resolver, {});
    if ("error" in ir) throw new Error(ir.error.message);
    const placements: PlacementCandidateV2["placements"] = new Map();
    for (const { id, placement } of document.instances)
      if (placement) placements.set(id, placement);
    const obstacles = buildObstacleModel(
      ir,
      {
        placements,
        proxyEnergy: 0,
        reservedLabelBoxes: [],
        addedMarkers: [],
        tag: "routing-tracks",
      },
      resolver,
    );
    const leftTrack = -4 * ir.grid;
    const rightTrack = ir.grid;
    const ys = [-8, -4, -2, 0, 2, 4, 8].map((step) => step * ir.grid);
    const route = (xs: number[]) => {
      const graph = {
        xs,
        ys,
        xIdx: new Map(xs.map((x, i) => [x, i])),
        yIdx: new Map(ys.map((y, i) => [y, i])),
      };
      const table = buildStaticEdgeTable(graph, obstacles, ir.grid);
      const pin = (y: number, outward: Point) => {
        const point = { x: leftTrack, y };
        return { contact: point, landing: point, outward };
      };
      return routeNetOnGraph(
        "foreign",
        false,
        [pin(ys[0] ?? 0, { x: 0, y: 1 }), pin(ys.at(-1) ?? 0, { x: 0, y: -1 })],
        graph,
        table,
        obstacles,
        {
          edges: new Array(table.totalEdges),
          history: new Float64Array(table.totalEdges).fill(1),
          horizPass: new Map(),
          vertPass: new Map(),
          nodeTouch: new Map(),
          footprints: new Map(),
          localRailBases: new Map(),
          railNets: new Set(),
          railCrossingCost: 96,
          crossHistory: new Map(),
        },
        ir.grid,
        1,
        true,
      );
    };
    const interior = route([leftTrack, rightTrack]);
    expect(interior.failed).toBe(false);
    expect(interior.polylines.flat()).toContainEqual(
      expect.objectContaining({ x: rightTrack }),
    );
    const exterior = route([leftTrack]);
    expect(exterior.failed).toBe(false);
    expect(exterior.polylines.flat()).toEqual(
      expect.arrayContaining([
        { x: leftTrack, y: ys[0] },
        { x: leftTrack, y: ys.at(-1) },
      ]),
    );
  });

  it("pushes an enclosed port past the outermost blocking wire on its existing pin row", () => {
    const document = circuit(
      {
        port: "port",
        receiver: "resistor",
        left: "resistor",
        right: "resistor",
      },
      { input: ["port.P", "receiver.1"], foreign: ["left.2", "right.2"] },
    );
    document.netlist = {
      name: "concave-port-seat",
      formalParameters: [],
      terminals: [
        {
          id: "input-terminal",
          name: "input",
          direction: "input",
          netId: "input",
          interfaceInstanceIds: ["port"],
        },
      ],
    };
    document.presentation.grid = 10;
    const coordinates = new Map([
      ["port", { x: 200, y: 160 }],
      ["receiver", { x: 300, y: 180 }],
      ["left", { x: 100, y: 60 }],
      ["right", { x: 160, y: 60 }],
    ]);
    const placements: PlacementCandidateV2["placements"] = new Map();
    for (const instance of document.instances) {
      const position = coordinates.get(instance.id);
      if (!position) throw new Error(`Missing position for ${instance.id}`);
      instance.placement = { position, rotation: 0, mirror: "none" };
      placements.set(instance.id, instance.placement);
    }
    const options = {
      fixedInstanceIds: new Set(["receiver", "left", "right"]),
      search: { seed: 1, evaluations: 1 },
    };
    const ir = compileCircuitV2(document, resolver, options);
    if ("error" in ir) throw new Error(ir.error.message);
    const candidate: PlacementCandidateV2 = {
      placements,
      proxyEnergy: 0,
      reservedLabelBoxes: [],
      addedMarkers: [],
      tag: "concave-port-seat",
    };
    const route = (
      netId: string,
      points: [number, number][],
    ): RoutedNetResultV2 => ({
      netId,
      polylines: [points.map(([x, y]) => ({ x, y }))],
      junctions: [],
      octilinear: [],
    });
    const routes = [
      route("input", [
        [200, 160],
        [300, 160],
      ]),
      route("foreign", [
        [100, 80],
        [100, 150],
        [160, 150],
        [160, 80],
      ]),
    ];
    const obstacles = buildObstacleModel(ir, candidate, resolver);
    const routed = {
      candidate,
      routes,
      ...countRoutingMetrics(routes, ir, obstacles),
      unroutedNets: [],
      routedEnergy: 0,
    };
    const outcome = emitAndPolishLayoutV2(ir, routed, resolver, options);
    if (!outcome) throw new Error("Expected the initial layout to emit");
    expect(outcome.gate0.reasons).toEqual([]);
    const energy = computeEnergyV2(outcome.finalDocument, resolver);
    expect(energy.details.enclosedSignalPorts).toBe(1);
    const best = refineRoutedLayoutV2(
      ir,
      { routed, outcome, energy },
      resolver,
      options,
    );
    expect(best.outcome.gate0.ok).toBe(true);
    expect(best.energy.details.enclosedSignalPorts).toBe(0);
    expect(compareEnergyV2(best.energy, energy)).toBeLessThan(0);
    expect(best.routed.candidate.placements.get("port")?.position).toEqual({
      x: 80,
      y: 160,
    });
  });

  it("keeps both I/O exteriors open with cross-stage feedback and passes Gate 0", () => {
    const document = circuit(
      {
        inputPort: "port",
        driver: "opamp",
        follower: "buffer",
        feedback: "resistor",
        outputPort: "port",
      },
      {
        input: ["inputPort.P", "driver.IN+"],
        forward: ["driver.OUT", "follower.IN"],
        output: ["follower.OUT", "outputPort.P", "feedback.1"],
        return: ["feedback.2", "driver.IN-"],
      },
    );
    document.netlist = {
      name: "feedback-amplifier",
      formalParameters: [],
      terminals: (["input", "output"] as const).map((direction) => ({
        id: `terminal-${direction}`,
        name: direction,
        direction,
        netId: direction,
        interfaceInstanceIds: [`${direction}Port`],
      })),
    };
    const result = planAutoLayout(document, resolver, {
      engine: "v2",
      search: { seed: 1, evaluations: 8 },
    });
    expect(
      result.diagnostics.filter(({ severity }) => severity === "error"),
    ).toEqual([]);
    expect(
      result.diagnostics.some(({ code }) => code === "AUTO_LAYOUT_V2_FALLBACK"),
    ).toBe(false);
    const transaction = executeTransaction(
      document,
      {
        transactionId: "layout-port-clearance",
        documentId: document.id,
        expectedRevision: document.revision,
        actor: { kind: "agent", id: "layout-test" },
        edits: result.edits,
      },
      { symbolResolver: resolver },
    );
    expect(transaction.applied).toBe(true);
    const gate0 = checkGate0Integrity(document, transaction.document, resolver);
    expect(gate0.reasons).toEqual([]);
    expect(gate0.ok).toBe(true);
    expect(
      computeEnergyV2(transaction.document, resolver).details
        .enclosedSignalPorts,
    ).toBe(0);
  });

  it("fits the outer symmetric load pair next to the inner pair's pin escapes", () => {
    const members = ["outerLeft", "innerLeft", "innerRight", "outerRight"];
    const document = circuit(
      Object.fromEntries(members.map((id) => [id, "pmos"])),
      { supply: members.map((id) => `${id}.S`) },
    );
    const compiled = compileCircuitV2(document, resolver, {});
    if ("error" in compiled) throw new Error(compiled.error.message);
    const stage: StageNodeV2 = {
      id: "symmetric-load",
      role: "gain",
      rank: 0,
      columns: members.map((id) => ({ id, role: "load", members: [id] })),
      memberIds: members,
      symmetry: {
        id: "paired-loads",
        pairs: [
          ["innerLeft", "innerRight"],
          ["outerLeft", "outerRight"],
        ],
        axis: [],
        defaultLeftPoseMirror: "none",
      },
    };
    const instances = new Map(compiled.instances);
    for (const id of members) {
      const inst = instances.get(id);
      if (!inst) throw new Error(`Missing instance ${id}`);
      instances.set(id, {
        ...inst,
        labelSize: { width: 36, height: 14 },
        preferredLabelSide: id.endsWith("Left") ? "left" : "right",
      });
    }
    const ir = { ...compiled, instances, stages: [stage] };
    const state = buildInitialState(ir, "compact");
    const columns = stage.columns.map((col, i) =>
      buildColumnBox(ir, state, col, i, new Map(), true),
    );
    layoutSymmetricStageColumns(ir, stage, state, columns, 0, true);
    const sides = columns.map((column) => {
      const id = column.ids[0];
      const at = id && column.localPos.get(id);
      if (!id || !at) throw new Error("Expected each column to have one load");
      const position = { x: column.originX + at.x, y: column.shiftY + at.y };
      return {
        position,
        box: placementEscapeBoundsV2(getPose(ir, state, id), position),
      };
    });
    const [outerLeft, innerLeft, innerRight, outerRight] = sides;
    if (!outerLeft || !innerLeft || !innerRight || !outerRight)
      throw new Error("Expected two mirrored pairs");
    const leftGap = innerLeft.box.x - (outerLeft.box.x + outerLeft.box.width);
    const rightGap =
      outerRight.box.x - (innerRight.box.x + innerRight.box.width);
    expect(leftGap).toBeGreaterThanOrEqual(2 * ir.grid);
    expect(leftGap).toBeLessThanOrEqual(3 * ir.grid);
    expect(rightGap).toBeCloseTo(leftGap);
    expect(outerLeft.position.x + outerRight.position.x).toBe(
      innerLeft.position.x + innerRight.position.x,
    );
  });
});
