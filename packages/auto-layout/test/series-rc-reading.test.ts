import { buildDocumentDerivedContext, endpointKey } from "@icm/derived";
import { createRoutePath, type Point, type RouteEndpoint } from "@icm/model";
import { builtInSymbols, InMemorySymbolResolver } from "@icm/symbols";
import { expect, it } from "vitest";
import { pinPoints, placement, withPlacements } from "../src/geometry.js";
import { seriesRcPlacements } from "../src/series-rc-layout.js";
import { retainsRcBends, seriesRcReading } from "../src/series-rc-reading.js";
import { circuit } from "./document-fixture.js";

const resolver = new InMemorySymbolResolver(builtInSymbols);
const r = { kind: "terminal", instanceId: "r", pinName: "2" } as const;
const c = { kind: "terminal", instanceId: "c", pinName: "1" } as const;
const j = { kind: "junction", junctionId: "j" } as const;
function wire(
  id: string,
  start: RouteEndpoint,
  end: RouteEndpoint,
  bends: Point[] = [],
) {
  return createRoutePath({
    id,
    netId: "inner",
    start,
    end,
    bends,
    modes: [...bends.map(() => "manual" as const), "manual"],
  });
}
function scene() {
  const doc = circuit(
    { a: "nmos", r: "resistor", c: "capacitor", b: "nmos" },
    { left: ["a.D", "r.1"], inner: ["r.2", "c.1"], right: ["c.2", "b.D"] },
  );
  for (const [index, i] of doc.instances.entries())
    i.placement = placement(120 * index, 100);
  return withPlacements(doc, seriesRcPlacements(doc, resolver)[0]!);
}
const read = (doc: ReturnType<typeof scene>) => seriesRcReading(doc, resolver);
function tips(doc: ReturnType<typeof scene>) {
  const pins = pinPoints(doc, resolver);
  return [r, c].map(
    (e) =>
      pins.find(
        (p) => p.instanceId === e.instanceId && p.pinName === e.pinName,
      )!.point,
  ) as [Point, Point];
}

it("separates trace direction changes from component spacing, including a long straight connection", () => {
  const doc = scene();
  doc.routes = [wire("w", r, c)];
  const previous = read(doc);
  expect(previous.totalBends).toBe(0);
  const [p, q] = tips(doc);
  const cap = doc.instances.find((i) => i.id === "c")!.placement!;
  cap.position = {
    ...cap.position,
    x: cap.position.x + Math.sign(q.x - p.x) * 120,
  };
  const long = read(doc);
  expect(long.totalBends).toBe(0);
  expect(long.totalSpacingGrid).toBe(
    previous.totalSpacingGrid! + 120 / doc.presentation.grid,
  );
  const [a, b] = tips(doc);
  doc.routes = [
    wire("d", r, c, [
      { x: a.x, y: a.y + 30 },
      { x: b.x, y: b.y + 30 },
    ]),
  ];
  expect(read(doc)).toMatchObject({
    opportunities: 1,
    measuredTraces: 1,
    totalBends: 2,
    totalSpacingGrid: long.totalSpacingGrid,
  });
});

it("traverses reversed route pieces, counting a turn at the shared junction only when direction changes", () => {
  const doc = scene();
  const [a, b] = tips(doc);
  const midpoint = { x: (a.x + b.x) / 2, y: a.y };
  doc.junctions = [{ id: "j", netId: "inner", position: midpoint }];
  doc.routes = [wire("left", j, r), wire("right", c, j)];
  expect(read(doc).totalBends).toBe(0);
  doc.junctions[0]!.position = { x: a.x, y: a.y + 20 };
  doc.routes = [
    wire("left", j, r),
    wire("right", c, j, [{ x: b.x, y: b.y + 20 }]),
  ];
  expect(read(doc).totalBends).toBe(2);
  doc.routes.push(wire("duplicate", j, r));
  expect(read(doc)).toMatchObject({
    measuredTraces: 0,
    totalBends: null,
    branches: [{ bends: null }],
  });
});

it("ignores spurs and side cycles but recognizes a cycle that reconnects downstream", () => {
  const doc = scene(),
    [a, b] = tips(doc);
  const k = { kind: "junction", junctionId: "k" } as const;
  const t = { kind: "junction", junctionId: "t" } as const;
  const x = (a.x + b.x) / 2;
  doc.junctions = [
    { id: "j", netId: "inner", position: { x, y: a.y } },
    { id: "k", netId: "inner", position: { x, y: a.y + 50 } },
    { id: "t", netId: "inner", position: { x: x + 50, y: a.y + 50 } },
  ];
  doc.routes = [wire("lead", r, j), wire("spur", j, k), wire("finish", j, c)];
  expect(read(doc).totalBends).toBe(0);
  doc.routes.push(wire("top", k, t), wire("back", t, j));
  expect(read(doc).totalBends).toBe(0);
  doc.routes.push(wire("alternate", t, c));
  expect(read(doc).totalBends).toBeNull();
});

