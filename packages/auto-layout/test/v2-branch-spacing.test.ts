import { createEmptyProject } from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { expect, it, vi } from "vitest";
import * as layoutSearch from "../src/v2/topology-search.js";
import { finishIntentV2, prepareIntentV2 } from "../src/v2/topology.js";
import { emitAndPolishLayoutV2 } from "../src/v2/label-and-emit.js";
import { checkGate0Integrity } from "../src/index.js";
import { replayEdits } from "../src/transaction.js";
import { placement } from "../src/geometry.js";
import { initialTracks } from "../src/v2/intent-tracks.js";
import {
  initialBranchPaths,
  branchSpacing,
  companionRows,
} from "../src/v2/intent-spacing.js";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import { branchPlacements } from "../src/v2/intent-shifts.js";
import { measure } from "../src/v2/topology-cost.js";
import { initialLayouts } from "../src/v2/topology-search.js";
import { functionalRelations } from "../src/v2/functional-relations.js";
import { branchChoices } from "../src/v2/intent-choices.js";
import {
  branchClearance,
  clearanceChange,
} from "../src/v2/intent-clearance.js";
import { routeLayoutV2 } from "../src/v2/pathfinder-router.js";
import {
  type Graph,
  connect,
  graphParts,
  guideGraph,
  feedback,
} from "../src/v2/topology-graph.js";
import type { PlacementCandidateV2 } from "../src/v2/types.js";
import { circuit } from "./document-fixture.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("branch", "Branch"),
  builtInSymbols,
);
const options = { search: { seed: 42, evaluations: 4 } };

function bank(shared = true, extra = false) {
  const doc = circuit(
    {
      up: "pmos",
      drive: "nmos",
      out: "pmos",
      supply: "vdd-port",
      ground: "ground",
      ...(extra ? { tap: "nmos" } : {}),
    },
    {
      top: ["up.S", "out.S", "supply.P"],
      reference: [
        "up.D",
        "drive.D",
        "up.G",
        ...(shared ? ["out.G"] : []),
        ...(extra ? ["tap.D"] : []),
      ],
      ...(shared ? {} : { external: ["out.G"] }),
      output: ["out.D"],
      input: ["drive.G", ...(extra ? ["tap.G"] : [])],
      ...(extra ? { base: ["tap.S"] } : {}),
      low: ["ground.0", "drive.S"],
    },
  );
  const ir = compileCircuitV2(doc, resolver, options);
  if ("error" in ir) throw new Error(ir.error.message);
  function seed(y = 160, x = 200, dx = 0, dy = 0): PlacementCandidateV2 {
    return {
      tag: "start",
      addedMarkers: [],
      reservedLabelBoxes: [],
      proxyEnergy: 0,
      placements: new Map([
        ["up", placement(100 + dx, 100 + dy)],
        ["drive", placement(100 + dx, y + dy)],
        ["out", placement(x + dx, 100 + dy, "horizontal")],
        ["supply", placement(110 + dx, 30 + dy)],
        ["ground", placement(110 + dx, y + 60 + dy)],
        ...(extra ? [["tap", placement(x + 120 + dx, y + dy)] as const] : []),
      ]),
    };
  }
  const graph = (...coords: Parameters<typeof seed>) => {
    const p = graphParts(ir, seed(...coords).placements);
    if (!p) throw new Error("Missing part");
    const g = connect(ir, p, []);
    if (!g) throw new Error("Missing graph");
    return g;
  };
  const paths = initialBranchPaths(ir, initialTracks(ir, [seed()], options), [
    seed(),
  ]);
  return { ir, graph, seed, paths };
}

it("separates the two driven columns and keeps the reference branch local after translation", () => {
  const { ir, graph, paths } = bank();
  const keeps = branchSpacing(ir, paths, graph()).keeps;
  expect(keeps(graph(160, 200, 120, -40))).toBe(true);
  expect(keeps(graph(160, 160))).toBe(true);
  expect(keeps(graph(160, 140))).toBe(false);
  expect(keeps(graph(310))).toBe(false);
  expect(keeps(graph(150))).toBe(false);
});

it("checks separate drops and reference pitch when their devices first line up", () => {
  const { ir, paths, seed, graph } = bank();
  const placements = new Map(seed().placements);
  placements.set("out", placement(200, 120, "horizontal"));
  placements.set("drive", placement(120, 160));
  const parts = graphParts(ir, placements);
  const staggered = parts && connect(ir, parts, []);
  if (!staggered) throw Error("Missing staggered bank");
  const limits = branchSpacing(ir, paths, staggered);
  for (const [next, allowed] of [
    [staggered, true],
    [graph(160, 150), false], // Drops three grid steps apart.
    [graph(150, 160), false], // Drains one step apart.
    [graph(210, 160), false], // Drains seven steps apart.
    [graph(160, 160), true],
    [graph(200, 160), true],
  ] as const) {
    expect(limits.keeps(next)).toBe(allowed);
    expect(limits.projection(next.parts)).toBe(allowed);
  }
});

it.each([
  [160, true],
  [210, false],
] as const)(
  "reuses a verified drawing at y=%i with the spacing decision for each start",
  (y, allowed) => {
    const { ir, seed, paths } = bank();
    const stop = () => false;
    const baseline = seed(160, 320);
    const guide = routeLayoutV2(ir, baseline, resolver, options);
    // Both save wire. The second lengthens the reference from two
    // to seven steps and must not advance the spacing pass or retry.
    const trial = routeLayoutV2(ir, seed(y, 240), resolver, options);
    const emit = (v: typeof guide) =>
      emitAndPolishLayoutV2(ir, v, resolver, options);
    const first = emit(guide);
    if (!first?.gate0.ok) throw Error("Missing reference drawing");
    const original = { final: first.finalDocument, result: first.result };
    const old = feedback(ir, baseline, original.final, resolver, stop);
    const next = emit(trial);
    if (!old || !next?.gate0.ok) throw Error("Missing trial");
    const g = feedback(ir, baseline, next.finalDocument, resolver, stop);
    if (!g) throw Error("Missing graph");
    expect(branchSpacing(ir, paths, old).keeps(g)).toBe(allowed);
    const responses: boolean[] = [];
    const search = vi
      .spyOn(layoutSearch, "initialLayouts")
      .mockImplementation(function* (...args): layoutSearch.LayoutSearch {
        const goal = args[6];
        if (
          typeof goal === "object" &&
          (goal.goal === "supplies" || goal.goal === "spacing")
        )
          responses.push(yield trial);
      });
    const emitted = vi.fn(emit);
    try {
      finishIntentV2(
        ir,
        guide,
        { columns: [], layouts: [], paths },
        original,
        resolver,
        options,
        emitted,
        (o) => ({ final: o.finalDocument, result: o.result }),
        stop,
      );
      expect(responses).toEqual(allowed ? [true, true] : [true, false, false]);
      expect(emitted).toHaveBeenCalledTimes(1);
    } finally {
      search.mockRestore();
    }
  },
);

