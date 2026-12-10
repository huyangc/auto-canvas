import { createEmptyProject, type SchematicDocument } from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { describe, expect, it } from "vitest";
import type { AutoLayoutOptions, Placement } from "../src/types.js";
import { compareEnergyV2, computeEnergyV2 } from "../src/v2/energy.js";
import { emitAndPolishLayoutV2 } from "../src/v2/label-and-emit.js";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import { routeLayoutV2 } from "../src/v2/pathfinder-router.js";
import { buildBarycenterLinearSeedV2 } from "../src/v2/placer-graph-seed.js";
import {
  measurePlacementProxyV2,
  scorePlacementProxyV2,
} from "../src/v2/placer-scoring.js";
import { searchPlacementsV2 } from "../src/v2/placer-search.js";
import { buildInitialState } from "../src/v2/placer-stages.js";
import { refineRoutedLayoutV2 } from "../src/v2/post-route-refine.js";
import {
  buildObstacleModel,
  countRoutingMetrics,
} from "../src/v2/router-grid.js";
import type {
  CompiledCircuitIR,
  PlacementCandidateV2,
  RoutedLayoutV2,
  RoutedNetResultV2,
} from "../src/v2/types.js";
import { circuit } from "./document-fixture.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("graph-layout", "Graph layout"),
  builtInSymbols,
);
const search = { seed: 1, evaluations: 1 };

function placement(
  x: number,
  y: number,
  rotation: Placement["rotation"] = 0,
): Placement {
  return { position: { x, y }, rotation, mirror: "none" };
}

function compile(
  document: SchematicDocument,
  placements: Map<string, Placement>,
  options: AutoLayoutOptions,
) {
  for (const inst of document.instances)
    inst.placement = placements.get(inst.id)!;
  const ir = compileCircuitV2(document, resolver, options);
  if ("error" in ir) throw new Error(ir.error.message);
  return ir;
}

function candidate(
  ir: CompiledCircuitIR,
  placements: Map<string, Placement>,
): PlacementCandidateV2 {
  return {
    placements,
    proxyEnergy: scorePlacementProxyV2(ir, placements),
    reservedLabelBoxes: [],
    addedMarkers: [],
    tag: "test-placement",
  };
}

function evaluate(
  ir: CompiledCircuitIR,
  routed: RoutedLayoutV2,
  options: AutoLayoutOptions,
) {
  const outcome = emitAndPolishLayoutV2(ir, routed, resolver, options);
  expect(outcome?.gate0).toMatchObject({ ok: true, reasons: [] });
  if (!outcome?.gate0.ok) throw new Error("Expected a Gate 0 valid layout");
  return {
    routed,
    outcome,
    energy: computeEnergyV2(outcome.finalDocument, resolver),
  };
}

type XY = [number, number];

function wire(
  netId: string,
  paths: XY[][],
  junctions: XY[] = [],
): RoutedNetResultV2 {
  const point = ([x, y]: XY) => ({ x, y });
  return {
    netId,
    polylines: paths.map((path) => path.map(point)),
    junctions: junctions.map(point),
    octilinear: [],
  };
}

function drawnLayout(
  ir: CompiledCircuitIR,
  candidate: PlacementCandidateV2,
  routes: RoutedNetResultV2[],
): RoutedLayoutV2 {
  return {
    candidate,
    routes,
    ...countRoutingMetrics(
      routes,
      ir,
      buildObstacleModel(ir, candidate, resolver),
    ),
    unroutedNets: [],
    routedEnergy: 0,
  };
}

function resistorCycle() {
  const cycle = ["a", "b", "c", "d", "e", "f"];
  const nets = Object.fromEntries(
    cycle.map((id, i) => [
      `link-${i}`,
      [`${id}.2`, `${cycle[(i + 1) % cycle.length]}.1`],
    ]),
  );
  return {
    cycle,
    document: circuit(
      Object.fromEntries(cycle.map((id) => [id, "resistor"])),
      nets,
    ),
  };
}

function seats(ids: string[], stride = 100) {
  return new Map(ids.map((id, i) => [id, placement(100 + stride * i, 160)]));
}

