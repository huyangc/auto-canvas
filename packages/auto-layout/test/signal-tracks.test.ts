import * as energy from "../src/v2/energy.js";
import { comparable } from "../src/v2/topology-graph.js";
import { expect, it, vi } from "vitest";
import * as candidates from "../src/track-candidates.js";
import * as planning from "../src/planning-reuse.js";
import * as transactions from "../src/transaction.js";
import * as audit from "../src/routing-audit.js";
import { ambiguousContact } from "../src/shared-track.js";
import { plannedGeometry, reusePlanning } from "../src/planning-reuse.js";
import { freezeSnapshot, routeEndpoints, createRoutePath } from "@icm/model";
import { builtInSymbols, InMemorySymbolResolver } from "@icm/symbols";
import {
  executeTransaction,
  MAX_SCHEMATIC_EDITS_PER_TRANSACTION,
} from "@icm/edit-engine";
import { circuit } from "./document-fixture.js";
import { pinPoints } from "../src/geometry.js";
import { auditRouting } from "../src/routing-audit.js";
import { improveSignalTracks } from "../src/signal-tracks.js";
import { checkGate0Integrity } from "../src/v2/energy.js";
import type { AutoLayoutResult } from "../src/types.js";

const resolver = new InMemorySymbolResolver(builtInSymbols);

function fixture(vertical: boolean, locked = false) {
  const doc = circuit(
    { a: "resistor", b: "resistor" },
    { signal: ["a.1", "b.1"] },
  );
  doc.presentation.grid = 10;
  const orient = (x: number, y: number) =>
    vertical ? { x: -y, y: x } : { x, y };
  doc.instances.forEach((i, n) => {
    i.placement = {
      position: orient(n ? 160 : -160, 0),
      rotation: vertical ? 90 : 0,
      mirror: "none",
    };
  });
  const [a, b] = pinPoints(doc, resolver)
    .filter((p) => p.pinName === "1")
    .map((p) => p.point);
  const track = vertical ? a!.x + 80 : a!.y - 80;
  const branch = createRoutePath({
    id: "branch",
    netId: "signal",
    start: { kind: "terminal", instanceId: "a", pinName: "1" },
    end: { kind: "terminal", instanceId: "b", pinName: "1" },
    bends: [a!, b!].map((p) =>
      vertical ? { ...p, x: track } : { ...p, y: track },
    ),
    modes: ["manual", locked ? "locked" : "manual", "manual"],
  });
  const result: AutoLayoutResult = {
    edits: [{ kind: "set_route_path", route: branch }],
    diagnostics: [],
    groups: [],
  };
  doc.nets.push({ id: "bar", terminals: [] });
  for (const [id, offset] of [
    ["top", -20],
    ["bottom", 140],
  ] as const)
    doc.junctions.push({
      id,
      netId: "bar",
      position: vertical
        ? { x: track - offset, y: 0 }
        : { x: 0, y: track + offset },
    });
  doc.routes.push(
    createRoutePath({
      id: "obstacle",
      netId: "bar",
      start: { kind: "junction", junctionId: "top" },
      end: { kind: "junction", junctionId: "bottom" },
      bends: [],
      modes: ["locked"],
    }),
  );
  const replay = (plan: AutoLayoutResult) => {
    const tx = executeTransaction(
      doc,
      {
        transactionId: "tracks",
        documentId: doc.id,
        expectedRevision: doc.revision,
        actor: { kind: "agent", id: "test" },
        edits: plan.edits,
      },
      { symbolResolver: resolver },
    );
    expect(tx.applied).toBe(true);
    return tx.document;
  };
  return { doc, result, replay, final: replay(result) };
}

it.each([false, true])(
  "slides a signal around a locked crossing without changing its endpoints (vertical %s)",
  (vertical) => {
    const { doc, result, replay, final } = fixture(vertical);
    expect(auditRouting(final, resolver).crossings).toBe(1);
    const after = replay(
      improveSignalTracks(doc, resolver, result, final, () => false).result,
    );
    expect(auditRouting(after, resolver)).toMatchObject({
      crossings: 0,
      unsafeProblems: [],
    });
    expect(checkGate0Integrity(final, after, resolver).ok).toBe(true);
    expect(after.routes.find((r) => r.id === "obstacle")).toEqual(
      final.routes.find((r) => r.id === "obstacle"),
    );
    expect(after.instances).toEqual(final.instances);
    expect(after.junctions).toEqual(final.junctions);
  },
);

