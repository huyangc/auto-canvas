import { createEmptyProject } from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { expect, it, vi } from "vitest";
import * as readings from "../src/drawing-guards.js";
import { placement } from "../src/geometry.js";
import * as branches from "../src/v2/functional-branches.js";
import { functionalRelations } from "../src/v2/functional-relations.js";
import * as signals from "../src/v2/intent-signal.js";
import { emitAndPolishLayoutV2 } from "../src/v2/label-and-emit.js";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import { routeLayoutV2 } from "../src/v2/pathfinder-router.js";
import {
  bestRoutedDrawingV2,
  improveRouteSpanV2,
  spanAlternativesV2,
} from "../src/v2/route-span.js";
import * as costs from "../src/v2/topology-cost.js";
import { nearby, segment, trackBands } from "../src/v2/topology-cost.js";
import { guideGraph } from "../src/v2/topology-graph.js";
import * as shifts from "../src/v2/topology-moves.js";
import * as projection from "../src/v2/topology-routes.js";
import { initialLayouts } from "../src/v2/topology-search.js";
import { circuit } from "./document-fixture.js";

// Use negative positions, both sides of a band boundary, the two
// saturated buckets and runs that are longer than the entire index.
it("screens long placements without dropping close tracks or changing their order", () => {
  const line = (x: number, y: number, dx: number, dy: number) =>
    segment({ x, y }, { x: x + dx, y: y + dy }, "test", false);
  const tracks = [line(-5000, 0, 100000, 0), line(0, 60000, 0, -90000)];
  for (const x of [-5000, -20, 0, 70, 80, 160, 5010, 5040, 89000]) {
    for (const gap of [0, 10, 20, 25, 30, 80]) {
      tracks.push(line(x, x + gap, -100, 0), line(x + gap, x, 0, 120));
    }
  }
  for (const origin of [0, 10, -70]) {
    const index = trackBands<(typeof tracks)[number]>(10, {
      x: origin,
      y: origin,
    });
    const previous: typeof tracks = [];
    for (const track of tracks) {
      const close = (other: typeof track) => nearby(track, other, 10);
      expect(index.query(track).filter(close)).toEqual(previous.filter(close));
      index.insert(track);
      previous.push(track);
    }
  }
});

function bentDrive() {
  const resolver = createProjectSymbolResolver(
    createEmptyProject("drive", "Bent drive"),
    builtInSymbols,
  );
  const ir = compileCircuitV2(
    circuit(
      { driver: "buffer", sink: "buffer" },
      {
        drive: ["driver.Y", "sink.A"],
        input: ["driver.A"],
        output: ["sink.Y"],
      },
    ),
    resolver,
    { engine: "v2" },
  );
  if ("error" in ir) throw Error(ir.error.message);
  const seed = {
    placements: new Map([
      ["driver", placement(80, 100)],
      ["sink", placement(360, 160)],
    ]),
    tag: "bent",
    addedMarkers: [],
    reservedLabelBoxes: [],
    proxyEnergy: 0,
  };
  const guide = routeLayoutV2(ir, seed, resolver, {});
  const graph = guideGraph(ir, guide);
  if (!graph) throw Error("Missing bent drive");
  const related = functionalRelations(ir, graph, resolver, () => false);
  if (!related) throw Error("Missing relations");
  return { ir, resolver, seed, graph, related, guide };
}

