import { executeTransaction } from "@icm/edit-engine";
import { createEmptyProject, type SchematicDocument } from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { describe, expect, it } from "vitest";
import type { AutoLayoutOptions } from "../src/types.js";
import {
  checkGate0Integrity,
  computeEnergyV2,
  planAutoLayout,
} from "../src/index.js";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import { generatePlacementCandidatesV2 } from "../src/v2/parametric-placer.js";
import { routeLayoutV2, routeNetOnGraph } from "../src/v2/pathfinder-router.js";
import { polishPlacementV2 } from "../src/v2/placer-local-polish.js";
import {
  measurePlacementProxyV2,
  poseOf,
  scorePlacementProxyV2,
} from "../src/v2/placer-scoring.js";
import { buildInitialState } from "../src/v2/placer-stages.js";
import { emitAndPolishLayoutV2 } from "../src/v2/label-and-emit.js";
import { refineRoutedLayoutV2 } from "../src/v2/post-route-refine.js";
import {
  crossCoupledZonesV2,
  crossingNetIdsV2,
} from "../src/v2/router-crossings.js";
import {
  addNetToCongestion,
  buildObstacleModel,
  buildRoutingGrid,
  buildStaticEdgeTable,
  countRoutingMetrics,
  type CongestionMap,
} from "../src/v2/router-grid.js";
import { reduceCrossingsV2 } from "../src/v2/router-local-polish.js";
import type {
  CompiledCircuitIR,
  RoutedLayoutV2,
  RoutedNetResultV2,
  PlacementCandidateV2,
} from "../src/v2/types.js";
import { circuit } from "./document-fixture.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("compactness-tests", "Compactness tests"),
  builtInSymbols,
);
const quick = { search: { seed: 1, evaluations: 0 } };

function compile(document: SchematicDocument) {
  const ir = compileCircuitV2(document, resolver, {});
  if ("error" in ir) throw new Error(ir.error.message);
  return ir;
}

function pinY(
  ir: CompiledCircuitIR,
  candidate: Pick<PlacementCandidateV2, "placements">,
  id: string,
  pin: string,
) {
  const at = candidate.placements.get(id)!;
  return (
    at.position.y +
    poseOf(ir.instances.get(id)!, at)!.pinOffsets.get(pin)!.contact.y
  );
}

function layout(document: SchematicDocument, options: AutoLayoutOptions = {}) {
  const plan = planAutoLayout(document, resolver, { engine: "v2", ...options });
  expect(plan.diagnostics).not.toEqual(
    expect.arrayContaining([
      expect.objectContaining({ code: "AUTO_LAYOUT_V2_FALLBACK" }),
    ]),
  );
  expect(plan.edits.length).toBeGreaterThan(0);
  const result = executeTransaction(
    document,
    {
      transactionId: "test-layout",
      documentId: document.id,
      expectedRevision: document.revision,
      actor: { kind: "agent", id: "layout-test" },
      edits: plan.edits,
    },
    { symbolResolver: resolver },
  );
  if (!result.ok) throw new Error(JSON.stringify(result));
  expect(checkGate0Integrity(document, result.document, resolver).ok).toBe(
    true,
  );
  return result.document;
}

