import { ambiguousContact } from "../src/shared-track.js";
import { pinPoints } from "../src/geometry.js";
import { auditRouting } from "../src/routing-audit.js";
import { improveSignalTracks } from "../src/signal-tracks.js";
import { replayEdits } from "../src/transaction.js";
import type { AutoLayoutResult } from "../src/types.js";
import { createRoutePath } from "@icm/model";
import { builtInSymbols, InMemorySymbolResolver } from "@icm/symbols";
import { expect, it } from "vitest";
import { signalTrackCandidates } from "../src/track-candidates.js";
import { circuit } from "./document-fixture.js";

it("bounds scoring before previewing a large set of disjoint doglegs", () => {
  const resolver = new InMemorySymbolResolver(builtInSymbols);
  const doc = circuit({}, {});
  doc.presentation.grid = 10;
  const count = 100;
  for (let i = 0; i < count; i++) {
    const x = i * 300,
      netId = "n" + i;
    doc.nets.push({ id: netId, terminals: [] });
    doc.junctions.push(
      { id: "a" + i, netId, position: { x, y: 0 } },
      { id: "b" + i, netId, position: { x: x + 30, y: 20 } },
    );
    doc.routes.push(
      createRoutePath({
        id: "w" + i,
        netId,
        start: { kind: "junction", junctionId: "a" + i },
        end: { kind: "junction", junctionId: "b" + i },
        bends: [
          { x: x + 100, y: 0 },
          { x: x + 100, y: 20 },
        ],
        modes: ["manual", "manual", "manual"],
      }),
    );
  }
  // Every trial scores three legs against three segments on each other net.
  // Count cancellation polls to detect unbounded enumeration, independent
  // of the speed of the test machine.
  let polls = 0;
  const plans = signalTrackCandidates(doc, doc, resolver, () => {
    polls++;
    return false;
  });
  expect(plans.length).toBeGreaterThan(0);
  expect(plans.length).toBeLessThan(count * 4);
  expect(polls).toBeLessThanOrEqual(
    count + 1 + Math.floor(4_000_000 / (9 * (count - 1))),
  );
  expect(plans).toEqual(signalTrackCandidates(doc, doc, resolver, () => false));
});

it.each([2, 6])(
  "keeps a crossing reduction in budget alongside %i unrelated shared-stub pairs",
  (count) => {
    const resolver = new InMemorySymbolResolver(builtInSymbols);
    const ids = Array.from({ length: count }, (_, i) => "device" + i);
    const doc = circuit(Object.fromEntries(ids.map((id) => [id, "resistor"])), {
      ...Object.fromEntries(ids.map((id) => ["wire" + id, [id + ".1"]])),
      signal: [],
      bar: [],
    });
    doc.presentation.grid = 10;
    function tap(id: string, netId: string, x: number, y: number) {
      doc.junctions.push({ id, netId, position: { x, y } });
      return { kind: "junction" as const, junctionId: id };
    }
    // Each pair generates six possible shared stubs, all longer than the
    // shortest paths already in place. Two pairs can exhaust 12 replays.
    // Six pairs can exhaust all 36 previews even with the replay filter.
    doc.instances.forEach((i, n) => {
      i.placement = {
        position: { x: 600 * n, y: 0 },
        rotation: 0,
        mirror: "none",
      };
    });
    for (const pin of pinPoints(doc, resolver).filter(
      (p) => p.pinName === "1",
    )) {
      const { x, y } = pin.point,
        netId = "wire" + pin.instanceId;
      for (const s of [-1, 1]) {
        doc.routes.push(
          createRoutePath({
            id: netId + s,
            netId,
            start: {
              kind: "terminal",
              instanceId: pin.instanceId,
              pinName: "1",
            },
            end: tap("end" + netId + s, netId, x + s * 200, y + s * 160),
            bends: [
              { x: x + s * 80, y },
              { x: x + s * 80, y: y + s * 160 },
            ],
            modes: ["manual", "manual", "manual"],
          }),
        );
      }
    }
    doc.routes.push(
      createRoutePath({
        id: "obstacle",
        netId: "bar",
        start: tap("c", "bar", -460, -30),
        end: tap("d", "bar", -430, 30),
        bends: [],
        modes: ["locked"],
      }),
    );
    const route = createRoutePath({
      id: "elbow",
      netId: "signal",
      start: tap("s", "signal", -500, 0),
      end: tap("t", "signal", -400, 100),
      bends: [{ x: -400, y: 0 }],
      modes: ["manual", "manual"],
    });
    doc.routes.push(route);
    const plan: AutoLayoutResult = {
      edits: [{ kind: "set_route_path", route }],
      groups: [],
      diagnostics: [],
    };
    const before = replayEdits(doc, resolver, plan.edits);
    expect(before.ok).toBe(true);
    expect(auditRouting(before.document, resolver).problems).toEqual([]);
    expect(
      signalTrackCandidates(doc, before.document, resolver, () => false).filter(
        (c) => c.prefix.length,
      ),
    ).toHaveLength(6 * count);
    expect(auditRouting(before.document, resolver).crossings).toBe(1);
    const result = improveSignalTracks(
      doc,
      resolver,
      plan,
      before.document,
      () => false,
    ).result;
    const after = replayEdits(doc, resolver, result.edits);
    expect(after.ok).toBe(true);
    expect(auditRouting(after.document, resolver).crossings).toBe(0);
  },
);

