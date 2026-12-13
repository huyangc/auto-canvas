import {
  planAutoLayout,
  computeEnergyV2,
  checkGate0Integrity,
} from "../src/index.js";
import { replayEdits } from "../src/transaction.js";
import { createEmptyProject } from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { expect, it, vi } from "vitest";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import type { PlacementCandidateV2 } from "../src/v2/types.js";
import * as scoring from "../src/v2/placer-scoring.js";
import * as pinAlignment from "../src/v2/placer-pin-alignment.js";
import * as router from "../src/v2/pathfinder-router.js";
import * as functional from "../src/v2/placer-functional.js";
import { buildInitialState } from "../src/v2/placer-stages.js";
import { findGainStagesV2 } from "../src/v2/cascade-rows.js";
import { realizeCoordinatesV2 } from "../src/v2/parametric-placer.js";
import { generateFunctionalCandidatesV2 } from "../src/v2/placer-functional.js";
import { circuit } from "./document-fixture.js";
const resolver = createProjectSymbolResolver(
  createEmptyProject("branches", "Branches"),
  builtInSymbols,
);
const options = { search: { seed: 1, evaluations: 8 } };
function parallel(paired = false, depth = 3, sharedInput = false) {
  const symbols: Record<string, string> = {},
    nets: Record<string, string[]> = {};
  function connect(net: string, ...pins: string[]) {
    (nets[net] ??= []).push(...pins);
  }
  for (let i = 0; i < depth; i++)
    for (let j = 0; j < 2; j++) {
      const k = i + "_" + j,
        n = "n" + k,
        p = "p" + k;
      if (!paired) {
        symbols[n] = "inverter";
        connect(sharedInput && i === 0 ? "input" : "v" + k, n + ".A");
        connect("v" + (i + 1) + "_" + j, n + ".Y");
        continue;
      }
      symbols[n] = "nmos";
      symbols[p] = "pmos";
      connect("GND", n + ".S");
      connect("VDD", p + ".S");
      connect("v" + k, n + ".G", p + ".G");
      connect("v" + (i + 1) + "_" + j, n + ".D", p + ".D");
    }
  return circuit(symbols, nets);
}
function branches(paired = false) {
  const ir = compileCircuitV2(parallel(paired), resolver, options);
  if ("error" in ir) throw Error(ir.error.message);
  return ir;
}
it("places parallel signal paths in separate rows without breaking their driver columns", () => {
  const ir = branches();
  const choices = generateFunctionalCandidatesV2(ir, options, []);
  const rows = choices.find((c) => c.bandByInstance)?.bandByInstance;
  expect(rows?.size).toBe(6);
  for (let j = 0; j < 2; j++)
    for (let i = 0; i < 3; i++)
      expect(rows?.get("n" + i + "_" + j)).toBe(rows?.get("n0_" + j));
  expect(rows?.get("n0_0")).not.toBe(rows?.get("n0_1"));
  expect(choices).toEqual(generateFunctionalCandidatesV2(ir, options, []));
});
it("keeps the columns of a symmetric stage together", () => {
  const ir = branches(true);
  expect(ir.stages.some((s) => s.symmetry)).toBe(true);
  expect(
    generateFunctionalCandidatesV2(ir, options, []).some(
      (c) => c.bandByInstance?.size,
    ),
  ).toBe(false);
});
it("honors cancellation, quick budgets and already selected placements", () => {
  const ir = branches();
  for (const search of [
    { evaluations: 0 },
    { evaluations: 1 },
    { evaluations: 8, deadline: 0 },
    { evaluations: 8, signal: AbortSignal.abort() },
  ]) {
    expect(
      generateFunctionalCandidatesV2(
        ir,
        { search: { seed: 1, ...search } },
        [],
      ),
    ).toEqual([]);
  }
  const seeds = generateFunctionalCandidatesV2(ir, options, []);
  expect(generateFunctionalCandidatesV2(ir, options, [], seeds)).toEqual([]);
});
it("shortens a shared input fork without adding bends or crossings", () => {
  const doc = parallel(false, 2, true);
  const plan = planAutoLayout(doc, resolver, { ...options, engine: "v2" });
  expect(
    plan.diagnostics.filter(
      (d) => d.severity === "error" || d.code === "AUTO_LAYOUT_V2_FALLBACK",
    ),
  ).toEqual([]);
  const tx = replayEdits(doc, resolver, plan.edits);
  if (!tx.ok) throw Error("preview failed");
  expect(checkGate0Integrity(doc, tx.document, resolver).reasons).toEqual([]);
  const { details } = computeEnergyV2(tx.document, resolver);
  expect(details.crossings).toBe(0);
  expect(details.visibleCorners).toBeLessThanOrEqual(2);
  // The same search on the original seed pool needed 110 units.
  expect(details.wireLength).toBeLessThan(110);
});
it("skips pinned drawings and caps small budgets", () => {
  const ir = branches();
  const instances = new Map(ir.instances);
  const first = instances.get("n0_0")!;
  instances.set(first.id, { ...first, fixed: true });
  expect(
    generateFunctionalCandidatesV2({ ...ir, instances }, options, []),
  ).toEqual([]);
  const limited = generateFunctionalCandidatesV2(
    ir,
    { search: { seed: 1, evaluations: 2 } },
    [],
  );
  expect(limited.length).toBe(1);
});

