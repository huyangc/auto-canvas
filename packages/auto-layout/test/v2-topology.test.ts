import type { Placement } from "../src/types.js";
import * as notes from "../src/v2/topology-notes.js";
import * as topology from "../src/v2/topology.js";
import * as packing from "../src/v2/branch-packing.js";
import * as tracks from "../src/signal-tracks.js";
import * as spans from "../src/v2/route-span.js";
import * as postRoute from "../src/v2/post-route-refine.js";
import * as graphOps from "../src/v2/topology-graph.js";
import * as projections from "../src/v2/topology-search.js";
import * as costs from "../src/v2/topology-cost.js";
import * as scoring from "../src/v2/placer-scoring.js";
import {
  constraints,
  preservesStructure,
} from "../src/v2/topology-constraints.js";
import { measure } from "../src/v2/topology-cost.js";
import * as routing from "../src/route.js";
import * as trialRoutes from "../src/v2/topology-routes.js";
import { movedParts, routes } from "../src/v2/topology-routes.js";
import { connect, makePart, guideGraph } from "../src/v2/topology-graph.js";
import { initialLayouts } from "../src/v2/topology-search.js";
import { compareLabelReadings } from "../src/drawing-labels.js";
import { clearCaptions } from "../src/v2/topology-captions.js";
import { createEmptyProject, createRoutePath } from "@icm/model";
import {
  buildProjectConnectivityIndex,
  createLabelClearanceContext,
  deriveElectricalTopologyProjection,
  runErcChecks,
} from "@icm/derived";
import { draftingBounds } from "../src/geometry.js";
import * as geometry from "../src/geometry.js";
import * as audits from "../src/routing-audit.js";
import * as planning from "../src/planning-reuse.js";
import * as markerAnchors from "../src/v2/marker-anchors.js";
import * as following from "../src/follow-drafting-groups.js";
import * as frames from "../src/drafting-interface.js";
import * as markers from "../src/v2/marker-polish.js";
import * as drawings from "../src/drawing-guards.js";
import * as captions from "../src/v2/topology-captions.js";
import * as transactions from "../src/transaction.js";
import * as integrity from "../src/v2/energy.js";
import * as derived from "@icm/derived";
import * as definitions from "../src/v2/energy-helpers.js";
import * as ownership from "../src/label-ownership.js";
import * as wireAudit from "../src/v2/energy-symbol-ink.js";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { expect, it, vi } from "vitest";
import {
  checkGate0Integrity,
  computeEnergyV2,
  planAutoLayout,
} from "../src/index.js";
import { replayEdits } from "../src/transaction.js";
import { emitAndPolishLayoutV2 } from "../src/v2/label-and-emit.js";
import { captureMarkerAnchorsV2 } from "../src/v2/marker-anchors.js";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import * as grid from "../src/v2/router-grid.js";
import * as phase from "../src/v2/energy-phase.js";
import * as stageOps from "../src/v2/placer-stages.js";
import { searchPlacementsV2 } from "../src/v2/placer-search.js";
import {
  generatePlacementCandidatesV2,
  realizeCoordinatesV2,
} from "../src/v2/parametric-placer.js";
import {
  buildStaticEdgeTable,
  type CongestionMap,
} from "../src/v2/router-grid.js";
import { routeLayoutV2, routeNetOnGraph } from "../src/v2/pathfinder-router.js";
import { prepareTopologyV2, topologyLayoutsV2 } from "../src/v2/topology.js";
import {
  preserveNotes,
  refreshDraftingWarningsV2,
} from "../src/v2/topology-notes.js";
import * as seating from "../src/seat-labels.js";
import * as separation from "../src/separate-labels.js";
import { draftingGroups } from "../src/drafting-groups.js";
import { circuit } from "./document-fixture.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("topology", "Topology"),
  builtInSymbols,
);
const options = { engine: "v2" as const, search: { seed: 1, evaluations: 8 } };

function ladder() {
  const doc = circuit(
    {
      a: "port",
      z: "port",
      g: "ground",
      r0: "resistor",
      c0: "capacitor",
      r1: "resistor",
      c1: "capacitor",
      f: "resistor",
    },
    {
      in: ["a.P", "r0.1", "f.2"],
      GND: ["g.0", "c0.2", "c1.2"],
      out0: ["r0.2", "c0.1", "r1.1"],
      out1: ["r1.2", "c1.1", "z.P", "f.1"],
    },
  );
  doc.netlist = {
    name: "ladder",
    formalParameters: [],
    terminals: [
      {
        id: "term-a",
        name: "a",
        netId: "in",
        interfaceInstanceIds: ["a"],
        direction: "input",
      },
      {
        id: "term-z",
        name: "z",
        netId: "out1",
        interfaceInstanceIds: ["z"],
        direction: "output",
      },
    ],
  };
  return doc;
}

it("seats both taps of an unplaced RC ladder without a long folded return", () => {
  const doc = ladder();
  const before = structuredClone(doc);
  const result = planAutoLayout(doc, resolver, options);
  expect(doc).toEqual(before);
  expect(
    result.diagnostics.filter(
      (d) => d.severity === "error" || d.code === "AUTO_LAYOUT_V2_FALLBACK",
    ),
  ).toEqual([]);
  const tx = replayEdits(doc, resolver, result.edits);
  if (!tx.ok) throw Error("transaction failed");
  expect(checkGate0Integrity(doc, tx.document, resolver).reasons).toEqual([]);
  const { details } = computeEnergyV2(tx.document, resolver);
  expect(details.crossings).toBe(0);
  expect(details.visibleCorners).toBeLessThan(8);
  expect(details.wireLength).toBeLessThanOrEqual(520);
}, 15_000);

it("shares the presentation snapshot inside a plan and reads later input edits", () => {
  const doc = circuit(
    { a: "resistor", b: "resistor", c: "capacitor" },
    { in: ["a.1", "c.2"], x: ["a.2", "b.1"], y: ["b.2", "c.1"] },
  );
  const spy = vi.spyOn(phase, "resolveDocumentImplicitNetlistSignatures");
  const inputs = () =>
    spy.mock.calls
      .map(([source]) => source)
      .filter((source) => source.instances.every((i) => !i.placement));
  try {
    const first = planAutoLayout(doc, resolver, options);
    expect(first.edits.length).toBeGreaterThan(0);
    const [before] = inputs();
    expect(inputs()).toHaveLength(1);
    expect(before).not.toBe(doc);
    expect(Object.isFrozen(before?.instances[0])).toBe(true);
    const host = doc.instances[0];
    if (!host) throw Error("Expected input device");
    host.reference = "R42";
    expect(before?.instances[0]?.reference).not.toBe(host.reference);
    spy.mockClear();
    const second = planAutoLayout(doc, resolver, options);
    expect(second.edits.length).toBeGreaterThan(0);
    expect(inputs()).toHaveLength(1);
    expect(inputs()[0]?.instances[0]?.reference).toBe(host.reference);
  } finally {
    spy.mockRestore();
  }
});

function firstGuide(doc = ladder()) {
  const ir = compileCircuitV2(doc, resolver, options);
  if ("error" in ir) throw Error(ir.error.message);
  const [candidate] = generatePlacementCandidatesV2(ir, options);
  if (!candidate) throw Error("Missing initial placement");
  const guide = routeLayoutV2(ir, candidate, resolver, options);
  return { doc, ir, guide };
}

it("changes several unplaced devices before label seating and emits a complete drawing", () => {
  const { doc, ir, guide } = firstGuide();
  const snapshot = structuredClone(guide);
  const next = prepareTopologyV2(
    ir,
    [guide],
    resolver,
    options,
    () => false,
  )[0];
  if (!next) throw Error("Missing initial topology drawing");
  const moved = doc.instances.filter(({ id, symbolId }) => {
    if (symbolId === "ground" || symbolId === "port") return false;
    const before = guide.candidate.placements.get(id)?.position;
    const after = next.candidate.placements.get(id)?.position;
    return before && after && (before.x !== after.x || before.y !== after.y);
  });
  expect(moved.length).toBeGreaterThanOrEqual(2);
  expect(next.bends).toBeLessThan(guide.bends);
  expect(next.crossings).toBeLessThanOrEqual(guide.crossings);
  expect(
    prepareTopologyV2(ir, [guide], resolver, options, () => false)[0],
  ).toEqual(next);
  expect(guide).toEqual(snapshot);
  expect(doc.instances.every((i) => i.placement === null)).toBe(true);
  const emitted = emitAndPolishLayoutV2(
    ir,
    next,
    resolver,
    options,
    captureMarkerAnchorsV2(doc, resolver),
  );
  if (!emitted) throw Error("Layout was refused");
  expect(emitted.gate0.reasons).toEqual([]);
  const replay = replayEdits(doc, resolver, emitted.result.edits);
  if (!replay.ok) throw Error("Replay failed");
  expect(checkGate0Integrity(doc, replay.document, resolver).reasons).toEqual(
    [],
  );
});

it("tries distinct placements for a bent guide without a crossing", () => {
  const { doc, ir, guide } = firstGuide();
  expect(guide.crossings).toBe(0);
  expect(guide.bends).toBeGreaterThan(0);
  const other = generatePlacementCandidatesV2(ir, options)
    .slice(1)
    .map((candidate) => routeLayoutV2(ir, candidate, resolver, options));
  const project = (guides: (typeof guide)[]) =>
    prepareTopologyV2(ir, guides, resolver, options, () => false);
  const key = (t: typeof guide) => JSON.stringify([...t.candidate.placements]);
  const single = new Set(project([guide]).map(key));
  const all = project([guide, ...other]);
  const extra = all.filter((t) => !single.has(key(t)));
  expect(extra.length).toBeGreaterThanOrEqual(2);
  // Duplicates must not consume another provisional placement slot.
  expect(project([guide, guide, ...other, ...other])).toEqual(all);
  for (const trial of extra) {
    const emitted = emitAndPolishLayoutV2(
      ir,
      trial,
      resolver,
      options,
      captureMarkerAnchorsV2(doc, resolver),
    );
    if (!emitted) throw Error("Missing alternate placement");
    expect(emitted.gate0.reasons).toEqual([]);
    const tx = replayEdits(doc, resolver, emitted.result.edits);
    if (!tx.ok) throw Error("Alternate placement replay failed");
    expect(checkGate0Integrity(doc, tx.document, resolver).reasons).toEqual([]);
  }
});

it("opens a shorter channel before emitting the ladder's first edit", () => {
  const { doc, ir, guide } = firstGuide();
  const candidates = prepareTopologyV2(
    ir,
    [guide],
    resolver,
    options,
    () => false,
  );
  const [aligned, packed] = candidates;
  if (!aligned || !packed) throw Error("Missing initial projections");
  const shorter = candidates.find(
    (t) =>
      t.crossings === 0 &&
      t.bends <= Math.min(aligned.bends, packed.bends) &&
      t.wireLength < Math.min(aligned.wireLength, packed.wireLength),
  );
  if (!shorter) throw Error("No shorter common channel");
  expect(doc.instances.every((p) => p.placement === null)).toBe(true);
  const trial = emitAndPolishLayoutV2(
    ir,
    shorter,
    resolver,
    options,
    captureMarkerAnchorsV2(doc, resolver),
  );
  if (!trial) throw Error("Missing channel trial");
  expect(trial.gate0.reasons).toEqual([]);
  const tx = replayEdits(doc, resolver, trial.result.edits);
  if (!tx.ok) throw Error("Replay failed");
  expect(checkGate0Integrity(doc, tx.document, resolver).reasons).toEqual([]);
  const { details } = computeEnergyV2(tx.document, resolver);
  expect(details.crossings).toBe(0);
  expect(details.visibleCorners).toBeLessThanOrEqual(packed.bends);
  expect(details.wireLength).toBeLessThan(packed.wireLength);
});

function ladderWithMarkers(declared: boolean) {
  const doc = ladder();
  doc.instances.push({ id: "g2", symbolId: "ground", placement: null });
  const rail = doc.nets.find((n) => n.id === "GND");
  if (!rail) throw Error("Missing ground");
  rail.terminals.push({ instanceId: "g2", pinName: "0" });
  if (declared)
    doc.connectivityEvidence.push(
      { id: "src", kind: "spice-source", netId: "GND", sourceNetId: "GND" },
      {
        id: "claim",
        kind: "name-claim",
        netId: "GND",
        name: "GND",
        scope: "global",
        powerDomain: "ground",
        owner: { kind: "global-declaration", sourceNetId: "GND" },
      },
    );
  return doc;
}

function railReplay() {
  const { doc, ir, guide } = firstGuide(ladderWithMarkers(true));
  const emitted = emitAndPolishLayoutV2(
    ir,
    guide,
    resolver,
    options,
    captureMarkerAnchorsV2(doc, resolver),
  );
  if (!emitted?.gate0.ok) throw Error("Missing rail drawing");
  return { ir, seed: guide.candidate, replay: emitted.finalDocument };
}

