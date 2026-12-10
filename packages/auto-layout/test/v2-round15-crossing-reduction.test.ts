import { createEmptyProject } from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { describe, expect, it } from "vitest";
import type { Placement } from "../src/types.js";
import { emitAndPolishLayoutV2 } from "../src/v2/label-and-emit.js";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import { generatePlacementCandidatesV2 } from "../src/v2/parametric-placer.js";
import { routeLayoutV2, routeNetOnGraph } from "../src/v2/pathfinder-router.js";
import { polishColumnOrderV2 } from "../src/v2/placer-local-polish.js";
import {
  measurePlacementProxyV2,
  scorePlacementProxyV2,
} from "../src/v2/placer-scoring.js";
import { buildInitialState } from "../src/v2/placer-stages.js";
import {
  addNetToCongestion,
  buildObstacleModel,
  buildRoutingGrid,
  buildStaticEdgeTable,
  countRoutingMetrics,
  type CongestionMap,
} from "../src/v2/router-grid.js";
import {
  computeSymmetricCrossingCost,
  runNegotiatedRoutingPass,
  tryAlternateNetOrderV2,
} from "../src/v2/router-rails.js";
import type { CompiledCircuitIR } from "../src/v2/types.js";
import { circuit } from "./document-fixture.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("column-probe", "Column probe"),
  builtInSymbols,
);

function compile(
  document: ReturnType<typeof circuit>,
  fixedInstanceIds = new Set<string>(),
) {
  const ir = compileCircuitV2(document, resolver, { fixedInstanceIds });
  if ("error" in ir) throw new Error(ir.error.message);
  return ir;
}

function column(ir: CompiledCircuitIR, id: string) {
  return ir.stages
    .flatMap(({ columns }) => columns)
    .find(({ members }) => members.includes(id))!;
}

function placedResistors(
  positions: Record<string, [number, number, Placement["rotation"]?]>,
  nets: Record<string, string[]>,
  fixed = new Set(Object.keys(positions)),
) {
  const doc = circuit(
    Object.fromEntries(Object.keys(positions).map((id) => [id, "resistor"])),
    nets,
  );
  const placements = new Map<string, Placement>();
  for (const inst of doc.instances) {
    const [x, y, rotation = 0] = positions[inst.id]!;
    inst.placement = { position: { x, y }, rotation, mirror: "none" };
    placements.set(inst.id, inst.placement);
    for (const pinName of ["1", "2"]) {
      if (
        Object.values(nets).some((pins) =>
          pins.includes(`${inst.id}.${pinName}`),
        )
      )
        continue;
      doc.noConnects.push({
        id: `open-${inst.id}-${pinName}`,
        endpoint: { kind: "terminal", instanceId: inst.id, pinName },
      });
    }
  }
  const ir = compile(doc, fixed);
  return {
    ir,
    candidate: {
      placements,
      proxyEnergy: scorePlacementProxyV2(ir, placements),
      reservedLabelBoxes: [],
      addedMarkers: [],
      tag: "seed",
    },
  };
}

function emptyCongestion(totalEdges = 0): CongestionMap {
  return {
    edges: new Array(totalEdges),
    history: new Float64Array(totalEdges).fill(1),
    horizPass: new Map(),
    vertPass: new Map(),
    nodeTouch: new Map(),
    footprints: new Map(),
    localRailBases: new Map(),
    railNets: new Set(["rail"]),
    railCrossingCost: 96,
    crossHistory: new Map(),
  };
}