it.each([
  [false, false],
  [true, false],
  [false, true],
  [true, true],
] as const)(
  "stops at the first verified branch repair (cancel=%s, intermediate winner=%s)",
  (cancel, intermediate) => {
    const { ir, seed, paths } = bank();
    const route = (y: number, x: number) =>
      routeLayoutV2(ir, seed(y, x), resolver, options);
    const guide = route(160, 320);
    // The ordinary winner stretches a two-step interval to seven.
    // Two valid alternatives remain, each shorter than the original.
    const intact = route(160, 300);
    const long = route(210, 240);
    const repair = route(160, 240);
    const later = route(160, 220);
    const emit = (v: typeof guide) =>
      emitAndPolishLayoutV2(ir, v, resolver, options);
    const start = emit(guide);
    const fixed = emit(repair);
    if (!start?.gate0.ok || !fixed?.gate0.ok) throw Error("Missing drawing");
    const original = { final: start.finalDocument, result: start.result };
    let runs = 0;
    let resumed = false;
    let restartX: number | undefined;
    const search = vi
      .spyOn(layoutSearch, "initialLayouts")
      .mockImplementation(function* (...args): layoutSearch.LayoutSearch {
        const goal = args[6];
        if (typeof goal !== "object" || goal.goal !== "supplies") return;
        if (++runs === 1) {
          // An intermediate winner preserves the interval but is
          // too long to displace the eventual provisional drawing.
          if (intermediate) yield intact;
          yield long;
          return;
        }
        restartX = args[1].parts.get("out")?.at.position.x;
        yield long; // Same rejected interval, already scored by the first pass.
        yield repair;
        resumed = true;
        yield later;
      });
    const emitted = vi.fn(emit);
    try {
      const chosen = finishIntentV2(
        ir,
        guide,
        { columns: [], layouts: [], paths },
        original,
        resolver,
        options,
        emitted,
        (o) => ({ final: o.finalDocument, result: o.result }),
        () => cancel && resumed,
      );
      expect(runs).toBe(2);
      expect(resumed).toBe(false);
      expect(restartX).toBe(intermediate ? 300 : 320);
      expect(emitted.mock.calls.map(([v]) => v)).toEqual(
        intermediate ? [intact, long, repair] : [long, repair],
      );
      expect(chosen.final).toEqual(fixed.finalDocument);
      const tx = replayEdits(ir.source, resolver, chosen.result.edits);
      if (!tx.ok) throw Error("Cannot replay repaired reference");
      expect(
        checkGate0Integrity(ir.presentedSource, tx.document, resolver).ok,
      ).toBe(true);
    } finally {
      search.mockRestore();
    }
  },
);

it("checks the original reference interval before spending a spacing trial", () => {
  const { ir, seed, paths } = bank();
  const stop = () => false;
  const start = seed(160, 320);
  function drawing(at: PlacementCandidateV2) {
    const routed = routeLayoutV2(ir, at, resolver, options);
    const sheet = emitAndPolishLayoutV2(ir, routed, resolver, options);
    const graph =
      sheet?.gate0.ok &&
      feedback(ir, start, sheet.finalDocument, resolver, stop);
    if (!graph) throw Error("Missing projection basis");
    return graph;
  }
  const original = drawing(start);
  // The track start saved wire but stretched the reference. Shortening
  // another branch cannot by itself make this seven-step gap eligible.
  const current = drawing(seed(210, 290));
  const related = functionalRelations(ir, original, resolver, stop, "intent");
  if (!related) throw Error("Missing branch relationship");
  const projection = branchSpacing(ir, paths, original).projection;
  expect(projection(current.parts)).toBe(false);
  const trials = (fitsOriginal: typeof projection) => {
    const goal = {
      goal: "spacing" as const,
      paths,
      related,
      savedTurn: false,
      fitsOriginal,
    };
    return initialLayouts(ir, current, start, resolver, stop, undefined, goal);
  };
  const loose = trials(() => true).next();
  if (loose.done) throw Error("Expected a provisional placement");
  const parts = graphParts(ir, loose.value.candidate.placements);
  expect(parts && projection(parts)).toBe(false);
  const checked = trials(projection);
  let step = checked.next();
  while (!step.done) {
    const projected = graphParts(ir, step.value.candidate.placements);
    expect(projected && projection(projected)).toBe(true);
    step = checked.next(false);
  }
});