it.each(["swapped", "absent"] as const)(
  "reads the replayed rail trees with %s guide membership",
  (mode) => {
    const { ir, seed, replay } = railReplay();
    const expected = seed.localRailClusters?.get("GND");
    const [a, b] = expected ?? [];
    if (!a?.[0] || !a[1] || !b?.[0] || !b[1])
      throw Error("Missing rail clusters");
    const other = new Map(seed.localRailClusters);
    if (mode === "swapped")
      other.set("GND", [
        [a[0], b[1]],
        [b[0], a[1]],
      ]);
    else other.delete("GND");
    const alternate = { ...seed, localRailClusters: other };
    const snapshot = structuredClone(other);
    const graph = graphOps.feedback(
      ir,
      alternate,
      replay,
      resolver,
      () => false,
    );
    if (!graph) throw Error("Valid local marker drawing was rejected");
    const trees = [...graph.trees.keys()].filter((t) => t.netId === "GND");
    expect(trees).toHaveLength(2);
    expect(trees.map((t) => t.terminals)).toEqual(
      expect.arrayContaining(expected!),
    );
    const proxy = vi.spyOn(scoring, "scorePlacementProxyV2");
    try {
      initialLayouts(ir, graph, alternate, resolver, () => false).next();
      expect(proxy).toHaveBeenCalled();
      for (const [, , clusters] of proxy.mock.calls)
        expect(clusters?.get("GND")).toEqual(expect.arrayContaining(expected!));
      expect(other).toEqual(snapshot);
    } finally {
      proxy.mockRestore();
    }
  },
);

it.each(["first route", "final route", "rail projection"] as const)(
  "interrupts feedback on the %s without starting another read",
  (phase) => {
    const { ir, seed, replay } = railReplay();
    const route = vi.spyOn(planning, "plannedGeometry");
    const physical = vi.spyOn(derived, "deriveElectricalTopologyProjection");
    try {
      const stop = () =>
        phase === "rail projection"
          ? physical.mock.calls.length > 0
          : route.mock.calls.length >=
            (phase === "first route" ? 1 : replay.routes.length);
      expect(
        graphOps.feedback(ir, seed, replay, resolver, stop),
      ).toBeUndefined();
      expect(route).toHaveBeenCalledTimes(
        phase === "first route" ? 1 : replay.routes.length,
      );
      expect(physical).toHaveBeenCalledTimes(
        phase === "rail projection" ? 1 : 0,
      );
      expect(graphOps.feedback(ir, seed, replay, resolver)).toBeDefined();
    } finally {
      route.mockRestore();
      physical.mockRestore();
    }
  },
);

it.each([false, true])(
  "keeps physical ground trees consistent with their global name claim (%s)",
  (declared) => {
    const doc = ladderWithMarkers(declared);
    const { ir, guide } = firstGuide(doc);
    const [next] = prepareTopologyV2(
      ir,
      [guide],
      resolver,
      options,
      () => false,
    );
    if (!next) throw Error("Missing initial placement");
    const branches = next.routes.filter((t) => t.netId === "GND");
    expect(branches).toHaveLength(declared ? 2 : 1);
    if (declared) {
      expect(branches.map((t) => t.terminals)).toEqual(
        guide.candidate.localRailClusters?.get("GND"),
      );
      for (const t of branches) {
        expect(
          t.terminals?.filter(
            (p) => ir.instances.get(p.instanceId)?.kind === "ground",
          ),
        ).toHaveLength(1);
      }
    }
    const out = emitAndPolishLayoutV2(
      ir,
      next,
      resolver,
      options,
      captureMarkerAnchorsV2(doc, resolver),
    );
    if (!out) throw Error("Emission failed");
    const replay = replayEdits(doc, resolver, out.result.edits);
    if (!replay.ok) throw Error("Replay failed");
    expect(checkGate0Integrity(doc, replay.document, resolver).reasons).toEqual(
      [],
    );
  },
);

it("leaves the initial route alone on fixed, short, timed or cancelled searches", () => {
  const { ir, guide } = firstGuide();
  const enabled = () => false;
  expect(
    prepareTopologyV2(
      ir,
      [guide],
      resolver,
      { ...options, fixedInstanceIds: new Set(["r0"]) },
      enabled,
    ),
  ).toEqual([]);
  expect(
    prepareTopologyV2(
      ir,
      [guide],
      resolver,
      { search: { ...options.search, evaluations: 1 } },
      enabled,
    ),
  ).toEqual([]);
  expect(
    prepareTopologyV2(
      ir,
      [guide],
      resolver,
      { search: { ...options.search, deadline: Date.now() + 10000 } },
      enabled,
    ),
  ).toEqual([]);
  expect(prepareTopologyV2(ir, [guide], resolver, options, () => true)).toEqual(
    [],
  );
});

it.each([
  { blocked: false, title: false },
  { blocked: true, title: false },
  { blocked: false, title: true },
  { blocked: true, title: true },
])(
  "moves only the device caption after replay (blocked=$blocked, independent title=$title)",
  ({ blocked, title }) => {
    const doc = circuit({ gain: "resistor" }, {});
    const [gain] = doc.instances;
    if (!gain) throw Error("Missing host");
    gain.placement = { position: { x: 0, y: 0 }, rotation: 0, mirror: "none" };
    if (blocked)
      doc.instances.push({
        id: "wall",
        symbolId: "resistor",
        placement: { position: { x: 140, y: 0 }, rotation: 0, mirror: "none" },
      });
    doc.drafting = {
      objects: [20, 32].map((x) => ({
        id: "label" + x,
        kind: "text" as const,
        zIndex: 0,
        locked: false,
        rotation: 0 as const,
        alignment: "middle" as const,
        typographyToken: "label" as const,
        content: { runs: [{ kind: "text" as const, value: "A" }] },
        anchor: { kind: "free" as const, position: { x, y: 0 } },
      })),
    };
    if (title) {
      const [text] = doc.drafting.objects;
      if (text?.kind !== "text") throw Error("Missing caption");
      doc.drafting.objects.push({
        ...text,
        id: "title",
        content: { runs: [{ kind: "text", value: "Gain stage" }] },
        anchor: { kind: "free", position: { x: 0, y: -300 } },
      });
      expect(draftingGroups(doc, resolver).map((g) => g.owner?.kind)).toEqual([
        "instance",
        undefined,
      ]);
    }
    const ir = compileCircuitV2(doc, resolver, options);
    if ("error" in ir) throw Error(ir.error.message);
    const edits = [
      {
        kind: "move_instance" as const,
        instanceId: gain.id,
        position: { x: 100, y: 0 },
      },
    ];
    const tx = replayEdits(doc, resolver, edits);
    if (!tx.ok) throw Error("Replay failed");
    const notes = preserveNotes(doc, resolver);
    expect(notes.readable(tx.document)).toBe(false);
    const candidate = {
      result: { edits, diagnostics: [], groups: [] },
      finalDocument: tx.document,
      gate0: checkGate0Integrity(doc, tx.document, resolver),
    };
    expect(notes.follow(ir, candidate, () => true)).toBeUndefined();
    const result = notes.follow(ir, candidate, () => false);
    if (!result) throw Error("Missing translation");
    expect(edits).toHaveLength(1);
    const replay = replayEdits(doc, resolver, result.result.edits);
    if (!replay.ok) throw Error("Replay failed");
    expect(replay.document).toEqual(result.finalDocument);
    expect(notes.readable(result.finalDocument)).toBe(true);
    const first = result.finalDocument.drafting?.objects[0]?.anchor;
    if (first?.kind !== "free") throw Error("Missing text anchor");
    const { x, y } = first.position;
    if (blocked) {
      expect([x, y]).not.toEqual([120, 0]);
      expect(Math.max(Math.abs(x - 120), Math.abs(y))).toBeLessThanOrEqual(
        4 * doc.presentation.grid,
      );
    } else expect([x, y]).toEqual([120, 0]);
    expect(result.finalDocument.drafting?.objects).toEqual(
      doc.drafting.objects.map((o, i) =>
        o.id === "title"
          ? o
          : {
              ...o,
              anchor: { kind: "free", position: { x: x + 12 * i, y } },
            },
      ),
    );
    expect(result.result.edits).toHaveLength(3);
    expect(result.gate0.reasons).toEqual([]);
  },
);

it.each(["free", "locked", "paired"] as const)(
  "keeps the name nearest its own symbol without disturbing %s captions",
  (kind) => {
    const doc = circuit({ cell: "resistor", other: "resistor" }, {});
    for (const [index, device] of doc.instances.entries()) {
      device.placement = {
        position: { x: index * 100, y: 0 },
        mirror: "none",
        rotation: 0,
      };
    }
    doc.annotations = [
      {
        id: "name",
        kind: "instance-label",
        content: { runs: [{ kind: "text", value: "R1" }] },
        anchor: {
          kind: "object",
          objectId: "cell",
          localOffset: { x: 26, y: 0 },
          fallbackPosition: { x: 26, y: 0 },
        },
        alignment: "middle",
        rotation: 0,
        locked: kind === "locked",
      },
    ];
    if (kind === "paired") {
      doc.annotations.push({
        id: "value",
        kind: "instance-value",
        content: { runs: [{ kind: "text", value: "1k" }] },
        anchor: {
          kind: "object",
          objectId: "cell",
          localOffset: { x: 26, y: 20 },
          fallbackPosition: { x: 26, y: 20 },
        },
        alignment: "middle",
        rotation: 0,
        locked: false,
      });
    }
    const edits = [
      {
        kind: "move_instance" as const,
        instanceId: "other",
        position: { x: 50, y: 0 },
      },
    ];
    const tx = replayEdits(doc, resolver, edits);
    if (!tx.ok) throw Error("Move failed");
    expect(compareLabelReadings(doc, tx.document, resolver)).toBe("worse");
    const drawn = {
      result: { edits, diagnostics: [], groups: [] },
      final: tx.document,
    };
    expect(
      clearCaptions(doc, doc, drawn, resolver, () => true),
    ).toBeUndefined();
    const fixed = clearCaptions(doc, doc, drawn, resolver, () => false);
    expect(edits).toHaveLength(1);
    if (kind !== "free") {
      expect(fixed).toBeUndefined();
      return;
    }
    if (!fixed) throw Error("Name could move closer to its resistor");
    const replay = replayEdits(doc, resolver, fixed.result.edits);
    if (!replay.ok) throw Error("Replay failed");
    expect(replay.document).toEqual(fixed.final);
    expect(compareLabelReadings(doc, replay.document, resolver)).not.toBe(
      "worse",
    );
    const anchor = replay.document.annotations[0]?.anchor;
    if (anchor?.kind !== "object") throw Error("Lost caption anchor");
    expect(anchor.objectId).toBe("cell");
    expect(anchor.localOffset.x).toBeLessThan(26);
    expect(replay.document.instances).toEqual(tx.document.instances);
    expect(replay.document.annotations[0]?.content).toEqual(
      doc.annotations[0]?.content,
    );
  },
);

it("straightens a folded input without pulling an aligned port farther away", () => {
  const doc = circuit(
    { a: "port", z: "port", inv: "inverter" },
    { in: ["a.P", "inv.A"], out: ["z.P", "inv.Y"] },
  );
  doc.netlist = {
    name: "chain",
    formalParameters: [],
    terminals: [
      {
        id: "term-a",
        name: "a",
        netId: "in",
        interfaceInstanceIds: ["a"],
        direction: "input",
      },
      {
        id: "term-z",
        name: "z",
        netId: "out",
        interfaceInstanceIds: ["z"],
        direction: "output",
      },
    ],
  };
  const { ir, guide } = firstGuide(doc);
  const input = guide.routes.find((t) => t.netId === "in");
  const [a, b] = input?.polylines[0] ?? [];
  if (!input || !a || !b || a.y !== b.y)
    throw Error("Missing horizontal guide");
  const length = guide.wireLength;
  // A provisional detour is no longer needed once the channel is clear.
  const y = a.y + 3 * ir.grid;
  input.polylines = [[a, { x: a.x, y }, { x: b.x, y }, b]];
  const original = structuredClone(guide);
  const graph = guideGraph(ir, guide);
  if (!graph) throw Error("Missing geometry");
  const projected = initialLayouts(
    ir,
    graph,
    guide.candidate,
    resolver,
    () => false,
    undefined,
    "explore",
  ).next();
  if (projected.done) throw Error("No alternative");
  const next = projected.value;
  expect(guide).toEqual(original);
  expect(next.candidate.placements).toEqual(guide.candidate.placements);
  expect(next.bends).toBe(0);
  expect(next.wireLength).toBe(length);
  const emitted = emitAndPolishLayoutV2(
    ir,
    next,
    resolver,
    options,
    captureMarkerAnchorsV2(doc, resolver),
  );
  if (!emitted) throw Error("Failed to emit");
  expect(emitted.gate0.reasons).toEqual([]);
  const tx = replayEdits(doc, resolver, emitted.result.edits);
  if (!tx.ok) throw Error("Replay failed");
  expect(checkGate0Integrity(doc, tx.document, resolver).reasons).toEqual([]);
  expect(computeEnergyV2(tx.document, resolver).details.visibleCorners).toBe(0);
});

