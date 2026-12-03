import { createRoutePath, routeEndpoints } from "@icm/model";
import { builtInSymbols, InMemorySymbolResolver } from "@icm/symbols";
import { expect, it, vi } from "vitest";
import { placement, withPlacements } from "../src/geometry.js";
import { classifyNets } from "../src/net-roles.js";
import {
  planChannelBypass,
  plannedWireChannels,
} from "../src/planned-wire-channels.js";
import { freezePinGroups, routeDocument } from "../src/route.js";
import { auditRouting } from "../src/routing-audit.js";
import { parallelWireClearance } from "../src/parallel-wire-clearance.js";
import * as clearance from "../src/parallel-wire-clearance.js";
import type { AutoLayoutOptions } from "../src/types.js";
import { circuit } from "./document-fixture.js";

const resolver = new InMemorySymbolResolver(builtInSymbols);
function dividerRow(vertical = false) {
  const names = ["west", "tapA", "tapB", "east", "readout"];
  const doc = circuit(Object.fromEntries(names.map((id) => [id, "resistor"])), {
    linkA: ["west.1", "tapA.2"],
    linkB: ["tapB.1", "east.1"],
    sense: ["west.2", "east.2", "readout.1"],
  });
  const pose = (x: number, y: number, reversed = false) =>
    vertical
      ? placement(400 - y, x, "none", reversed ? 0 : 180)
      : placement(x, y, "none", reversed ? 270 : 90);
  return withPlacements(
    doc,
    new Map([
      ["west", pose(100, 100)],
      ["tapA", pose(160, 100)],
      ["tapB", pose(240, 100)],
      ["east", pose(300, 100, true)],
      ["readout", pose(-20, 210)],
    ]),
  );
}

it.each([false, true])(
  "reserves a clear bypass for a resistor divider before routing (vertical=%s)",
  (vertical) => {
    const doc = dividerRow(vertical);
    const groups = freezePinGroups(doc, resolver);
    const row = plannedWireChannels(doc, resolver, groups).get("sense");
    expect(row?.axis).toBe(vertical ? "y" : "x");
    const {
      document: drawn,
      diagnostics,
      problem,
    } = routeDocument(
      doc,
      resolver,
      groups,
      classifyNets(doc, resolver),
      [],
      false,
      { planWireChannels: true },
    );
    expect(problem).toBeUndefined();
    expect(diagnostics).toEqual([]);
    const bypass = drawn.routes.find((r) =>
      routeEndpoints(r).every(
        (e) =>
          e.kind === "terminal" &&
          (e.instanceId === "west" || e.instanceId === "east"),
      ),
    );
    expect(bypass?.legs).toHaveLength(3);
    const ordinary = routeDocument(
      doc,
      resolver,
      groups,
      classifyNets(doc, resolver),
      [],
      false,
    ).document;
    expect(parallelWireClearance(ordinary, resolver).closeOverlapGrid).toBe(4);
    expect(drawn.routes.map((r) => r.id)).toEqual(
      ordinary.routes.map((r) => r.id),
    );
    expect(drawn.routes.filter((r) => r.id !== bypass?.id)).toEqual(
      ordinary.routes.filter((r) => r.id !== bypass?.id),
    );
    expect(auditRouting(drawn, resolver).unsafeProblems).toEqual([]);
    expect(parallelWireClearance(drawn, resolver).closeOverlapGrid).toBe(0);
  },
);
it("falls back when both sides of the row are occupied, and requires two independent local connections", () => {
  const doc = dividerRow();
  const groups = freezePinGroups(doc, resolver);
  expect(
    plannedWireChannels(
      doc,
      resolver,
      groups.filter((g) => g.netId !== "linkB"),
    ).size,
  ).toBe(0);
  const row = plannedWireChannels(doc, resolver, groups).get("sense")!;
  doc.nets.push({ id: "blocker", terminals: [] });
  for (const y of [80, 120, 70, 130]) {
    for (const x of [170, 190])
      doc.junctions.push({
        id: `j${x}-${y}`,
        netId: "blocker",
        position: { x, y },
      });
    doc.routes.push(
      createRoutePath({
        id: `w${y}`,
        netId: "blocker",
        start: { kind: "junction", junctionId: `j170-${y}` },
        end: { kind: "junction", junctionId: `j190-${y}` },
        bends: [],
        modes: ["locked"],
      }),
    );
  }
  expect(planChannelBypass(doc, resolver, row)).toBeUndefined();
  const route = (planWireChannels: boolean) =>
    routeDocument(
      doc,
      resolver,
      groups,
      classifyNets(doc, resolver),
      [],
      false,
      { planWireChannels },
    );
  expect(route(true)).toEqual(route(false));
});

