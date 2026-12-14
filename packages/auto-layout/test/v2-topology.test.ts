import { guideGraph } from "../src/v2/topology-graph.js";
import { initialLayouts } from "../src/v2/topology-search.js";
import { compareLabelReadings } from "../src/drawing-labels.js";
import { clearCaptions } from "../src/v2/topology-captions.js";
import { createEmptyProject } from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { expect, it } from "vitest";
import {
  checkGate0Integrity,
  computeEnergyV2,
  planAutoLayout,
} from "../src/index.js";
import { replayEdits } from "../src/transaction.js";
import { emitAndPolishLayoutV2 } from "../src/v2/label-and-emit.js";
import { captureMarkerAnchorsV2 } from "../src/v2/marker-anchors.js";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import { generatePlacementCandidatesV2 } from "../src/v2/parametric-placer.js";
import { routeLayoutV2 } from "../src/v2/pathfinder-router.js";
import { prepareTopologyV2 } from "../src/v2/topology.js";
import { preserveNotes } from "../src/v2/topology-notes.js";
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

it.each([false, true])(
  "keeps physical ground trees consistent with their global name claim (%s)",
  (declared) => {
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

it.each([false, true])(
  "keeps a caption group with its device after replay, including a blocked seat (%s)",
  (blocked) => {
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
      doc.drafting.objects.map((o, i) => ({
        ...o,
        anchor: { kind: "free", position: { x: x + 12 * i, y } },
      })),
    );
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