describe("v2 DC branches and crossing reduction", () => {
  it("binds multi-terminal load and tail taps to their unique conducting branch", () => {
    const ir = compile(
      circuit(
        {
          load: "inductor",
          tail: "current-source",
          active: "nmos",
          shunt: "capacitor",
          input: "port",
          output: "port",
          sense: "nmos",
          supply: "vdd-port",
          ground: "ground",
        },
        {
          up: ["supply.P", "load.1"],
          down: ["ground.0", "tail.-", "shunt.2", "sense.S"],
          drainTap: ["active.D", "load.2", "shunt.1", "output.P", "sense.G"],
          sourceTap: ["active.S", "tail.+", "sense.D"],
          control: ["active.G", "input.P"],
        },
      ),
    );
    expect(column(ir, "active").members).toContain("load");
    // Two conducting transistors on the same node make the tail ambiguous.
    expect(column(ir, "active").members).not.toContain("tail");

    const unique = compile(
      circuit(
        {
          tail: "current-source",
          active: "nmos",
          bypass: "capacitor",
          ground: "ground",
        },
        {
          low: ["ground.0", "tail.-", "bypass.2"],
          tap: ["active.S", "tail.+", "bypass.1"],
          output: ["active.D"],
          bias: ["active.G"],
        },
      ),
    );
    expect(column(unique, "tail").members).toContain("active");
    expect(unique.columnAlignmentStacks).toContainEqual(
      expect.objectContaining({
        a: expect.objectContaining({ id: "tail" }),
        b: expect.objectContaining({ id: "active" }),
      }),
    );
  });

  it("keeps symmetric rail loads and tail sources on their own cross-coupled branch", () => {
    const ir = compile(
      circuit(
        {
          left: "nmos",
          right: "nmos",
          loadLeft: "inductor",
          loadRight: "inductor",
          tailLeft: "current-source",
          tailRight: "current-source",
          coupling: "nmos",
          supply: "vdd-port",
          ground: "ground",
        },
        {
          high: ["supply.P", "loadLeft.1", "loadRight.1"],
          low: ["ground.0", "tailLeft.-", "tailRight.-"],
          onLeft: ["left.D", "right.G", "loadLeft.2"],
          onRight: ["right.D", "left.G", "loadRight.2"],
          underLeft: ["left.S", "tailLeft.+", "coupling.D"],
          underRight: ["right.S", "tailRight.+", "coupling.S"],
          control: ["coupling.G"],
        },
      ),
    );
    expect(column(ir, "left").members).toEqual(
      expect.arrayContaining(["loadLeft", "tailLeft"]),
    );
    expect(column(ir, "right").members).toEqual(
      expect.arrayContaining(["loadRight", "tailRight"]),
    );
    expect(column(ir, "coupling").members).toEqual(["coupling"]);
    expect(
      ir.instances
        .get("coupling")!
        .poses.some(({ rotation }) => rotation === 90),
    ).toBe(true);
  });

  it("keeps a one-rail cascode vertical even when authored sideways", () => {
    const doc = circuit(
      {
        upper: "nmos",
        lower: "nmos",
        tail: "current-source",
        reference: "ground",
        load: "inductor",
        input: "port",
      },
      {
        low: ["tail.-", "reference.0", "load.1"],
        tap: ["tail.+", "lower.S"],
        internal: ["lower.D", "upper.S"],
        out: ["upper.D", "load.2"],
        bias: ["upper.G", "input.P"],
        drive: ["lower.G"],
      },
    );
    doc.instances.find(({ id }) => id === "upper")!.placement = {
      position: { x: 400, y: 200 },
      rotation: 90,
      mirror: "none",
    };
    const ir = compile(doc);
    for (const id of ["upper", "lower"]) {
      expect(ir.passSwitches.ids.has(id)).toBe(false);
      const instance = ir.instances.get(id)!;
      const [high, low] = instance.conductingChannel!;
      expect(instance.poses.length).toBeGreaterThan(0);
      for (const pose of instance.poses) {
        expect(pose.pinOffsets.get(high)?.outward).toEqual({ x: 0, y: -1 });
        expect(pose.pinOffsets.get(low)?.outward).toEqual({ x: 0, y: 1 });
      }
    }
  });

  it("reorders crossed columns using pin spans and rejects higher proxy scores", () => {
    const { ir, candidate } = placedResistors(
      { a: [160, 80], b: [360, 80], near: [80, 240], far: [360, 400] },
      { first: ["a.2", "far.1"], second: ["b.2", "near.1"] },
      new Set(["near", "far"]),
    );
    const cols = [column(ir, "a"), column(ir, "b")];
    const staged = {
      ...ir,
      stages: [
        {
          id: "paired-branches",
          rank: 0,
          role: "gain" as const,
          memberIds: ["a", "b"],
          columns: cols,
        },
      ],
    };
    const state = buildInitialState(staged, "flow");
    state.colOrders[0] = [0, 1];
    const result = polishColumnOrderV2(
      staged,
      { state, candidate },
      (trial) => {
        const placements = new Map(candidate.placements);
        trial.colOrders[0]!.forEach((idx, position) => {
          placements.set(cols[idx]!.members[0]!, {
            position: { x: [160, 360][position]!, y: 80 },
            rotation: 0,
            mirror: "none",
          });
        });
        return {
          ...candidate,
          placements,
          proxyEnergy: scorePlacementProxyV2(staged, placements),
        };
      },
    );
    expect(measurePlacementProxyV2(staged, candidate.placements).sigCross).toBe(
      1,
    );
    expect(result.state.colOrders[0]).toEqual([1, 0]);
    expect(
      measurePlacementProxyV2(staged, result.candidate.placements).sigCross,
    ).toBe(0);
    expect(result.candidate.proxyEnergy).toBeLessThan(candidate.proxyEnergy);
  });

  it("retains reflected and original placement seeds through finalist selection", () => {
    const ir = compile(
      circuit(
        { first: "resistor", second: "resistor", cap: "capacitor" },
        {
          a: ["first.1"],
          b: ["first.2", "second.1", "cap.1"],
          c: ["second.2", "cap.2"],
        },
      ),
    );
    const required = generatePlacementCandidatesV2(ir, {
      search: { seed: 1, evaluations: 0 },
    }).filter(({ requiredSeed }) => requiredSeed);
    expect(required).toHaveLength(3);
    expect(
      required.some(({ placements: a }, index) =>
        required.slice(index + 1).some(({ placements: b }) => {
          const sum = a.get("first")!.position.x + b.get("first")!.position.x;
          return [...a].every(
            ([id, { position }]) =>
              b.get(id)?.position.x === sum - position.x &&
              b.get(id)?.position.y === position.y,
          );
        }),
      ),
    ).toBe(true);
  });

  it("uses a local A* detour around a settled foreign rail", () => {
    const { ir, candidate } = placedResistors(
      { upper: [160, 80], lower: [160, 320] },
      { vertical: ["upper.2", "lower.1"] },
    );
    const obstacles = buildObstacleModel(ir, candidate, resolver);
    const graph = buildRoutingGrid(ir, obstacles);
    const edges = buildStaticEdgeTable(graph, obstacles, ir.grid);
    const terms = obstacles.pins.filter(({ netId }) => netId === "vertical");
    const x = terms[0]!.landing.x;
    const y = graph.ys.find((row) => row >= 200)!;
    const index = graph.xIdx.get(x)!;
    const foreign = [
      [
        { x: graph.xs[index - 1]!, y },
        { x: graph.xs[index + 1]!, y },
      ],
    ];
    const congestion = {
      ...emptyCongestion(edges.totalEdges),
      railNets: new Set(["foreign"]),
    };
    const route = () =>
      routeNetOnGraph(
        "vertical",
        false,
        terms,
        graph,
        edges,
        obstacles,
        congestion,
        ir.grid,
        1,
        true,
      );
    const direct = route();
    // Under T256 corner-first calibration, initial A* avoids a rail crossing
    // via a 4-corner detour while preferring a straight crossing over a 4-bend
    // detour for a signal net.
    addNetToCongestion("foreign", foreign, graph, congestion);
    const detour = route();
    const crossingCount = (polylines: typeof foreign) =>
      countRoutingMetrics(
        [
          { netId: "vertical", polylines, junctions: [], octilinear: [] },
          {
            netId: "foreign",
            polylines: foreign,
            junctions: [],
            octilinear: [],
          },
        ],
        ir,
        obstacles,
      ).crossings;
    expect(direct.failed).toBe(false);
    expect(detour.failed).toBe(false);
    expect(crossingCount(direct.polylines)).toBe(1);
    expect(crossingCount(detour.polylines)).toBe(0);
  });

  it("selects a settled reverse-order trial with lower routed energy and preserves Gate 0", () => {
    const { ir, candidate } = placedResistors(
      {
        a: [480, 80, 90],
        b: [180, 280, 90],
        c: [80, 180, 180],
        d: [180, 480, 270],
        e: [280, 480, 90],
        f: [480, 380, 270],
        g: [480, 280],
        h: [480, 480, 270],
        i: [80, 80, 270],
        j: [180, 180, 180],
      },
      {
        signal0: ["a.2", "f.1"],
        signal1: ["b.2", "g.1"],
        signal2: ["c.2", "h.1"],
        signal3: ["d.2", "i.1"],
        signal4: ["e.2", "j.1"],
      },
    );
    const obstacles = buildObstacleModel(ir, candidate, resolver);
    const graph = buildRoutingGrid(ir, obstacles);
    const edges = buildStaticEdgeTable(graph, obstacles, ir.grid);
    const terms = (net: { netId: string }) =>
      obstacles.pins.filter((pin) => pin.netId === net.netId);
    const lengths = (net: { netId: string }) => {
      const [a, b] = terms(net);
      return (
        Math.abs(a!.landing.x - b!.landing.x) +
        Math.abs(a!.landing.y - b!.landing.y)
      );
    };
    const ordered = [...ir.nets.values()].sort(
      (a, b) => lengths(a) - lengths(b),
    );
    const pass = (reverse: boolean) =>
      runNegotiatedRoutingPass(
        ir,
        candidate,
        obstacles,
        graph,
        edges,
        ordered,
        terms,
        { search: { seed: 1, evaluations: 0 } },
        "graph",
        routeNetOnGraph,
        (_id, _terms, paths) => paths,
        reverse,
      );
    const base = pass(false);
    const best = tryAlternateNetOrderV2(
      base,
      () => pass(true),
      ordered.length,
      ir.grid,
      {},
    );
    expect(base.settled).toBe(true);
    expect(base.layout.crossings).toBeGreaterThanOrEqual(2);
    expect(best.settled).toBe(true);
    expect(best).not.toBe(base);
    expect(best.layout.crossings).toBeLessThanOrEqual(base.layout.crossings);
    expect(best.layout.routedEnergy).toBeLessThan(base.layout.routedEnergy);
    expect(
      tryAlternateNetOrderV2(
        base,
        () => {
          throw new Error("A deadline must suppress the alternate");
        },
        ordered.length,
        ir.grid,
        { search: { seed: 1, evaluations: 0, deadline: 0 } },
      ),
    ).toBe(base);
    const routed = routeLayoutV2(ir, candidate, resolver, {
      search: { seed: 1, evaluations: 0 },
    });
    expect(routed.unroutedNets).toEqual([]);
    expect(routed.crossings).toBeLessThanOrEqual(base.layout.crossings);
    expect(
      emitAndPolishLayoutV2(ir, routed, resolver, {})?.gate0,
    ).toMatchObject({ ok: true });
  });

  it("charges signal and rail crossings in both searches while honoring the allowed vertex", () => {
    const congestion = emptyCongestion();
    const grid = 10;
    for (const polish of [false, true]) {
      const cost = (owners: string[]) =>
        computeSymmetricCrossingCost(
          "own",
          false,
          6,
          new Set(owners),
          congestion,
          grid,
          1,
          polish,
          { net: "feedback", vertex: 6 },
        );
      expect(cost(["signal"])).toBeGreaterThanOrEqual(35 * grid);
      expect(cost(["rail"])).toBeGreaterThanOrEqual(50 * grid);
      expect(cost(["rail"])).toBeGreaterThan(cost(["signal"]));
      expect(cost(["feedback", "own"])).toBe(0);
      expect(cost(["feedback", "signal"])).toBe(cost(["signal"]));
    }
  });
});