it("reserves one pair of span trials for crossed drawings within the evaluation budget", () => {
  const resolver = createProjectSymbolResolver(
    createEmptyProject("chain", "Buffer chain"),
    builtInSymbols,
  );
  const ir = compileCircuitV2(
    circuit(
      { driver: "buffer", middle: "buffer", load: "buffer" },
      {
        input: ["driver.A"],
        first: ["driver.Y", "middle.A"],
        second: ["middle.Y", "load.A"],
        output: ["load.Y"],
      },
    ),
    resolver,
    { engine: "v2" },
  );
  if ("error" in ir) throw Error(ir.error.message);
  const seed = {
    tag: "three-stage",
    placements: new Map([
      ["driver", placement(80, 100)],
      ["middle", placement(360, 160)],
      ["load", placement(640, 100)],
    ]),
    addedMarkers: [],
    reservedLabelBoxes: [],
    proxyEnergy: 0,
  };
  const routed = routeLayoutV2(ir, seed, resolver, {});
  const done = emitAndPolishLayoutV2(ir, routed, resolver, {});
  if (!done?.gate0.ok) throw Error("Missing verified chain");
  const original = { final: done.finalDocument, result: done.result };
  const choices = [...spanAlternativesV2(ir, seed, 5, () => false)];
  expect(choices.length).toBeGreaterThan(2);
  const shifted = choices
    .slice(0, 2)
    .map(({ placements }) =>
      (["x", "y"] as const).filter((axis) =>
        [...placements].some(
          ([id, at]) =>
            at.position[axis] !== seed.placements.get(id)?.position[axis],
        ),
      ),
    );
  expect(shifted).toEqual([["x"], ["y"]]);
  const measured = readings.drawingEnergy(original.final, resolver);
  const score = vi.spyOn(readings, "drawingEnergy");
  try {
    for (const [evaluations, crossings, count] of [
      [1, 8, 0],
      [2, 8, 1],
      [24, 1, 1],
      [24, 2, 2],
      [24, 8, 2],
    ] as const) {
      score.mockReturnValue({
        ...measured,
        details: { ...measured.details, crossings, signalCrossings: crossings },
      });
      const seen: typeof choices = [];
      const result = improveRouteSpanV2(
        ir,
        seed,
        original,
        resolver,
        { search: { seed: 1, evaluations } },
        (layout) => {
          seen.push(layout.candidate);
          return null;
        },
        () => {
          throw Error("unexpected refinement");
        },
        () => false,
      );
      expect(result).toBe(original);
      expect(seen).toEqual(choices.slice(0, count));
    }
  } finally {
    score.mockRestore();
  }
});

// A signal crossing and a rail crossing have different costs. The total
// also counts exempt cross-coupled intersections, so vary all three.
it.each(["drawingEnergy", "functionalEnergy"] as const)(
  "preserves close alternatives and screens costlier crossings and detours (%s)",
  (metric) => {
    const { ir, resolver, seed, guide } = bentDrive();
    const outcome = emitAndPolishLayoutV2(ir, guide, resolver, {});
    if (!outcome?.gate0.ok) throw Error("Missing verified drive");
    const original = { final: outcome.finalDocument, result: outcome.result };
    const measured = readings[metric](original.final, resolver);
    const energy = (
      total: number,
      signalCrossings: number,
      railCrossings: number,
      exempt = 0,
      extraCorners = 0,
      wireChange = 0,
    ) => ({
      ...measured,
      total,
      details: {
        ...measured.details,
        crossings: signalCrossings + railCrossings + exempt,
        signalCrossings,
        railCrossings,
        crossCoupledExemptCrossings: exempt,
        visibleCorners: measured.details.visibleCorners + extraCorners,
        wireLength: measured.details.wireLength + wireChange,
      },
    });
    const base = energy(100, 1, 1);
    const scores = new Map([[original.final, base]]);
    const skipped = [
      energy(109, 1, 1, 1, 1),
      energy(101, 2, 0),
      energy(101, 0, 2),
      energy(101, 2, 1),
      energy(101, 1, 2),
      energy(105, 1, 1, 0, 2, 10),
    ];
    const refined = [
      energy(109, 1, 1, 0, 1),
      energy(109, 1, 1, 1, 0),
      energy(108, 1, 1, 1, 1),
      energy(120, 1, 1),
      energy(101, 1, 1),
      energy(100, 1, 2),
      energy(99, 2, 1),
      energy(104, 1, 1, 0, 2, 10),
      energy(105, 1, 1, 0, 1, 10),
      energy(105, 1, 1, 0, 2, 0),
      energy(105, 1, 1, 0, 2, -10),
      energy(105, 0, 1, 0, 2, 10),
    ];
    const trials = [...skipped, ...refined].map((cost) => {
      const finalDocument = { ...original.final };
      scores.set(finalDocument, cost);
      return { ...outcome, finalDocument };
    });
    const score = vi
      .spyOn(readings, metric)
      .mockImplementation((doc) => scores.get(doc) ?? base);
    try {
      const steps = trials.values();
      const emit = vi.fn(() => steps.next().value ?? null);
      const finish = vi.fn((_candidate: typeof outcome) => original);
      const winner = bestRoutedDrawingV2(
        ir,
        trials.map(() => seed),
        original,
        resolver,
        {},
        emit,
        finish,
        () => false,
        undefined,
        undefined,
        metric === "functionalEnergy",
      );
      expect(emit).toHaveBeenCalledTimes(trials.length);
      expect(finish).toHaveBeenCalledTimes(refined.length);
      for (const [i, [c]] of finish.mock.calls.entries())
        expect(c).toBe(trials[i + skipped.length]);
      expect(winner).toBe(original);
    } finally {
      score.mockRestore();
    }
  },
);

