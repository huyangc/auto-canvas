import { createEmptyProject, createRoutePath, type Point } from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { expect, it } from "vitest";
import type { Placement } from "../src/types.js";
import {
  checkGate0Integrity,
  compareEnergyV2,
  computeEnergyV2,
} from "../src/v2/energy.js";
import { emitAndPolishLayoutV2 } from "../src/v2/label-and-emit.js";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import { routeLayoutV2, routeNetOnGraph } from "../src/v2/pathfinder-router.js";
import { refineRoutedLayoutV2 } from "../src/v2/post-route-refine.js";
import {
  addNetToCongestion,
  buildObstacleModel,
  buildStaticEdgeTable,
  type CongestionMap,
} from "../src/v2/router-grid.js";
import {
  polishSettledRoutesV2,
  reduceCrossingsV2,
} from "../src/v2/router-local-polish.js";
import { routeVisualCostV2 } from "../src/v2/router-pass-selection.js";
import type { RoutedLayoutV2 } from "../src/v2/types.js";
import { circuit } from "./document-fixture.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("corner-first", "Corner first"),
  builtInSymbols,
);

const left = { x: -40, y: 0 };
const right = { x: 40, y: 0 };
const top = { x: 0, y: -10 };
const bottom = { x: 0, y: 10 };

function crossingDocument(bends: Point[] = []) {
  const document = circuit({}, { horizontal: [], vertical: [] });
  document.presentation.grid = 10;
  const wire = (netId: string, a: Point, b: Point, bends: Point[]) => {
    const start = `${netId}-start`;
    const end = `${netId}-end`;
    document.junctions.push(
      { id: start, netId, position: a },
      { id: end, netId, position: b },
    );
    return createRoutePath({
      id: `${netId}-wire`,
      netId,
      start: { kind: "junction", junctionId: start },
      end: { kind: "junction", junctionId: end },
      bends,
      modes: [...bends.map(() => "manual" as const), "manual"],
    });
  };
  document.routes = [
    wire("horizontal", left, right, bends),
    wire("vertical", top, bottom, []),
  ];
  return document;
}

it("scores one straight signal crossing below three detour bends", () => {
  const crossing = computeEnergyV2(crossingDocument(), resolver);
  const detour = computeEnergyV2(
    crossingDocument([
      { x: -20, y: 0 },
      { x: -20, y: 20 },
      { x: right.x, y: 20 },
    ]),
    resolver,
  );
  expect(crossing.details).toMatchObject({
    signalCrossings: 1,
    bends: 0,
    sidewaysDepartures: 0,
  });
  expect(detour.details).toMatchObject({
    signalCrossings: 0,
    bends: 3,
    sidewaysDepartures: 0,
  });
  expect(compareEnergyV2(crossing, detour)).toBe(-1);
});

it.each([false, true])(
  "routes straight across a signal instead of making a four-bend U-detour (polish=%s)",
  (polish) => {
    const straight = crossingDocument();
    const detour = crossingDocument([
      { x: -20, y: 0 },
      { x: -20, y: 20 },
      { x: 20, y: 20 },
      { x: 20, y: 0 },
    ]);
    for (const document of [straight, detour])
      expect(checkGate0Integrity(straight, document, resolver).reasons).toEqual(
        [],
      );
    expect(computeEnergyV2(detour, resolver).details).toMatchObject({
      signalCrossings: 0,
      bends: 4,
    });

    const ir = compileCircuitV2(straight, resolver, {});
    if ("error" in ir) throw new Error(ir.error.message);
    const obstacles = buildObstacleModel(
      ir,
      {
        tag: "crossing-fixture",
        placements: new Map(),
        reservedLabelBoxes: [],
        addedMarkers: [],
        proxyEnergy: 0,
      },
      resolver,
    );
    const xs = [left.x, -20, 0, 20, right.x];
    const ys = [top.y, 0, bottom.y, 20];
    const graph = {
      xs,
      ys,
      xIdx: new Map(xs.map((x, index) => [x, index])),
      yIdx: new Map(ys.map((y, index) => [y, index])),
    };
    const table = buildStaticEdgeTable(graph, obstacles, ir.grid);
    const congestion: CongestionMap = {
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
    };
    addNetToCongestion("vertical", [[top, bottom]], graph, congestion);

    const routed = routeNetOnGraph(
      "horizontal",
      false,
      [
        { contact: left, landing: left, outward: { x: 1, y: 0 } },
        { contact: right, landing: right, outward: { x: -1, y: 0 } },
      ],
      graph,
      table,
      obstacles,
      congestion,
      ir.grid,
      0.5,
      true,
      undefined,
      undefined,
      undefined,
      polish,
    );
    expect(routed).toEqual({ failed: false, polylines: [[left, right]] });
  },
);

