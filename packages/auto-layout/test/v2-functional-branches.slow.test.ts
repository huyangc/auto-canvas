import { createEmptyProject, type SchematicDocument } from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { expect, it } from "vitest";
import {
  planAutoLayout,
  computeEnergyV2,
  checkGate0Integrity,
} from "../src/index.js";
import { replayEdits } from "../src/transaction.js";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import { generatePlacementCandidatesV2 } from "../src/v2/parametric-placer.js";
import { routeLayoutV2 } from "../src/v2/pathfinder-router.js";
import { prepareBranchesV2, prepareTopologyV2 } from "../src/v2/topology.js";
import { circuit } from "./document-fixture.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("test", "Test"),
  builtInSymbols,
);
const options = { engine: "v2" as const, search: { seed: 1, evaluations: 2 } };

function stages() {
  const doc = circuit(
    {
      g: "ground",
      i: "port",
      z: "port",
      a0: "opamp",
      b0: "resistor",
      f0: "capacitor",
      r0: "resistor",
      c0: "capacitor",
      a1: "opamp",
      b1: "resistor",
      f1: "capacitor",
      r1: "resistor",
      c1: "capacitor",
    },
    {
      GND: ["g.0", "a0.IN+", "c0.2", "a1.IN+", "c1.2"],
      IN: ["i.P", "b0.1"],
      OUT: ["z.P", "a1.OUT", "f1.2", "c1.1"],
      n1: ["a0.OUT", "f0.2", "c0.1", "b1.1"],
      minus0: ["b0.2", "a0.IN-", "r0.1"],
      fb0: ["r0.2", "f0.1"],
      minus1: ["b1.2", "a1.IN-", "r1.1"],
      fb1: ["r1.2", "f1.1"],
    },
  );
  doc.netlist = {
    name: "feedback",
    formalParameters: [],
    terminals: [
      {
        id: "port-i",
        name: "i",
        netId: "IN",
        interfaceInstanceIds: ["i"],
        direction: "input",
      },
      {
        id: "port-z",
        name: "z",
        netId: "OUT",
        interfaceInstanceIds: ["z"],
        direction: "output",
      },
    ],
  };
  return doc;
}

function check(doc: SchematicDocument) {
  const plan = planAutoLayout(doc, resolver, options);
  expect(
    plan.diagnostics.some(
      (d) => d.severity === "error" || d.code === "AUTO_LAYOUT_V2_FALLBACK",
    ),
  ).toBe(false);
  const tx = replayEdits(doc, resolver, plan.edits);
  if (!tx.ok) throw new Error("Replay failed");
  expect(checkGate0Integrity(doc, tx.document, resolver).ok).toBe(true);
  const { details } = computeEnergyV2(tx.document, resolver);
  expect(details.crossings).toBe(0);
  expect(details.visibleCorners).toBeLessThanOrEqual(12);
  expect(details.wireLength).toBeLessThanOrEqual(1300);
  return plan.edits;
}

it("uses both raw and aligned starts for loaded RC returns before emission", () => {
  const doc = stages();
  const ir = compileCircuitV2(doc, resolver, options);
  if ("error" in ir) throw new Error(ir.error.message);
  const guide = generatePlacementCandidatesV2(ir, options)
    .map((c) => routeLayoutV2(ir, c, resolver, options))
    .sort(
      (a, b) =>
        a.unroutedNets.length - b.unroutedNets.length ||
        a.routedEnergy - b.routedEnergy,
    )[0];
  if (!guide) throw new Error("No initial guide");
  const prior = structuredClone(guide);
  const stop = () => false;
  const projections = prepareTopologyV2(ir, [guide], resolver, options, stop);
  const choices = prepareBranchesV2(
    ir,
    guide,
    resolver,
    options,
    stop,
    projections,
  );
  const branch = choices?.[0];
  const aligned = choices?.[1];
  if (!branch || !aligned) throw new Error("Expected two return projections");
  expect(choices).toHaveLength(2);
  expect(branch.bends).toBeLessThan(guide.bends);
  expect(branch.crossings).toBeLessThanOrEqual(guide.crossings);
  expect(aligned.crossings).toBeLessThanOrEqual(branch.crossings);
  expect(aligned.bends).toBeLessThanOrEqual(branch.bends);
  expect(aligned.wireLength).toBeLessThan(branch.wireLength);
  // A different placement allocates its own grouping map, even when
  // both placements use ordinary supply trees.
  const independent = structuredClone(projections);
  for (const { candidate } of independent) {
    candidate.localRailClusters = new Map(candidate.localRailClusters);
  }
  const repeated = prepareBranchesV2(
    ir,
    guide,
    resolver,
    options,
    stop,
    independent,
  );
  expect(repeated).toHaveLength(2);
  expect(repeated?.[1]?.candidate.placements).toEqual(
    aligned.candidate.placements,
  );
  expect(guide).toEqual(prior);
}, 30_000);