function detour(railAt?: "other" | "upper") {
  const doc = circuit(
    {
      a: "resistor",
      b: "resistor",
      c: "resistor",
      d: "resistor",
      ...(railAt ? { e: "resistor", f: "resistor" } : {}),
    },
    {
      line: ["a.1", "b.1"],
      other: ["c.1", "d.1"],
      ...(railAt ? { upper: ["e.1", "f.1"] } : {}),
    },
  );
  const ir = compileCircuitV2(doc, resolver, options);
  if ("error" in ir) throw Error(ir.error.message);
  const layout = (id: string, at: Placement) => {
    const device = ir.instances.get(id);
    const part = device && makePart(device, at);
    if (!part) throw Error("Missing device pose");
    return [id, part] as const;
  };
  const parts = new Map([
    layout("a", { position: { x: -20, y: 0 }, rotation: 90, mirror: "none" }),
    layout("b", {
      position: { x: 180, y: 0 },
      rotation: 90,
      mirror: "horizontal",
    }),
    layout("c", { position: { x: 80, y: -30 }, rotation: 180, mirror: "none" }),
    layout("d", { position: { x: 80, y: 30 }, rotation: 0, mirror: "none" }),
  ]);
  if (railAt) {
    const rail = ir.nets.get(railAt);
    if (!rail) throw Error("Missing rail");
    rail.isRail = true;
    parts.set(
      ...layout("e", {
        position: { x: 80, y: 90 },
        rotation: 180,
        mirror: "none",
      }),
    );
    parts.set(
      ...layout("f", {
        position: { x: 80, y: 150 },
        rotation: 0,
        mirror: "none",
      }),
    );
  }
  const line = [
    { x: 0, y: 0 },
    { x: 0, y: 120 },
    { x: 160, y: 120 },
    { x: 160, y: 0 },
  ];
  const graph = connect(ir, parts, [
    { netId: "line", octilinear: [], junctions: [], polylines: [line] },
    {
      netId: "other",
      octilinear: [],
      junctions: [],
      polylines: [
        [
          { x: 80, y: -10 },
          { x: 80, y: 10 },
        ],
      ],
    },
    ...(railAt
      ? [
          {
            netId: "upper",
            octilinear: [],
            junctions: [],
            polylines: [
              [
                { x: 80, y: 110 },
                { x: 80, y: 130 },
              ],
            ],
          },
        ]
      : []),
  ]);
  if (!graph) throw Error("Missing graph");
  const state = measure(ir, graph);
  const change = movedParts(ir, state, { treeIndex: 0 });
  if (!change) throw Error("Expected a tree to reroute");
  const attempts = [...routes(ir, state, change, () => false, "align")];
  return { state, line, attempts };
}

it("keeps a feasible detour when the cheapest path would add a crossing", () => {
  const { state, line, attempts } = detour();
  expect(state.crossings).toBe(0);
  // A direct connection is cheaper than four turns, but the original
  // path remains available without consuming a crossing.
  expect(attempts[0]?.trees[0]?.polylines).toEqual([line]);
});

it.each(["upper", "other"] as const)(
  "keeps rail and signal crossing limits separate (rail on %s)",
  (railAt) => {
    const { state, line, attempts } = detour(railAt);
    expect(state.crossings).toBe(1);
    expect(state.railCrossings).toBe(railAt === "upper" ? 1 : 0);
    // Each route crosses one net, but straightening would spend a
    // crossing of a different kind and fail the final comparison.
    expect(attempts[0]?.trees[0]?.polylines).toEqual([line]);
  },
);

it.each([false, true])(
  "tries another caption seat when the same net changes direction inside the ink (stationary group=%s)",
  (stationary) => {
    const before = circuit(
      { a: "resistor", b: "resistor" },
      { wire: ["a.1", "b.2"] },
    );
    const [a, b] = before.instances;
    if (!a || !b) throw Error("Expected a pair");
    a.placement = { position: { x: -100, y: 0 }, rotation: 90, mirror: "none" };
    b.placement = { position: { x: 100, y: 0 }, rotation: 90, mirror: "none" };
    before.routes.push({
      id: "trace",
      netId: "wire",
      start: { kind: "terminal", instanceId: "a", pinName: "1" },
      legs: [
        {
          id: "leg",
          to: {
            kind: "endpoint",
            endpoint: { kind: "terminal", instanceId: "b", pinName: "2" },
          },
          mode: "manual",
        },
      ],
    });
    before.drafting = {
      objects: [
        {
          id: "note",
          kind: "text",
          zIndex: 0,
          locked: false,
          rotation: 0,
          alignment: "middle",
          typographyToken: "label",
          content: { runs: [{ kind: "text", value: "A" }] },
          anchor: { kind: "free", position: { x: 0, y: 5 } },
        },
      ],
    };
    if (stationary) {
      const center = { x: -21, y: 5 };
      before.drafting.objects.push({
        id: "stationary",
        kind: "circle",
        zIndex: 1,
        locked: false,
        center,
        radius: 4,
        lineStyle: "solid",
        anchor: { kind: "free", position: center },
      });
      expect(draftingGroups(before, resolver)).toHaveLength(2);
    }
    const after = structuredClone(before);
    const [p, q] = after.instances;
    if (!p || !q) throw Error("Missing moved devices");
    p.placement = { position: { x: 0, y: 100 }, rotation: 0, mirror: "none" };
    q.placement = { position: { x: 0, y: -100 }, rotation: 0, mirror: "none" };
    const ir = compileCircuitV2(after, resolver, options);
    if ("error" in ir) throw Error(ir.error.message);
    const checks = preserveNotes(before, resolver);
    const gate0 = checkGate0Integrity(after, after, resolver);
    expect(checks.readable(after)).toBe(false);
    const problems = audits.auditRouting(after, resolver).draftingProblems;
    expect(problems).toEqual(["Route trace intersects drafting note"]);
    const unrelated = {
      severity: "warning" as const,
      code: "AUTO_LAYOUT_FLOATING_PIN",
      rule: "R14",
      message: "Unconnected input",
    };
    const diagnostics = [
      unrelated,
      ...problems.map((message) => ({
        severity: "warning" as const,
        code: "AUTO_LAYOUT_DRAFTING_OVERLAP",
        rule: "R10",
        message,
      })),
    ];
    const fixed = checks.follow(
      ir,
      {
        result: { edits: [], diagnostics, groups: [] },
        finalDocument: after,
        gate0,
      },
      () => false,
    );
    if (!fixed) throw Error("Expected a clear seat beside the wire");
    const replay = replayEdits(after, resolver, fixed.result.edits);
    if (!replay.ok) throw Error("Caption replay failed");
    expect(checks.readable(replay.document)).toBe(true);
    expect(fixed.gate0.ok).toBe(true);
    expect(replay.document.routes).toEqual(after.routes);
    expect(
      audits.auditRouting(replay.document, resolver).draftingProblems,
    ).toEqual([]);
    expect(fixed.result.diagnostics).toEqual([unrelated]);
    expect(diagnostics).toHaveLength(2);
    const anchor = replay.document.drafting?.objects[0]?.anchor;
    if (anchor?.kind !== "free") throw Error("Lost free caption");
    if (stationary) {
      expect(draftingGroups(replay.document, resolver)).toHaveLength(2);
      expect(replay.document.drafting?.objects[1]).toEqual(
        before.drafting.objects[1],
      );
    }
    expect(Math.abs(anchor.position.x)).toBeGreaterThan(5);
    expect(Math.abs(anchor.position.x)).toBeLessThanOrEqual(
      4 * after.presentation.grid,
    );
  },
);

function captionBesideWire(gap: number, shift = 0, hop = false) {
  const doc = circuit({}, { signal: [], crossing: [] });
  doc.drafting = {
    objects: [
      {
        id: "caption",
        kind: "text",
        zIndex: 0,
        locked: false,
        rotation: 0,
        alignment: "middle",
        typographyToken: "label",
        content: { runs: [{ kind: "text", value: "Return" }] },
        anchor: { kind: "free", position: { x: shift, y: 0 } },
      },
    ],
  };
  const box = draftingBounds(doc, resolver)[0]?.bounds;
  if (!box) throw Error("Missing caption bounds");
  function line(netId: string, x: number, y: number, dx: number, dy: number) {
    const a = netId + "-a",
      b = netId + "-b";
    doc.junctions.push(
      { id: a, netId, position: { x, y } },
      { id: b, netId, position: { x: x + dx, y: y + dy } },
    );
    doc.routes.push(
      createRoutePath({
        id: netId + shift,
        netId,
        start: { kind: "junction", junctionId: a },
        end: { kind: "junction", junctionId: b },
        bends: [],
        modes: ["manual"],
      }),
    );
  }
  const y = box.y + box.height + gap;
  line("signal", box.x - 80, y, box.width + 160, 0);
  if (hop) {
    doc.presentation.crossingStyle = "hop";
    line("crossing", box.x - 2, y - 120, 0, 240);
  }
  const context = createLabelClearanceContext(doc, resolver);
  expect(context.conflictsAt(box, "caption")).toEqual([]);
  expect(context.dotsAt(box)).toEqual([]);
  const hits = context.wireInkAt(box);
  const pieces = context.wireInkContactsAt(box);
  expect([...new Set(pieces.map((piece) => piece.id))].sort()).toEqual(hits);
  if (pieces[0]) {
    // Contact records must not expose the underlying spatial index.
    const snapshot = structuredClone(pieces);
    pieces[0].bounds.x += 200;
    expect(context.wireInkContactsAt(box)).toEqual(snapshot);
    expect(context.wireInkAt(box)).toEqual(hits);
  }
  return { doc, hits };
}

it.each([
  { hop: false, clear: 2, overlap: 0.25 },
  { hop: true, clear: 6, overlap: 2.5 },
])(
  "protects free captions from painted wire contact outside the centreline (hop=$hop)",
  ({ hop, clear, overlap }) => {
    const before = captionBesideWire(clear, 0, hop);
    const after = captionBesideWire(overlap, 0, hop);
    expect(before.hits).toEqual([]);
    expect(after.hits).toEqual(["signal0"]);
    expect(preserveNotes(before.doc, resolver).readable(after.doc)).toBe(false);
    const existing = preserveNotes(after.doc, resolver);
    expect(existing.readable(captionBesideWire(overlap, 60, hop).doc)).toBe(
      true,
    );
    expect(existing.readable(before.doc)).toBe(true);
  },
);

it("rejects a painted wire edge spreading farther over the same caption", () => {
  const before = captionBesideWire(0.4);
  const after = captionBesideWire(0.1);
  expect(before.hits).toEqual(["signal0"]);
  expect(after.hits).toEqual(before.hits);
  expect(preserveNotes(before.doc, resolver).readable(after.doc)).toBe(false);
});

it("stops before a second uncached placement score at the reserve", () => {
  const { ir, guide } = firstGuide();
  const graph = guideGraph(ir, guide);
  if (!graph) throw Error("Missing ladder graph");
  const score = vi.spyOn(scoring, "measurePlacementProxyV2");
  try {
    const trial = new Map(graph.parts);
    const compare = preservesStructure(
      ir,
      guide.candidate,
      () => score.mock.calls.length > 0,
    );
    const accepted = compare(graph.parts, trial);
    expect(score).toHaveBeenCalledTimes(1);
    expect(accepted).toBe(false);
    const full = preservesStructure(ir, guide.candidate, () => false);
    expect(full(graph.parts, trial)).toBe(true);
    expect(score).toHaveBeenCalledTimes(3);
  } finally {
    score.mockRestore();
  }
});

it("keeps same-net junction dots on the same part of a caption", () => {
  function scene(side: number | "corner", translate: number, fourth = false) {
    const doc = circuit({}, { signal: [] });
    doc.drafting = {
      objects: [
        {
          id: "caption",
          kind: "text",
          zIndex: 0,
          locked: false,
          rotation: 0,
          alignment: "middle",
          typographyToken: "label",
          content: { runs: [{ kind: "text", value: "Output" }] },
          anchor: { kind: "free", position: { x: translate, y: 0 } },
        },
      ],
    };
    const box = draftingBounds(doc, resolver)[0]?.bounds;
    if (!box) throw Error("Missing text bounds");
    const x = box.x + (side === "corner" ? -1.25 : side * box.width);
    const y = box.y + box.height + 1.25;
    doc.junctions.push({ id: "tap", netId: "signal", position: { x, y } });
    for (const [id, dx, dy] of [
      ["a", -120, 0],
      ["b", 120, 0],
      ["c", 0, 120],
      ["d", 0, -120],
    ] as const) {
      if (id === "d" && !fourth) continue;
      doc.junctions.push({
        id,
        netId: "signal",
        position: { x: x + dx, y: y + dy },
      });
      doc.routes.push(
        createRoutePath({
          id: "line" + id,
          netId: "signal",
          start: { kind: "junction", junctionId: "tap" },
          end: { kind: "junction", junctionId: id },
          bends: [],
          modes: ["manual"],
        }),
      );
    }
    const ctx = createLabelClearanceContext(doc, resolver);
    if (fourth) expect(ctx.dotsAt(box)).toHaveLength(4);
    else expect(ctx.dotsAt(box)).toHaveLength(3);
    expect(ctx.dotContactsAt(box).points).toHaveLength(1);
    expect(ctx.conflictsAt(box, "caption")).toEqual([]);
    if (side === "corner") expect(ctx.wireInkContactsAt(box)).toEqual([]);
    return doc;
  }
  const checks = preserveNotes(scene(0.25, 0), resolver);
  expect(checks.readable(scene(0.25, 60))).toBe(true);
  expect(checks.readable(scene(0.75, 0))).toBe(false);
  // Only the dot reaches the corner. A fourth spoke misses the text too.
  const corner = preserveNotes(scene("corner", 0), resolver);
  expect(corner.readable(scene("corner", 0, true))).toBe(true);
  expect(corner.readable(scene(0.25, 0))).toBe(false);
});

