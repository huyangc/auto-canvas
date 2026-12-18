import * as derived from "@icm/derived";
import {
  createEmptyDocument,
  createEmptyProject,
  freezeSnapshot,
} from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { expect, it, vi } from "vitest";
import { reusePlanning } from "../src/planning-reuse.js";
import { checkGate0Integrity, checkTrialGate0V2 } from "../src/v2/energy.js";
import { routeNetOnGraph } from "../src/v2/pathfinder-router.js";
import {
  addNetToCongestion,
  buildStaticEdgeTable,
  removeNetFromCongestion,
  type CongestionMap,
} from "../src/v2/router-grid.js";

it("retries interrupted ERC reads and shares completed scans only within one plan and resolver", () => {
  const project = createEmptyProject("project", "Project");
  const resolver = createProjectSymbolResolver(project, builtInSymbols);
  const other = createProjectSymbolResolver(project, builtInSymbols);
  const input = createEmptyDocument("circuit", "Circuit");
  const before = freezeSnapshot(input);
  const after = freezeSnapshot(structuredClone(input));
  const expected = checkGate0Integrity(before, after, resolver);
  const read = vi.spyOn(derived, "buildProjectConnectivityIndex");
  const scans = () =>
    read.mock.calls.filter(([p]) => p.documents[0] === before).length;
  try {
    reusePlanning(() => {
      expect(
        checkTrialGate0V2(before, after, resolver, () => scans() > 0),
      ).toBeUndefined();
      expect(scans()).toBe(1);
      expect(checkGate0Integrity(before, after, resolver)).toEqual(expected);
      expect(scans()).toBe(2);
      expect(checkGate0Integrity(before, after, resolver)).toEqual(expected);
      expect(scans()).toBe(2);
      expect(checkGate0Integrity(before, after, other)).toEqual(expected);
      expect(scans()).toBe(3);
    });
    reusePlanning(() =>
      expect(checkGate0Integrity(before, after, resolver)).toEqual(expected),
    );
    expect(scans()).toBe(4);
  } finally {
    read.mockRestore();
  }
});

function straightRoute(ys: number[]) {
  const xs = [0, 10, 20, 30, 40, 50, 60];
  const grid = {
    xs,
    ys,
    xIdx: new Map(xs.map((x, i) => [x, i])),
    yIdx: new Map(ys.map((y, i) => [y, i])),
  };
  const pins = [0, 60].map((x) => ({
    instanceId: "port" + x,
    pinName: "P",
    netId: "signal",
    landing: { x, y: 0 },
    contact: { x, y: 0 },
    outward: { x: x ? -1 : 1, y: 0 },
  }));
  const obstacles = {
    bodies: [],
    pins,
    labelBoxes: [],
    draftingBoxes: [],
    foreignPortExteriors: () => [],
  };
  const table = buildStaticEdgeTable(grid, obstacles, 10);
  const congestion: CongestionMap = {
    edges: new Array(table.totalEdges),
    history: new Float64Array(table.totalEdges).fill(1),
    horizPass: new Map(),
    vertPass: new Map(),
    nodeTouch: new Map(),
    footprints: new Map(),
    railNets: new Set(),
    localRailBases: new Map(),
    railCrossingCost: 96,
    crossHistory: new Map(),
  };
  const route = () =>
    routeNetOnGraph(
      "signal",
      false,
      pins,
      grid,
      table,
      obstacles,
      congestion,
      10,
      1,
      true,
    );
  const direct = {
    failed: false,
    polylines: [
      [
        { x: 0, y: 0 },
        { x: 60, y: 0 },
      ],
    ],
  };
  return { grid, congestion, route, direct };
}

it("routes a short connection without checking owners on distant tracks", () => {
  const ys = Array.from({ length: 32 }, (_, i) => 10 * i);
  const { grid, congestion, route, direct } = straightRoute(ys);
  for (const y of ys.slice(2)) {
    addNetToCongestion(
      "remote" + y,
      [
        [
          { x: 0, y },
          { x: 60, y },
        ],
      ],
      grid,
      congestion,
    );
  }
  const lastRow = (ys.length - 1) * grid.xs.length;
  const remote = congestion.horizPass.get(lastRow + 1)!;
  const checkOwner = vi.spyOn(remote, "has");
  expect(route()).toEqual(direct);
  expect(checkOwner).not.toHaveBeenCalled();
});

it("keeps equal-cost route order and refreshes occupancy when a shared track changes owners", () => {
  const { grid, congestion, route, direct } = straightRoute([-10, 0, 10]);
  const track = [
    [
      { x: 20, y: 0 },
      { x: 40, y: 0 },
    ],
  ];
  addNetToCongestion("signal", track, grid, congestion);
  expect(route()).toEqual(direct);
  addNetToCongestion("other", track, grid, congestion);
  // The two detours are symmetric. Preserve the original route even on a tie.
  expect(route()).toEqual({
    failed: false,
    polylines: [
      [
        { x: 0, y: 0 },
        { x: 0, y: -10 },
        { x: 50, y: -10 },
        { x: 50, y: 0 },
        { x: 60, y: 0 },
      ],
    ],
  });
  removeNetFromCongestion("other", congestion);
  expect(route()).toEqual(direct);
});