it.each([false, true])(
  "retains the ordinary routes where the empty aisle is wider than the two branches (vertical=%s)",
  (vertical) => {
    const doc = dividerRow(vertical);
    for (const name of ["tapB", "east"])
      doc.instances.find((i) => i.id === name)!.placement!.position[
        vertical ? "y" : "x"
      ] += 140;
    const groups = freezePinGroups(doc, resolver);
    expect(plannedWireChannels(doc, resolver, groups).size).toBe(0);
    const route = (planWireChannels: boolean) =>
      routeDocument(
        doc,
        resolver,
        groups,
        classifyNets(doc, resolver),
        [],
        false,
        { planWireChannels },
      );
    expect(route(true)).toEqual(route(false));
  },
);

it.each([
  [370, 10, 150, 330, 4],
  [350, 150, 230, 410, 5],
])(
  "keeps the less crowded completed tree when a later net runs beside the reserved track (readout x=%i)",
  (readoutX, fromX, fromY, toX, originalOverlap) => {
    const doc = dividerRow();
    const readout = doc.instances.find((i) => i.id === "readout")!;
    readout.id = "aa"; // This three-pin tree precedes the two-pin za/zb tree.
    readout.placement = placement(readoutX, 210);
    doc.nets
      .find((n) => n.id === "sense")!
      .terminals.find((t) => t.instanceId === "readout")!.instanceId = "aa";
    doc.instances.push(
      { id: "za", symbolId: "resistor", placement: placement(fromX, fromY) },
      { id: "zb", symbolId: "resistor", placement: placement(toX, 90) },
    );
    doc.nets.push({
      id: "later",
      terminals: [
        { instanceId: "za", pinName: "1" },
        { instanceId: "zb", pinName: "1" },
      ],
    });
    const groups = freezePinGroups(doc, resolver);
    const row = plannedWireChannels(doc, resolver, groups).get("sense")!;
    expect(planChannelBypass(doc, resolver, row)?.track).toBe(80);
    const draw = (planWireChannels: boolean) =>
      routeDocument(
        doc,
        resolver,
        groups,
        classifyNets(doc, resolver),
        [],
        false,
        { planWireChannels },
      );
    const ordinary = draw(false);
    expect(
      parallelWireClearance(ordinary.document, resolver).closeOverlapGrid,
    ).toBe(originalOverlap);
    expect(draw(true)).toEqual(ordinary);
  },
);

function withLaterNets(
  readout: ReturnType<typeof placement>,
  extra: ReturnType<typeof placement>[],
) {
  const doc = dividerRow();
  const output = doc.instances.find((i) => i.id === "readout")!;
  output.id = "aa";
  output.placement = readout;
  doc.nets
    .find((n) => n.id === "sense")!
    .terminals.find((t) => t.instanceId === "readout")!.instanceId = "aa";
  for (const i of [0, 1]) {
    const a = "za" + i,
      b = "zb" + i;
    doc.instances.push(
      { id: a, symbolId: "resistor", placement: extra[2 * i]! },
      { id: b, symbolId: "resistor", placement: extra[2 * i + 1]! },
    );
    doc.nets.push({
      id: "later" + i,
      terminals: [
        { instanceId: a, pinName: "1" },
        { instanceId: b, pinName: "1" },
      ],
    });
  }
  return doc;
}