it.each(["position", "preview"] as const)(
  "stops before another marker validation or move after the reserve starts during %s",
  (stage) => {
    const { ir, guide } = firstGuide();
    const probes = ["a", "z"].map((markerId) => ({
      markerId,
      anchor: { kind: "instance" as const, id: "r0" },
      offset: { x: 400, y: 0 },
    }));
    const position = vi.spyOn(markerAnchors, "markerAnchorPositionV2");
    const replay = transactions.preview;
    let started = 0;
    const preview = vi
      .spyOn(transactions, "preview")
      .mockImplementation((...args) => {
        const result = replay(...args);
        if (position.mock.calls.length) started++;
        return result;
      });
    const verify = vi.spyOn(integrity, "checkTrialGate0V2");
    const stop = () =>
      stage === "position" ? position.mock.calls.length > 0 : started > 0;
    try {
      expect(
        emitAndPolishLayoutV2(ir, guide, resolver, options, probes, stop),
      ).toBeNull();
      expect(position).toHaveBeenCalledTimes(1);
      expect(started).toBe(stage === "position" ? 0 : 1);
      expect(verify).not.toHaveBeenCalled();
    } finally {
      verify.mockRestore();
      preview.mockRestore();
      position.mockRestore();
    }
  },
);

it("discards a trial interrupted in the first group preview before a retry", () => {
  const doc = ladder();
  doc.drafting = {
    objects: [
      {
        id: "note",
        kind: "text",
        zIndex: 0,
        locked: false,
        rotation: 0,
        alignment: "middle",
        typographyToken: "label",
        content: { runs: [{ kind: "text", value: "Independent drawing" }] },
        anchor: { kind: "free", position: { x: 0, y: -500 } },
      },
    ],
  };
  const { ir, guide } = firstGuide(doc);
  const groups = vi.spyOn(following, "followDraftingGroups");
  const replay = transactions.preview;
  let count = 0;
  const preview = vi
    .spyOn(transactions, "preview")
    .mockImplementation((...args) => {
      const next = replay(...args);
      if (groups.mock.calls.length) count++;
      return next;
    });
  try {
    const interrupted = emitAndPolishLayoutV2(
      ir,
      guide,
      resolver,
      options,
      [],
      () => count > 0,
    );
    expect(groups).toHaveBeenCalledTimes(1);
    expect(count).toBe(1);
    expect(interrupted).toBeNull();
  } finally {
    preview.mockRestore();
    groups.mockRestore();
  }
});

it("keeps the shared channel available after the first exploratory pass", () => {
  const { doc, ir, guide } = firstGuide();
  const anchors = captureMarkerAnchorsV2(doc, resolver);
  const initial = emitAndPolishLayoutV2(ir, guide, resolver, options, anchors);
  if (!initial?.gate0.ok) throw Error("Missing initial ladder drawing");
  const original = { final: initial.finalDocument, result: initial.result };
  const prepared = prepareTopologyV2(
    ir,
    [guide],
    resolver,
    options,
    () => false,
  );
  const shared = prepared.at(-1);
  if (!shared) throw Error("Missing common channel");
  // Reject each candidate. Searching once from the original must not
  // drop the independent channel or retry the same input indefinitely.
  const search = vi.spyOn(projections, "initialLayouts");
  const seen: boolean[] = [];
  try {
    const result = topologyLayoutsV2(
      ir,
      guide,
      prepared,
      original,
      resolver,
      options,
      (trial) => {
        if (trial === shared)
          seen.push(search.mock.calls.some((call) => call[6] === "explore"));
        return null;
      },
      () => {
        throw Error("Unexpected refinement");
      },
      () => false,
    );
    expect(result).toBe(original);
    expect(seen).toEqual([true]);
    expect(
      search.mock.calls.filter((call) => call[6] === "explore"),
    ).toHaveLength(1);
  } finally {
    search.mockRestore();
  }
});

it("stops a trial between seating and the next label pass when the reserve starts", () => {
  const { doc, ir, guide } = firstGuide();
  const anchors = captureMarkerAnchorsV2(doc, resolver);
  const initial = emitAndPolishLayoutV2(ir, guide, resolver, options, anchors);
  if (!initial?.gate0.ok) throw Error("Missing guide drawing");
  const original = { final: initial.finalDocument, result: initial.result };
  const prepared = prepareTopologyV2(
    ir,
    [guide],
    resolver,
    options,
    () => false,
  );
  expect(prepared.length).toBeGreaterThan(0);
  const clock = vi.spyOn(Date, "now").mockReturnValue(899);
  const seat = seating.seatLabels;
  const first = vi
    .spyOn(seating, "seatLabels")
    .mockImplementation((...args) => {
      const result = seat(...args);
      clock.mockReturnValue(900);
      return result;
    });
  const separate = vi.spyOn(separation, "separateLabels");
  try {
    const timed = { ...options, search: { ...options.search, deadline: 1000 } };
    const result = topologyLayoutsV2(
      ir,
      guide,
      prepared,
      original,
      resolver,
      timed,
      (trial, stop) =>
        emitAndPolishLayoutV2(ir, trial, resolver, timed, anchors, stop),
      () => {
        throw Error("Unexpected refinement");
      },
      () => false,
    );
    expect(first).toHaveBeenCalledTimes(1);
    expect(separate).not.toHaveBeenCalled();
    expect(result).toBe(original);
  } finally {
    first.mockRestore();
    separate.mockRestore();
    clock.mockRestore();
  }
});

it.each([false, true])(
  "bounds expensive finishing of unlabelled proposals and carries the time reserve (timed=%s)",
  (timed) => {
    const { doc, ir, guide } = firstGuide();
    const anchors = captureMarkerAnchorsV2(doc, resolver);
    const emit = (candidate: typeof guide) =>
      emitAndPolishLayoutV2(ir, candidate, resolver, options, anchors);
    const initial = emit(guide);
    if (!initial?.gate0.ok) throw Error("Missing initial drawing");
    const original = { final: initial.finalDocument, result: initial.result };
    const prepared = prepareTopologyV2(
      ir,
      [guide],
      resolver,
      options,
      () => false,
    );
    const clock = vi.spyOn(Date, "now").mockReturnValue(100);
    let calls = 0;
    try {
      const result = topologyLayoutsV2(
        ir,
        guide,
        prepared,
        original,
        resolver,
        timed
          ? { ...options, search: { ...options.search, deadline: 1000 } }
          : options,
        emit,
        (o, stop?: () => boolean) => {
          calls++;
          if (timed) {
            clock.mockReturnValue(899);
            expect(stop?.()).toBe(false);
            clock.mockReturnValue(900);
            expect(stop?.()).toBe(true);
          }
          return { result: o.result, final: o.finalDocument };
        },
        () => false,
      );
      expect(calls).toBeGreaterThan(0);
      expect(calls).toBeLessThanOrEqual(1);
      expect(checkGate0Integrity(doc, result.final, resolver).ok).toBe(true);
    } finally {
      clock.mockRestore();
    }
  },
);

it("starts each branch search with fresh distances and preserves tie order", () => {
  const tracks = [-60, -40, -20, 0, 20, 40, 60];
  const index = new Map(tracks.map((x, i) => [x, i]));
  const graph = { xs: tracks, ys: tracks, xIdx: index, yIdx: index };
  const obstacles = {
    bodies: [],
    pins: [],
    labelBoxes: [],
    draftingBoxes: [],
    foreignPortExteriors: () => [],
  };
  const table = buildStaticEdgeTable(graph, obstacles, 10);
  const congestion: CongestionMap = {
    edges: new Array(table.totalEdges),
    history: new Float64Array(table.totalEdges).fill(1),
    horizPass: new Map(),
    vertPass: new Map(),
    nodeTouch: new Map(),
    footprints: new Map(),
    localRailBases: new Map(),
    railCrossingCost: 96,
    railNets: new Set(),
    crossHistory: new Map(),
  };
  function pin(x: number, y: number) {
    const landing = { x, y };
    return {
      contact: landing,
      landing,
      outward: { x: -Math.sign(x), y: -Math.sign(y) },
    };
  }
  const pins = [pin(-60, 0), pin(60, 0), pin(0, -60), pin(0, 60)];
  const route = (canContinue: () => boolean) =>
    routeNetOnGraph(
      "line",
      false,
      pins,
      graph,
      table,
      obstacles,
      congestion,
      10,
      1,
      true,
      undefined,
      undefined,
      undefined,
      false,
      undefined,
      canContinue,
    );

  const origin = { x: 0, y: 0 };
  const branches = [
    [{ x: 0, y: -60 }, origin],
    [{ x: -60, y: 0 }, origin],
    [origin, { x: 60, y: 0 }],
    [origin, { x: 0, y: 60 }],
  ];
  let calls = 0;
  expect(route(() => ++calls < 3)).toEqual({
    failed: true,
    polylines: branches.slice(0, 3),
  });
  expect(calls).toBe(3);
  expect(route(() => true)).toEqual({ failed: false, polylines: branches });
  const centre = 3 * tracks.length + 3;
  congestion.nodeTouch.set(centre, new Set(["foreign"]));
  const avoided = route(() => true);
  expect(avoided.failed).toBe(false);
  expect(avoided.polylines.flat()).not.toContainEqual(origin);
  congestion.nodeTouch.delete(centre);
  expect(route(() => true)).toEqual({ failed: false, polylines: branches });
});

it("evaluates each repeated annealing state once and keeps proposing steps", () => {
  const ir = compileCircuitV2(ladder(), resolver, options);
  if ("error" in ir) throw Error(ir.error.message);
  const initial = stageOps.buildInitialState(ir, "flow");
  const column = initial.colYSteps.keys().next().value;
  if (column === undefined) throw Error("Missing column");
  const pending = new WeakSet<stageOps.TopologyState>();
  const seen: number[] = [];
  let proposals = 0;
  const mutation = vi
    .spyOn(stageOps, "mutateTopology")
    .mockImplementation(() => {
      const next = structuredClone(initial);
      next.colYSteps.set(column, ++proposals % 2 ? 2 : 4);
      pending.add(next);
      return next;
    });
  const progress = vi.fn();
  try {
    const result = searchPlacementsV2(
      ir,
      { ...options, search: { ...options.search, onProgress: progress } },
      (state, tight, axes) => {
        if (pending.delete(state)) seen.push(state.colYSteps.get(column) ?? 0);
        return realizeCoordinatesV2(
          axes ? { ...ir, sharedStageAxes: axes } : ir,
          state,
          [],
          [],
          tight,
        );
      },
    );
    expect(result.length).toBeGreaterThan(0);
    expect(proposals).toBeGreaterThan(100);
    expect(progress.mock.calls.length).toBeGreaterThan(2);
    expect(seen).toEqual([2, 4]);
  } finally {
    mutation.mockRestore();
  }
});

it("counts failed caption repairs against the five-search budget", () => {
  const { doc, ir, guide } = firstGuide();
  const anchors = captureMarkerAnchorsV2(doc, resolver);
  const initial = emitAndPolishLayoutV2(ir, guide, resolver, options, anchors);
  const [next] = prepareTopologyV2(ir, [guide], resolver, options, () => false);
  if (!initial || !next) throw Error("Missing initial ladder layout");
  const alternative = emitAndPolishLayoutV2(
    ir,
    next,
    resolver,
    options,
    anchors,
  );
  if (!alternative) throw Error("Missing alternative");
  const original = {
    final: structuredClone(initial.finalDocument),
    result: initial.result,
  };
  original.final.annotations.push({
    id: "name",
    kind: "instance-label",
    content: { runs: [{ kind: "text", value: "R1" }] },
    anchor: {
      kind: "object",
      objectId: "r0",
      localOffset: { x: 26, y: 0 },
      fallbackPosition: { x: 26, y: 0 },
    },
    alignment: "middle",
    rotation: 0,
    locked: false,
  });
  // Send six distinct placements to the same lower-energy ending.
  // Rejection followed by a failed repair must still consume a retry.
  const trials = Array.from({ length: 6 }, (_, i) => {
    const trial = structuredClone(next);
    for (const pose of trial.candidate.placements.values())
      pose.position.x += i * ir.grid;
    return trial;
  });
  const emit = vi.fn(() => alternative);
  const check = vi.spyOn(drawings, "checkedDrawing").mockReturnValue(undefined);
  const repair = vi.spyOn(captions, "clearCaptions").mockReturnValue(undefined);
  try {
    const result = topologyLayoutsV2(
      ir,
      guide,
      trials,
      original,
      resolver,
      options,
      emit,
      (o) => ({ final: o.finalDocument, result: o.result }),
      () => emit.mock.calls.length > trials.length,
    );
    expect(emit.mock.calls.length).toBeGreaterThanOrEqual(6);
    expect(result).toBe(original);
    expect(repair).toHaveBeenCalledTimes(5);
  } finally {
    repair.mockRestore();
    check.mockRestore();
  }
});

it("drops a private trial if the frame replay enters the reserve", () => {
  const doc = ladder();
  const center = { x: 0, y: -500 };
  doc.drafting = {
    objects: [
      {
        id: "frame",
        kind: "rectangle",
        zIndex: 0,
        locked: false,
        center,
        width: 80,
        height: 60,
        rotation: 0,
        lineStyle: "solid",
        anchor: { kind: "free", position: center },
      },
    ],
  };
  const { ir, guide } = firstGuide(doc);
  const interfaces = vi.spyOn(frames, "preserveDraftingInterfaces");
  const replay = transactions.preview;
  let calls = 0;
  const preview = vi
    .spyOn(transactions, "preview")
    .mockImplementation((...args) => {
      const v = replay(...args);
      if (interfaces.mock.calls.length) calls++;
      return v;
    });
  const stop = () => calls > 0;
  try {
    expect(
      emitAndPolishLayoutV2(ir, guide, resolver, options, [], stop),
    ).toBeNull();
    expect(interfaces).toHaveBeenCalledTimes(1);
    expect(interfaces.mock.calls[0]?.[3]).toBe(stop);
    expect(calls).toBe(1);
  } finally {
    preview.mockRestore();
    interfaces.mockRestore();
  }
});