describe("v2 compact placement and crossing refinement", () => {
  it("seats downward PMOS outputs below their drains with no rail crossings", () => {
    const doc = circuit(
      {
        left: "pmos",
        right: "pmos",
        tail: "current-source",
        supply: "vdd-port",
        inputLeft: "port",
        inputRight: "port",
        outputLeft: "port",
        outputRight: "port",
      },
      {
        supplyNet: ["supply.P", "tail.+"],
        bias: ["tail.-", "left.S", "right.S"],
        inputLeftNet: ["inputLeft.P", "left.G"],
        inputRightNet: ["inputRight.P", "right.G"],
        outputLeftNet: ["outputLeft.P", "left.D"],
        outputRightNet: ["outputRight.P", "right.D"],
      },
    );
    doc.netlist = {
      name: "differential_pair",
      formalParameters: [],
      terminals: ["inputLeft", "inputRight", "outputLeft", "outputRight"].map(
        (id) => ({
          id,
          name: id,
          direction: id.startsWith("input") ? "input" : "output",
          netId: `${id}Net`,
          interfaceInstanceIds: [id],
        }),
      ),
    };
    const ir = compile(doc);
    for (const variant of ["flow", "compact"] as const) {
      const { portEdgeSide } = buildInitialState(ir, variant);
      expect(portEdgeSide.get("outputLeft")).toBe("bottom");
      expect(portEdgeSide.get("outputRight")).toBe("bottom");
    }
    const [candidate] = generatePlacementCandidatesV2(ir, quick);
    expect(pinY(ir, candidate!, "outputLeft", "P")).toBeGreaterThan(
      pinY(ir, candidate!, "left", "D"),
    );
    expect(pinY(ir, candidate!, "outputRight", "P")).toBeGreaterThan(
      pinY(ir, candidate!, "right", "D"),
    );
    expect(routeLayoutV2(ir, candidate!, resolver, quick).railCrossings).toBe(
      0,
    );
    const finished = layout(doc);
    const placed = {
      placements: new Map(
        finished.instances.flatMap(({ id, placement }) =>
          placement ? [[id, placement] as const] : [],
        ),
      ),
    };
    expect(pinY(ir, placed, "outputLeft", "P")).toBeGreaterThan(
      pinY(ir, placed, "left", "D"),
    );
    expect(pinY(ir, placed, "outputRight", "P")).toBeGreaterThan(
      pinY(ir, placed, "right", "D"),
    );
    expect(computeEnergyV2(finished, resolver).details.railCrossings).toBe(0);
  });

  it("seats symmetric shunt diodes outside the cross-coupled core", () => {
    const ir = compile(
      circuit(
        {
          left: "nmos",
          right: "nmos",
          leftLoad: "inductor",
          rightLoad: "inductor",
          leftDiode: "diode",
          rightDiode: "diode",
          supply: "vdd-port",
          ground: "ground",
        },
        {
          supply: ["supply.P", "leftLoad.1", "rightLoad.1"],
          ground: [
            "ground.0",
            "left.S",
            "right.S",
            "leftDiode.A",
            "rightDiode.A",
          ],
          leftDrain: ["left.D", "right.G", "leftLoad.2", "leftDiode.K"],
          rightDrain: ["right.D", "left.G", "rightLoad.2", "rightDiode.K"],
        },
      ),
    );
    const [candidate] = generatePlacementCandidatesV2(ir, quick);
    const x = (id: string) => candidate!.placements.get(id)!.position.x;
    const axis = (x("left") + x("right")) / 2;
    const coreDistance = Math.abs(x("left") - axis);
    expect(Math.abs(x("leftDiode") - axis)).toBeGreaterThan(coreDistance);
    expect(Math.abs(x("rightDiode") - axis)).toBeGreaterThan(coreDistance);
    expect((x("leftDiode") - axis) * (x("rightDiode") - axis)).toBeLessThan(0);
  });

  it("aligns a parallel degeneration bridge with the differential source pins", () => {
    const ir = compile(
      circuit(
        {
          left: "nmos",
          right: "nmos",
          leftLoad: "resistor",
          rightLoad: "resistor",
          leftTail: "current-source",
          rightTail: "current-source",
          bridgeR: "resistor",
          bridgeC: "capacitor",
          supply: "vdd-port",
          ground: "ground",
        },
        {
          supply: ["supply.P", "leftLoad.1", "rightLoad.1"],
          ground: ["ground.0", "leftTail.-", "rightTail.-"],
          leftInput: ["left.G"],
          rightInput: ["right.G"],
          leftDrain: ["left.D", "leftLoad.2"],
          rightDrain: ["right.D", "rightLoad.2"],
          leftSource: ["left.S", "leftTail.+", "bridgeR.1", "bridgeC.1"],
          rightSource: ["right.S", "rightTail.+", "bridgeR.2", "bridgeC.2"],
        },
      ),
    );
    const [candidate] = generatePlacementCandidatesV2(ir, quick);
    const row = (id: string, pin: string) => pinY(ir, candidate!, id, pin);
    const source = (row("left", "S") + row("right", "S")) / 2;
    const bridge = (row("bridgeR", "1") + row("bridgeC", "1")) / 2;
    expect(Math.abs(bridge - source)).toBeLessThanOrEqual(ir.grid);
    for (const id of ["bridgeR", "bridgeC"]) {
      expect(row(id, "1")).toBeGreaterThan(
        Math.max(row("left", "G"), row("right", "G")),
      );
    }
  });

  it("pulls a symmetric column pair inward while preserving its midpoint", () => {
    const ir = compile(
      circuit(
        {
          left: "nmos",
          right: "nmos",
          tail: "current-source",
          ground: "ground",
        },
        {
          tailNode: ["left.S", "right.S", "tail.+"],
          groundNet: ["tail.-", "ground.0"],
          leftDrain: ["left.D"],
          rightDrain: ["right.D"],
          leftInput: ["left.G"],
          rightInput: ["right.G"],
        },
      ),
    );
    const [seed] = generatePlacementCandidatesV2(ir, quick);
    const placements = new Map(seed!.placements);
    const l = placements.get("left")!;
    const r = placements.get("right")!;
    const dx = 8 * ir.grid * Math.sign(r.position.x - l.position.x);
    placements.set("left", {
      ...l,
      position: { ...l.position, x: l.position.x - dx },
    });
    placements.set("right", {
      ...r,
      position: { ...r.position, x: r.position.x + dx },
    });
    const before = measurePlacementProxyV2(
      ir,
      placements,
      seed!.localRailClusters,
    );
    const compact = polishPlacementV2(ir, {
      ...seed!,
      placements,
      proxyEnergy: before.score,
    });
    const after = measurePlacementProxyV2(
      ir,
      compact.placements,
      seed!.localRailClusters,
    );
    const left = compact.placements.get("left")!.position.x;
    const right = compact.placements.get("right")!.position.x;
    expect(left + right).toBe(l.position.x + r.position.x);
    expect(Math.abs(right - left)).toBeLessThan(
      Math.abs(r.position.x - l.position.x + 2 * dx),
    );
    expect(after.score).toBeLessThan(before.score);
    expect(after.sigCross).toBeLessThanOrEqual(before.sigCross);
    expect(after.railCross).toBeLessThanOrEqual(before.railCross);
    expect(after.bodyCrossPen).toBeLessThanOrEqual(before.bodyCrossPen);
  });

  it("swaps two crossed columns without disturbing their fixed ports", () => {
    const { doc, initial, ir, options } = crossedColumns();
    const outcome = emitAndPolishLayoutV2(ir, initial, resolver, options);
    if (!outcome?.gate0.ok) throw new Error(JSON.stringify(outcome?.gate0));
    const energy = computeEnergyV2(outcome.finalDocument, resolver);
    expect(energy.details.crossings).toBe(2);

    const best = refineRoutedLayoutV2(
      ir,
      { routed: initial, outcome, energy },
      resolver,
      options,
    );
    expect(best.outcome.gate0.ok).toBe(true);
    expect(best.energy.details.crossings).toBeLessThan(
      energy.details.crossings,
    );
    expect(best.energy.total).toBeLessThan(energy.total);
    const placed = best.routed.candidate.placements;
    expect(placed.get("upper")!.position.x).toBeLessThan(
      placed.get("lower")!.position.x,
    );
    for (const id of ["left", "right"]) {
      expect(placed.get(id)).toEqual(initial.candidate.placements.get(id));
    }

    const result = layout(doc);
    expect(computeEnergyV2(result, resolver).details.crossings).toBe(0);
  });

  it("rips up a crossing net on the shared graph and observes the deadline", () => {
    const { initial, ir, obstacles } = crossedColumns();
    const graph = buildRoutingGrid(ir, obstacles);
    const edges = buildStaticEdgeTable(graph, obstacles, ir.grid);
    const zones = crossCoupledZonesV2(ir, obstacles);
    const congestion: CongestionMap = {
      edges: new Array(edges.totalEdges),
      history: new Float64Array(edges.totalEdges).fill(1),
      horizPass: new Map(),
      vertPass: new Map(),
      nodeTouch: new Map(),
      footprints: new Map(),
      railNets: new Set(),
      localRailBases: new Map(),
      railCrossingCost: 96,
      crossHistory: new Map(),
    };
    const routes = new Map(
      initial.routes.map(({ netId, polylines }) => [netId, polylines]),
    );
    for (const [id, paths] of routes)
      addNetToCongestion(id, paths, graph, congestion);
    const crossingIds = () => crossingNetIdsV2(routes, congestion, zones);
    expect(crossingIds()).toEqual(["leftNet", "rightNet"]);
    const summarize = () => {
      const next = initial.routes.map((route) => ({
        ...route,
        polylines: routes.get(route.netId)!,
      }));
      return {
        ...initial,
        routes: next,
        ...countRoutingMetrics(next, ir, obstacles, zones),
      };
    };
    const ripUp = (canContinue: () => boolean) =>
      reduceCrossingsV2(
        initial,
        routes,
        graph,
        congestion,
        crossingIds,
        (id) =>
          routeNetOnGraph(
            id,
            false,
            obstacles.pins.filter(({ netId }) => netId === id),
            graph,
            edges,
            obstacles,
            congestion,
            ir.grid,
            1,
            true,
            undefined,
            undefined,
            undefined,
            true,
          ),
        summarize,
        canContinue,
      );
    expect(ripUp(() => false)).toBe(initial);
    const reduced = ripUp(() => true);
    expect(reduced.crossings).toBe(0);
    expect(crossingIds()).toEqual([]);
  });
});