it.each(["supplies", "contacts", "junctions", "approaches"] as const)(
  "retries %s if final refinement is what stretches the reference",
  (source) => {
    const { ir, seed, paths } = bank();
    const route = (y: number, x: number) =>
      routeLayoutV2(ir, seed(y, x), resolver, options);
    const guide = route(160, 320);
    const intact = route(160, 300);
    const stretched = route(210, 240);
    const repair = route(160, 240);
    const emit = (v: typeof guide) =>
      emitAndPolishLayoutV2(ir, v, resolver, options);
    const draw = (v: typeof guide) => {
      const outcome = emit(v);
      if (!outcome?.gate0.ok) throw Error("Missing refinement fixture");
      return { final: outcome.finalDocument, result: outcome.result };
    };
    const tracks = initialTracks(ir, [seed(160, 320)], options);
    let recovery = false;
    const retried: string[] = [];
    const search = vi
      .spyOn(layoutSearch, "initialLayouts")
      .mockImplementation(function* (...args): layoutSearch.LayoutSearch {
        const goal = args[6];
        if (typeof goal !== "object") return;
        if (goal.goal === "spacing") {
          recovery = true;
          return;
        }
        if (goal.goal !== "supplies" && goal.goal !== "tracks") return;
        const name = goal.goal === "supplies" ? goal.goal : goal.start.target;
        if (!recovery) {
          if (name === source) yield intact;
          return;
        }
        retried.push(name);
        expect(args[1].parts.get("out")?.at.position.x).toBe(300);
        if (name === source) yield repair;
      });
    try {
      const chosen = finishIntentV2(
        ir,
        guide,
        { columns: [], layouts: [], paths, tracks },
        draw(guide),
        resolver,
        options,
        emit,
        () => draw(stretched),
        () => false,
      );
      expect(retried).toEqual([source]);
      expect(chosen.final).toEqual(draw(repair).final);
    } finally {
      search.mockRestore();
    }
  },
);

it("accepts an existing narrow gap and a long span and permits recovery", () => {
  const { ir, graph, paths } = bank();
  const keeps = branchSpacing(ir, paths, graph(260, 150)).keeps;
  expect(keeps(graph(260, 150))).toBe(true);
  expect(keeps(graph(160, 240))).toBe(true);
  expect(keeps(graph(260, 140))).toBe(false);
  expect(keeps(graph(280, 210))).toBe(false);
});

it("measures recovery against a row even if the original reference was already long", () => {
  const { ir, graph, paths } = bank();
  // The drain pins are four grids closer than the two device centres.
  const spaced = (gap: number) => graph(140 + gap * ir.grid);
  const span = branchSpacing(ir, paths, spaced(18));
  expect(span.recoversRow(spaced(18), spaced(5))).toBe(true);
  expect(span.recoversRow(spaced(18), spaced(12))).toBe(true);
  expect(span.recoversRow(spaced(12), spaced(6))).toBe(true);
  expect(span.recoversRow(spaced(11), spaced(2))).toBe(false);
  expect(span.recoversRow(spaced(18), spaced(13))).toBe(false);
  expect(span.keeps(spaced(19))).toBe(false);
  expect(span.improves(spaced(6))).toBe(true);
  expect(span.improves(spaced(6), "widen")).toBe(false);
  const narrow = branchSpacing(ir, paths, spaced(1));
  expect(narrow.improves(spaced(2), "widen")).toBe(true);
});

it("reuses failed track offers only for the same graph and keeps the trial order", () => {
  const { ir, seed } = bank();
  const rejected = new WeakMap<Graph, Set<string>>();
  for (const y of [160, 220]) {
    const start = seed(y);
    const g = guideGraph(ir, routeLayoutV2(ir, start, resolver, options));
    const stop = () => false;
    if (!g) throw Error("Missing signal graph");
    const related = functionalRelations(ir, g, resolver, stop, "intent");
    if (!related) throw Error("Missing signal relationships");
    const tracks = initialTracks(ir, [start], options);
    expect(rejected.has(g)).toBe(false);
    const first = (
      target: "contacts" | "junctions" | "approaches",
      reuse: boolean,
    ) => {
      const trials = initialLayouts(ir, g, start, resolver, stop, undefined, {
        goal: "tracks",
        start: { tracks, target },
        related,
        ...(reuse ? { rejected } : {}),
      });
      return trials.next().value;
    };
    for (const target of [
      "contacts",
      "junctions",
      "approaches",
      "contacts",
    ] as const) {
      const expected = first(target, false);
      expect(expected).toBeDefined();
      expect(first(target, true)).toEqual(expected);
      expect(rejected.get(g)?.size).toBeGreaterThan(0);
    }
  }
});

function crossedReference() {
  // The diode and mirror share a gate below an unrelated control
  // bus. Moving the reference above the bus can remove the crossing,
  // but the shared gate then has one additional turn.
  const doc = circuit(
    { up: "pmos", diode: "nmos", mirror: "nmos", left: "pmos", right: "nmos" },
    {
      ref: ["up.D", "diode.D", "diode.G", "mirror.G"],
      line: ["left.G", "right.G", "up.G"],
    },
  );
  const ir = compileCircuitV2(doc, resolver, options);
  if ("error" in ir) throw Error(ir.error.message);
  const seed: PlacementCandidateV2 = {
    tag: "reference",
    addedMarkers: [],
    reservedLabelBoxes: [],
    proxyEnergy: 0,
    placements: new Map([
      ["up", placement(100, 100)],
      ["diode", placement(100, 340)],
      ["mirror", placement(0, 340, "horizontal")],
      ["left", placement(-90, 260, "horizontal")],
      ["right", placement(310, 260)],
    ]),
  };
  const stop = () => false;
  const paths = initialBranchPaths(ir, initialTracks(ir, [seed], options), [
    seed,
  ]);
  const emit = (layout: ReturnType<typeof routeLayoutV2>) => {
    const e = emitAndPolishLayoutV2(ir, layout, resolver, options);
    if (!e?.gate0.ok) throw Error("Missing reference layout");
    const tx = replayEdits(doc, resolver, e.result.edits);
    if (!tx.ok) throw Error("Failed to replay the reference layout");
    const graph = feedback(ir, seed, tx.document, resolver, stop);
    if (!graph) throw Error("Missing reference graph");
    return {
      ...measure(ir, graph),
      drawing: { final: tx.document, result: e.result },
    };
  };
  const prior = emit(routeLayoutV2(ir, seed, resolver, options));

  const related = functionalRelations(
    ir,
    prior.graph,
    resolver,
    stop,
    "intent",
  );
  if (!related) throw Error("Missing placement relationships");
  const first = (savedTurn: boolean) => {
    const objective = {
      goal: "spacing" as const,
      paths,
      related,
      savedTurn,
      fitsOriginal: branchSpacing(ir, paths, prior.graph).projection,
    };
    const result = initialLayouts(
      ir,
      prior.graph,
      seed,
      resolver,
      stop,
      undefined,
      objective,
    ).next();
    if (result.done) throw Error("No spacing proposal");
    return emit(result.value);
  };
  const displaced = new Map(seed.placements);
  displaced.set("up", placement(140, 100));
  const guide = routeLayoutV2(
    ir,
    { ...seed, placements: displaced },
    resolver,
    options,
  );
  return { ir, paths, stop, emit, guide, prior, first };
}