function elbows() {
  const resolver = new InMemorySymbolResolver(builtInSymbols);
  const doc = circuit({}, {});
  doc.presentation.grid = 10;
  function path(
    id: string,
    x: number,
    y: number,
    toX: number,
    toY: number,
    bends: { x: number; y: number }[] = [],
  ) {
    doc.nets.push({ id, terminals: [] });
    doc.junctions.push(
      { id: id + "a", netId: id, position: { x, y } },
      { id: id + "b", netId: id, position: { x: toX, y: toY } },
    );
    doc.routes.push(
      createRoutePath({
        id: "wire" + id,
        netId: id,
        start: { kind: "junction", junctionId: id + "a" },
        end: { kind: "junction", junctionId: id + "b" },
        bends,
        modes: bends.length ? ["manual", "manual"] : ["locked"],
      }),
    );
  }
  return { doc, resolver, path };
}

it("does not trade two simple crossings for three wire pairs at one point", () => {
  const { doc, resolver, path } = elbows();
  path("old", 50, -20, 50, 20);
  path("vertical", 50, 70, 50, 130);
  path("diagonal", 40, 90, 60, 110);
  path("elbow", 0, 0, 100, 100, [{ x: 100, y: 0 }]);
  expect(auditRouting(doc, resolver).crossings).toBe(2);
  expect(signalTrackCandidates(doc, doc, resolver, () => false)).toEqual([]);
});

it("rechecks an elbow after an earlier move changes its crossing pairs", () => {
  const { doc, resolver, path } = elbows();
  path("old", 40, -20, 40, 20);
  path("diagonal", 40, 90, 60, 110);
  path("bar1", 120, 50, 120, 70);
  path("bar2", 130, 50, 130, 70);
  path("first", 50, 60, 150, 150, [{ x: 150, y: 60 }]);
  path("second", 0, 0, 100, 100, [{ x: 100, y: 0 }]);
  const plan: AutoLayoutResult = {
    edits: [{ kind: "set_route_path", route: doc.routes.at(-1)! }],
    groups: [],
    diagnostics: [],
  };
  const before = replayEdits(doc, resolver, plan.edits);
  expect(before.ok).toBe(true);
  const result = improveSignalTracks(
    doc,
    resolver,
    plan,
    before.document,
    () => false,
  ).result;
  const after = replayEdits(doc, resolver, result.edits);
  expect(after.ok).toBe(true);
  expect(after.document.routes.find((r) => r.id === "wirefirst")).not.toEqual(
    before.document.routes.find((r) => r.id === "wirefirst"),
  );
  expect(after.document.routes.find((r) => r.id === "wiresecond")).toEqual(
    before.document.routes.find((r) => r.id === "wiresecond"),
  );
  expect(auditRouting(after.document, resolver).crossings).toBe(2);
});

it("stops a same-net contact probe before scanning all branches", () => {
  const { doc, resolver, path } = elbows();
  path("first", 0, 0, 10, 0);
  path("second", 0, 20, 10, 20);
  path("third", 0, 40, 10, 40);
  for (const r of doc.routes) r.netId = "first";
  for (const j of doc.junctions) j.netId = "first";
  let polls = 0;
  expect(ambiguousContact(doc, resolver, [doc.routes[0]!])).toBe(false);
  expect(
    ambiguousContact(doc, resolver, [doc.routes[0]!], () => ++polls >= 2),
  ).toBe(true);
});

it("checks cancellation inside one long same-net obstacle", () => {
  const { doc, resolver, path } = elbows();
  path("first", 0, 0, 10, 0);
  path("long", 0, 100, 640, 100);
  const other = doc.routes[1]!;
  const bends = Array.from({ length: 127 }, (_, i) => ({
    x: Math.floor((i + 1) / 2) * 10,
    y: i % 4 < 2 ? 110 : 100,
  }));
  doc.routes[1] = createRoutePath({
    id: other.id,
    netId: "first",
    start: other.start,
    end: { kind: "junction", junctionId: "longb" },
    bends,
    modes: Array(bends.length + 1).fill("manual"),
  });
  for (const j of doc.junctions) j.netId = "first";
  expect(ambiguousContact(doc, resolver, [doc.routes[0]!])).toBe(false);
  let polls = 0;
  expect(
    ambiguousContact(doc, resolver, [doc.routes[0]!], () => ++polls >= 4),
  ).toBe(true);
});