it("replays the same verified placement of two loaded RC returns", () => {
  const doc = stages();
  const edits = check(doc);
  expect(check(doc)).toEqual(edits);
  expect(doc.instances.every((i) => !i.placement)).toBe(true);
}, 60_000);

it("finds the same short returns with reordered inputs and opaque identifiers", () => {
  const doc = stages();
  const names = new Map(
    doc.instances.map(({ id }, i) => [id, "τ :" + (90 - i)]),
  );
  const nets = new Map(doc.nets.map(({ id }, i) => [id, "n" + (500 - i)]));
  for (const d of doc.instances) d.id = names.get(d.id)!;
  for (const net of doc.nets) {
    for (const pin of net.terminals)
      pin.instanceId = names.get(pin.instanceId)!;
    net.id = nets.get(net.id)!;
    net.terminals.reverse();
  }
  for (const t of doc.netlist!.terminals) {
    t.interfaceInstanceIds = t.interfaceInstanceIds.map((id) => names.get(id)!);
    t.netId = nets.get(t.netId)!;
  }
  doc.instances.reverse();
  doc.nets.reverse();
  check(doc);
}, 30_000);

it("keeps an alternative route open across three feedback stages", () => {
  // All three stages have an input shunt and series RC feedback.
  // Requiring every intermediate batch to beat the previous sweep's
  // best drawing stalls at 32 visible corners. Keep that drawing while
  // exploring the other route, then compare the two completed drawings.
  const parts: Record<string, string> = { g: "ground", i: "port", z: "port" };
  const ground = ["g.0"];
  const nets: Record<string, string[]> = {
    GND: ground,
    IN: ["i.P"],
    OUT: ["z.P"],
  };
  for (let j = 0; j < 3; j++) {
    const input = j === 0 ? "IN" : "x" + j;
    const output = j === 2 ? "OUT" : "x" + (j + 1);
    const amp = "a" + j,
      feed = "b" + j,
      r = "r" + j,
      f = "f" + j,
      c = "c" + j;
    parts[amp] = "opamp";
    parts[feed] = "resistor";
    parts[r] = "resistor";
    parts[f] = "capacitor";
    parts[c] = "capacitor";
    ground.push(amp + ".IN+", c + ".2");
    (nets[input] ??= []).push(feed + ".1");
    nets["input" + j] = [feed + ".2", amp + ".IN-", r + ".1", c + ".1"];
    (nets[output] ??= []).push(amp + ".OUT", f + ".2");
    nets["feedback" + j] = [r + ".2", f + ".1"];
  }
  const doc = circuit(parts, nets);
  doc.netlist = {
    name: "feed",
    formalParameters: [],
    terminals: [
      {
        id: "port-i",
        name: "i",
        netId: "IN",
        interfaceInstanceIds: ["i"],
        direction: "input",
      },
      {
        id: "port-z",
        name: "z",
        netId: "OUT",
        interfaceInstanceIds: ["z"],
        direction: "output",
      },
    ],
  };
  const plan = planAutoLayout(doc, resolver, options);
  expect(
    plan.diagnostics.some(
      (d) => d.severity === "error" || d.code === "AUTO_LAYOUT_V2_FALLBACK",
    ),
  ).toBe(false);
  const tx = replayEdits(doc, resolver, plan.edits);
  if (!tx.ok) throw new Error("Could not replay the three-stage circuit");
  expect(checkGate0Integrity(doc, tx.document, resolver).ok).toBe(true);
  const { details } = computeEnergyV2(tx.document, resolver);
  expect(details.crossings).toBeLessThanOrEqual(3);
  expect(details.visibleCorners).toBeLessThanOrEqual(31);
}, 30_000);