it("measures a recovered row on the column aligned by a track start", () => {
  const { ir, paths, stop, emit, guide, prior, first } = crossedReference();
  const original = emit(guide);
  const recovered = first(true);
  // The middle drawing has a new long column. Its saved turns let
  // the spacing pass shorten that column and remove a crossing.
  expect(
    [original, prior, recovered].map((t) => [t.crossings, t.bends]),
  ).toEqual([
    [1, 6],
    [1, 3],
    [0, 4],
  ]);
  const choices = branchChoices(
    ir,
    paths,
    original.drawing,
    original.graph,
    resolver,
  );
  expect(choices.record(recovered.drawing, recovered.graph)).toBe(true);
  expect(
    choices.choose(prior.drawing, prior.graph, stop) === recovered.drawing,
  ).toBe(true);
});

it("uses a saved corner to recover a full reference row and avoid a crossing", () => {
  const { ir, paths, prior, first } = crossedReference();
  expect([prior.crossings, prior.bends]).toEqual([1, 3]);
  const limited = first(false);
  expect(limited.bends).toBeLessThanOrEqual(prior.bends);
  const saved = first(true);
  expect([saved.crossings, saved.bends]).toEqual([0, 4]);
  expect(
    branchSpacing(ir, paths, prior.graph).recoversRow(prior.graph, saved.graph),
  ).toBe(true);
});

function twoColumns(
  doc: ReturnType<typeof circuit>,
  placements: PlacementCandidateV2["placements"],
) {
  const ir = compileCircuitV2(doc, resolver, options);
  if ("error" in ir) throw Error(ir.error.message);
  const seed: PlacementCandidateV2 = {
    tag: "straight",
    addedMarkers: [],
    reservedLabelBoxes: [],
    proxyEnergy: 0,
    placements,
  };
  const guide = routeLayoutV2(ir, seed, resolver, options);
  const stop = () => false;
  const tracks = initialTracks(ir, [seed], options);
  const paths = initialBranchPaths(ir, tracks, [seed]);
  const emit = (layout: typeof guide) =>
    emitAndPolishLayoutV2(ir, layout, resolver, options);
  const emitted = emit(guide);
  if (!emitted?.gate0.ok) throw Error("Missing column input");
  const original = { final: emitted.finalDocument, result: emitted.result };
  return { doc, ir, seed, guide, tracks, paths, emit, original, stop };
}

function drainPair(x: number, y: number, lower = x) {
  return twoColumns(
    circuit(
      { a: "pmos", b: "nmos", c: "pmos", d: "nmos" },
      { left: ["a.D", "b.D"], right: ["c.D", "d.D"] },
    ),
    new Map([
      ["a", placement(100, 100)],
      ["b", placement(100, 300)],
      ["c", placement(x, y, "horizontal")],
      ["d", placement(lower, y + 200, "horizontal")],
    ]),
  );
}

function passiveColumns(x: number, y: number) {
  return twoColumns(
    circuit(
      { a: "resistor", b: "resistor", c: "resistor", d: "resistor" },
      { left: ["a.2", "b.1"], right: ["c.2", "d.1"] },
    ),
    new Map([
      ["a", placement(100, 100)],
      ["b", placement(100, 300)],
      ["c", placement(x, y)],
      ["d", placement(x, y + 200)],
    ]),
  );
}

// A failed projection can use up a standalone position before the
// two capacitor ends get a chance to shift apart. Both columns keep
// their original length in a pure clearance move.
function capacitiveEnds(x: number, y: number) {
  return twoColumns(
    circuit(
      { a: "resistor", b: "capacitor", c: "capacitor", d: "resistor" },
      { left: ["a.2", "b.1"], right: ["c.2", "d.1"] },
    ),
    new Map([
      ["a", placement(100, 100)],
      ["b", placement(100, 220)],
      ["c", placement(x, y)],
      ["d", placement(x, y + 180)],
    ]),
  );
}

it("retries a pure clearance gain when the first batch cannot separate two ends", () => {
  // The shorter left column ends level with the top of the right lead.
  // Its first shifts compete for one landing. A sideways shift of a
  // single column preserves both lead lengths and frees the two ends.
  const { ir, seed, paths, stop, original } = twoColumns(
    circuit(
      { a: "pmos", b: "nmos", c: "pmos", d: "nmos" },
      { left: ["a.D", "b.D"], right: ["c.D", "d.D"] },
    ),
    new Map([
      ["a", placement(100, 100)],
      ["b", placement(100, 180)],
      ["c", placement(130, 140, "horizontal")],
      ["d", placement(130, 260, "horizontal")],
    ]),
  );
  const graph = feedback(ir, seed, original.final, resolver, stop);
  if (!graph) throw Error("Missing starting columns");
  const related = functionalRelations(ir, graph, resolver, stop, "intent");
  if (!related) throw Error("Missing placement relationships");
  const before = measure(ir, graph);
  expect(branchClearance(ir, before, stop).tips).toBe(1);
  const trial = initialLayouts(ir, graph, seed, resolver, stop, undefined, {
    goal: "spacing",
    paths,
    related,
    savedTurn: false,
    fitsOriginal: branchSpacing(ir, paths, graph).projection,
  }).next();
  if (trial.done) throw Error("No separate placement for the aligned ends");
  const next = guideGraph(ir, trial.value);
  if (!next) throw Error("Missing column retry");
  const after = measure(ir, next);
  expect([after.wire, after.bends, after.crossings]).toEqual([
    before.wire,
    0,
    0,
  ]);
  expect(branchClearance(ir, after, stop).tips).toBe(0);
});

