import { createEmptyProject } from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { describe, expect, it } from "vitest";
import type { Placement } from "../src/types.js";
import { emitAndPolishLayoutV2 } from "../src/v2/label-and-emit.js";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import { routeLayoutV2, routeNetOnGraph } from "../src/v2/pathfinder-router.js";
import { polishPlacementV2 } from "../src/v2/placer-local-polish.js";
import {
  measurePlacementProxyV2,
  poseOf,
  rectAt,
  scorePlacementProxyV2,
} from "../src/v2/placer-scoring.js";
import {
  addNetToCongestion,
  buildObstacleModel,
  buildRoutingGrid,
  buildStaticEdgeTable,
  countRoutingMetrics,
  type CongestionMap,
} from "../src/v2/router-grid.js";
import { polishSettledRoutesV2 } from "../src/v2/router-local-polish.js";
import { pickBetterRoutedLayoutV2 } from "../src/v2/router-rails.js";
import { circuit } from "./document-fixture.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("local-optimization", "Local Optimization"),
  builtInSymbols,
);

function fixture(
  positions: Record<string, [number, number]>,
  nets: Record<string, string[]>,
  fixedInstanceIds = new Set<string>(),
) {
  const doc = circuit(
    Object.fromEntries(Object.keys(positions).map((id) => [id, "resistor"])),
    nets,
  );
  const placements = new Map<string, Placement>();
  for (const inst of doc.instances) {
    const [x, y] = positions[inst.id]!;
    inst.placement = { position: { x, y }, rotation: 0, mirror: "none" };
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
  const ir = compileCircuitV2(doc, resolver, { fixedInstanceIds });
  if ("error" in ir) throw new Error(ir.error.message);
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

describe("v2 local placement and routing optimization", () => {
  const swappedPair = () =>
    fixture(
      {
        a: [160, 80],
        b: [360, 80],
        upperAnchor: [80, 240],
        lowerAnchor: [360, 400],
      },
      { first: ["a.2", "lowerAnchor.1"], second: ["b.2", "upperAnchor.1"] },
      new Set(["upperAnchor", "lowerAnchor"]),
    );

  it("values removing a crossing over a forward-flow tie", () => {
    const { ir, candidate } = swappedPair();
    const before = measurePlacementProxyV2(ir, candidate.placements);
    const placements = new Map(candidate.placements);
    placements.set("a", candidate.placements.get("b")!);
    placements.set("b", candidate.placements.get("a")!);
    const flow = { aId: "a", bId: "lowerAnchor", sign: 1 as const };
    const base = scorePlacementProxyV2(ir, placements);
    const withTie = scorePlacementProxyV2(
      { ...ir, flowPairs: [...ir.flowPairs, flow] },
      placements,
    );
    expect(before.sigCross).toBe(1);
    expect(measurePlacementProxyV2(ir, placements).sigCross).toBe(0);
    expect(withTie - base).toBeCloseTo(30);
    expect(withTie).toBeLessThan(before.score);
  });

  it("swaps same-row devices to remove a crossing while holding anchors fixed", () => {
    const { ir, candidate } = swappedPair();
    const result = polishPlacementV2(ir, candidate);
    expect(measurePlacementProxyV2(ir, result.placements).sigCross).toBe(0);
    expect(result.proxyEnergy).toBeLessThan(candidate.proxyEnergy);
    expect(result.placements.get("a")!.position.x).toBeGreaterThan(
      result.placements.get("b")!.position.x,
    );
    for (const id of ["upperAnchor", "lowerAnchor"]) {
      expect(result.placements.get(id)).toEqual(candidate.placements.get(id));
    }
    expect(candidate.placements.get("a")!.position.x).toBe(160);
    expect(polishPlacementV2(ir, candidate)).toEqual(result);
  });

  it("snaps offset pin tips onto the same routing axis", () => {
    const { ir, candidate } = fixture(
      { anchor: [160, 80], movable: [200, 320] },
      { link: ["anchor.2", "movable.1"] },
      new Set(["anchor"]),
    );
    const result = polishPlacementV2(ir, candidate);
    expect(result.placements.get("movable")!.position.x).toBe(160);
    const routed = routeLayoutV2(ir, result, resolver, {});
    expect(routed.bends).toBe(0);
    expect(routed.unroutedNets).toEqual([]);
  });

  it("charges an envelope breach in the same units as a crossing", () => {
    const { ir, candidate } = swappedPair();
    const routed = {
      candidate,
      routes: [],
      envelopeBreaches: 0,
      crossings: 1,
      railCrossings: 0,
      bends: 0,
      sidewaysDepartures: 0,
      wireLength: 0,
      unroutedNets: [],
      routedEnergy: 0,
    };
    const noCrossing = { ...routed, crossings: 0, envelopeBreaches: 1 };
    expect(pickBetterRoutedLayoutV2(routed, noCrossing, ir.grid)).toBe(
      noCrossing,
    );
    const missing = { ...noCrossing, unroutedNets: ["first"] };
    expect(pickBetterRoutedLayoutV2(routed, missing, ir.grid)).toBe(routed);
  });

  it("rips up a settled dogleg using the graph router and preserves Gate 0", () => {
    const { ir, candidate } = fixture(
      { a: [160, 80], b: [160, 320] },
      { link: ["a.2", "b.1"] },
    );
    const obstacles = buildObstacleModel(ir, candidate, resolver);
    const graph = buildRoutingGrid(ir, obstacles);
    const edges = buildStaticEdgeTable(graph, obstacles, ir.grid);
    const terminals = obstacles.pins.filter((pin) => pin.netId === "link");
    const start = terminals[0]!.landing;
    const end = terminals[1]!.landing;
    const x = graph.xs.find((x) => x > start.x)!;
    const dogleg = [
      [
        start,
        { x: start.x, y: start.y + ir.grid },
        { x, y: start.y + ir.grid },
        { x, y: end.y - ir.grid },
        { x: end.x, y: end.y - ir.grid },
        end,
      ],
    ];
    const routes = new Map([["link", dogleg]]);
    const congestion: CongestionMap = {
      edges: new Array(edges.totalEdges),
      history: new Float64Array(edges.totalEdges).fill(1),
      horizPass: new Map(),
      vertPass: new Map(),
      nodeTouch: new Map(),
      footprints: new Map(),
      localRailBases: new Map(),
      railNets: new Set(),
      railCrossingCost: 96,
      crossHistory: new Map(),
    };
    addNetToCongestion("link", dogleg, graph, congestion);
    const results = () => [
      {
        netId: "link",
        polylines: routes.get("link")!,
        junctions: [],
        octilinear: [],
      },
    ];
    const before = countRoutingMetrics(results(), ir, obstacles);
    expect(
      polishSettledRoutesV2(
        routes,
        graph,
        congestion,
        ir.grid,
        () => terminals,
        () => ({
          polylines: [],
          failed: true,
        }),
      ),
    ).toBe(false);
    expect(routes.get("link")).toBe(dogleg);
    expect(congestion.footprints.has("link")).toBe(true);

    expect(
      polishSettledRoutesV2(
        routes,
        graph,
        congestion,
        ir.grid,
        () => terminals,
        (id) => {
          expect(congestion.footprints.has(id)).toBe(false);
          return routeNetOnGraph(
            id,
            false,
            terminals,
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
          );
        },
      ),
    ).toBe(true);
    const stats = countRoutingMetrics(results(), ir, obstacles);
    expect(stats.bends).toBe(0);
    expect(stats.bends).toBeLessThan(before.bends);
    expect(stats.wireLength).toBeLessThan(before.wireLength);
    const outcome = emitAndPolishLayoutV2(
      ir,
      {
        candidate,
        routes: results(),
        ...stats,
        unroutedNets: [],
        routedEnergy: 0,
      },
      resolver,
      {},
    );
    expect(outcome?.gate0).toMatchObject({ ok: true });
  });

  it.each(["x", "y"] as const)(
    "compacts empty %s corridors while preserving clearance and connectivity",
    (axis) => {
      const horizontal = axis === "x";
      const { ir, candidate } = fixture(
        { a: [80, 80], b: horizontal ? [480, 80] : [80, 480] },
        { link: ["a.2", "b.1"] },
        new Set(["a"]),
      );
      const result = polishPlacementV2(ir, candidate);
      expect(result.placements.get("a")).toEqual(candidate.placements.get("a"));
      expect(result.placements.get("b")!.position[axis]).toBeLessThan(480);
      const rect = (id: string) => {
        const at = result.placements.get(id)!;
        return rectAt(
          poseOf(ir.instances.get(id)!, at)!.hitBounds,
          at.position,
        );
      };
      const span = horizontal ? "width" : "height";
      expect(
        rect("b")[axis] - rect("a")[axis] - rect("a")[span],
      ).toBeGreaterThanOrEqual(3 * ir.grid);
      const before = routeLayoutV2(ir, candidate, resolver, {});
      const after = routeLayoutV2(ir, result, resolver, {});
      expect(after.crossings).toBe(0);
      expect(after.wireLength).toBeLessThan(before.wireLength);
      expect(
        emitAndPolishLayoutV2(ir, after, resolver, {})?.gate0,
      ).toMatchObject({ ok: true });
    },
  );
});