it("keeps a timed trial stopped when the wall clock moves back", () => {
  const { doc, ir, guide } = firstGuide();
  const anchors = captureMarkerAnchorsV2(doc, resolver);
  const initial = emitAndPolishLayoutV2(ir, guide, resolver, options, anchors);
  if (!initial?.gate0.ok) throw Error("Missing initial drawing");
  const original = { final: initial.finalDocument, result: initial.result };
  const clock = vi.spyOn(Date, "now").mockReturnValue(899);
  let trials = 0;
  try {
    const result = topologyLayoutsV2(
      ir,
      guide,
      [guide],
      original,
      resolver,
      { ...options, search: { ...options.search, deadline: 1000 } },
      (_, stop) => {
        trials++;
        clock.mockReturnValueOnce(900);
        expect(stop()).toBe(true);
        expect(stop()).toBe(true);
        return null;
      },
      () => {
        throw Error("Unexpected refinement");
      },
      () => false,
    );
    expect(trials).toBe(1);
    expect(result).toBe(original);
  } finally {
    clock.mockRestore();
  }
});

it.each(["obstacles", "metrics"] as const)(
  "discards a topology proposal when %s consume the reserve",
  (phase) => {
    const { ir, guide } = firstGuide();
    const graph = guideGraph(ir, guide);
    if (!graph) throw Error("Missing guide");
    const obstacles = vi.spyOn(grid, "buildObstacleModel");
    const metrics = vi.spyOn(grid, "countRoutingMetrics");
    try {
      const stop = () =>
        (phase === "obstacles" ? obstacles : metrics).mock.calls.length > 0;
      const proposal = initialLayouts(
        ir,
        graph,
        guide.candidate,
        resolver,
        stop,
      ).next();
      expect(obstacles).toHaveBeenCalledTimes(1);
      expect(metrics).toHaveBeenCalledTimes(phase === "obstacles" ? 0 : 1);
      expect(proposal.done).toBe(true);
      expect(proposal.value).toBeUndefined();
    } finally {
      metrics.mockRestore();
      obstacles.mockRestore();
    }
  },
);

it.each(["connect", "leads"] as const)(
  "does not measure a projected graph after %s uses the reserve",
  (step) => {
    const { ir, guide } = firstGuide();
    const graph = guideGraph(ir, guide);
    if (!graph) throw Error("Missing guide");
    const guards = constraints(ir, graph, guide.candidate, resolver);
    const connect = vi.spyOn(graphOps, "connect");
    const leads = vi.spyOn(guards, "leads");
    const read = vi.spyOn(costs, "measure");
    try {
      const stop = () =>
        (step === "connect" ? connect : leads).mock.results.some(
          (r) => r.value,
        );
      const proposal = initialLayouts(
        ir,
        graph,
        guide.candidate,
        resolver,
        stop,
        guards,
      ).next();
      expect(stop()).toBe(true);
      expect(proposal.done).toBe(true);
      if (step === "connect") expect(leads).not.toHaveBeenCalled();
      // Only the starting geometry has been measured.
      expect(read).toHaveBeenCalledTimes(1);
      expect(read.mock.calls[0]?.[1]).toBe(graph);
    } finally {
      read.mockRestore();
      leads.mockRestore();
      connect.mockRestore();
    }
  },
);

it("reports a wire crossing fixed drafting even without a topology search", () => {
  const doc = circuit(
    { a: "resistor", b: "resistor" },
    { wire: ["a.1", "b.2"] },
  );
  for (const [i, part] of doc.instances.entries())
    part.placement = {
      position: { x: i ? 100 : -100, y: 0 },
      rotation: 90,
      mirror: "none",
    };
  const center = { x: 0, y: 0 };
  doc.drafting = {
    objects: [
      {
        id: "note",
        kind: "rectangle",
        locked: true,
        zIndex: 0,
        anchor: { kind: "free", position: center },
        center,
        width: 20,
        height: 20,
        rotation: 0,
        lineStyle: "solid",
      },
    ],
  };
  const result = planAutoLayout(doc, resolver, {
    ...options,
    fixedInstanceIds: new Set(["a", "b"]),
  });
  expect(
    result.diagnostics.filter(
      (d) => d.severity === "error" || d.code === "AUTO_LAYOUT_V2_FALLBACK",
    ),
  ).toEqual([]);
  const tx = replayEdits(doc, resolver, result.edits);
  if (!tx.ok) throw Error("Failed to replay fixed drawing");
  expect(tx.document.drafting).toEqual(doc.drafting);
  const { draftingProblems } = audits.auditRouting(tx.document, resolver);
  expect(draftingProblems).toEqual([
    expect.stringMatching(/^Route .* intersects drafting note$/),
  ]);
  expect(
    result.diagnostics.filter((d) => d.code === "AUTO_LAYOUT_DRAFTING_OVERLAP"),
  ).toEqual([
    {
      rule: "R10",
      code: "AUTO_LAYOUT_DRAFTING_OVERLAP",
      severity: "warning",
      message: draftingProblems[0],
    },
  ]);
});

function draftingReplay() {
  const doc = circuit(
    { a: "resistor", b: "resistor" },
    { wire: ["a.1", "b.2"] },
  );
  for (const [i, part] of doc.instances.entries())
    part.placement = {
      position: { x: i ? 100 : -100, y: 0 },
      rotation: 90,
      mirror: "none",
    };
  doc.routes.push(
    createRoutePath({
      id: "branch",
      netId: "wire",
      start: { kind: "terminal", instanceId: "a", pinName: "1" },
      end: { kind: "terminal", instanceId: "b", pinName: "2" },
      bends: [],
      modes: ["manual"],
    }),
  );
  const note = (id: string, x: number, y: number) => ({
    id,
    kind: "text" as const,
    zIndex: 0,
    locked: false,
    rotation: 0 as const,
    typographyToken: "label" as const,
    alignment: "middle" as const,
    content: { runs: [{ kind: "text" as const, value: "A" }] },
    anchor: { kind: "free" as const, position: { x, y } },
  });
  const title = note("title", 0, -300);
  doc.drafting = {
    objects: [note("authored", -100, 0), note("caption", 0, 5), title],
  };
  return { doc, title, note };
}

it.each([false, true])(
  "shares drafting hits without sharing R150 exemptions (full audit first=%s)",
  (fullFirst) => {
    const { doc } = draftingReplay();
    const overlap = "Instance a intersects drafting authored";
    const trace = "Route branch intersects drafting caption";
    const owner = new Map([["authored", "a"]]);
    const geometry = vi.spyOn(planning, "plannedGeometry");
    try {
      planning.reusePlanning(() => {
        if (fullFirst)
          expect(
            audits.auditRouting(doc, resolver, owner).draftingProblems,
          ).toEqual([trace]);
        else
          expect(audits.auditDrafting(doc, resolver, owner)).toEqual([trace]);
        geometry.mockClear();
        expect(audits.auditDrafting(doc, resolver)).toEqual([overlap, trace]);
        // A route remains a route even if its ID is in the owner map.
        owner.set("caption", "branch");
        expect(audits.auditDrafting(doc, resolver, owner)).toEqual([trace]);
        expect(geometry).not.toHaveBeenCalled();
        expect(audits.auditRouting(doc, resolver).draftingProblems).toEqual([
          overlap,
          trace,
        ]);
      });
      geometry.mockClear();
      planning.reusePlanning(() => {
        const stop = () => geometry.mock.calls.length > 0;
        expect(
          audits.auditDrafting(doc, resolver, owner, stop),
        ).toBeUndefined();
        expect(geometry).toHaveBeenCalledOnce();
        expect(audits.auditDrafting(doc, resolver)).toEqual([overlap, trace]);
        expect(geometry).toHaveBeenCalledTimes(2);
      });
    } finally {
      geometry.mockRestore();
    }
  },
);

it("reports drafting warnings for remaining wires but not an authored owner overlap", () => {
  const { doc, title, note } = draftingReplay();
  const ir = compileCircuitV2(doc, resolver, options);
  if ("error" in ir) throw Error(ir.error.message);
  expect(audits.auditRouting(doc, resolver).draftingProblems).toEqual([
    "Instance a intersects drafting authored",
    "Route branch intersects drafting caption",
  ]);
  const edits = [
    {
      kind: "upsert_drafting_object" as const,
      object: note("title", 100, -300),
    },
  ];
  const tx = replayEdits(doc, resolver, edits);
  if (!tx.ok) throw Error("Failed to replay moved title");
  const trial = {
    result: { edits, groups: [], diagnostics: [] },
    finalDocument: tx.document,
    gate0: checkGate0Integrity(doc, tx.document, resolver),
  };
  const checks = preserveNotes(doc, resolver);
  const fixed = checks.follow(ir, trial, () => false);
  expect(fixed?.finalDocument.drafting?.objects).toContainEqual(title);
  expect(fixed?.result.diagnostics).toEqual([
    {
      severity: "warning",
      code: "AUTO_LAYOUT_DRAFTING_OVERLAP",
      rule: "R10",
      message: "Route branch intersects drafting caption",
    },
  ]);
  expect(trial.result.diagnostics).toEqual([]);
  const full = vi.spyOn(audits, "auditRouting");
  try {
    const updated = refreshDraftingWarningsV2(doc, resolver, doc, trial.result);
    expect(updated?.diagnostics).toEqual(fixed?.result.diagnostics);
    expect(full).not.toHaveBeenCalled();
  } finally {
    full.mockRestore();
  }
  const audit = vi.spyOn(audits, "auditDrafting");
  try {
    expect(
      refreshDraftingWarningsV2(
        doc,
        resolver,
        tx.document,
        trial.result,
        () => true,
      ),
    ).toBeUndefined();
    expect(audit).not.toHaveBeenCalled();
    expect(
      refreshDraftingWarningsV2(
        doc,
        resolver,
        tx.document,
        trial.result,
        () => audit.mock.calls.length > 0,
      ),
    ).toBeUndefined();
    expect(audit).toHaveBeenCalledOnce();
  } finally {
    audit.mockRestore();
  }
});

it("restores an independent sheet title before accepting an otherwise clear topology trial", () => {
  const doc = circuit({ stage: "resistor" }, {});
  const [stage] = doc.instances;
  if (!stage) throw Error("Missing stage");
  stage.placement = { position: { x: 0, y: 0 }, rotation: 0, mirror: "none" };
  doc.drafting = {
    objects: [
      {
        kind: "text",
        id: "title",
        zIndex: 0,
        locked: false,
        rotation: 0,
        alignment: "middle",
        typographyToken: "label",
        content: { runs: [{ kind: "text", value: "Gain stage" }] },
        anchor: { kind: "free", position: { x: 0, y: -300 } },
      },
    ],
  };
  const ir = compileCircuitV2(doc, resolver, options);
  if ("error" in ir) throw Error(ir.error.message);
  const groups = draftingGroups(doc, resolver);
  expect(groups).toHaveLength(1);
  expect(groups[0]?.owner).toBeUndefined();
  const sheet = (x: number) => {
    const layout = {
      edits: [
        {
          kind: "move_instance" as const,
          instanceId: stage.id,
          position: { x, y: 0 },
        },
      ],
      diagnostics: [],
      groups: [],
    };
    const result = following.followDraftingGroups(
      doc,
      resolver,
      layout,
      layout,
      groups,
    );
    const tx = replayEdits(doc, resolver, result.edits);
    if (!tx.ok) throw Error("Sheet replay failed");
    expect(tx.document.drafting?.objects[0]?.anchor).toEqual({
      kind: "free",
      position: { x, y: -300 },
    });
    return {
      result,
      finalDocument: tx.document,
      gate0: checkGate0Integrity(doc, tx.document, resolver),
    };
  };
  const incumbent = sheet(100);
  const trial = sheet(200);
  const notes = preserveNotes(incumbent.finalDocument, resolver, doc);
  const fixed = notes.follow(ir, trial, () => false);
  if (!fixed?.gate0.ok) throw Error("Missing corrected title");
  const replay = replayEdits(doc, resolver, fixed.result.edits);
  if (!replay.ok) throw Error("Correction replay failed");
  expect(replay.document).toEqual(fixed.finalDocument);
  expect(replay.document.instances).toEqual(trial.finalDocument.instances);
  expect(replay.document.drafting).toEqual(incumbent.finalDocument.drafting);
  expect(notes.readable(replay.document)).toBe(true);
  expect(notes.readable(trial.finalDocument)).toBe(false);
  // Restoring the title would cover the component. Reject that sheet.
  const moved = sheet(400);
  const edits = [
    ...moved.result.edits,
    {
      kind: "move_instance" as const,
      instanceId: stage.id,
      position: { x: 100, y: -300 },
    },
  ];
  const obstructed = replayEdits(doc, resolver, edits);
  if (!obstructed.ok) throw Error("Obstruction replay failed");
  const conflict = {
    result: { ...moved.result, edits },
    gate0: checkGate0Integrity(doc, obstructed.document, resolver),
    finalDocument: obstructed.document,
  };
  expect(conflict.gate0.ok).toBe(true);
  expect(notes.follow(ir, conflict, () => false)).toBeUndefined();
  const preview = vi.spyOn(transactions, "preview");
  const audit = vi.spyOn(integrity, "checkTrialGate0V2");
  try {
    expect(
      notes.follow(ir, trial, () => preview.mock.calls.length > 0),
    ).toBeUndefined();
    expect(preview).toHaveBeenCalledTimes(1);
    expect(audit).not.toHaveBeenCalled();
  } finally {
    preview.mockRestore();
    audit.mockRestore();
  }
});