it("keeps the straight signal crossing through polish and crossing reduction, while still detouring around a rail", () => {
  const xs = [left.x, -20, 0, 20, right.x];
  const ys = [top.y, 0, bottom.y, 20];
  const graph = {
    xs,
    ys,
    xIdx: new Map(xs.map((x, index) => [x, index])),
    yIdx: new Map(ys.map((y, index) => [y, index])),
  };
  const straight = crossingDocument();
  const ir = compileCircuitV2(straight, resolver, {});
  if ("error" in ir) throw new Error(ir.error.message);
  const obstacles = buildObstacleModel(
    ir,
    {
      tag: "polish-fixture",
      placements: new Map(),
      reservedLabelBoxes: [],
      addedMarkers: [],
      proxyEnergy: 0,
    },
    resolver,
  );
  const table = buildStaticEdgeTable(graph, obstacles, ir.grid);
  const detourPath: Point[] = [
    left,
    { x: -20, y: 0 },
    { x: -20, y: 20 },
    { x: 20, y: 20 },
    { x: 20, y: 0 },
    right,
  ];
  const terminals = {
    horizontal: [
      { contact: left, landing: left, outward: { x: 1, y: 0 } },
      { contact: right, landing: right, outward: { x: -1, y: 0 } },
    ],
    vertical: [
      { contact: top, landing: top, outward: { x: 0, y: 1 } },
      { contact: bottom, landing: bottom, outward: { x: 0, y: -1 } },
    ],
  };
  const makeFixture = (verticalIsRail: boolean) => {
    const congestion: CongestionMap = {
      edges: new Array(table.totalEdges),
      history: new Float64Array(table.totalEdges).fill(1),
      horizPass: new Map(),
      vertPass: new Map(),
      nodeTouch: new Map(),
      footprints: new Map(),
      localRailBases: new Map(),
      railNets: verticalIsRail ? new Set(["vertical"]) : new Set(),
      railCrossingCost: 96,
      crossHistory: new Map(),
    };
    const routes = new Map<string, Point[][]>([
      ["vertical", [[top, bottom]]],
      ["horizontal", [detourPath]],
    ]);
    for (const [id, paths] of routes)
      addNetToCongestion(id, paths, graph, congestion);
    return { congestion, routes };
  };

  // Signal obstacle: polish accepts the straight 1-crossing path over the 4-bend U-detour.
  const sig = makeFixture(false);
  const polishedSig = polishSettledRoutesV2(
    sig.routes,
    graph,
    sig.congestion,
    ir.grid,
    (id) => terminals[id as keyof typeof terminals],
    (id) =>
      id === "horizontal"
        ? { failed: false, polylines: [[left, right]] }
        : { failed: false, polylines: [[top, bottom]] },
  );
  expect(polishedSig).toBe(true);
  expect(sig.routes.get("horizontal")).toEqual([[left, right]]);

  // Rail obstacle: polish rejects crossing a rail to eliminate a 4-bend U-detour.
  const rail = makeFixture(true);
  const polishedRail = polishSettledRoutesV2(
    rail.routes,
    graph,
    rail.congestion,
    ir.grid,
    (id) => terminals[id as keyof typeof terminals],
    (id) =>
      id === "horizontal"
        ? { failed: false, polylines: [[left, right]] }
        : { failed: false, polylines: [[top, bottom]] },
  );
  expect(polishedRail).toBe(false);
  expect(rail.routes.get("horizontal")).toEqual([detourPath]);

  // Signal obstacle: polish also accepts a 5-bend -> 1-bend + 1-crossing improvement
  // at equal wire length (100px, 0 sideways departures: 1525 -> 1165) when the winning route retains a bend.
  const oneBendFixture = (() => {
    const oxs = [left.x, -20, 0, 10, 20];
    const oys = [top.y, 0, bottom.y, 20, 30, 40];
    const ograph = {
      xs: oxs,
      ys: oys,
      xIdx: new Map(oxs.map((x, index) => [x, index])),
      yIdx: new Map(oys.map((y, index) => [y, index])),
    };
    const otable = buildStaticEdgeTable(ograph, obstacles, ir.grid);
    const ocongestion: CongestionMap = {
      edges: new Array(otable.totalEdges),
      history: new Float64Array(otable.totalEdges).fill(1),
      horizPass: new Map(),
      vertPass: new Map(),
      nodeTouch: new Map(),
      footprints: new Map(),
      localRailBases: new Map(),
      railNets: new Set(),
      railCrossingCost: 96,
      crossHistory: new Map(),
    };
    const startPt = { x: left.x, y: 0 };
    const endPt = { x: 20, y: 40 };
    // Equal wire length (100px) and 0 sideways departures:
    // 5-bend crossing-free detour (cost 1525) vs 1-bend 1-crossing route (cost 1165).
    const fiveBendDetour: Point[] = [
      startPt,
      { x: -20, y: 0 },
      { x: -20, y: 20 },
      { x: 10, y: 20 },
      { x: 10, y: 30 },
      { x: 20, y: 30 },
      endPt,
    ];
    const oneBendCrossing: Point[] = [startPt, { x: 20, y: 0 }, endPt];
    const oroutes = new Map<string, Point[][]>([
      ["vertical", [[top, bottom]]],
      ["horizontal", [fiveBendDetour]],
    ]);
    for (const [id, paths] of oroutes)
      addNetToCongestion(id, paths, ograph, ocongestion);
    const oterminals = {
      horizontal: [
        { contact: startPt, landing: startPt, outward: { x: 1, y: 0 } },
        { contact: endPt, landing: endPt, outward: { x: 0, y: -1 } },
      ],
      vertical: terminals.vertical,
    };
    return { ograph, ocongestion, oroutes, oterminals, oneBendCrossing };
  })();
  const polishedOneBend = polishSettledRoutesV2(
    oneBendFixture.oroutes,
    oneBendFixture.ograph,
    oneBendFixture.ocongestion,
    ir.grid,
    (id) =>
      oneBendFixture.oterminals[id as keyof typeof oneBendFixture.oterminals],
    (id) =>
      id === "horizontal"
        ? { failed: false, polylines: [oneBendFixture.oneBendCrossing] }
        : { failed: false, polylines: [[top, bottom]] },
  );
  expect(polishedOneBend).toBe(true);
  expect(oneBendFixture.oroutes.get("horizontal")).toEqual([
    oneBendFixture.oneBendCrossing,
  ]);

  // Crossing reduction: rejects trading 1 straight signal crossing for a 4-bend U-detour.
  const summarize = (): RoutedLayoutV2 => {
    const hPath = sig.routes.get("horizontal")![0]!;
    const isDetour = hPath.length > 2;
    const stats = {
      envelopeBreaches: 0,
      crossings: isDetour ? 0 : 1,
      railCrossings: 0,
      bends: isDetour ? 4 : 0,
      sidewaysDepartures: 0,
      wireLength: isDetour ? 120 : 80,
    };
    return {
      candidate: {
        tag: "polish-fixture",
        placements: new Map(),
        reservedLabelBoxes: [],
        addedMarkers: [],
        proxyEnergy: 0,
      },
      routes: [],
      ...stats,
      unroutedNets: [],
      routedEnergy: routeVisualCostV2(stats, ir.grid),
    };
  };
  const initial = summarize();
  const reduced = reduceCrossingsV2(
    initial,
    sig.routes,
    graph,
    sig.congestion,
    () => ["horizontal"],
    () => ({ failed: false, polylines: [detourPath] }),
    summarize,
    () => true,
  );
  expect(reduced).toBe(initial);
  expect(sig.routes.get("horizontal")).toEqual([[left, right]]);
});