describe("v2 graph arrangement and routed refinement", () => {
  it("shortens net spans and removes routed crossings in an interleaved six-column cycle", () => {
    const { cycle, document } = resistorCycle();
    const interleaved = ["a", "d", "b", "e", "c", "f"];
    const options = { search };
    const ir = compile(document, seats(interleaved), options);
    expect(ir.stages).toHaveLength(1);
    const columns = ir.stages[0]!.columns;
    expect(columns).toHaveLength(6);
    const state = buildInitialState(ir, "flow");
    state.colOrders = [
      interleaved.map((id) =>
        columns.findIndex(({ members }) => members.includes(id)),
      ),
    ];
    const seed = buildBarycenterLinearSeedV2(ir, state);
    expect(seed).toBeDefined();
    if (!seed) return;
    const order = seed.colOrders[0]!.map(
      (index) => columns[index]!.members[0]!,
    );
    const span = (ids: string[]) =>
      cycle.reduce(
        (sum, id, i) =>
          sum +
          Math.abs(
            ids.indexOf(id) - ids.indexOf(cycle[(i + 1) % cycle.length]!),
          ),
        0,
      );
    expect(span(order)).toBeLessThan(span(interleaved));
    const route = (ids: string[]) =>
      evaluate(
        ir,
        routeLayoutV2(ir, candidate(ir, seats(ids)), resolver, options),
        options,
      ).energy.details.crossings;
    expect(route(interleaved)).toBeGreaterThan(0);
    expect(route(order)).toBe(0);
  });

  it("shortlists both horizontally compacted polished variants for exact routing", () => {
    const { cycle, document } = resistorCycle();
    const options = { search: { ...search, evaluations: 0 } };
    const ir = compile(document, seats(cycle), options);
    const columns = ir.stages[0]!.columns;
    const finalists = searchPlacementsV2(ir, options, (state, tight) => {
      const order = state.colOrders[0]!.map(
        (column) => columns[column]!.members[0]!,
      );
      return candidate(ir, seats(order, tight ? 60 : 100));
    });
    const compacted = finalists.filter(({ tag }) =>
      tag.startsWith("tight-polished-"),
    );
    expect(compacted).toHaveLength(2);
    const rowAndPose = ({ placements }: PlacementCandidateV2) =>
      [...placements]
        .sort(([, a], [, b]) => a.position.x - b.position.x)
        .map(([id, at]) => [id, at.position.y, at.rotation, at.mirror]);
    for (const tight of compacted) {
      const loose = finalists.find(
        (finalist) =>
          !finalist.compactSpacing &&
          JSON.stringify(rowAndPose(finalist)) ===
            JSON.stringify(rowAndPose(tight)),
      );
      expect(loose).toBeDefined();
      if (!loose) continue;
      const before = measurePlacementProxyV2(ir, loose.placements);
      const after = measurePlacementProxyV2(ir, tight.placements);
      expect(after.wireEst).toBeLessThan(before.wireEst);
      evaluate(ir, routeLayoutV2(ir, tight, resolver, options), options);
    }
  });

  it("routes around a signal bus and nudges a crossed supply connection toward its rail", () => {
    const document = circuit(
      {
        load: "resistor",
        supply: "vdd-port",
        left: "resistor",
        right: "resistor",
      },
      { power: ["supply.P", "load.1"], bus: ["left.1", "right.2"] },
    );
    const placements = new Map([
      ["load", placement(200, 180)],
      ["supply", placement(200, 20)],
      ["left", placement(100, 150, 90)],
      ["right", placement(300, 150, 90)],
    ]);
    const options = {
      search,
      fixedInstanceIds: new Set(["supply", "left", "right"]),
    };
    const ir = compile(document, placements, options);
    const original = candidate(ir, placements);
    const routed = evaluate(
      ir,
      routeLayoutV2(ir, original, resolver, options),
      options,
    );
    expect(routed.energy.details.railCrossings).toBe(0);

    const crossed = drawnLayout(ir, original, [
      wire("power", [
        [
          [200, 40],
          [200, 160],
        ],
      ]),
      wire("bus", [
        [
          [120, 150],
          [280, 150],
        ],
      ]),
    ]);
    const initial = evaluate(ir, crossed, options);
    expect(initial.energy.details.railCrossings).toBe(1);
    const refined = refineRoutedLayoutV2(ir, initial, resolver, options);
    expect(refined.outcome.gate0.ok).toBe(true);
    expect(refined.energy.details.railCrossings).toBe(0);
    expect(compareEnergyV2(refined.energy, initial.energy)).toBeLessThan(0);
    expect(refined.routed.candidate.placements.get("load")?.position).toEqual({
      x: 200,
      y: 180 - 2 * ir.grid,
    });
    for (const id of options.fixedInstanceIds) {
      expect(refined.routed.candidate.placements.get(id)).toEqual(
        placements.get(id),
      );
    }
  });

  it("uncrosses a pair two columns apart in one trial while preserving fixed columns", () => {
    const document = circuit(
      {
        upper: "resistor",
        lower: "capacitor",
        left: "port",
        right: "port",
        middle: "resistor",
        far: "capacitor",
      },
      {
        leftNet: ["left.P", "upper.2", "lower.1"],
        rightNet: ["right.P", "upper.1", "lower.2"],
        bottom: ["middle.1", "far.2"],
      },
    );
    document.netlist = {
      name: "opposing_terminals",
      formalParameters: [],
      terminals: [
        {
          id: "in",
          name: "in",
          direction: "input",
          netId: "leftNet",
          interfaceInstanceIds: ["left"],
        },
        {
          id: "out",
          name: "out",
          direction: "output",
          netId: "rightNet",
          interfaceInstanceIds: ["right"],
        },
      ],
    };
    const placements = new Map([
      ["lower", placement(100, 220)],
      ["middle", placement(200, 350, 90)],
      ["upper", placement(300, 220)],
      ["far", placement(420, 350, 90)],
      ["left", placement(100, 60, 90)],
      ["right", placement(300, 60, 90)],
    ]);
    const options = {
      search,
      fixedInstanceIds: new Set(["left", "right", "middle", "far"]),
    };
    const ir = compile(document, placements, options);
    const memberIds = ["lower", "middle", "upper", "far"];
    // Supply an explicit single-stage floorplan so the middle column blocks both adjacent moves.
    ir.stages = [
      {
        id: "row",
        role: "other",
        rank: 0,
        memberIds,
        columns: memberIds.map((id) => ({ id, members: [id], role: "other" })),
      },
    ];
    const original = candidate(ir, placements);
    const crossed = drawnLayout(ir, original, [
      wire(
        "leftNet",
        [
          [
            [100, 60],
            [100, 100],
          ],
          [
            [100, 100],
            [100, 200],
          ],
          [
            [100, 100],
            [340, 100],
            [340, 280],
            [300, 280],
            [300, 240],
          ],
        ],
        [[100, 100]],
      ),
      wire(
        "rightNet",
        [
          [
            [300, 60],
            [300, 160],
          ],
          [
            [300, 160],
            [300, 200],
          ],
          [
            [300, 160],
            [60, 160],
            [60, 280],
            [100, 280],
            [100, 240],
          ],
        ],
        [[300, 160]],
      ),
      wire("bottom", [
        [
          [220, 350],
          [400, 350],
        ],
      ]),
    ]);
    const initial = evaluate(ir, crossed, options);
    expect(initial.energy.details.crossings).toBe(2);
    const refined = refineRoutedLayoutV2(ir, initial, resolver, options);
    expect(refined.outcome.gate0.ok).toBe(true);
    expect(refined.energy.details.crossings).toBeLessThan(
      initial.energy.details.crossings,
    );
    expect(compareEnergyV2(refined.energy, initial.energy)).toBeLessThan(0);
    const moved = refined.routed.candidate.placements;
    expect(moved.get("upper")!.position.x).toBeLessThan(
      placements.get("middle")!.position.x,
    );
    expect(moved.get("lower")!.position.x).toBeGreaterThan(
      placements.get("middle")!.position.x,
    );
    for (const id of options.fixedInstanceIds) {
      expect(moved.get(id)).toEqual(placements.get(id));
    }
  });
});