it("does not spend the unlabelled refinement slot on a new signal crossing", () => {
  const doc = circuit(
    {
      a: "resistor",
      b: "resistor",
      c: "resistor",
      d: "resistor",
      e: "resistor",
      g: "ground",
    },
    { run: ["a.1", "b.1"], other: ["c.1", "d.1"], ground: ["e.1", "g.0"] },
  );
  // The long horizontal run crosses the inner pair. Swap the two
  // vertical pairs to exchange its ground crossing for a signal one.
  const poses: Record<string, [number, number, 0 | 90 | 180]> = {
    a: [-20, 0, 90],
    b: [220, 0, 90],
    c: [300, -100, 180],
    d: [300, 100, 0],
    e: [100, -100, 180],
    g: [100, 100, 0],
  };
  for (const part of doc.instances) {
    const pose = poses[part.id];
    if (!pose) throw Error("Missing pose");
    const [x, y, rotation] = pose;
    part.placement = {
      position: { x, y },
      rotation,
      mirror: part.id === "b" ? "horizontal" : "none",
    };
  }
  for (const { id, terminals } of doc.nets) {
    const [a, b] = terminals;
    if (!a || !b) throw Error("Missing endpoints");
    doc.routes.push(
      createRoutePath({
        id: "wire-" + id,
        netId: id,
        start: { kind: "terminal", ...a },
        end: { kind: "terminal", ...b },
        bends: [],
        modes: ["manual"],
      }),
    );
  }
  const { ir, guide } = firstGuide(doc);
  const edits = doc.instances.slice(2).map((part) => {
    if (!part.placement) throw Error("Missing placement");
    const { x, y } = part.placement.position;
    return {
      kind: "move_instance" as const,
      instanceId: part.id,
      position: { x: 400 - x, y },
    };
  });
  const tx = replayEdits(doc, resolver, edits);
  if (!tx.ok) throw Error("Pair swap replay failed");
  const gate0 = checkGate0Integrity(doc, tx.document, resolver);
  expect(gate0.reasons).toEqual([]);
  const a = computeEnergyV2(doc, resolver),
    b = computeEnergyV2(tx.document, resolver);
  expect(a.details).toMatchObject({
    crossings: 1,
    railCrossings: 1,
    signalCrossings: 0,
  });
  expect(b.details).toMatchObject({
    crossings: 1,
    railCrossings: 0,
    signalCrossings: 1,
  });
  expect(b.total).toBeLessThan(a.total);
  const base = {
    final: doc,
    result: { edits: [], diagnostics: [], groups: [] },
  };
  const swapped = {
    finalDocument: tx.document,
    gate0,
    result: { ...base.result, edits },
  };
  const emit = vi.fn(() => swapped);
  const finish = vi.fn(() => base);
  expect(
    topologyLayoutsV2(
      ir,
      guide,
      [guide],
      base,
      resolver,
      options,
      emit,
      finish,
      () => false,
    ),
  ).toBe(base);
  expect(emit).toHaveBeenCalled();
  expect(finish).not.toHaveBeenCalled();
});

it.each([false, true])(
  "keeps a nearby caption with its own physical ground tree (junction=%s)",
  (junction) => {
    function scene(swap: boolean, suffix: string, captionX = 16) {
      const doc = circuit(
        { r0: "resistor", g0: "ground", r1: "resistor", g1: "ground" },
        { GND: ["g0.0", "r0.2", "g1.0", "r1.2"] },
      );
      doc.connectivityEvidence.push(
        {
          id: "source",
          kind: "spice-source",
          netId: "GND",
          sourceNetId: "GND",
        },
        {
          id: "name",
          kind: "name-claim",
          netId: "GND",
          name: "GND",
          scope: "global",
          powerDomain: "ground",
          owner: { kind: "global-declaration", sourceNetId: "GND" },
        },
      );
      for (let i = 0; i < 2; i++) {
        const x = (Number(swap) ^ i) * 200;
        const a = doc.instances[2 * i],
          b = doc.instances[2 * i + 1];
        if (!a || !b) throw Error("Missing rail terminals");
        a.placement = { position: { x, y: -140 }, rotation: 0, mirror: "none" };
        b.placement = { position: { x, y: 140 }, rotation: 0, mirror: "none" };
        const head = {
          kind: "terminal" as const,
          instanceId: a.id,
          pinName: "2",
        };
        const foot = {
          kind: "terminal" as const,
          instanceId: b.id,
          pinName: "0",
        };
        const tap = {
          kind: "junction" as const,
          junctionId: "tap" + i + suffix,
        };
        if (junction)
          doc.junctions.push({
            id: tap.junctionId,
            netId: "GND",
            position: { x, y: 0 },
          });
        const path = junction ? [head, tap, foot] : [head, foot];
        for (let j = 1; j < path.length; j++)
          doc.routes.push(
            createRoutePath({
              id: "wire" + i + "-" + j + suffix,
              netId: "GND",
              start: path[j - 1]!,
              end: path[j]!,
              bends: [],
              modes: ["manual"],
            }),
          );
      }
      doc.drafting = {
        objects: [
          {
            id: "caption",
            kind: "text",
            alignment: "middle",
            zIndex: 0,
            locked: false,
            rotation: 0,
            typographyToken: "label",
            content: { runs: [{ kind: "text", value: "A" }] },
            anchor: { kind: "free", position: { x: captionX, y: 5 } },
          },
        ],
      };
      expect(draftingGroups(doc, resolver)[0]?.owner?.kind).toBe(
        junction ? "junction" : "route",
      );
      const box = draftingBounds(doc, resolver)[0]!.bounds;
      const context = createLabelClearanceContext(doc, resolver);
      expect(context.conflictsAt(box, "caption")).toEqual([]);
      expect(context.wireInkContactsAt(box)).toEqual([]);
      expect(context.dotsAt(box)).toEqual([]);
      return doc;
    }
    const input = scene(false, "-old");
    const checks = preserveNotes(input, resolver);
    expect(checks.readable(scene(false, "-recreated"))).toBe(true);
    expect(checks.readable(scene(true, "-moved", 216))).toBe(true);
    const swapped = scene(true, "-other");
    expect(transactions.terminalPartition(input, resolver)).toEqual(
      transactions.terminalPartition(swapped, resolver),
    );
    expect(checks.readable(swapped)).toBe(false);
    const ir = compileCircuitV2(swapped, resolver, options);
    if ("error" in ir) throw Error(ir.error.message);
    const gate0 = checkGate0Integrity(swapped, swapped, resolver);
    expect(gate0.reasons).toEqual([]);
    const fixed = checks.follow(
      ir,
      {
        result: { edits: [], diagnostics: [], groups: [] },
        finalDocument: swapped,
        gate0,
      },
      () => false,
    );
    if (!fixed)
      throw Error("Expected the caption to follow the original branch");
    const replay = replayEdits(swapped, resolver, fixed.result.edits);
    if (!replay.ok) throw Error("Physical owner replay rejected");
    expect(checks.readable(replay.document)).toBe(true);
    expect(replay.document.drafting).toEqual(
      scene(true, "-moved", 216).drafting,
    );
    expect(replay.document.routes).toEqual(swapped.routes);
    expect(replay.document.instances).toEqual(swapped.instances);
  },
);

it.each([512, 513])(
  "counts reused branches before connecting a rebuilt graph with %i segments",
  (size) => {
    const { ir, guide } = firstGuide();
    const graph = guideGraph(ir, guide);
    if (!graph) throw Error("Missing guide");
    const trees = [...graph.trees.keys()];
    const tree = trees[0];
    const line = tree?.polylines[0];
    if (!tree || !line?.[0] || !line[1] || trees.length < 2)
      throw Error("Missing branch");
    const segments = trees
      .flatMap((t) => t.polylines)
      .reduce((n, l) => n + l.length - 1, 0);
    const extra = size - segments;
    const a = line[0],
      b = line[1];
    const shift = (p: typeof a, i: number) =>
      a.x === b.x
        ? { x: p.x + i * ir.grid, y: p.y }
        : { x: p.x, y: p.y + i * ir.grid };
    // Only one branch changes. The extra orthogonal detour still
    // terminates on the original pins. The other trees keep their IDs.
    const replacement = [
      a,
      ...Array.from({ length: extra - 1 }, (_, i) => shift(a, i + 1)),
      shift(b, extra - 1),
      ...line.slice(1),
    ];
    trees[0] = {
      ...tree,
      polylines: [replacement, ...tree.polylines.slice(1)],
    };
    expect(
      trees.flatMap((t) => t.polylines).reduce((n, l) => n + l.length - 1, 0),
    ).toBe(size);
    let done = false;
    const rebuild = vi
      .spyOn(trialRoutes, "routes")
      .mockImplementation(function* () {
        yield { parts: graph.parts, trees };
        done = true;
      });
    const connect = vi.spyOn(graphOps, "connect");
    const read = vi.spyOn(costs, "measure");
    try {
      const stop = () => done || connect.mock.calls.length > 0;
      expect(
        initialLayouts(ir, graph, guide.candidate, resolver, stop).next().done,
      ).toBe(true);
      expect(rebuild).toHaveBeenCalledTimes(1);
      expect(connect).toHaveBeenCalledTimes(size === 512 ? 1 : 0);
      expect(read).toHaveBeenCalledTimes(1);
      expect(read.mock.calls[0]?.[1]).toBe(graph);
    } finally {
      read.mockRestore();
      connect.mockRestore();
      rebuild.mockRestore();
    }
  },
);

it.each(["routes", "junctions"] as const)(
  "skips scoring excessive %s after emission and after finishing",
  (kind) => {
    const { doc, ir, guide } = firstGuide();
    const anchors = captureMarkerAnchorsV2(doc, resolver);
    const initial = emitAndPolishLayoutV2(
      ir,
      guide,
      resolver,
      options,
      anchors,
    );
    if (!initial?.gate0.ok) throw Error("Missing drawing");
    const original = { final: initial.finalDocument, result: initial.result };
    const enlarged = structuredClone(original.final);
    const route = enlarged.routes[0];
    if (!route) throw Error("Missing wire");
    if (kind === "routes") {
      while (enlarged.routes.length <= 256)
        enlarged.routes.push({
          ...route,
          id: "extra-wire-" + enlarged.routes.length,
        });
    } else {
      while (enlarged.junctions.length <= 128)
        enlarged.junctions.push({
          id: "extra-tap-" + enlarged.junctions.length,
          netId: route.netId,
          position: { x: enlarged.junctions.length * ir.grid, y: 2000 },
        });
    }
    const energy = vi.spyOn(drawings, "drawingEnergy");
    const search = vi
      .spyOn(projections, "initialLayouts")
      .mockImplementation(function* () {
        return;
      });
    try {
      for (const during of ["emit", "finish"]) {
        const emit = vi.fn(() =>
          during === "emit" ? { ...initial, finalDocument: enlarged } : initial,
        );
        const finish = vi.fn(() => ({ ...original, final: enlarged }));
        const selected = topologyLayoutsV2(
          ir,
          guide,
          [guide],
          original,
          resolver,
          options,
          emit,
          finish,
          () => false,
        );
        expect(selected).toBe(original);
        expect(emit).toHaveBeenCalledTimes(1);
        expect(
          energy.mock.calls.some(([drawing]) => drawing === enlarged),
        ).toBe(false);
        expect(finish).toHaveBeenCalledTimes(during === "emit" ? 0 : 1);
      }
    } finally {
      search.mockRestore();
      energy.mockRestore();
    }
  },
);