it("leaves locked branches and stopped plans untouched", () => {
  for (const locked of [true, false]) {
    const { doc, result, final } = fixture(false, locked);
    expect(
      improveSignalTracks(doc, resolver, result, final, () => !locked).result,
    ).toBe(result);
  }
});

it("shares a stub at a real junction, retaining reversed arm identities", () => {
  const doc = circuit(
    { top: "resistor", mid: "resistor", bottom: "resistor" },
    { wire: ["top.1", "mid.1", "bottom.1"] },
  );
  doc.presentation.grid = 10;
  doc.instances.forEach((i, n) => {
    i.placement = {
      position: { x: n === 1 ? 80 : 0, y: (n - 1) * 180 },
      rotation: 0,
      mirror: "none",
    };
  });
  const points = pinPoints(doc, resolver)
    .filter((p) => p.pinName === "1")
    .map((p) => p.point);
  const pin = (n: number) => ({
    kind: "terminal" as const,
    instanceId: doc.instances[n]!.id,
    pinName: "1",
  });
  const routes = [-90, 160].map((x, i) =>
    createRoutePath({
      id: "arm" + i,
      netId: "wire",
      start: pin(i),
      end: pin(i + 1),
      bends: points.slice(i, i + 2).map((p) => ({ ...p, x })),
      modes: ["manual", "manual", "manual"],
    }),
  );
  const plan: AutoLayoutResult = {
    edits: routes.map((route) => ({ kind: "set_route_path", route })),
    groups: [],
    diagnostics: [],
  };
  const replay = (result: AutoLayoutResult) => {
    const tx = executeTransaction(
      doc,
      {
        documentId: doc.id,
        actor: { kind: "agent", id: "test" },
        transactionId: "share",
        expectedRevision: doc.revision,
        edits: result.edits,
      },
      { symbolResolver: resolver },
    );
    expect(tx.applied).toBe(true);
    return tx.document;
  };
  // A further arm ending on the candidate tap does not share its identity.
  // Test the same moves with and without an existing junction at that point.
  const original = { junctions: doc.junctions, routes: doc.routes };
  doc.junctions = [...doc.junctions];
  doc.routes = [...doc.routes];
  doc.junctions.push(
    { id: "west1", netId: "wire", position: { x: -100, y: -20 } },
    { id: "west2", netId: "wire", position: { x: -140, y: -20 } },
  );
  doc.routes.push(
    createRoutePath({
      id: "west",
      netId: "wire",
      start: { kind: "junction", junctionId: "west1" },
      end: { kind: "junction", junctionId: "west2" },
      bends: [],
      modes: ["locked"],
    }),
  );
  const obstructed = replay(plan);
  const protectedTap = replay(
    improveSignalTracks(doc, resolver, plan, obstructed, () => false).result,
  );
  expect(
    protectedTap.junctions.filter(
      (j) => j.position.x === -100 && j.position.y === -20,
    ),
  ).toHaveLength(1);
  expect(protectedTap.routes.find((r) => r.id === "west")).toEqual(
    obstructed.routes.find((r) => r.id === "west"),
  );
  doc.junctions = original.junctions;
  doc.routes = original.routes;
  const before = replay(plan);
  const improved = improveSignalTracks(
    doc,
    resolver,
    plan,
    before,
    () => false,
  ).result;
  const after = replay(improved);
  expect(after.instances).toEqual(before.instances);
  expect(after.junctions).toHaveLength(1);
  expect(after.routes).toHaveLength(3);
  expect(
    after.routes
      .flatMap(routeEndpoints)
      .filter(
        (e) => e.kind === "junction" && e.junctionId === after.junctions[0]!.id,
      ),
  ).toHaveLength(3);
  // The edit engine assigns normalized leg ids when the bend count
  // changes. The proposed arms retain the two original outer legs.
  const arms = improved.edits
    .slice(plan.edits.length)
    .flatMap((e) => (e.kind === "set_route_path" ? [e.route] : []));
  expect(arms.find((r) => r.id === "arm0")?.legs[0]?.id).toBe(
    routes[0]!.legs[0]!.id,
  );
  expect(arms.find((r) => r.id === "arm1")?.legs.at(-1)?.id).toBe(
    routes[1]!.legs.at(-1)!.id,
  );
  expect(after.routes.find((r) => r.id === "arm0")?.start).toEqual(pin(0));
  expect(routeEndpoints(after.routes.find((r) => r.id === "arm1")!)[1]).toEqual(
    pin(2),
  );
  expect(auditRouting(after, resolver).wireLength).toBeLessThan(
    auditRouting(before, resolver).wireLength,
  );
  expect(ambiguousContact(after, resolver, after.routes)).toBe(false);
  expect(checkGate0Integrity(before, after, resolver).ok).toBe(true);
  const overlapping = { ...routes[0]!, id: "extra" };
  expect(ambiguousContact(before, resolver, [overlapping])).toBe(true);
});