it("rejects simpler drain paths that crowd a neighbouring branch", () => {
  const { ir, paths, original, seed, stop } = drainPair(160, 100, 200);
  const graph = (drawing: typeof original) => {
    const g = feedback(ir, seed, drawing.final, resolver, stop);
    if (!g) throw Error("Missing drain paths");
    return g;
  };
  const before = graph(original);
  const incumbent = measure(ir, before);
  expect(incumbent.bends).toBe(2);
  expect(branchClearance(ir, incumbent, stop).adjacent).toBe(0);
  // All three straighten the right branch. Only the last preserves
  // both distances to the left one.
  const choices = branchChoices(ir, paths, original, before, resolver);
  for (const x of [130, 140, 150]) {
    const { original: straight } = drainPair(x, 100);
    const next = graph(straight);
    const state = measure(ir, next);
    expect(state.bends).toBe(0);
    const space = branchClearance(ir, state, stop);
    expect([space.adjacent, space.close]).toEqual([
      x === 130 ? 160 : 0,
      x === 140 ? 160 : 0,
    ]);
    expect(choices.record(straight, next)).toBe(true);
    expect(choices.choose(original, before, stop)).toBe(
      x === 150 ? straight : original,
    );
  }
});

it.each([
  [140, 100, true, drainPair],
  [130, 260, true, drainPair],
  [140, 260, true, drainPair],
  [150, 100, false, drainPair],
  [150, 260, false, drainPair],
  [120, 100, true, passiveColumns],
  [130, 100, false, passiveColumns],
  [120, 270, false, passiveColumns],
] as const)(
  "offers lateral separation of independent columns at (%i,%i) only within reach",
  (x, y, expected, columns) => {
    const { ir, seed, paths, original, stop } = columns(x, y);
    const graph = feedback(ir, seed, original.final, resolver, stop);
    if (!graph) throw Error("Missing column graph");
    const proposals = [
      ...branchPlacements(ir, measure(ir, graph), paths, stop),
    ];
    if (!paths.length && !expected) expect(proposals).toHaveLength(0);
    const positions = graph.parts;
    function horizontal(id: string) {
      return proposals.some((move) =>
        move.some(
          (c) =>
            "id" in c &&
            c.id === id &&
            c.at.position.x !== positions.get(id)?.at.position.x,
        ),
      );
    }
    // A transverse move carries the whole column. Shortening a
    // vertical lead alone does not move it away from its neighbour.
    for (const id of ["a", "b", "c", "d"])
      expect(horizontal(id)).toBe(expected);
  },
);

// Two straight terminal connections. Where present, the transistor
// gates face outwards so the inside leads can run close together.
it.each([
  ["adjacent", 130, 100, drainPair],
  ["close", 140, 100, drainPair],
  ["tips", 130, 260, drainPair],
  ["closeTips", 140, 260, drainPair],
  ["close", 120, 100, passiveColumns],
  ["closeTips", 120, 260, passiveColumns],
  ["closeTips", 120, 180, capacitiveEnds],
] as const)(
  "improves %s clearance without a bend or a crossing at (%i,%i)",
  (metric, x, y, columns) => {
    const { doc, ir, seed, guide, tracks, paths, emit, original, stop } =
      columns(x, y);
    if (columns !== drainPair) expect(paths).toHaveLength(0);
    const analyze = (doc: typeof original.final) => {
      const graph = feedback(ir, seed, doc, resolver, stop);
      if (!graph) throw Error("Missing straight branch");
      const cost = measure(ir, graph);
      expect([cost.crossings, cost.bends]).toEqual([0, 0]);
      return branchClearance(ir, cost, stop);
    };
    const before = analyze(original.final);
    expect(before[metric]).toBeGreaterThan(0);
    const prepared = prepareIntentV2(
      ir,
      guide,
      resolver,
      options,
      stop,
      [],
      tracks,
      paths,
    );
    const best = finishIntentV2(
      ir,
      guide,
      prepared,
      original,
      resolver,
      options,
      emit,
      (o) => ({ final: o.finalDocument, result: o.result }),
      stop,
    );
    const tx = replayEdits(doc, resolver, best.result.edits);
    if (!tx.ok) throw Error("Cannot replay straight layout");
    expect(
      checkGate0Integrity(ir.presentedSource, tx.document, resolver).ok,
    ).toBe(true);
    const after = analyze(tx.document);
    expect(after[metric]).toBeLessThan(before[metric]);
    expect(after.adjacent).toBeLessThanOrEqual(before.adjacent);
  },
);

it("does not infer a common control from a shared supply", () => {
  const { ir, graph, paths } = bank(false);
  const keeps = branchSpacing(ir, paths, graph()).keeps;
  expect(keeps(graph(160, 140))).toBe(true);
  expect(keeps(graph(310))).toBe(true);
});
it("does not shorten an ambiguous multi-branch drain as a two-device reference", () => {
  const { ir, paths, graph } = bank(true, true);
  expect(branchSpacing(ir, paths, graph()).keeps(graph(320))).toBe(true);
});

it("offers both anchors on a translated primary layout with the return attached", () => {
  const { ir, paths, seed } = bank();
  const before = structuredClone(paths);
  const stop = () => false;
  const projected = routeLayoutV2(
    ir,
    seed(300, 240, 40, 20),
    resolver,
    options,
  );
  expect(projected.unroutedNets).toEqual([]);
  const g = guideGraph(ir, projected);
  if (!g) throw new Error("Missing projected branch");
  const state = measure(ir, g);
  const moves = [...branchPlacements(ir, state, paths, stop)];
  const pos = (m: (typeof moves)[number], id: string) => {
    const c = m.find((x) => "id" in x && x.id === id);
    return c && "id" in c ? c.at.position : undefined;
  };
  expect(
    moves.some(
      (m) => pos(m, "drive")?.y === 180 && pos(m, "ground")?.y === 240,
    ),
  ).toBe(true);
  expect(
    moves.some((m) => pos(m, "up")?.y === 260 && pos(m, "out")?.y === 260),
  ).toBe(true);
  expect([...branchPlacements(ir, state, paths, stop)]).toEqual(moves);
  expect([...branchPlacements(ir, state, paths, () => true)]).toEqual([]);
  expect(moves.every((m) => m.length <= 12)).toBe(true);
  expect(g.parts.get("drive")?.at.position.y).toBe(320);
  expect(paths).toEqual(before);
});

