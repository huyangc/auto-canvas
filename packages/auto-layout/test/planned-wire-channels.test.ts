import { resolveEndpointConnection } from "@icm/derived";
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
it.each([false, true])(
  "finds the bracketing pair when a third tap has its own off-row branch (vertical=%s)",
  (vertical) => {
    const doc = dividerRow(vertical);
    const signal = doc.nets.find((n) => n.id === "sense")!;
    signal.id = "monitor";
    const readout = doc.instances.find((i) => i.id === "readout")!;
    readout.id = "output";
    signal.terminals.find((t) => t.instanceId === "readout")!.instanceId =
      readout.id;
    doc.instances.push({
      id: "isolation",
      symbolId: "resistor",
      placement: vertical
        ? placement(190, -100, "none", 180)
        : placement(-100, 210, "none", 90),
    });
    doc.nets.push({
      id: "sample",
      terminals: [
        { instanceId: "output", pinName: "2" },
        { instanceId: "isolation", pinName: "1" },
      ],
    });
    const groups = freezePinGroups(doc, resolver);
    const channel = plannedWireChannels(doc, resolver, groups).get("monitor");
    expect([
      channel?.first.pin.instanceId,
      channel?.last.pin.instanceId,
    ]).toEqual(["west", "east"]);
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
    const ordinary = route(false),
      reserved = route(true);
    expect(ordinary.problem).toBeUndefined();
    expect(reserved.diagnostics).toEqual([]);
    expect(
      parallelWireClearance(ordinary.document, resolver).closeOverlapGrid,
    ).toBe(4);
    expect(
      parallelWireClearance(reserved.document, resolver).closeOverlapGrid,
    ).toBe(0);
  },
);

it.each([false, true])(
  "leaves two qualifying rows on one signal to the ordinary router regardless of pin order (transpose second row=%s)",
  (transpose) => {
    const doc = dividerRow();
    const duplicate = dividerRow(transpose);
    const branches = duplicate.instances.filter((i) => i.id !== "readout");
    for (const i of branches) {
      i.id += "-south";
      i.placement!.position.y += 200;
      doc.instances.push(i);
    }
    for (const n of duplicate.nets) {
      const terminals = n.terminals
        .filter((t) => t.instanceId !== "readout")
        .map((t) => ({ ...t, instanceId: t.instanceId + "-south" }));
      if (n.id === "sense")
        doc.nets.find((s) => s.id === "sense")!.terminals.push(...terminals);
      else doc.nets.push({ ...n, id: n.id + "-south", terminals });
    }
    const groups = freezePinGroups(doc, resolver);
    const channels = () => plannedWireChannels(doc, resolver, groups);
    expect(channels().has("sense")).toBe(false);
    groups.reverse();
    for (const g of groups) g.pins.reverse();
    expect(channels().has("sense")).toBe(false);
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
  "reserves the equality boundary and keeps ordinary routing one grid past it (vertical=%s)",
  (vertical) => {
    const doc = dividerRow(vertical);
    const axis = vertical ? "y" : "x";
    const coordinate = (instanceId: string, pinName: string) =>
      resolveEndpointConnection(doc, resolver, {
        kind: "terminal",
        instanceId,
        pinName,
      })!.gridLanding[axis];
    const occupied = () =>
      coordinate("tapA", "2") -
      coordinate("west", "2") +
      coordinate("east", "2") -
      coordinate("tapB", "1");
    const aisle = () => coordinate("tapB", "1") - coordinate("tapA", "2");
    // The two short wires total four grid steps. Their occupied intervals,
    // measured from each outward tap through its device, total twelve.
    expect(
      coordinate("tapA", "2") -
        coordinate("west", "1") +
        coordinate("east", "1") -
        coordinate("tapB", "1"),
    ).toBe(4 * doc.presentation.grid);
    expect(occupied()).toBe(12 * doc.presentation.grid);
    expect(aisle()).toBe(occupied());
    expect(
      plannedWireChannels(doc, resolver, freezePinGroups(doc, resolver)).has(
        "sense",
      ),
    ).toBe(true);
    for (const name of ["tapB", "east"])
      doc.instances.find((i) => i.id === name)!.placement!.position[axis] +=
        doc.presentation.grid;
    expect(aisle()).toBe(occupied() + doc.presentation.grid);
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