it("scopes route geometry reuse to frozen document, route and planning call", () => {
  const { final } = fixture(false);
  const route = final.routes.find((r) => r.id === "branch")!;
  const replacement = structuredClone(route);
  const bend = replacement.legs[0]!.to;
  if (bend.kind !== "bend") throw Error("expected bend");
  bend.position.y -= 20;
  freezeSnapshot(final);
  freezeSnapshot(replacement);
  reusePlanning(() => {
    const line = plannedGeometry(final, resolver, route)!.centerline;
    expect(
      plannedGeometry(final, resolver, replacement)!.centerline,
    ).not.toEqual(line);
    expect(plannedGeometry(final, resolver, route)!.centerline).toEqual(line);
    const changed = structuredClone(final);
    changed.instances[0]!.placement!.position.x += 20;
    freezeSnapshot(changed);
    expect(plannedGeometry(changed, resolver, route)!.centerline).not.toEqual(
      line,
    );
  });
});

it("keeps routes clear of locked drafting ink while reducing crossings", () => {
  const { doc, result, replay } = fixture(false);
  const center = { x: 40, y: -130 };
  doc.drafting = {
    objects: [
      {
        id: "note",
        kind: "rectangle",
        locked: true,
        zIndex: 0,
        center,
        anchor: { kind: "free", position: center },
        width: 30,
        height: 30,
        rotation: 0,
        lineStyle: "solid",
      },
    ],
  };
  const before = replay(result);
  expect(auditRouting(before, resolver).draftingProblems).toEqual([]);
  const after = replay(
    improveSignalTracks(doc, resolver, result, before, () => false).result,
  );
  expect(auditRouting(after, resolver).draftingProblems).toEqual([]);
  expect(after.drafting).toEqual(before.drafting);
});

it("keeps a crossing reduction out of the interior of a curved construction line", () => {
  const { doc, result, replay } = fixture(false);
  const start = { x: 40, y: -145 };
  doc.drafting = {
    objects: [
      {
        id: "arc",
        kind: "construction-line",
        locked: true,
        zIndex: 0,
        anchor: { kind: "free", position: start },
        points: [start, { x: 120, y: -145 }],
        curveControls: [{ x: 80, y: -75 }],
        lineStyle: "solid",
      },
    ],
  };
  const before = replay(result);
  expect(auditRouting(before, resolver).problems).toEqual([]);
  const after = replay(
    improveSignalTracks(doc, resolver, result, before, () => false).result,
  );
  const branch = after.routes.find((r) => r.id === "branch")!;
  const track = plannedGeometry(after, resolver, branch)!.centerline[1]!.y;
  expect(track < -145 || track > -110).toBe(true);
  expect(auditRouting(after, resolver).draftingProblems).toEqual([]);
});

it("flips an elbow to clear a diagonal obstruction without moving the diagonal", () => {
  const doc = circuit({}, { signal: [], bar: [] });
  doc.presentation.grid = 10;
  for (const [id, netId, x, y] of [
    ["a", "signal", 0, 0],
    ["b", "signal", 100, 100],
    ["c", "bar", 40, -30],
    ["d", "bar", 70, 30],
  ] as const)
    doc.junctions.push({ id, netId, position: { x, y } });
  const end = (junctionId: string) => ({
    kind: "junction" as const,
    junctionId,
  });
  const diagonal = createRoutePath({
    id: "diagonal",
    netId: "bar",
    start: end("c"),
    end: end("d"),
    bends: [],
    modes: ["locked"],
  });
  const elbow = createRoutePath({
    id: "elbow",
    netId: "signal",
    start: end("a"),
    end: end("b"),
    bends: [{ x: 100, y: 0 }],
    modes: ["manual", "manual"],
  });
  doc.routes.push(diagonal, elbow);
  const result: AutoLayoutResult = {
    edits: [{ kind: "set_route_path", route: elbow }],
    diagnostics: [],
    groups: [],
  };
  const replay = (plan: AutoLayoutResult) => {
    const tx = executeTransaction(
      doc,
      {
        documentId: doc.id,
        transactionId: "flip",
        actor: { kind: "agent", id: "test" },
        expectedRevision: doc.revision,
        edits: plan.edits,
      },
      { symbolResolver: resolver },
    );
    expect(tx.applied).toBe(true);
    return tx.document;
  };
  const before = replay(result);
  expect(auditRouting(before, resolver).crossings).toBe(1);
  const after = replay(
    improveSignalTracks(doc, resolver, result, before, () => false).result,
  );
  expect(auditRouting(after, resolver).crossings).toBe(0);
  expect(after.routes.find((r) => r.id === "diagonal")).toEqual(
    before.routes.find((r) => r.id === "diagonal"),
  );
  expect(checkGate0Integrity(before, after, resolver).ok).toBe(true);
});