it.each([
  "source labels",
  "trial labels",
  "source index",
  "source ERC",
  "trial index",
] as const)(
  "stops inside Gate 0 after %s without beginning the next scan",
  (stage) => {
    const { ir, guide } = firstGuide();
    // Arm the probes at the electrical comparison, after all label repair.
    const compare = vi.spyOn(definitions, "electricalDefinitionsEqual");
    const scans: string[] = [];
    const read = ownership.labelOwnership;
    const index = buildProjectConnectivityIndex;
    const run = runErcChecks;
    const labels = vi
      .spyOn(ownership, "labelOwnership")
      .mockImplementation((...args) => {
        if (compare.mock.calls.length)
          scans.push(
            args[0] === ir.presentedSource ? "source labels" : "trial labels",
          );
        return read(...args);
      });
    const connectivity = vi
      .spyOn(derived, "buildProjectConnectivityIndex")
      .mockImplementation((...args) => {
        if (compare.mock.calls.length)
          scans.push(
            args[0].documents[0] === ir.presentedSource
              ? "source index"
              : "trial index",
          );
        return index(...args);
      });
    const erc = vi
      .spyOn(derived, "runErcChecks")
      .mockImplementation((...args) => {
        if (compare.mock.calls.length)
          scans.push(
            args[0].documents[0] === ir.presentedSource
              ? "source ERC"
              : "trial ERC",
          );
        return run(...args);
      });
    const expected = [
      "source labels",
      "trial labels",
      "source index",
      "source ERC",
      "trial index",
      "trial ERC",
    ];
    try {
      const stop = () => scans.includes(stage);
      expect(
        emitAndPolishLayoutV2(ir, guide, resolver, options, [], stop),
      ).toBeNull();
      expect(scans).toEqual(expected.slice(0, expected.indexOf(stage) + 1));
      scans.length = 0;
      compare.mockClear();
      const emitted = emitAndPolishLayoutV2(ir, guide, resolver, options);
      if (!emitted) throw Error("Missing retry");
      expect(scans.slice(0, expected.length)).toEqual(expected);
      expect(emitted.gate0).toEqual(
        checkGate0Integrity(
          ir.presentedSource,
          emitted.finalDocument,
          resolver,
        ),
      );
    } finally {
      erc.mockRestore();
      connectivity.mockRestore();
      labels.mockRestore();
      compare.mockRestore();
    }
  },
);

it.each(["physical", "logical", "electrical"] as const)(
  "stops inside Gate 0 between the %s topology projections",
  (stage) => {
    const { ir, guide } = firstGuide();
    const wire = vi.spyOn(wireAudit, "measureWireIntegrityV2");
    const project = deriveElectricalTopologyProjection;
    const reads: string[] = [];
    const projections = vi
      .spyOn(derived, "deriveElectricalTopologyProjection")
      .mockImplementation((...args) => {
        if (wire.mock.results.some((call) => call.type === "return"))
          reads.push(args[0] === ir.presentedSource ? "source" : "trial");
        return project(...args);
      });
    try {
      const count = { physical: 1, logical: 3, electrical: 5 }[stage];
      const stop = () => reads.length >= count;
      expect(
        emitAndPolishLayoutV2(ir, guide, resolver, options, [], stop),
      ).toBeNull();
      expect(reads).toEqual(
        ["source", "trial", "source", "trial", "source"].slice(0, count),
      );
    } finally {
      projections.mockRestore();
      wire.mockRestore();
    }
  },
);

it.each(["routes", "junctions", "drafting"] as const)(
  "checks replayed %s before marker work and Gate 0 in the real emitter",
  (kind) => {
    const { ir, guide } = firstGuide();
    const regular = emitAndPolishLayoutV2(ir, guide, resolver, options);
    if (!regular?.gate0.ok) throw Error("Missing normal drawing");
    const enlarged = structuredClone(regular.finalDocument);
    const wire = enlarged.routes[0];
    if (!wire) throw Error("Missing route");
    if (kind === "routes") {
      while (enlarged.routes.length <= 256)
        enlarged.routes.push({ ...wire, id: "wire-" + enlarged.routes.length });
    } else if (kind === "junctions") {
      while (enlarged.junctions.length <= 128)
        enlarged.junctions.push({
          id: "tap-" + enlarged.junctions.length,
          netId: wire.netId,
          position: { x: enlarged.junctions.length * ir.grid, y: 2000 },
        });
    } else {
      enlarged.drafting = {
        objects: Array.from({ length: 65 }, (_, i) => {
          const center = { x: 3000 + 100 * i, y: 4000 };
          return {
            kind: "rectangle" as const,
            id: "frame-" + i,
            center,
            anchor: { kind: "free" as const, position: center },
            locked: false,
            zIndex: 0,
            width: 20,
            height: 20,
            rotation: 0 as const,
            lineStyle: "solid" as const,
          };
        }),
      };
    }
    const limit = structuredClone(enlarged);
    if (kind === "drafting") limit.drafting?.objects.pop();
    else limit[kind].pop();
    expect(graphOps.comparable(limit)).toBe(true);
    expect(graphOps.comparable(enlarged)).toBe(false);
    const read = transactions.preview;
    const ready = vi.spyOn(frames, "preserveDraftingInterfaces");
    const replay = vi
      .spyOn(transactions, "preview")
      .mockImplementation((...args) =>
        ready.mock.results.some((entry) => entry.type === "return")
          ? { ok: true, document: enlarged, diagnostics: [] }
          : read(...args),
      );
    const polish = vi.spyOn(markers, "polishMarkerPositionsV2");
    const gate = vi
      .spyOn(integrity, "checkTrialGate0V2")
      .mockReturnValue(regular.gate0);
    try {
      const emit = (stop?: () => boolean) =>
        emitAndPolishLayoutV2(ir, guide, resolver, options, [], stop);
      // First, replace just the final transaction preview.
      const before = emit(() => false);
      expect(ready).toHaveBeenCalledOnce();
      expect(polish).not.toHaveBeenCalled();
      expect(gate).not.toHaveBeenCalled();
      expect(before).toBeNull();

      // Now the transaction fits, but a marker pass returns an oversized sheet.
      replay.mockRestore();
      polish.mockReturnValue({ document: enlarged, edits: [] });
      expect(emit(() => false)).toBeNull();
      expect(polish).toHaveBeenCalledOnce();
      expect(gate).not.toHaveBeenCalled();

      // The normal planner is still allowed to validate a large result.
      expect(emit()?.finalDocument).toBe(enlarged);
      expect(gate).toHaveBeenCalledOnce();
    } finally {
      gate.mockRestore();
      polish.mockRestore();
      replay.mockRestore();
      ready.mockRestore();
    }
  },
);

it.each(["boxes", "routes"] as const)(
  "discards partial drafting contacts when interrupted in %s",
  (phase) => {
    const { doc } = draftingReplay();
    const boxes = vi.spyOn(geometry, "boxesIntersect");
    let reads = 0;
    const real = planning.plannedGeometry;
    const path = vi
      .spyOn(planning, "plannedGeometry")
      .mockImplementation((...args) => {
        const original = real(...args);
        if (!original) return original;
        return {
          ...original,
          get segments() {
            reads++;
            return original.segments;
          },
        };
      });
    try {
      planning.reusePlanning(() => {
        const stop = () =>
          phase === "boxes" ? boxes.mock.calls.length > 0 : reads > 0;
        expect(
          audits.auditDrafting(doc, resolver, undefined, stop),
        ).toBeUndefined();
        expect(boxes).toHaveBeenCalledTimes(phase === "boxes" ? 1 : 2);
        expect(reads).toBe(phase === "boxes" ? 0 : 1);
        const complete = [
          "Instance a intersects drafting authored",
          "Route branch intersects drafting caption",
        ];
        expect(audits.auditDrafting(doc, resolver)).toEqual(complete);
        expect(path).toHaveBeenCalledTimes(2);
        expect(
          audits.auditDrafting(doc, resolver, undefined, () => false),
        ).toEqual(complete);
        expect(path).toHaveBeenCalledTimes(2);
      });
    } finally {
      boxes.mockRestore();
      path.mockRestore();
    }
  },
);

it.each([
  [false, false],
  [true, false],
  [false, true],
  [true, true],
] as const)(
  "ranks verified layouts by total energy regardless of order (reverse=%s, tie=%s)",
  (reverse, tie) => {
    const { doc, ir, guide } = firstGuide();
    const anchors = captureMarkerAnchorsV2(doc, resolver);
    const initial = emitAndPolishLayoutV2(
      ir,
      guide,
      resolver,
      options,
      anchors,
    );
    const [next] = prepareTopologyV2(
      ir,
      [guide],
      resolver,
      options,
      () => false,
    );
    if (!initial || !next) throw Error("Missing initial ladder layout");
    const alternative = emitAndPolishLayoutV2(
      ir,
      next,
      resolver,
      options,
      anchors,
    );
    if (!alternative) throw Error("Missing alternative");
    const original = {
      final: structuredClone(initial.finalDocument),
      result: initial.result,
    };
    // A wins on routing. B wins or ties on total. Both beat the same
    // original drawing in both comparisons. Reuse a real, lower-energy
    // geometry and isolate the ranking of the two verified results.
    const a = alternative;
    const b = structuredClone(a);
    const prior = drawings.drawingEnergy(original.final, resolver);
    const bestRoute = {
      ...prior,
      route: prior.route - 2,
      total: prior.total - 2,
    };
    const bestTotal = {
      ...prior,
      route: prior.route - 1,
      space: prior.space - (tie ? 1 : 2),
      total: prior.total - (tie ? 2 : 3),
    };
    const order = reverse ? [b, a] : [a, b];
    const trials = order.map((_, i) => {
      const trial = structuredClone(next);
      for (const pose of trial.candidate.placements.values())
        pose.position.x += i * ir.grid;
      return trial;
    });
    const queue = [...order];
    const emit = vi.fn(() => queue.shift() ?? null);
    const read = drawings.drawingEnergy;
    const measured = vi
      .spyOn(drawings, "drawingEnergy")
      .mockImplementation((d, r) => {
        if (d === a.finalDocument) return bestRoute;
        if (d === b.finalDocument) return bestTotal;
        return read(d, r);
      });
    const checked = vi
      .spyOn(drawings, "checkedDrawing")
      .mockImplementation((before, after) => {
        expect(before).toBe(original.final);
        return after === b.finalDocument ? bestTotal : bestRoute;
      });
    try {
      const winner = topologyLayoutsV2(
        ir,
        guide,
        trials,
        original,
        resolver,
        options,
        emit,
        (o) => ({ final: o.finalDocument, result: o.result }),
        () => emit.mock.calls.length > 2,
      );
      expect(checked).toHaveBeenCalledTimes(2);
      const chosen = tie ? a : b;
      expect(winner.final).toBe(chosen.finalDocument);

      // Repeat without cancellation. Only the selected verified
      // drawing may enter the single refinement slot.
      checked.mockClear();
      queue.push(...order);
      const finish = vi.fn((o: typeof a) => ({
        final: o.finalDocument,
        result: o.result,
      }));
      const refined = topologyLayoutsV2(
        ir,
        guide,
        trials,
        original,
        resolver,
        options,
        emit,
        finish,
        () => false,
      );
      expect(finish).toHaveBeenCalledOnce();
      expect(finish.mock.calls[0]?.[0].finalDocument).toBe(
        chosen.finalDocument,
      );
      expect(checked).toHaveBeenCalledTimes(3);
      expect(refined.final).toBe(chosen.finalDocument);
    } finally {
      measured.mockRestore();
      checked.mockRestore();
    }
  },
);

it("omits the empty bulk-contact diff in optional and ordinary V2 emission", () => {
  const { doc, ir, guide } = firstGuide();
  const anchors = captureMarkerAnchorsV2(doc, resolver);
  const repair = vi.spyOn(routing, "repairBulkContactRoutes");
  try {
    for (const stop of [undefined, () => false]) {
      const out = emitAndPolishLayoutV2(
        ir,
        guide,
        resolver,
        options,
        anchors,
        stop,
      );
      expect(out?.gate0.ok).toBe(true);
    }
    expect(repair).not.toHaveBeenCalled();
  } finally {
    repair.mockRestore();
  }
});

it("does not audit a dashed body contact already in the routed drawing", () => {
  const doc = circuit({ m: "nmos" }, { body: ["m.S", "m.B"] });
  doc.routes.push(
    createRoutePath({
      id: "body",
      netId: "body",
      start: { kind: "terminal", instanceId: "m", pinName: "B" },
      end: { kind: "terminal", instanceId: "m", pinName: "S" },
      bends: [],
      modes: ["manual"],
      presentation: "bulk-dashed",
    }),
  );
  const audit = vi.spyOn(audits, "auditRouting");
  const preview = vi.spyOn(transactions, "preview");
  try {
    expect(routing.repairBulkContactRoutes(doc, doc, doc, resolver)).toEqual(
      [],
    );
    expect(audit).not.toHaveBeenCalled();
    expect(preview).not.toHaveBeenCalled();
  } finally {
    audit.mockRestore();
    preview.mockRestore();
  }
});

it.each(["boxes", "routes", "pins"] as const)(
  "interrupts the full routing audit in %s and retries without caching a partial verdict",
  (phase) => {
    const { doc } = draftingReplay();
    const owner = new Map([["authored", "a"]]);
    const expected = audits.auditRouting(doc, resolver);
    const boxes = vi.spyOn(geometry, "boxesIntersect");
    let routes = 0,
      pins = 0;
    const real = planning.plannedGeometry;
    const path = vi
      .spyOn(planning, "plannedGeometry")
      .mockImplementation((...args) => {
        const original = real(...args);
        if (!original) return original;
        return {
          ...original,
          get segments() {
            // routeBounds precedes the first drawing intersection.
            if (boxes.mock.calls.length) routes++;
            return original.segments;
          },
          get endpointConnections() {
            pins++;
            return original.endpointConnections;
          },
        };
      });
    try {
      planning.reusePlanning(() => {
        if (phase === "pins") {
          expect(audits.auditDrafting(doc, resolver)).toEqual(
            expected.draftingProblems,
          );
          boxes.mockClear();
          path.mockClear();
        }
        const stop = () =>
          (phase === "boxes"
            ? boxes.mock.calls.length
            : phase === "routes"
              ? routes
              : pins) > 0;
        expect(
          audits.auditWithPairs(
            doc,
            resolver,
            phase === "routes" ? owner : undefined,
            stop,
          ),
        ).toBeUndefined();
        expect(pins).toBe(phase === "pins" ? 1 : 0);
        expect(boxes).toHaveBeenCalledTimes(
          phase === "boxes" ? 1 : phase === "routes" ? 2 : 0,
        );
        if (phase !== "pins") expect(routes).toBe(phase === "boxes" ? 0 : 1);
        expect(path).toHaveBeenCalledOnce();
        expect(audits.auditRouting(doc, resolver)).toEqual(expected);
        expect(path).toHaveBeenCalledTimes(2);
        expect(audits.auditDrafting(doc, resolver, owner)).toEqual([
          "Route branch intersects drafting caption",
        ]);
        expect(
          audits.auditWithPairs(doc, resolver, undefined, () => true),
        ).toBeUndefined();
        expect(
          audits.auditWithPairs(doc, resolver, undefined, () => false),
        ).toMatchObject(expected);
        expect(path).toHaveBeenCalledTimes(2);
      });
    } finally {
      boxes.mockRestore();
      path.mockRestore();
    }
  },
);