it("straightens a Z-jog within the trial budget despite an unrelated crossing", () => {
  const at = (x: number, y: number, rotation: Placement["rotation"] = 0) =>
    ({ position: { x, y }, rotation, mirror: "none" }) satisfies Placement;
  const placements = new Map([
    ["left", at(-160, 0)],
    ["right", at(160, 0)],
    ["top", at(0, -120, 90)],
    ["bottom", at(0, 120, 90)],
    ["driver", at(240, 300)],
    ["upper", at(480, 315)],
    ["lower", at(480, 415)],
  ]);
  const document = circuit(
    {
      left: "inverter",
      right: "inverter",
      top: "inverter",
      bottom: "inverter",
      driver: "inverter",
      upper: "nmos",
      lower: "nmos",
    },
    {
      horizontal: ["left.Y", "right.A"],
      vertical: ["top.Y", "bottom.A"],
      jog: ["driver.Y", "upper.G"],
      stack: ["upper.S", "lower.D"],
    },
  );
  document.presentation.grid = 5;
  for (const instance of document.instances)
    instance.placement = placements.get(instance.id) ?? null;
  const options = {
    fixedInstanceIds: new Set(["left", "right", "top", "bottom", "driver"]),
    search: { seed: 1, evaluations: 4 },
  };
  const ir = compileCircuitV2(document, resolver, options);
  if ("error" in ir) throw new Error(ir.error.message);
  const routed = routeLayoutV2(
    ir,
    {
      tag: "crossing-and-jog",
      placements,
      reservedLabelBoxes: [],
      addedMarkers: [],
      proxyEnergy: 0,
    },
    resolver,
    options,
  );
  const outcome = emitAndPolishLayoutV2(ir, routed, resolver, options);
  if (!outcome?.gate0.ok) throw new Error(JSON.stringify(outcome?.gate0));
  const energy = computeEnergyV2(outcome.finalDocument, resolver);
  expect(energy.details).toMatchObject({
    visibleCorners: 2,
    signalCrossings: 1,
  });
  const initial = { routed, outcome, energy };

  const refined = refineRoutedLayoutV2(ir, initial, resolver, options);
  expect(refined.routed.candidate.placements.get("upper")).toEqual(
    at(480, 300),
  );
  expect(refined.routed.candidate.placements.get("lower")).toEqual(
    at(480, 400),
  );
  expect(refined.energy.details).toMatchObject({
    visibleCorners: 0,
    signalCrossings: 1,
  });
  expect(
    checkGate0Integrity(document, refined.outcome.finalDocument, resolver)
      .reasons,
  ).toEqual([]);

  for (const limit of [
    { evaluations: 0 },
    { deadline: Date.now() },
    { signal: AbortSignal.abort() },
  ]) {
    expect(
      refineRoutedLayoutV2(ir, initial, resolver, {
        ...options,
        search: { ...options.search, ...limit },
      }),
    ).toBe(initial);
  }
});