it("reserves deadline time for ordinary routing before generating optional placements", () => {
  const route = vi.spyOn(router, "routeLayoutV2");
  const generate = vi.spyOn(functional, "generateFunctionalCandidatesV2");
  try {
    planAutoLayout(parallel(false, 2, true), resolver, {
      engine: "v2",
      search: { ...options.search, deadline: Date.now() + 60000 },
    });
    expect(generate).toHaveBeenCalledTimes(1);
    expect(route).toHaveBeenCalledBefore(generate);
  } finally {
    route.mockRestore();
    generate.mockRestore();
  }
});

it("seats the shared supply on the translated differential pair axis", () => {
  const doc = circuit(
    {
      in1: "inverter",
      l: "nmos",
      r: "nmos",
      p: "pmos",
      q: "pmos",
      supply: "vdd-port",
      g: "ground",
      tail: "current-source",
    },
    {
      vin: ["in1.A"],
      a: ["in1.Y", "l.G"],
      b: ["r.G"],
      L: ["l.D", "p.D", "p.G", "q.G"],
      R: ["r.D", "q.D"],
      VDD: ["p.S", "q.S", "supply.P"],
      GND: ["g.0", "tail.-"],
      tail: ["l.S", "r.S", "tail.+"],
    },
  );
  const ir = compileCircuitV2(doc, resolver, options);
  if ("error" in ir) throw Error(ir.error.message);
  expect(ir.stages).toHaveLength(2);
  const pair = ir.stages.findIndex((s) => s.symmetry);
  expect(pair).toBeGreaterThanOrEqual(0);
  const state = buildInitialState(ir, "flow");
  state.stageOrder = [1 - pair, pair];
  state.bandCount = 2;
  state.bandSplitStageIndex = 1;
  const { placements } = realizeCoordinatesV2(
    ir,
    state,
    findGainStagesV2(ir),
    [],
    "functional",
  );
  const x = (id: string) => {
    const p = placements.get(id);
    if (!p) throw Error(id);
    return p.position.x;
  };
  expect(x("supply")).toBe((x("p") + x("q")) / 2);
  expect(x("supply")).toBe(x("tail"));
  // Split the same logical signal at the row boundary. Neither base net
  // has terminals on both rows by itself.
  const link = ir.nets.get("a");
  if (!link) throw Error("missing a");
  const nets = new Map(ir.nets);
  nets.set("a", {
    ...link,
    terminals: link.terminals.filter((t) => t.instanceId === "in1"),
  });
  nets.set("fragment", {
    ...link,
    netId: "fragment",
    terminals: link.terminals.filter((t) => t.instanceId !== "in1"),
  });
  const split = realizeCoordinatesV2(
    { ...ir, nets },
    state,
    findGainStagesV2(ir),
    [],
    "functional",
  );
  for (const id of ["l", "r", "tail", "supply"])
    expect(split.placements.get(id)?.position.x).toBe(x(id));
});