it.each(["abort", "deadline", "clock rollback"])(
  "keeps complete drafting diagnostics without a new scan after %s",
  (mode) => {
    const { doc } = draftingReplay();
    const original = structuredClone(doc);
    const controller = new AbortController();
    const clock = vi.spyOn(Date, "now").mockReturnValue(0);
    const refresh = vi.spyOn(notes, "refreshDraftingWarningsV2");
    let completed = 0;
    const refine = vi
      .spyOn(postRoute, "refineRoutedLayoutV2")
      .mockImplementation((_ir, initial) => {
        completed = refresh.mock.calls.length;
        if (mode === "abort") controller.abort();
        else if (mode === "clock rollback") clock.mockReturnValueOnce(10000);
        else clock.mockReturnValue(10000);
        return initial;
      });
    try {
      const result = planAutoLayout(doc, resolver, {
        ...options,
        search: {
          ...options.search,
          ...(mode === "abort"
            ? { signal: controller.signal }
            : { deadline: 10000 }),
        },
      });
      expect(refine).toHaveBeenCalledOnce();
      expect(completed).toBeGreaterThan(0);
      expect(refresh).toHaveBeenCalledTimes(completed);
      expect(result).toEqual(refresh.mock.results[completed - 1]?.value);
      expect(result.edits.length).toBeGreaterThan(0);
      expect(doc).toEqual(original);
      const tx = replayEdits(doc, resolver, result.edits);
      if (!tx.ok) throw Error("Invalid incumbent replay");
      expect(checkGate0Integrity(doc, tx.document, resolver).ok).toBe(true);
      expect(
        refreshDraftingWarningsV2(doc, resolver, tx.document, result),
      ).toEqual(result);
    } finally {
      refine.mockRestore();
      refresh.mockRestore();
      clock.mockRestore();
    }
  },
);

it("discards a drawing if its optional drafting audit is interrupted", () => {
  const { doc } = draftingReplay();
  const full = planAutoLayout(doc, resolver, options);
  const controller = new AbortController();
  let optional = false;
  const read = audits.auditDrafting;
  const audit = vi
    .spyOn(audits, "auditDrafting")
    .mockImplementation((...args) => {
      if (optional) controller.abort();
      return read(...args);
    });
  const refresh = vi.spyOn(notes, "refreshDraftingWarningsV2");
  const refine = vi
    .spyOn(postRoute, "refineRoutedLayoutV2")
    .mockImplementation((_ir, initial) => {
      optional = true;
      // A second valid replay with a distinct result must earn its own warnings.
      return {
        ...initial,
        outcome: {
          ...initial.outcome,
          finalDocument: structuredClone(initial.outcome.finalDocument),
          result: structuredClone(initial.outcome.result),
        },
      };
    });
  try {
    const result = planAutoLayout(doc, resolver, {
      ...options,
      search: { ...options.search, signal: controller.signal },
    });
    expect(controller.signal.aborted).toBe(true);
    expect(refresh.mock.results.at(-1)?.value).toBeUndefined();
    expect(result).toBe(refresh.mock.results[0]?.value);
    expect(result.edits.length).toBeGreaterThan(0);
    expect(replayEdits(doc, resolver, result.edits).ok).toBe(true);
  } finally {
    refine.mockRestore();
    refresh.mockRestore();
    audit.mockRestore();
  }
  expect(
    planAutoLayout(doc, resolver, {
      ...options,
      search: { ...options.search, signal: new AbortController().signal },
    }),
  ).toEqual(full);
});

it("retains the verified reroute and its R10 warnings if packing stops", () => {
  const { doc, note } = draftingReplay();
  const controller = new AbortController();
  // Supply a distinct, replayable span winner with an actual wire hit.
  // The test isolates delivery from the heuristic that picks the span.
  const edits = [
    {
      kind: "upsert_drafting_object" as const,
      object: note("title", 100, -300),
    },
  ];
  const tx = replayEdits(doc, resolver, edits);
  if (!tx.ok) throw Error("Missing reroute replay");
  expect(checkGate0Integrity(doc, tx.document, resolver).ok).toBe(true);
  const trial = {
    result: { edits, diagnostics: [], groups: [] },
    final: tx.document,
  };
  const expected = refreshDraftingWarningsV2(
    doc,
    resolver,
    tx.document,
    trial.result,
  );
  expect(expected?.diagnostics.map((d) => d.message)).toEqual([
    "Route branch intersects drafting caption",
  ]);
  const span = vi.spyOn(spans, "improveRouteSpanV2").mockReturnValue(trial);
  const pack = vi
    .spyOn(packing, "packBranchesV2")
    .mockImplementation((_ir, drawing) => {
      controller.abort();
      return drawing;
    });
  try {
    const result = planAutoLayout(doc, resolver, {
      ...options,
      search: { ...options.search, signal: controller.signal },
    });
    expect(span).toHaveBeenCalledOnce();
    expect(pack.mock.calls[0]?.[1]).toBe(trial);
    expect(result).toEqual(expected);
    expect(trial.result.diagnostics).toEqual([]);
  } finally {
    pack.mockRestore();
    span.mockRestore();
  }
});

it("delivers the last accepted topology drawing if the search is cancelled", () => {
  const doc = ladder();
  doc.drafting = { objects: [draftingReplay().title] };
  const controller = new AbortController();
  const search = topology.topologyLayoutsV2;
  const trial = vi
    .spyOn(topology, "topologyLayoutsV2")
    .mockImplementation((...args) => {
      const winner = search(...args);
      expect(winner).not.toBe(args[3]);
      // The top-level planner cannot start a warning audit after this point.
      controller.abort();
      return winner;
    });
  try {
    const result = planAutoLayout(doc, resolver, {
      ...options,
      search: { ...options.search, evaluations: 4, signal: controller.signal },
    });
    expect(trial).toHaveBeenCalledOnce();
    const winner = trial.mock.results[0]?.value;
    if (!winner) throw Error("Missing verified topology drawing");
    expect(result.edits).toEqual(winner.result.edits);
    const replay = replayEdits(doc, resolver, result.edits);
    if (!replay.ok) throw Error("Cannot replay the delivered edits");
    expect(checkGate0Integrity(doc, replay.document, resolver).ok).toBe(true);
    expect(result).toEqual(
      refreshDraftingWarningsV2(doc, resolver, replay.document, winner.result),
    );
  } finally {
    trial.mockRestore();
  }
}, 15_000);

it.each(["incumbent", "trial"] as const)(
  "delivers a verified signal track only on the incumbent (finishing %s)",
  (stage) => {
    const { doc, title } = draftingReplay();
    doc.drafting = { objects: [title] };
    const pins = geometry.pinPoints(doc, resolver);
    const route = createRoutePath({
      id: "branch",
      netId: "wire",
      start: { kind: "terminal", instanceId: "a", pinName: "1" },
      end: { kind: "terminal", instanceId: "b", pinName: "2" },
      bends: doc.nets[0]!.terminals.map(({ instanceId, pinName }) => {
        const pin = pins.find(
          (p) => p.instanceId === instanceId && p.pinName === pinName,
        )!;
        return { x: pin.point.x, y: -80 };
      }),
      modes: ["manual", "manual", "manual"],
    });
    const edits = [{ kind: "set_route_path" as const, route }];
    const tx = replayEdits(doc, resolver, edits);
    if (!tx.ok) throw Error("Invalid track replay");
    const detour = {
      result: { edits, diagnostics: [], groups: [] },
      finalDocument: tx.document,
      gate0: checkGate0Integrity(doc, tx.document, resolver),
    };
    expect(detour.gate0.ok).toBe(true);
    const controller = new AbortController();
    const first = vi
      .spyOn(postRoute, "refineRoutedLayoutV2")
      .mockImplementation((_ir, initial) =>
        stage === "incumbent" ? { ...initial, outcome: detour } : initial,
      );
    // Keep the real track search and interrupt the next step. The same
    // improvement in a trial still needs to win the outer comparison.
    let interrupt = stage === "incumbent";
    const span = vi
      .spyOn(spans, "improveRouteSpanV2")
      .mockImplementation(
        (_ir, _seed, incumbent, _resolver, _options, _emit, finish) => {
          interrupt = true;
          finish(detour);
          return incumbent;
        },
      );
    const read = tracks.refineDrawing;
    const refine = vi
      .spyOn(tracks, "refineDrawing")
      .mockImplementation((...args) => {
        if (interrupt) controller.abort();
        return read(...args);
      });
    try {
      const result = planAutoLayout(doc, resolver, {
        ...options,
        search: { ...options.search, signal: controller.signal },
      });
      expect(controller.signal.aborted).toBe(true);
      expect(refine).toHaveBeenCalledTimes(stage === "incumbent" ? 1 : 2);
      const improved = refine.mock.calls.at(-1)!;
      expect(improved[2].edits).not.toEqual(edits);
      expect(
        audits.auditRouting(improved[3], resolver).wireLength,
      ).toBeLessThan(audits.auditRouting(tx.document, resolver).wireLength);
      const expected =
        stage === "incumbent" ? improved[2] : span.mock.calls[0]![2].result;
      if (stage === "trial")
        expect(expected.edits).not.toEqual(improved[2].edits);
      expect(result.edits).toEqual(expected.edits);
      const replay = replayEdits(doc, resolver, result.edits);
      if (!replay.ok) throw Error("Cannot replay the retained track");
      expect(checkGate0Integrity(doc, replay.document, resolver).ok).toBe(true);
      expect(result).toEqual(
        refreshDraftingWarningsV2(doc, resolver, replay.document, expected),
      );
    } finally {
      refine.mockRestore();
      span.mockRestore();
      first.mockRestore();
    }
  },
);

it("retains a cleared post-route improvement if the next move is cancelled", () => {
  const doc = circuit(
    { r0: "capacitor", r1: "resistor", r2: "capacitor" },
    { n0: ["r0.1", "r2.1"], n1: ["r0.2", "r1.1"], n2: ["r1.2", "r2.2"] },
  );
  doc.drafting = { objects: [draftingReplay().title] };
  const controller = new AbortController();
  const search = postRoute.refineRoutedLayoutV2;
  const refine = vi
    .spyOn(postRoute, "refineRoutedLayoutV2")
    .mockImplementation((...args) => {
      const best = search(...args);
      expect(best.energy.total).toBeLessThan(args[1].energy.total);
      controller.abort();
      return best;
    });
  try {
    const result = planAutoLayout(doc, resolver, {
      ...options,
      search: { ...options.search, evaluations: 4, signal: controller.signal },
    });
    expect(refine).toHaveBeenCalledOnce();
    const best = refine.mock.results[0]?.value?.outcome;
    if (!best) throw Error("Missing verified post-route result");
    expect(result.edits).toEqual(best.result.edits);
    const tx = replayEdits(doc, resolver, result.edits);
    if (!tx.ok) throw Error("Invalid post-route replay");
    expect(checkGate0Integrity(doc, tx.document, resolver).ok).toBe(true);
    expect(result).toEqual(
      refreshDraftingWarningsV2(doc, resolver, tx.document, best.result),
    );
  } finally {
    refine.mockRestore();
  }
});

it("rejects a post-route winner inside locked drafting before delivery", () => {
  const { doc, title } = draftingReplay();
  doc.drafting = { objects: [{ ...title, locked: true }] };
  const controller = new AbortController();
  const refine = vi
    .spyOn(postRoute, "refineRoutedLayoutV2")
    .mockImplementation(
      (_ir, initial, _resolver, _options, _probes, onWinner) => {
        const outcome = structuredClone(initial.outcome);
        const placement = outcome.finalDocument.instances[0]!.placement!;
        // Model a provisional improvement before the outer clearance check.
        placement.position = { ...title.anchor.position };
        onWinner?.(outcome);
        controller.abort();
        return { ...initial, outcome };
      },
    );
  const refresh = vi.spyOn(notes, "refreshDraftingWarningsV2");
  try {
    const result = planAutoLayout(doc, resolver, {
      ...options,
      search: { ...options.search, signal: controller.signal },
    });
    expect(refine).toHaveBeenCalledOnce();
    expect(refresh).toHaveBeenCalledOnce();
    expect(result).toBe(refresh.mock.results[0]?.value);
    expect(result.edits.length).toBeGreaterThan(0);
    expect(replayEdits(doc, resolver, result.edits).ok).toBe(true);
  } finally {
    refresh.mockRestore();
    refine.mockRestore();
  }
});