it("rejects an elbow flip that normalization would merge into a styled arm", () => {
  const doc = circuit(
    { a: "resistor", b: "resistor" },
    { signal: ["a.1", "b.1"], bar: [] },
  );
  doc.presentation.grid = 10;
  doc.instances.forEach((i, n) => {
    i.placement = {
      position: { x: 0, y: 0 },
      rotation: n ? 0 : 90,
      mirror: "none",
    };
  });
  const pins = pinPoints(doc, resolver).filter((p) => p.pinName === "1");
  doc.instances.forEach((i, n) => {
    const p = pins[n]!.point;
    i.placement!.position = { x: 200 * n - p.x, y: 200 * n - p.y };
  });
  doc.junctions = [
    { id: "c", netId: "bar", position: { x: 90, y: -30 } },
    { id: "d", netId: "bar", position: { x: 110, y: 30 } },
  ];
  const elbow = (id: string, x: number, y: number) =>
    createRoutePath({
      id,
      netId: "signal",
      start: { kind: "terminal", instanceId: "a", pinName: "1" },
      end: { kind: "terminal", instanceId: "b", pinName: "1" },
      bends: [{ x, y }],
      modes: ["manual", "manual"],
    });
  doc.routes = [
    createRoutePath({
      id: "diagonal",
      netId: "bar",
      start: { kind: "junction", junctionId: "c" },
      end: { kind: "junction", junctionId: "d" },
      bends: [],
      modes: ["locked"],
    }),
    { ...elbow("styled", 0, 200), styleOverride: { color: "#ff0000" } },
  ];
  const result: AutoLayoutResult = {
    edits: [{ kind: "set_route_path", route: elbow("alpha", 200, 0) }],
    groups: [],
    diagnostics: [],
  };
  const tx = executeTransaction(
    doc,
    {
      documentId: doc.id,
      transactionId: "styled",
      actor: { kind: "agent", id: "test" },
      expectedRevision: doc.revision,
      edits: result.edits,
    },
    { symbolResolver: resolver },
  );
  expect(tx.applied).toBe(true);
  expect(tx.document.routes).toHaveLength(3);
  expect(
    improveSignalTracks(doc, resolver, result, tx.document, () => false).result,
  ).toBe(result);
});

it.each(["preview", "replayEdits"] as const)(
  "does not start another audit when the deadline expires in %s",
  (call) => {
    const { doc, final, result } = fixture(false);
    const real = transactions[call];
    let expired = false;
    const tx = vi
      .spyOn(transactions, call)
      .mockImplementation(
        (...args: Parameters<typeof transactions.preview>) => {
          const response = real(...args);
          expired = true;
          return response;
        },
      );
    const inspect = vi.spyOn(audit, "auditWithPairs");
    try {
      expect(
        improveSignalTracks(doc, resolver, result, final, () => expired).result,
      ).toBe(result);
      expect(tx).toHaveBeenCalled();
      expect(inspect.mock.invocationCallOrder.at(-1)).toBeLessThan(
        tx.mock.invocationCallOrder[0]!,
      );
    } finally {
      tx.mockRestore();
      inspect.mockRestore();
    }
  },
);

it("does not prepare candidates if the initial audit exhausted the budget", () => {
  const { doc, final, result } = fixture(false);
  const inspect = vi.spyOn(audit, "auditWithPairs");
  const prepare = vi.spyOn(candidates, "signalTrackCandidates");
  try {
    expect(
      improveSignalTracks(
        doc,
        resolver,
        result,
        final,
        () => inspect.mock.calls.length > 0,
      ).result,
    ).toBe(result);
    expect(inspect).toHaveBeenCalledOnce();
    expect(prepare).not.toHaveBeenCalled();
  } finally {
    inspect.mockRestore();
    prepare.mockRestore();
  }
});