it("passes the generation cutoff to pin alignment and discards an overrun", () => {
  const ir = branches();
  const search = { ...options.search, deadline: 1000 };
  const now = vi.spyOn(Date, "now").mockReturnValue(919);
  const polish = vi
    .spyOn(pinAlignment, "polishPinAlignmentV2")
    .mockImplementation((_ir, seed, canPolish) => {
      expect(canPolish()).toBe(true);
      now.mockReturnValue(920);
      expect(canPolish()).toBe(false);
      return seed;
    });
  try {
    expect(generateFunctionalCandidatesV2(ir, { search }, [])).toEqual([]);
    expect(polish).toHaveBeenCalledTimes(1);
    expect(search.deadline).toBe(1000);
  } finally {
    polish.mockRestore();
    now.mockRestore();
  }
});

it("interrupts real pin alignment between placement trials", () => {
  const doc = circuit(
    { a: "resistor", b: "resistor", c: "resistor", d: "resistor" },
    { one: ["a.2", "b.1"], two: ["b.2", "c.1"], three: ["c.2", "d.1"] },
  );
  const ir = compileCircuitV2(doc, resolver, options);
  if ("error" in ir) throw Error(ir.error.message);
  const seed: PlacementCandidateV2 = {
    tag: "staggered",
    proxyEnergy: 0,
    addedMarkers: [],
    reservedLabelBoxes: [],
    placements: new Map(
      doc.instances.map(({ id }, i) => [
        id,
        {
          position: { x: 300 * i, y: 100 * (i % 2) },
          rotation: 0,
          mirror: "none",
        },
      ]),
    ),
  };
  const now = vi.spyOn(Date, "now").mockReturnValue(919);
  const score = scoring.scorePlacementProxyV2;
  const trials = vi
    .spyOn(scoring, "scorePlacementProxyV2")
    .mockImplementation((...args) => {
      now.mockReturnValue(920);
      return score(...args);
    });
  try {
    const [winner] = pinAlignment.selectPlacementFinalistsV2(ir, [seed], 1, {
      ...options.search,
      deadline: 920,
    });
    expect(trials).toHaveBeenCalledTimes(1);
    expect(winner).toBe(seed);
  } finally {
    trials.mockRestore();
    now.mockRestore();
  }
});

it("excludes dense nets from timed optional coordinate work", () => {
  const ir = branches();
  const nets = new Map(ir.nets);
  const first = Array.from(nets.values())[0];
  if (!first) throw Error("missing signal");
  nets.set(first.netId, {
    ...first,
    terminals: Array.from({ length: 17 }, () => first.terminals).flat(),
  });
  const timed = { search: { ...options.search, deadline: Date.now() + 60000 } };
  expect(generateFunctionalCandidatesV2(ir, timed, []).length).toBeGreaterThan(
    0,
  );
  expect(generateFunctionalCandidatesV2({ ...ir, nets }, timed, [])).toEqual(
    [],
  );
});

it("keeps the distinct seed if a retry already tried the preferred one", () => {
  const ir = branches();
  const pool = generateFunctionalCandidatesV2(ir, options, []);
  expect(pool.length).toBe(2);
  const [first, second] = pool;
  if (!first || !second) throw Error("missing candidate");
  const retry = { ...first, tag: "retry", proxyEnergy: second.proxyEnergy };
  const choices = generateFunctionalCandidatesV2(
    ir,
    { search: { seed: 1, evaluations: 2 } },
    [],
    [retry],
  );
  expect(choices).toEqual([second]);
});
