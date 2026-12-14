import { createEmptyProject } from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import * as alignment from "../src/v2/placer-pin-alignment.js";
import { expect, it, vi } from "vitest";
import {
  checkGate0Integrity,
  computeEnergyV2,
  planAutoLayout,
} from "../src/index.js";
import { replayEdits } from "../src/transaction.js";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import {
  changedModulePitchV2,
  matchedModulesV2,
  moduleRowCandidatesV2,
} from "../src/v2/placer-module-layout.js";
import { circuit } from "./document-fixture.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("modules", "Modules"),
  builtInSymbols,
);
const options = { engine: "v2" as const, search: { seed: 1, evaluations: 8 } };

function differential(load = "pmos") {
  return circuit(
    {
      nl: "nmos",
      pl: load,
      nr: "nmos",
      pr: load,
      t: "current-source",
      g: "ground",
      v: "vdd-port",
    },
    {
      VDD: load === "pmos" ? ["pl.S", "pr.S", "v.P"] : ["pl.1", "pr.1", "v.P"],
      drainl:
        load === "pmos" ? ["pl.D", "nl.D", "pl.G", "pr.G"] : ["pl.2", "nl.D"],
      tail: ["nl.S", "nr.S", "t.+"],
      inputl: ["nl.G"],
      drainr: load === "pmos" ? ["pr.D", "nr.D"] : ["pr.2", "nr.D"],
      inputr: ["nr.G"],
      GND: ["t.-", "g.0"],
    },
  );
}
function route(load = "pmos") {
  const doc = differential(load);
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
  const position = (id: string) => {
    const at = tx.document.instances.find((i) => i.id === id)?.placement
      ?.position;
    if (!at) throw Error(id);
    return at;
  };
  return {
    doc,
    final: tx.document,
    position,
    metrics: computeEnergyV2(tx.document, resolver).details,
  };
}

it("moves both branches inward and closes the tail gap around the original supply axis", () => {
  const { position: p, metrics } = route();
  // The ordinary eight-trial drawing spans 140 units between inputs,
  // with an 80-unit tail pitch and 540 units of wire.
  const axis = p("v").x;
  expect(p("g").x).toBe(axis);
  expect(p("t").x).toBe(axis);
  for (const [left, right] of [
    ["nl", "nr"],
    ["pl", "pr"],
  ] as const) {
    expect(p(left).y).toBe(p(right).y);
    expect(axis - p(left).x).toBe(p(right).x - axis);
    expect(p(left).x).toBeLessThan(axis);
  }
  expect(p("nr").x - p("nl").x).toBeLessThan(140);
  expect(p("t").y - p("nl").y).toBeLessThan(80);
  expect(metrics.crossings).toBe(0);
  expect(metrics.visibleCorners).toBeLessThanOrEqual(6);
  expect(metrics.wireLength).toBeLessThan(540);
  expect(metrics.symmetryViolations).toBe(0);
  expect(metrics.brokenStacks).toBe(0);
});

it("packs a shared tail without requiring a current mirror load", () => {
  const { metrics, position: p } = route("resistor");
  expect(metrics.wireLength).toBeLessThan(320);
  expect(metrics.crossings).toBe(0);
  expect(p("t").x * 2).toBe(p("nl").x + p("nr").x);
  expect(p("pl").y).toBe(p("pr").y);
});

it("requires a consistent reflection in the actual winning drawing", () => {
  const { doc, final } = route();
  const ir = compileCircuitV2(doc, resolver, options);
  if ("error" in ir) throw Error(ir.error.message);
  const modules = matchedModulesV2(ir, final);
  expect(modules).toHaveLength(1);
  const changed = structuredClone(final);
  const right = changed.instances.find((i) => i.id === "nr")?.placement;
  if (!right) throw Error("missing branch");
  right.position.x += ir.grid;
  expect(matchedModulesV2(ir, changed)).toEqual([]);
  right.position.x -= ir.grid;
  right.position.y += ir.grid;
  expect(matchedModulesV2(ir, changed)).toEqual([]);
});
it("keeps optional row proposals paired, bounded, interruptible and separate from prior work", () => {
  const { doc, final } = route();
  const ir = compileCircuitV2(doc, resolver, options);
  if ("error" in ir) throw Error(ir.error.message);
  const modules = matchedModulesV2(ir, final);
  const before = structuredClone(final);
  const propose = (
    search: typeof options.search & { deadline?: number },
    stop = false,
  ) => moduleRowCandidatesV2(ir, final, { search }, modules, [], () => stop);
  expect(propose({ ...options.search, evaluations: 3 })).toEqual([]);
  expect(propose({ ...options.search, deadline: 0 })).toEqual([]);
  expect(propose(options.search, true)).toEqual([]);
  const candidates = propose(options.search);
  expect(candidates.length).toBeGreaterThan(0);
  expect(candidates.length).toBeLessThanOrEqual(2);
  expect(propose({ ...options.search, evaluations: 4 })).toHaveLength(1);
  for (const { placements } of candidates) {
    for (const module of modules)
      for (const [a, b] of module.pairs) {
        expect(placements.get(a)?.position.y).toBe(
          placements.get(b)?.position.y,
        );
      }
  }
  expect(final).toEqual(before);
});