it("requires a continuous control through the taps before extending a column", () => {
  const doc = circuit(
    {
      up: "pmos",
      drive: "nmos",
      copy: "pmos",
      peer: "nmos",
      input: "port",
      supply: "vdd-port",
      ground: "ground",
    },
    {
      top: ["supply.P", "up.S", "copy.S"],
      bias: ["up.D", "up.G", "copy.G", "drive.D"],
      control: ["input.P", "drive.G", "peer.G"],
      zero: ["drive.S", "peer.S", "ground.0"],
      a: ["peer.D"],
      b: ["copy.D"],
    },
  );
  const ir = compileCircuitV2(doc, resolver, options);
  if ("error" in ir) throw new Error(ir.error.message);
  function seed(y: number): PlacementCandidateV2 {
    return {
      tag: "original",
      addedMarkers: [],
      reservedLabelBoxes: [],
      proxyEnergy: 0,
      placements: new Map([
        ["up", placement(100, 100)],
        ["drive", placement(120, y, "horizontal")],
        ["copy", placement(250, 100)],
        ["peer", placement(380, 340)],
        ["supply", placement(110, 20)],
        ["ground", placement(110, 420)],
        ["input", placement(230, 250)],
      ]),
    };
  }
  const paths = initialBranchPaths(
    ir,
    initialTracks(ir, [seed(160)], options),
    [seed(160)],
  );
  const graph = (y: number, detour = false) => {
    const p = graphParts(ir, seed(y).placements);
    const left = p?.get("drive")?.pins.get("G"),
      right = p?.get("peer")?.pins.get("G"),
      input = p?.get("input")?.pins.get("P");
    if (!p || !left || !right || !input) throw new Error("Missing control");
    const tap = { x: input.x, y: detour ? y + 30 : y };
    const line = (pin: typeof left) =>
      pin.y === tap.y ? [pin, tap] : [pin, { x: pin.x, y: tap.y }, tap];
    const g = connect(ir, p, [
      {
        netId: "control",
        junctions: [tap],
        octilinear: [],
        polylines: [line(left), line(right), [input, tap]],
      },
    ]);
    if (!g) throw new Error("Missing control tree");
    return g;
  };
  const limits = branchSpacing(ir, paths, graph(160));
  expect(limits.keeps(graph(340))).toBe(true);
  expect(limits.projection(graph(340).parts)).toBe(true);
  expect(limits.projection(graph(320).parts)).toBe(false);
  expect(limits.keeps(graph(340, true))).toBe(false);
  expect(limits.keeps(graph(320))).toBe(false);
  expect(branchSpacing(ir, paths, graph(340)).keeps(graph(340, true))).toBe(
    false,
  );
  expect(limits.recoversRow(graph(340, true), graph(160))).toBe(true);
});

it("keeps a dedicated interval for each starting pose before routing", () => {
  const { ir, seed } = bank();
  const primary = [seed(160, 140), seed(310, 260, -60, 40), seed(180, 340)];
  const paths = initialBranchPaths(
    ir,
    initialTracks(ir, primary, options),
    primary,
  );
  expect(paths.find((t) => t.axis === "y" && t.reference)?.spans).toEqual([
    2 * ir.grid,
    6 * ir.grid,
  ]);
  expect(paths.find((t) => t.axis === "x" && t.reference)?.spans).toEqual([
    4 * ir.grid,
    14 * ir.grid,
  ]);
});