it("stops between checking an emitted alternative and refining it", () => {
  const { ir, resolver, seed, guide } = bentDrive();
  const outcome = emitAndPolishLayoutV2(ir, guide, resolver, {});
  if (!outcome?.gate0.ok) throw Error("Missing verified drive");
  const original = { final: outcome.finalDocument, result: outcome.result };
  const energy = readings.drawingEnergy(original.final, resolver);
  let cancelled = false;
  const score = vi.spyOn(readings, "drawingEnergy").mockImplementation(() => {
    cancelled = true;
    return energy;
  });
  try {
    const finish = vi.fn(() => original);
    const winner = bestRoutedDrawingV2(
      ir,
      [seed],
      original,
      resolver,
      {},
      () => outcome,
      finish,
      () => cancelled,
      undefined,
      energy,
    );
    expect(cancelled).toBe(true);
    expect(finish).not.toHaveBeenCalled();
    expect(winner).toBe(original);
  } finally {
    score.mockRestore();
  }
});

it.each([
  ["compact", 0, 0, 3200],
  ["compact", 1, 0, 528],
  ["compact", 3, 1, 576],
  ["branches", 0, 0, 8192],
  ["branches", 1, 0, 784],
  ["branches", 200, 50, 4768],
  ["branches", 500, 100, 8192],
  ["signals", 2, 1, 1200],
  ["align", 2, 1, 3200],
  ["explore", 2, 1, 816],
] as const)(
  "bounds stalled %s projections with %i crossings including %i rails",
  (goal, crossings, railCrossings, count) => {
    const { ir, resolver, seed, graph, related } = bentDrive();
    // Keep each shift unique so deduplication cannot end the sweep.
    function* blocked() {
      for (let i = 0; i < 9000; i++) {
        yield [{ id: "sink", at: placement(80 + i * ir.grid, 100) }];
      }
    }
    function* offers() {
      for (const move of blocked())
        yield { move, signature: JSON.stringify(move) };
    }
    const original = costs.measure(ir, graph);
    const measure = vi.spyOn(costs, "measure").mockReturnValue({
      ...original,
      crossings,
      railCrossings,
    });
    const attempts = vi
      .spyOn(projection, "movedParts")
      .mockReturnValue(undefined);
    const regular = vi.spyOn(shifts, "moves").mockImplementation(offers);
    const joint = vi
      .spyOn(branches, "jointPlacements")
      .mockImplementation(offers);
    const specific = vi
      .spyOn(signals, "signalPlacements")
      .mockImplementation(blocked);
    try {
      const objective =
        goal === "signals" || goal === "branches" ? { goal, related } : goal;
      expect(
        initialLayouts(
          ir,
          graph,
          seed,
          resolver,
          () => false,
          undefined,
          objective,
        ).next().done,
      ).toBe(true);
      expect(attempts).toHaveBeenCalledTimes(count);
    } finally {
      measure.mockRestore();
      attempts.mockRestore();
      regular.mockRestore();
      joint.mockRestore();
      specific.mockRestore();
    }
  },
);

it.each([2, 6])(
  "retains %i successive gains without exceeding the compact limit",
  (count) => {
    const { ir, resolver, seed, graph } = bentDrive();
    // Moving the receiver a few steps left keeps the same two turns.
    // All but the first improvement fall beyond the first window.
    // Supply a single crossing on the initial estimate to exercise
    // the stopping rule. Measure each projected drawing normally.
    const baseline = costs.measure(ir, graph);
    const measure = vi.spyOn(costs, "measure").mockReturnValueOnce({
      ...baseline,
      crossings: 1,
    });
    let examined = 0;
    const regular = vi.spyOn(shifts, "moves").mockImplementation(function* () {
      for (let i = 1; i <= 4000; i++) {
        const at =
          i % 500 === 0 && i <= count * 500
            ? placement(360 - 20 * (i / 500), 160)
            : placement(80, 100);
        yield { move: [{ id: "sink", at }], signature: String(i) };
        examined++;
      }
    });
    try {
      const first = initialLayouts(
        ir,
        graph,
        seed,
        resolver,
        () => false,
        undefined,
        "compact",
      ).next();
      if (!first.value) throw Error("Missing compact placement");
      expect(first.value.candidate.placements.get("sink")).toEqual(
        placement(360 - count * 20, 160),
      );
      expect(examined).toBe(Math.min(count * 500 + 528, 3200));
    } finally {
      measure.mockRestore();
      regular.mockRestore();
    }
  },
);
