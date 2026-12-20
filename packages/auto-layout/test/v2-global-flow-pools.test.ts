import { createEmptyProject, type SchematicDocument } from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { expect, it } from "vitest";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import { generatePlacementCandidatesV2 } from "../src/v2/parametric-placer.js";
import { routeLayoutV2 } from "../src/v2/pathfinder-router.js";
import { contactPlan } from "../src/v2/placer-flow-contacts.js";
import { explorePoses } from "../src/v2/placer-flow-poses.js";
import {
  flowFinalists,
  initialFlowLayouts,
} from "../src/v2/placer-flow-starts.js";
import { placementSignatureV2 } from "../src/v2/placer-small-exact.js";
import { circuit } from "./document-fixture.js";
import { cascade, namedPorts } from "./v2-search-fixtures.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("pools", "Flow choices"),
  builtInSymbols,
);
const options = { search: { seed: 1, evaluations: 24 } };

function prepare(doc: SchematicDocument) {
  const ir = compileCircuitV2(doc, resolver, options);
  if ("error" in ir) throw Error(ir.error.message);
  const primary = generatePlacementCandidatesV2(ir, options);
  const seed = primary[0];
  if (!seed) throw Error("missing primary");
  return { ir, primary, seed };
}

it.each(["ideal-switch", "closed-switch"])(
  "retains the primary pose during compact exploration (%s)",
  (symbol) => {
    const { ir, seed } = prepare(
      namedPorts(
        circuit(
          {
            drive: "port",
            sw: symbol,
            load: "capacitor",
            g: "ground",
            read: "port-filled",
          },
          {
            a: ["drive.P", "sw.1"],
            b: ["sw.2", "load.1", "read.P"],
            low: ["g.0", "load.2"],
          },
        ),
        [
          ["a", "input", "drive"],
          ["b", "output", "read"],
        ],
      ),
    );
    const plan = contactPlan(ir, seed, undefined);
    const sw = plan?.byId.get("sw");
    if (!plan || !sw) throw Error("missing contact plan");
    expect(sw.device.deviceClass).toBe("switch");
    expect(sw.paired).toBe(false);
    expect(sw.device.poses.length).toBeGreaterThan(1);
    const start = sw.pose;
    let attempts = 0;
    const seen = new Set<typeof start>();
    explorePoses(
      plan,
      () => {
        seen.add(sw.pose);
        attempts++;
        return 1;
      },
      () => false,
    );
    expect(attempts).toBeGreaterThan(1);
    expect(seen).toEqual(new Set([start]));
  },
);

it("keeps the original compact group boundary after unsuccessful attempts", () => {
  const { ir, seed } = prepare(cascade(2));
  const good = routeLayoutV2(ir, seed, resolver, options);
  expect(good.unroutedNets).toHaveLength(0);
  expect(good.envelopeBreaches).toBe(0);
  // Even a low-cost failure cannot displace a complete route.
  const trials = Array.from({ length: 24 }, (_, slot) => ({
    ...good,
    wireLength: slot,
    unroutedNets: slot < 4 ? ["open"] : [],
    envelopeBreaches: slot >= 4 && slot < 8 ? 1 : 0,
  }));
  expect(flowFinalists(ir, trials).map((t) => t.wireLength)).toEqual([
    8, 9, 10, 11, 16, 17, 18, 19,
  ]);
  const conflicts = trials.map((t, slot) => (slot < 14 ? undefined : t));
  expect(flowFinalists(ir, conflicts).map((t) => t.wireLength)).toEqual([
    14, 15, 16, 17, 18, 19,
  ]);
  expect(flowFinalists(ir, trials.slice(0, 8))).toEqual([]);
  const { ir: large } = prepare(cascade(6));
  expect(flowFinalists(large, conflicts)).toEqual(trials.slice(14));
});

function feedbackChain(size: number) {
  const parts: Record<string, string> = {
    drive: "port",
    g: "ground",
    read: "port-filled",
  };
  const nets: Record<string, string[]> = { input: ["drive.P"], low: ["g.0"] };
  let prior = "input";
  for (let i = 0; i < size; i++) {
    const block = "amp" + i,
      series = "r" + i,
      bridge = "fb" + i,
      shunt = "c" + i;
    parts[block] = "opamp";
    parts[series] = "resistor";
    parts[bridge] = "resistor";
    parts[shunt] = "capacitor";
    nets[prior]?.push(series + ".1");
    nets.low?.push(block + ".IN+", shunt + ".2");
    nets["sense" + i] = [block + ".IN-", series + ".2", bridge + ".1"];
    prior = "out" + i;
    nets[prior] = [block + ".OUT", bridge + ".2", shunt + ".1"];
  }
  nets[prior]?.push("read.P");
  return namedPorts(circuit(parts, nets), [
    ["input", "input", "drive"],
    [prior, "output", "read"],
  ]);
}

it("shortlists distinct shunt rows even with local feedback bridges", () => {
  const { ir, primary, seed } = prepare(feedbackChain(3));
  const plan = contactPlan(ir, seed, undefined);
  expect(plan?.patterns.bridges.length).toBeGreaterThanOrEqual(2);
  expect(plan?.patterns.shunts).toHaveLength(1);
  const choices = initialFlowLayouts(ir, options, primary, seed, []);
  const signatures = choices.map(placementSignatureV2);
  expect(choices).toHaveLength(8);
  expect(new Set(signatures).size).toBe(8);
  const aligned = choices.filter(({ placements }) => {
    const levels = ["c0", "c1", "c2"].map(
      (id) => placements.get(id)?.position.y,
    );
    return levels[0] !== undefined && new Set(levels).size === 1;
  });
  expect(aligned.length).toBeGreaterThanOrEqual(2);
  expect(
    initialFlowLayouts(
      ir,
      { search: { seed: 1, evaluations: 4 } },
      primary,
      seed,
      [],
    ).map(placementSignatureV2),
  ).toEqual(signatures.slice(0, 4));
});