it.each([false, true])(
  "counts real wire ends through collinear splits (vertical=%s)",
  (vertical) => {
    // The second run starts opposite the midpoint of the first, one
    // grid step away. A tap on the far side leaves that overlap intact.
    const space = (
      shape: "line" | "vertex" | "tap" | "fork" | "end" | "elbow",
      reverse: boolean,
      gap = 1,
      start = 8,
      end = 24,
    ) => {
      const doc = circuit(
        {
          a: "resistor",
          b: "resistor",
          c: "resistor",
          d: "resistor",
          e: "resistor",
        },
        {
          one: ["a.1", "b.1", ...(shape === "fork" ? ["e.1"] : [])],
          two: ["c.1", "d.1"],
        },
      );
      const ir = compileCircuitV2(doc, resolver, options);
      if ("error" in ir) throw Error(ir.error.message);
      const g = ir.grid;
      const place = (along: number, across = 0) =>
        vertical
          ? placement(g * across, g * along)
          : placement(g * along, g * across);
      const parts = graphParts(
        ir,
        new Map([
          ["a", place(0)],
          [
            "b",
            shape === "elbow" ? place(8, -8) : place(shape === "end" ? 8 : 16),
          ],
          ["c", place(start, gap)],
          ["d", place(end, gap)],
          ["e", place(8, -8)],
        ]),
      );
      const pin = (id: string) => {
        const p = parts?.get(id)?.pins.get("1");
        if (!p) throw Error("Missing wire end");
        return { x: p.x, y: p.y };
      };
      if (!parts) throw Error("Missing passive devices");
      const a = pin("a"),
        b = pin("b"),
        c = pin("c"),
        d = pin("d");
      const mid = { x: vertical ? a.x : c.x, y: vertical ? c.y : a.y };
      const split = shape === "fork" || shape === "tap";
      const runs = split
        ? [
            [a, mid],
            [mid, b],
          ]
        : [shape === "vertex" || shape === "elbow" ? [a, mid, b] : [a, b]];
      if (shape === "fork") runs.push([mid, pin("e")]);
      const first = {
        netId: "one",
        octilinear: [],
        junctions: split ? [mid] : [],
        polylines: runs,
      };
      const second = {
        netId: "two",
        octilinear: [],
        junctions: [],
        polylines: [[c, d]],
      };
      if (reverse)
        for (const line of [...runs, ...second.polylines]) line.reverse();
      const graph = connect(
        ir,
        parts,
        reverse ? [second, first] : [first, second],
      );
      if (!graph) throw Error("Missing parallel runs");
      return branchClearance(ir, measure(ir, graph), () => false);
    };
    for (const reverse of [false, true]) {
      const plain = space("line", reverse);
      expect(plain).toMatchObject({ tips: 0, adjacent: 80 });
      expect(space("end", reverse)).toMatchObject({ tips: 1, adjacent: 0 });
      expect(space("elbow", reverse)).toMatchObject({ tips: 1, adjacent: 0 });
      expect(space("fork", reverse)).toEqual(plain);
      expect(space("tap", reverse)).toEqual(plain);
      expect(space("vertex", reverse)).toEqual(plain);

      // End alignment and overlap are independent. The split at 8
      // still isn't a tip when the two runs end together at 16.
      for (const gap of [1, 2]) {
        const metric = gap === 1 ? "tips" : "closeTips";
        const single = space("line", reverse, gap, 8, 16);
        const staggered = space("line", reverse, gap, 4, 12);
        expect(single[metric]).toBe(1);
        expect(clearanceChange(staggered, single)).toBe("worse");
        expect(clearanceChange(single, staggered)).toBe("better");
        expect(space("line", reverse, gap, 0, 16)[metric]).toBe(2);
        expect(space("line", reverse, gap, 0, 8)[metric]).toBe(1);
        for (const split of ["vertex", "tap", "fork"] as const)
          expect(space(split, reverse, gap, 8, 16)).toEqual(single);
      }

      const adjacent = space("end", reverse);
      const close = space("end", reverse, 2);
      const clear = space("end", reverse, 3);
      expect(clearanceChange(clear, close)).toBe("worse");
      expect(clearanceChange(close, clear)).toBe("better");
      expect(clearanceChange(close, adjacent)).toBe("worse");
      expect(clearanceChange(adjacent, close)).toBe("better");
      for (const split of ["fork", "tap", "vertex"] as const)
        expect(space(split, reverse, 2)).toEqual(space("line", reverse, 2));
    }
  },
);

it("distinguishes consecutive forks from a harmless straight vertex", () => {
  const doc = circuit(
    { a: "resistor", b: "resistor", upper: "resistor", lower: "resistor" },
    { shared: ["a.1", "b.1", "upper.2", "lower.1"] },
  );
  const ir = compileCircuitV2(doc, resolver, options);
  if ("error" in ir) throw new Error(ir.error.message);
  const space = (n: number, split = false) => {
    const dx = n * ir.grid;
    const parts = graphParts(
      ir,
      new Map([
        ["a", placement(10, 90)],
        ["b", placement(240, 90)],
        ["upper", placement(100, 0)],
        ["lower", placement(100 + dx, 200)],
      ]),
    );
    if (!parts) throw Error("Missing passive branches");
    const pin = (id: string, name = "1") => {
      const p = parts?.get(id)?.pins.get(name);
      if (!p) throw Error("Missing contact");
      return p;
    };
    const a = pin("a"),
      b = pin("b"),
      upper = pin("upper", "2"),
      lower = pin("lower");
    const first = { x: upper.x, y: a.y },
      last = { x: lower.x, y: b.y };
    const vertex = { x: first.x + ir.grid, y: a.y };
    const graph = connect(ir, parts, [
      {
        netId: "shared",
        octilinear: [],
        junctions: split ? [first, vertex, last] : [first, last],
        polylines: [
          [a, first],
          [upper, first],
          ...(split
            ? [
                [first, vertex],
                [vertex, last],
              ]
            : [[first, last]]),
          [lower, last],
          [last, b],
        ],
      },
    ]);
    if (!graph) throw Error("Missing passive connection");
    return branchClearance(ir, measure(ir, graph), () => false);
  };
  expect(space(1).taps).toBe(1);
  expect(space(2).taps).toBe(0);
  expect(space(2, true).taps).toBe(0);
});

it("does not turn a compact direct mirror into a long bias bus", () => {
  const doc = circuit(
    { a: "nmos", b: "nmos", supply: "vdd-port", g: "ground" },
    {
      mirror: ["a.D", "a.G", "b.G"],
      output: ["b.D", "supply.P"],
      low: ["g.0", "a.S", "b.S"],
    },
  );
  const ir = compileCircuitV2(doc, resolver, options);
  if ("error" in ir) throw new Error(ir.error.message);
  const seed = (x: number): PlacementCandidateV2 => ({
    tag: "direct",
    addedMarkers: [],
    reservedLabelBoxes: [],
    proxyEnergy: 0,
    placements: new Map([
      ["a", placement(100, 100, "horizontal")],
      ["b", placement(x, 100)],
      ["supply", placement(x + 10, 40)],
      ["g", placement(90, 180)],
    ]),
  });
  const primary = [seed(180)];
  const paths = initialBranchPaths(
    ir,
    initialTracks(ir, primary, options),
    primary,
  );
  const graph = (x: number) => {
    const p = graphParts(ir, seed(x).placements);
    const a = p?.get("a")?.pins.get("G"),
      b = p?.get("b")?.pins.get("G");
    const ref = p?.get("a")?.pins.get("D");
    if (!p || !a || !b || !ref) throw Error("Missing mirror pins");
    const tap = { x: a.x + ir.grid, y: a.y };
    const g = connect(ir, p, [
      {
        netId: "mirror",
        octilinear: [],
        junctions: [tap],
        polylines: [
          [a, tap],
          [tap, b],
          [ref, { x: tap.x, y: ref.y }, tap],
        ],
      },
    ]);
    if (!g) throw Error("Missing mirror");
    return g;
  };
  expect(paths.some((p) => p.reference && p.axis === "x")).toBe(true);
  const clear = branchSpacing(ir, paths, graph(180));
  expect(clear.projection(graph(200).parts)).toBe(true);
  expect(clear.projection(graph(330).parts)).toBe(false);
  expect(clear.keeps(graph(200))).toBe(true);
  expect(clear.keeps(graph(330))).toBe(false);
  expect(branchSpacing(ir, paths, graph(330)).keeps(graph(330))).toBe(true);
});