it("can cancel during route collection before resolving all endpoints", () => {
  const { doc, final } = fixture(false);
  const geometry = vi.spyOn(planning, "plannedGeometry");
  try {
    expect(
      candidates.signalTrackCandidates(
        doc,
        final,
        resolver,
        () => geometry.mock.calls.length > 0,
      ),
    ).toEqual([]);
    expect(geometry).toHaveBeenCalledOnce();
  } finally {
    geometry.mockRestore();
  }
});

it("reserves the netlist presentation prefix at the exact edit limit", () => {
  const { doc, final, result } = fixture(false);
  const reserved = MAX_SCHEMATIC_EDITS_PER_TRANSACTION - result.edits.length;
  const plan = (prefix: number) =>
    improveSignalTracks(doc, resolver, result, final, () => false, doc, prefix)
      .result;
  expect(plan(reserved)).toBe(result);
  expect(plan(reserved - 1).edits).toHaveLength(result.edits.length + 1);
});

it("does not start another Gate 0 check after expiry in the first one", () => {
  const { doc, result, final } = fixture(false);
  const gate = vi.spyOn(energy, "checkTrialGate0V2");
  try {
    improveSignalTracks(
      doc,
      resolver,
      result,
      final,
      () => gate.mock.calls.length > 0,
    );
    expect(gate).toHaveBeenCalledOnce();
  } finally {
    gate.mockRestore();
  }
});

it("returns the accepted source replay for refinement metrics", () => {
  const { doc, result, final } = fixture(false);
  const replay = vi.spyOn(transactions, "replayEdits");
  try {
    const winner = improveSignalTracks(
      doc,
      resolver,
      result,
      final,
      () => false,
    );
    const index = replay.mock.calls.findIndex(
      ([, , edits]) => edits === winner.result.edits,
    );
    expect(index).toBeGreaterThanOrEqual(0);
    expect(winner.final).toBe(replay.mock.results[index]!.value.document);
  } finally {
    replay.mockRestore();
  }
});

it.each(["preview", "replayEdits"] as const)(
  "keeps an oversized track %s out of trial validation",
  (call) => {
    const { doc, final, result } = fixture(false);
    const real = transactions[call];
    const tx = vi
      .spyOn(transactions, call)
      .mockImplementation(
        (...args: Parameters<typeof transactions.preview>) => {
          const response = real(...args);
          if (!response.ok) return response;
          const enlarged = structuredClone(response.document);
          const wire = enlarged.routes[0]!;
          while (enlarged.junctions.length <= 128) {
            const i = enlarged.junctions.length;
            enlarged.junctions.push({
              id: "tap-" + i,
              netId: wire.netId,
              position: { x: 20 * i, y: 5000 },
            });
          }
          return { ...response, document: enlarged };
        },
      );
    const inspect = vi.spyOn(audit, "auditWithPairs");
    const check = vi.spyOn(energy, "checkTrialGate0V2");
    try {
      const kept = improveSignalTracks(
        doc,
        resolver,
        result,
        final,
        () => false,
        doc,
        0,
        "R181",
        undefined,
        undefined,
        comparable,
      );
      expect(tx).toHaveBeenCalled();
      expect(inspect.mock.calls.some(([drawing]) => !comparable(drawing))).toBe(
        false,
      );
      expect(check.mock.calls.some(([, drawing]) => !comparable(drawing))).toBe(
        false,
      );
      expect(kept.result).toBe(result);
    } finally {
      tx.mockRestore();
      inspect.mockRestore();
      check.mockRestore();
    }
  },
);

it("reports an accepted signal slide before probing another track", () => {
  const { doc, result, final, replay } = fixture(false);
  const keep = vi.fn();
  const winner = improveSignalTracks(
    doc,
    resolver,
    result,
    final,
    () => keep.mock.calls.length > 0,
    doc,
    0,
    "R181",
    undefined,
    undefined,
    undefined,
    keep,
  );
  expect(keep).toHaveBeenCalledOnce();
  expect(keep).toHaveBeenCalledWith(winner);
  expect(auditRouting(winner.final, resolver).crossings).toBe(0);
  expect(checkGate0Integrity(final, replay(winner.result), resolver).ok).toBe(
    true,
  );
});