function example() {
  const { doc, final } = route();
  const ir = compileCircuitV2(doc, resolver, options);
  if ("error" in ir) throw Error(ir.error.message);
  const [module] = matchedModulesV2(ir, final);
  if (!module) throw Error("missing module");
  return { ir, final, module };
}

it("keeps a completed row when the next probe would spend the routing reserve", () => {
  const { ir, final, module } = example();
  const clock = vi.spyOn(Date, "now").mockReturnValue(900);
  const move = alignment.translatePinAlignmentUnitV2;
  const trial = vi
    .spyOn(alignment, "translatePinAlignmentUnitV2")
    .mockImplementation((...args) => {
      const value = move(...args);
      if (value) clock.mockReturnValue(930);
      return value;
    });
  try {
    const seeds = moduleRowCandidatesV2(
      ir,
      final,
      { search: { ...options.search, deadline: 1000 } },
      [module],
      [],
      () => false,
    );
    expect(seeds).toHaveLength(1);
    expect(clock()).toBe(930);
  } finally {
    trial.mockRestore();
    clock.mockRestore();
  }
});
it("tries the nearest displacement across both row groups before trying a second pitch", () => {
  const { ir, final, module } = example();
  const axis = { ...module, pairs: [] };
  const pairs = { ...module, axis: [] };
  expect(axis.axis.length).toBeGreaterThan(0);
  const trial = vi.spyOn(alignment, "translatePinAlignmentUnitV2");
  try {
    moduleRowCandidatesV2(ir, final, options, [axis, pairs], [], () => false);
    const first = trial.mock.calls.slice(
      0,
      axis.axis.length + pairs.pairs.length,
    );
    expect(first.map((call) => call[2])).toEqual([
      ...axis.axis.map((id) => [id]),
      ...pairs.pairs,
    ]);
    expect(first.every((call) => call[4] === -ir.grid)).toBe(true);
    expect(trial.mock.calls.length).toBeLessThanOrEqual(96);
  } finally {
    trial.mockRestore();
  }
});
it("distinguishes a change inside the module from a whole-stage or unrelated move", () => {
  const { ir, final, module } = example();
  const moved = structuredClone(final);
  for (const { id, placement } of moved.instances)
    if (placement && module.members.has(id))
      placement.position.y += 2 * ir.grid;
  expect(changedModulePitchV2(module, final, moved)).toBe(false);
  const tail = moved.instances.find((i) => i.id === "t")?.placement;
  if (!tail) throw Error("missing tail");
  tail.position.y -= ir.grid;
  expect(changedModulePitchV2(module, final, moved)).toBe(true);
});

it.each(["nmos", "pmos"])(
  "contracts a %s module whose axis has no device or tap",
  (symbol) => {
    const doc = circuit(
      { nl: symbol, rl: "resistor", nr: symbol, rr: "resistor" },
      {
        v0l: ["nl.D", "rl.1"],
        v1: ["nl.S", "nr.S"],
        v2: ["nl.G", "nr.G"],
        feed: ["rl.2", "rr.2"],
        v0r: ["nr.D", "rr.1"],
      },
    );
    const plan = planAutoLayout(doc, resolver, options);
    expect(
      plan.diagnostics.filter(
        (d) => d.severity === "error" || d.code === "AUTO_LAYOUT_V2_FALLBACK",
      ),
    ).toEqual([]);
    const tx = replayEdits(doc, resolver, plan.edits);
    if (!tx.ok) throw Error("transaction failed");
    expect(checkGate0Integrity(doc, tx.document, resolver).reasons).toEqual([]);
    const x = (id: string) => {
      const at = tx.document.instances.find((i) => i.id === id)?.placement;
      if (!at) throw Error(id);
      return at.position.x;
    };
    expect(x("nl") + x("nr")).toBe(x("rl") + x("rr"));
    const { details } = computeEnergyV2(tx.document, resolver);
    expect(details.crossings).toBe(0);
    expect(details.visibleCorners).toBeLessThanOrEqual(12);
    // Treating the nearest pin as the margin leaves a 400-unit drawing.
    expect(details.wireLength).toBeLessThan(400);
  },
);