it("keeps like-named controls on separate physical trees independent", () => {
  const doc = circuit(
    {
      a: "nmos",
      b: "nmos",
      seal: "resistor",
      sink: "resistor",
      supply: "vdd-port",
      g: "ground",
    },
    {
      left: ["a.D", "a.G", "seal.1"],
      right: ["b.G", "sink.1"],
      top: ["b.D", "supply.P", "seal.2"],
      low: ["g.0", "a.S", "b.S", "sink.2"],
    },
  );
  for (const netId of ["left", "right"]) {
    const id = "name-" + netId;
    doc.annotations.push({
      id,
      kind: "net-label",
      netId,
      binding: { kind: "net-name", netId },
      anchor: { kind: "free", position: { x: 100, y: 50 } },
      alignment: "middle",
      rotation: 0,
      locked: false,
    });
    doc.connectivityEvidence.push({
      id: "claim-" + netId,
      kind: "name-claim",
      netId,
      name: "bias",
      owner: { kind: "net-label", annotationId: id },
      scope: "local",
    });
  }
  const ir = compileCircuitV2(doc, resolver, options);
  if ("error" in ir) throw new Error(ir.error.message);
  const left = ir.nets.get("left"),
    right = ir.nets.get("right");
  if (!left || !right) throw new Error("Missing physical tree");
  expect(left.logicalNetId).toBe(right.logicalNetId);
  const seed: PlacementCandidateV2 = {
    tag: "two",
    addedMarkers: [],
    proxyEnergy: 0,
    reservedLabelBoxes: [],
    placements: new Map([
      ["seal", placement(60, 70)],
      ["sink", placement(260, 120)],
      ["a", placement(100, 100)],
      ["b", placement(200, 100)],
      ["supply", placement(210, 20)],
      ["g", placement(110, 190)],
    ]),
  };
  const tracks = initialTracks(ir, [seed], options);
  expect(new Set(tracks.map((t) => t.netId))).toEqual(
    new Set(["left", "right"]),
  );
  expect(initialBranchPaths(ir, tracks, [seed])).toEqual([]);
});

it("does not generate optional starts in fixed, quick, timed or cancelled searches", () => {
  const { ir, seed, paths } = bank();
  expect(paths.length).toBeGreaterThan(0);
  for (const opts of [
    { fixedInstanceIds: new Set(["up"]) },
    { search: { ...options.search, evaluations: 1 } },
    { search: { ...options.search, signal: AbortSignal.abort() } },
    { search: { ...options.search, deadline: Infinity } },
  ]) {
    expect(
      initialBranchPaths(ir, initialTracks(ir, [seed()], opts), [seed()]),
    ).toEqual([]);
  }
  expect(
    initialBranchPaths(ir, initialTracks(ir, [seed()], options), []),
  ).toEqual([]);
});

// Both polarities can source a matched bank. The neighbours on its two
// separate drains have independent controls. Their association is entirely
// through the two unambiguous series connections.
it.each([
  ["pmos", "nmos", "D", "G", "S"],
  ["nmos", "pmos", "D", "G", "S"],
  ["pnp", "npn", "C", "B", "E"],
  ["npn", "pnp", "C", "B", "E"],
] as const)(
  "keeps the paired %s branches aligned through independent %s legs",
  (driver, leg, drain, gate, source) => {
    function tier(ambiguous: boolean, stagger = 0, flip = false) {
      const pType = driver.startsWith("p");
      const doc = circuit(
        {
          first: driver,
          second: driver,
          l: leg,
          r: leg,
          high: "vdd-port",
          low: "ground",
          ...(ambiguous ? { third: leg } : {}),
        },
        {
          fixed: [
            "first." + source,
            "second." + source,
            pType ? "high.P" : "low.0",
          ],
          return: [
            "l." + source,
            "r." + source,
            pType ? "low.0" : "high.P",
            ...(ambiguous ? ["third." + source] : []),
          ],
          a: [
            "first." + drain,
            "first." + gate,
            "second." + gate,
            "l." + drain,
          ],
          b: [
            "second." + drain,
            "r." + drain,
            ...(ambiguous ? ["third." + drain] : []),
          ],
          left: ["l." + gate],
          right: ["r." + gate, ...(ambiguous ? ["third." + gate] : [])],
        },
      );
      const ir = compileCircuitV2(doc, resolver, options);
      if ("error" in ir) throw Error(ir.error.message);
      const x = flip ? 230 : 100,
        w = flip ? 100 : 230;
      const y = pType ? 100 : 220,
        v = 320 - y;
      const seed: PlacementCandidateV2 = {
        tag: "column",
        addedMarkers: [],
        reservedLabelBoxes: [],
        proxyEnergy: 0,
        placements: new Map([
          ["first", placement(x, y)],
          ["second", placement(w, y)],
          ["l", placement(x, v)],
          ["r", placement(w, v + stagger)],
          ["high", placement(110, 10)],
          ["low", placement(240, 310)],
          ...(ambiguous ? [["third", placement(400, v)] as const] : []),
        ]),
      };
      const paths = initialBranchPaths(ir, initialTracks(ir, [seed], options), [
        seed,
      ]);
      const parts = graphParts(ir, seed.placements);
      if (!parts) throw Error("Missing tier");
      const peers = [...companionRows(ir, paths, parts)];
      return peers.some(
        ([a, b]) => [a.id, b.id].includes("l") && [a.id, b.id].includes("r"),
      );
    }
    expect(tier(false)).toBe(true);
    expect(tier(false, 0, true)).toBe(true);
    expect(tier(true)).toBe(false);
    expect(tier(false, 10)).toBe(false);
  },
);
