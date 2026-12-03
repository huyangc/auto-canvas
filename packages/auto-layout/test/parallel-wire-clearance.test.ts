import { createRoutePath, type Point } from "@icm/model";
import { builtInSymbols, InMemorySymbolResolver } from "@icm/symbols";
import { expect, it } from "vitest";
import {
  parallelWireClearance,
  retainsParallelWireClearance,
} from "../src/parallel-wire-clearance.js";
import { circuit } from "./document-fixture.js";

const resolver = new InMemorySymbolResolver(builtInSymbols);
function sheet(vertical = false) {
  const doc = circuit({}, { drive: [], sense: [] });
  const point = (x: number, y: number): Point =>
    vertical ? { x: -y, y: x } : { x, y };
  const junction = (id: string, netId: string, x: number, y: number) => {
    doc.junctions.push({ id, netId, position: point(x, y) });
    return { kind: "junction" as const, junctionId: id };
  };
  const trunk = createRoutePath({
    id: "bypass",
    netId: "drive",
    start: junction("u", "drive", 0, 40),
    end: junction("v", "drive", 80, 40),
    bends: [point(0, 0), point(80, 0)],
    modes: ["manual", "manual", "manual"],
  });
  const near = createRoutePath({
    id: "measurement",
    netId: "sense",
    start: junction("w", "sense", 20, 10),
    end: junction("z", "sense", 60, 10),
    bends: [],
    modes: ["manual"],
  });
  doc.routes = [trunk, near];
  return { doc, near, point, junction };
}

it("merges split and overlapping runs of a logical net and measures fractional spacing", () => {
  const { doc, near, point, junction } = sheet();
  doc.junctions.find((j) => j.id === "w")!.position = point(20, 5);
  doc.junctions.find((j) => j.id === "z")!.position = point(60, 5);
  doc.routes[1] = createRoutePath({
    id: near.id,
    netId: "sense",
    start: near.start,
    end: { kind: "junction", junctionId: "z" },
    bends: [point(40, 5)],
    modes: ["manual", "manual"],
  });
  doc.nets.push({ id: "alias", terminals: [] });
  for (const netId of ["sense", "alias"])
    doc.connectivityEvidence.push({
      kind: "name-claim",
      id: "claim-" + netId,
      netId,
      name: "one-signal",
      scope: "local",
      owner: { kind: "net-label", annotationId: "caption-" + netId },
    });
  doc.routes.push(
    createRoutePath({
      id: "overlap",
      netId: "alias",
      start: junction("m", "alias", 30, 5),
      end: junction("n", "alias", 50, 5),
      bends: [],
      modes: ["manual"],
    }),
  );
  expect(parallelWireClearance(doc, resolver)).toEqual({
    minimumGapGrid: 0.5,
    closeOverlapGrid: 4,
    shortfallGrid2: 6,
  });
});

function traces(runs: readonly { net: string; points: Point[] }[]) {
  const doc = circuit({}, Object.fromEntries(runs.map((run) => [run.net, []])));
  for (const [i, { net, points }] of runs.entries()) {
    const end = (position: Point, suffix: string) => {
      const id = i + suffix;
      doc.junctions.push({ id, netId: net, position });
      return { kind: "junction" as const, junctionId: id };
    };
    doc.routes.push(
      createRoutePath({
        id: "run" + i,
        netId: net,
        start: end(points[0]!, "a"),
        end: end(points.at(-1)!, "b"),
        bends: points.slice(1, -1),
        modes: points.slice(1).map(() => "manual"),
      }),
    );
  }
  return parallelWireClearance(doc, resolver);
}

it.each([1, -1])(
  "measures parallel 45-degree wires along their unit direction and normal (slope %i)",
  (sign) => {
    const p = (x: number, y: number) => ({ x, y: sign * y });
    const measured = traces([
      { net: "drive", points: [p(0, 0), p(40, 40), p(80, 80)] },
      { net: "drive", points: [p(60, 60), p(20, 20)] },
      { net: "sense", points: [p(50, 60), p(30, 40), p(10, 20)] },
      // This third trace's projection lies beyond both of the other wires.
      { net: "remote", points: [p(100, 130), p(120, 150)] },
    ]);
    const gap = 1 / Math.SQRT2,
      length = 4 * Math.SQRT2;
    expect(measured.minimumGapGrid).toBeCloseTo(gap, 12);
    expect(measured.closeOverlapGrid).toBeCloseTo(length, 12);
    expect(measured.shortfallGrid2).toBeCloseTo(length * (2 - gap), 12);
  },
);

it("uses Euclidean lengths on a free 3:4 heading and excludes the two-grid boundary", () => {
  const a = {
    net: "drive",
    points: [
      { x: 0, y: 0 },
      { x: 60, y: 80 },
    ],
  };
  const below = traces([
    a,
    {
      net: "sense",
      points: [
        { x: 0, y: 25 },
        { x: 24, y: 57 },
      ],
    },
  ]);
  expect(below.minimumGapGrid).toBeCloseTo(1.5, 12);
  expect(below.closeOverlapGrid).toBeCloseTo(4, 12);
  expect(below.shortfallGrid2).toBeCloseTo(2, 12);
  expect(
    traces([
      a,
      {
        net: "sense",
        points: [
          { x: -4, y: 28 },
          { x: 20, y: 60 },
        ],
      },
    ]),
  ).toEqual({ minimumGapGrid: 2, closeOverlapGrid: 0, shortfallGrid2: 0 });
});

it("ignores coincident lines, isolated crossings, and oblique projections meeting at one point", () => {
  const a = {
    net: "drive",
    points: [
      { x: 60, y: 80 },
      { x: 0, y: 0 },
    ],
  };
  const empty = {
    minimumGapGrid: null,
    closeOverlapGrid: 0,
    shortfallGrid2: 0,
  };
  for (const points of [
    [
      { x: 6, y: 8 },
      { x: 15, y: 20 },
    ], // collinear with the long run
    [
      { x: 52, y: 86 },
      { x: 58, y: 94 },
    ], // along-track interval begins at its far endpoint
    [
      { x: 15, y: 21 },
      { x: 60, y: 80 },
    ], // nearby, but has a distinct slope
  ])
    expect(traces([a, { net: "other", points }])).toEqual(empty);
});

it("retains a positive minimum gap even when both plans have zero close overlap", () => {
  const atGap = (gap: number) => {
    const { doc } = sheet();
    const nearby = doc.junctions.filter((j) => j.netId === "sense");
    for (const j of nearby) j.position.y = gap * doc.presentation.grid;
    return doc;
  };
  const wide = atGap(5),
    narrow = atGap(2);
  expect(parallelWireClearance(wide, resolver)).toMatchObject({
    closeOverlapGrid: 0,
    minimumGapGrid: 5,
  });
  expect(parallelWireClearance(narrow, resolver)).toMatchObject({
    closeOverlapGrid: 0,
    minimumGapGrid: 2,
  });
  const noParallel = atGap(5);
  noParallel.routes = noParallel.routes.filter((r) => r.netId === "drive");
  expect(parallelWireClearance(noParallel, resolver).minimumGapGrid).toBeNull();
  expect(retainsParallelWireClearance(noParallel, wide, resolver)).toBe(true);
  expect(retainsParallelWireClearance(noParallel, atGap(1), resolver)).toBe(
    false,
  );
  expect(retainsParallelWireClearance(wide, noParallel, resolver)).toBe(true);
  expect(retainsParallelWireClearance(wide, narrow, resolver)).toBe(false);
  expect(retainsParallelWireClearance(narrow, wide, resolver)).toBe(true);
});