it.each([
  {
    readout: placement(60, 200),
    extra: [
      placement(350, 160, "none", 180),
      placement(20, 120),
      placement(120, 120, "none", 270),
      placement(170, 160),
    ],
    ordinaryOverlap: 29,
  },
  {
    readout: placement(70, 180),
    extra: [
      placement(280, 220, "none", 90),
      placement(-20, 150, "none", 180),
      placement(20, 180, "none", 90),
      placement(330, 160, "none", 90),
    ],
    ordinaryOverlap: 28,
  },
])(
  "keeps a crossing-free tree ahead of a shorter close parallel run (overlap $ordinaryOverlap)",
  ({ readout, extra, ordinaryOverlap }) => {
    const doc = withLaterNets(readout, extra);
    const groups = freezePinGroups(doc, resolver),
      roles = classifyNets(doc, resolver);
    for (const ripUp of [false, true]) {
      const draw = (planWireChannels: boolean) =>
        routeDocument(doc, resolver, groups, roles, [], false, {
          ripUp,
          planWireChannels,
        });
      const ordinary = draw(false);
      expect(auditRouting(ordinary.document, resolver).crossings).toBe(0);
      expect(
        parallelWireClearance(ordinary.document, resolver).closeOverlapGrid,
      ).toBe(ordinaryOverlap);
      expect(draw(true)).toEqual(ordinary);
    }
  },
);

function drawWithBudget(
  doc: ReturnType<typeof dividerRow>,
  channels: boolean,
  search?: AutoLayoutOptions["search"],
  negotiated = false,
) {
  return routeDocument(
    doc,
    resolver,
    freezePinGroups(doc, resolver),
    classifyNets(doc, resolver),
    [],
    false,
    { planWireChannels: channels, negotiated },
    new Set(),
    search,
  );
}

it("keeps the crossing-free incumbent at each tested deadline", () => {
  const doc = withLaterNets(placement(60, 200), [
    placement(350, 160, "none", 180),
    placement(20, 120),
    placement(120, 120, "none", 270),
    placement(170, 160),
  ]);
  const ordinary = drawWithBudget(doc, false);
  expect(auditRouting(ordinary.document, resolver).crossings).toBe(0);
  let tick = 0;
  const clock = vi.spyOn(Date, "now").mockImplementation(() => ++tick);
  try {
    // Count the decision points, then expire before or during each one, including
    // the acceptance check after comparing both finished trees.
    drawWithBudget(doc, true, {
      seed: 145,
      evaluations: 24,
      deadline: Infinity,
    });
    const checks = tick;
    expect(checks).toBeGreaterThan(2);
    for (let limit = 1; limit <= checks; limit++) {
      tick = 0;
      expect(
        drawWithBudget(doc, true, {
          seed: 145,
          evaluations: 24,
          deadline: limit,
        }),
      ).toEqual(ordinary);
    }
  } finally {
    clock.mockRestore();
  }
});

it.each(["signal", "deadline"] as const)(
  "returns the ordinary drawing when %s interrupts a winning channel during comparison",
  (mode) => {
    const doc = dividerRow(),
      ordinary = drawWithBudget(doc, false);
    const complete = drawWithBudget(doc, true);
    expect(
      parallelWireClearance(complete.document, resolver).closeOverlapGrid,
    ).toBe(0);
    expect(complete).not.toEqual(ordinary);
    const controller = new AbortController();
    let time = 0,
      readings = 0;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => time);
    const measure = clearance.parallelWireClearance;
    const spy = vi
      .spyOn(clearance, "parallelWireClearance")
      .mockImplementation((...args) => {
        const result = measure(...args);
        if (++readings === 2) {
          if (mode === "signal") controller.abort();
          else time = 10;
        }
        return result;
      });
    try {
      const search = {
        seed: 145,
        evaluations: 24,
        deadline: 10,
        signal: controller.signal,
      };
      expect(drawWithBudget(doc, true, search)).toEqual(ordinary);
      expect(readings).toBe(2);
      // If even the ordinary negotiated pass is interrupted, retain its outcome.
      const stopped = drawWithBudget(doc, false, search, true);
      expect(stopped.problem).toBe("aborted");
      expect(drawWithBudget(doc, true, search, true)).toEqual(stopped);
    } finally {
      spy.mockRestore();
      clock.mockRestore();
    }
  },
);
