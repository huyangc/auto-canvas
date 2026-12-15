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
import { circuit } from "./document-fixture.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("topology", "Topology"),
  builtInSymbols,
);
function feedbackChain() {
  const doc = circuit(
    {
      a: "port",
      z: "port",
      g: "ground",
      stage0: "inverter",
      tap0: "resistor",
      stage1: "inverter",
      tap1: "resistor",
      stage2: "inverter",
      tap2: "resistor",
      stage3: "inverter",
      tap3: "resistor",
      f8: "capacitor",
      f16: "capacitor",
    },
    {
      in: ["a.P", "stage0.A", "f16.1"],
      GND: ["g.0", "tap0.2", "tap1.2", "tap2.2", "tap3.2"],
      via0: ["stage0.Y", "tap0.1", "stage1.A", "f8.1"],
      via1: ["stage1.Y", "tap1.1", "stage2.A"],
      via2: ["stage2.Y", "tap2.1", "stage3.A"],
      via3: ["stage3.Y", "tap3.1", "z.P", "f8.2", "f16.2"],
    },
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
        netId: "via3",
        interfaceInstanceIds: ["z"],
        direction: "output",
      },
    ],
  };
  return doc;
}

it("uncrosses a chain from distinct starts before any label or edit pass", () => {
  const doc = feedbackChain();
  const options = {
    engine: "v2" as const,
    search: { seed: 1, evaluations: 8 },
  };
  const ir = compileCircuitV2(doc, resolver, options);
  if ("error" in ir) throw Error(ir.error.message);
  const layouts = generatePlacementCandidatesV2(ir, options)
    .map((p) => routeLayoutV2(ir, p, resolver, options))
    .sort(
      (a, b) =>
        a.unroutedNets.length - b.unroutedNets.length ||
        a.routedEnergy - b.routedEnergy,
    );
  const [first] = layouts;
  if (!first) throw Error("No provisional guide");
  expect(first.crossings).toBeGreaterThan(0);
  const snapshot = structuredClone(layouts);
  const alternatives = prepareTopologyV2(
    ir,
    layouts,
    resolver,
    options,
    () => false,
  );
  expect(layouts).toEqual(snapshot);
  expect(alternatives.length).toBeGreaterThan(1);
  // Three alignments, one packing pass and one shared-track projection.
  expect(alternatives.length).toBeLessThanOrEqual(5);
  const distinct = new Set(
    alternatives.map((t) => JSON.stringify([...t.candidate.placements])),
  );
  expect(distinct.size).toBeGreaterThan(1);
  const clean = alternatives.find((t) => !t.crossings && t.bends < first.bends);
  if (!clean) throw Error("No uncrossed initial projection");
  // The extra shared channel should also remove a turn from the
  // uncrossed guide before any label positioning or local refinement.
  expect(
    alternatives.some(
      (t) =>
        !t.crossings &&
        t.bends < clean.bends &&
        t.wireLength <= clean.wireLength,
    ),
  ).toBe(true);
  const probes = captureMarkerAnchorsV2(doc, resolver);
  const emitted = emitAndPolishLayoutV2(ir, clean, resolver, options, probes);
  if (!emitted) throw Error("Emission failed");
  expect(emitted.gate0.reasons).toEqual([]);
  const tx = replayEdits(doc, resolver, emitted.result.edits);
  if (!tx.ok) throw Error("Replay failed");
  expect(checkGate0Integrity(doc, tx.document, resolver).reasons).toEqual([]);
  expect(computeEnergyV2(tx.document, resolver).details.crossings).toBe(0);
}, 30_000);

it.each([2, 8])(
  "uncrosses a four-stage chain with two feedback paths at %i evaluations",
  (evaluations) => {
    const doc = feedbackChain();
    const options = { engine: "v2" as const, search: { seed: 1, evaluations } };
    const result = planAutoLayout(doc, resolver, options);
    expect(planAutoLayout(doc, resolver, options).edits).toEqual(result.edits);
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
    expect(details.visibleCorners).toBeLessThan(12);
    expect(details.wireLength).toBeLessThanOrEqual(1590);
    if (evaluations === 8) {
      // Packing the first shared channel opens another one. With just
      // one exploration round, the full drawing still measures 1,050.
      expect(details.visibleCorners).toBeLessThanOrEqual(3);
      expect(details.wireLength).toBeLessThan(1050);
    }
  },
  30_000,
);