function crossedColumns() {
  const doc = circuit(
    { upper: "resistor", lower: "capacitor", left: "port", right: "port" },
    {
      leftNet: ["left.P", "upper.2", "lower.1"],
      rightNet: ["right.P", "upper.1", "lower.2"],
    },
  );
  doc.netlist = {
    name: "opposing_terminals",
    formalParameters: [],
    terminals: [
      {
        id: "leftTerminal",
        name: "in",
        direction: "input",
        netId: "leftNet",
        interfaceInstanceIds: ["left"],
      },
      {
        id: "rightTerminal",
        name: "out",
        direction: "output",
        netId: "rightNet",
        interfaceInstanceIds: ["right"],
      },
    ],
  };
  const placements: PlacementCandidateV2["placements"] = new Map();
  for (const inst of doc.instances) {
    const pin = inst.symbolId === "port";
    const x = inst.id === "left" || inst.id === "lower" ? 100 : 300;
    inst.placement = {
      position: { x, y: pin ? 60 : 220 },
      rotation: pin ? 90 : 0,
      mirror: "none",
    };
    placements.set(inst.id, inst.placement);
  }
  const options = {
    fixedInstanceIds: new Set(["left", "right"]),
    search: { seed: 1, evaluations: 1 },
  };
  const ir = compileCircuitV2(doc, resolver, options);
  if ("error" in ir) throw new Error(ir.error.message);
  const candidate: PlacementCandidateV2 = {
    placements,
    addedMarkers: [],
    reservedLabelBoxes: [],
    proxyEnergy: scorePlacementProxyV2(ir, placements),
    tag: "crossed",
  };
  const route = (
    netId: string,
    junction: [number, number],
    paths: [number, number][][],
  ): RoutedNetResultV2 => ({
    netId,
    polylines: paths.map((path) => path.map(([x, y]) => ({ x, y }))),
    junctions: [{ x: junction[0], y: junction[1] }],
    octilinear: [],
  });
  const routes = [
    route(
      "leftNet",
      [100, 100],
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
    ),
    route(
      "rightNet",
      [300, 160],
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
    ),
  ];
  const obstacles = buildObstacleModel(ir, candidate, resolver);
  const initial: RoutedLayoutV2 = {
    candidate,
    routes,
    ...countRoutingMetrics(routes, ir, obstacles),
    unroutedNets: [],
    routedEnergy: 0,
  };
  return { doc, initial, ir, obstacles, options };
}