it("treats a loop returning to a coincident junction on the trace as one attachment", () => {
  const doc = scene(),
    [a, b] = tips(doc);
  const other = { kind: "junction", junctionId: "other" } as const;
  const midpoint = { x: (a.x + b.x) / 2, y: a.y };
  doc.junctions = [
    { id: "j", netId: "inner", position: midpoint },
    { id: "other", netId: "inner", position: { ...midpoint } },
  ];
  doc.routes = [
    wire("left", r, j),
    wire("right", other, c),
    wire("local-loop", j, other, [
      { x: midpoint.x, y: a.y + 40 },
      { x: midpoint.x + 30, y: a.y + 40 },
      { x: midpoint.x + 30, y: a.y },
    ]),
  ];
  const contacts = buildDocumentDerivedContext(doc, resolver).contactEvidence
    .byEndpointKey;
  expect(contacts.get(endpointKey(j))).toBeDefined();
  expect(contacts.get(endpointKey(j))).toBe(contacts.get(endpointKey(other)));
  expect(read(doc).totalBends).toBe(0);
  doc.routes.push(wire("zero-bridge", j, other));
  expect(read(doc).totalBends).toBe(0);
  doc.routes.push(
    wire("reconnect", j, c, [
      { x: midpoint.x, y: a.y + 20 },
      { x: b.x, y: b.y + 20 },
    ]),
  );
  expect(read(doc).totalBends).toBeNull();
});

it.each([
  { x: 133.3, y: 143.31, bends: 0 }, // fractional subdivision of the same heading
  { x: 233.3, y: 213.31, bends: 1 }, // extends past the endpoint, then doubles back
  { x: 133.3, y: 143.32, bends: 1 }, // real, small change of heading
])(
  "counts $bends bends across a fractional route junction at ($x,$y)",
  ({ x, y, bends }) => {
    const doc = scene();
    for (const [index, pin] of tips(doc).entries()) {
      const id = index === 0 ? "r" : "c";
      const target = index === 0 ? { x: 100, y: 120 } : { x: 200, y: 190 };
      const pose = doc.instances.find((i) => i.id === id)!.placement!;
      pose.position = {
        x: pose.position.x + target.x - pin.x,
        y: pose.position.y + target.y - pin.y,
      };
    }
    doc.junctions = [{ id: "j", netId: "inner", position: { x, y } }];
    doc.routes = [wire("first", j, r), wire("second", j, c)];
    expect(read(doc).totalBends).toBe(bends);
  },
);

it("measures spacing even when the trace is absent, and recognizes a facing direct contact", () => {
  const doc = scene();
  expect(read(doc)).toMatchObject({
    opportunities: 1,
    measuredTraces: 0,
    totalBends: null,
  });
  const [a, b] = tips(doc);
  const cap = doc.instances.find((i) => i.id === "c")!.placement!;
  cap.position = { ...cap.position, x: cap.position.x + a.x - b.x };
  expect(read(doc)).toMatchObject({
    opportunities: 1,
    measuredTraces: 1,
    totalBends: 0,
  });
  doc.junctions = [
    { id: "j", netId: "inner", position: { x: a.x, y: a.y + 70 } },
  ];
  const tap = { kind: "junction", junctionId: "tap" } as const;
  doc.junctions.push({ id: "tap", netId: "inner", position: { ...a } });
  doc.routes = [
    wire("identical", r, c),
    wire("out", r, tap, [{ x: a.x + 30, y: a.y + 40 }]),
    wire("back", tap, c, [{ x: a.x - 30, y: a.y + 40 }]),
  ];
  expect(read(doc).totalBends).toBe(0);
  doc.routes = [wire("spur", r, j)];
  expect(read(doc).totalBends).toBe(0);
  const contacts = buildDocumentDerivedContext(doc, resolver).contactEvidence
    .byEndpointKey;
  const shared = contacts.get(endpointKey(r));
  expect(shared).toBeDefined();
  expect(contacts.get(endpointKey(c))).toBe(shared);
  expect(contacts.get(endpointKey(tap))).toBe(shared);
  // Only the reference stored on the last route changes. Each alternative
  // draws exactly the same loop out from and back to the touching pins.
  for (const end of [c, r, tap]) {
    doc.routes = [
      wire("spur", r, j),
      wire("return", j, end, [
        { x: a.x + 30, y: a.y + 70 },
        { x: a.x + 30, y: a.y },
      ]),
    ];
    expect(read(doc).totalBends).toBe(0);
  }
  doc.routes = [wire("member", r, { ...j, memberId: "bit" })];
  expect(read(doc).totalBends).toBeNull();
});

it("does not bridge overlapping line interiors or infer zero bends without a path", () => {
  const doc = scene();
  const [a, b] = tips(doc);
  const t = { kind: "junction", junctionId: "t" } as const;
  doc.junctions = [
    { id: "j", netId: "inner", position: { x: (a.x + 3 * b.x) / 4, y: a.y } },
    { id: "t", netId: "inner", position: { x: (3 * a.x + b.x) / 4, y: a.y } },
  ];
  doc.routes = [wire("left", r, j), wire("right", t, c)];
  expect(read(doc)).toMatchObject({
    opportunities: 1,
    measuredTraces: 0,
    totalBends: null,
  });
  doc.nets
    .find((n) => n.id === "inner")!
    .terminals.push({ instanceId: "a", pinName: "G" });
  expect(read(doc)).toEqual({
    opportunities: 0,
    measuredTraces: 0,
    totalBends: null,
    totalSpacingGrid: null,
    branches: [],
  });
});

it("rejects losing or bending a known branch even when the aggregate improves", () => {
  const doc = scene();
  doc.routes = [wire("w", r, c)];
  const observed = read(doc);
  const pair = observed.branches[0]!;
  const readings = (first: number, second: number | null) => ({
    ...observed,
    branches: [
      { ...pair, bends: first },
      { ...pair, junction: "second", bends: second },
    ],
  });
  expect(retainsRcBends(readings(4, 0), readings(0, 1))).toBe(false);
  expect(retainsRcBends(readings(4, 0), readings(0, null))).toBe(false);
  expect(retainsRcBends(readings(4, null), readings(2, 3))).toBe(true);
});
