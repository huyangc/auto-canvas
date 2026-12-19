import { createEmptyProject } from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { expect, it, vi } from "vitest";
import * as layoutSearch from "../src/v2/topology-search.js";
import { routeLayoutV2 } from "../src/v2/pathfinder-router.js";
import { placement } from "../src/geometry.js";
import { checkGate0Integrity, computeEnergyV2 } from "../src/index.js";
import { replayEdits } from "../src/transaction.js";
import {
  emitAndPolishLayoutV2,
  type EmitOutcomeV2,
} from "../src/v2/label-and-emit.js";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import { generatePlacementCandidatesV2 } from "../src/v2/parametric-placer.js";
import {
  buildObstacleModel,
  countRoutingMetrics,
} from "../src/v2/router-grid.js";
import { finishIntentV2, topologyLayoutsV2 } from "../src/v2/topology.js";
import type { RoutedLayoutV2 } from "../src/v2/types.js";
import { circuit } from "./document-fixture.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("test", "Test"),
  builtInSymbols,
);
const stop = () => false;
const options = { engine: "v2" as const, search: { seed: 1, evaluations: 2 } };

it.each(["branches", "columns"] as const)(
  "judges prepared %s by emitted corners at shared taps",
  (phase) => {
    const doc = circuit(
      { a: "resistor", b: "resistor", c: "resistor", d: "resistor" },
      { bus: ["a.2", "b.1", "c.2", "d.1"] },
    );
    const ir = compileCircuitV2(doc, resolver, options);
    if ("error" in ir) throw new Error(ir.error.message);
    const base = generatePlacementCandidatesV2(ir, options)[0];
    if (!base) throw new Error("Missing placement");
    const point = (x: number, y: number) => ({ x, y });
    const bus = (width: number, split: boolean) => {
      const placements = new Map(base.placements);
      for (const [index, id] of ["a", "b", "c", "d"].entries()) {
        placements.set(id, {
          position: point(index < 2 ? 0 : width, index % 2 ? 100 : -100),
          rotation: 0,
          mirror: "none",
        });
      }
      const candidate = { ...base, placements };
      const left = point(0, 0);
      const right = point(width, 0);
      const a = point(0, -80);
      const d = point(width, 80);
      // Both encodings draw an H. The emitter splits at the ends of
      // the other two leads, so the two elbows are actually T junctions.
      const routes = [
        {
          netId: "bus",
          junctions: [left, right],
          octilinear: [],
          polylines: [
            ...(split
              ? [
                  [a, left],
                  [left, right],
                  [right, d],
                ]
              : [[a, left, right, d]]),
            [left, point(0, 80)],
            [right, point(width, -80)],
          ],
        },
      ];
      const metrics = countRoutingMetrics(
        routes,
        ir,
        buildObstacleModel(ir, candidate, resolver),
      );
      return {
        routes,
        candidate,
        ...metrics,
        unroutedNets: [],
        routedEnergy: 0,
      };
    };
    const guide = bus(380, true);
    const shorter = bus(220, false);
    expect(shorter.bends).toBe(2);
    const emit = (trial: RoutedLayoutV2) =>
      emitAndPolishLayoutV2(ir, trial, resolver, options);
    const initial = emit(guide);
    if (!initial?.gate0.ok) throw new Error("Expected connected bus");
    const original = { final: initial.finalDocument, result: initial.result };
    const before = computeEnergyV2(original.final, resolver).details;
    expect(before.visibleCorners).toBe(0);
    const finish = (outcome: EmitOutcomeV2) => ({
      final: outcome.finalDocument,
      result: outcome.result,
    });
    const winner =
      phase === "branches"
        ? topologyLayoutsV2(
            ir,
            guide,
            [],
            original,
            resolver,
            options,
            emit,
            finish,
            stop,
            undefined,
            [shorter],
          )
        : finishIntentV2(
            ir,
            guide,
            { columns: [], layouts: [shorter] },
            original,
            resolver,
            options,
            emit,
            finish,
            stop,
          );
    const tx = replayEdits(doc, resolver, winner.result.edits);
    if (!tx.ok) throw new Error("Failed to replay");
    expect(tx.document).toEqual(winner.final);
    expect(checkGate0Integrity(doc, winner.final, resolver).ok).toBe(true);
    const after = computeEnergyV2(winner.final, resolver).details;
    expect(after.visibleCorners).toBe(0);
    expect(after.crossings).toBe(0);
    expect(before.wireLength - after.wireLength).toBe(160);
  },
);

it.each([1, 5, 6])(
  "counts a compact retry from trial %i in the same six emissions",
  (firstLong) => {
    const doc = circuit(
      { a: "resistor", b: "resistor", c: "resistor" },
      { one: ["a.2", "b.1"], two: ["b.2", "c.1"] },
    );
    const ir = compileCircuitV2(doc, resolver, options);
    if ("error" in ir) throw Error(ir.error.message);
    const seed = generatePlacementCandidatesV2(ir, options)[0];
    if (!seed) throw Error("Missing placement");
    function positions(x: number) {
      return new Map([
        ["a", placement(0, 0)],
        ["b", placement(x, 160)],
        ["c", placement(260, 310)],
      ]);
    }
    const guide = routeLayoutV2(
      ir,
      { ...seed, placements: positions(120) },
      resolver,
      options,
    );
    const emitted = emitAndPolishLayoutV2(ir, guide, resolver, options);
    if (!emitted?.gate0.ok) throw Error("Expected a connected chain");
    const original = { final: emitted.finalDocument, result: emitted.result };
    const before = computeEnergyV2(original.final, resolver).details;
    expect(before.visibleCorners).toBeGreaterThan(0);
    // Give the search a stream of distinct rejected trials. A longer
    // drawing with fewer turns can trigger one recovery before advancing.
    const trial = (n: number) => ({
      ...routeLayoutV2(
        ir,
        { ...seed, placements: positions(60 + 10 * n) },
        resolver,
        options,
      ),
      crossings: 0,
      bends: 0,
      wireLength: before.wireLength + (n === firstLong ? 10 : 0),
    });
    const attempts: number[] = [];
    const search = vi
      .spyOn(layoutSearch, "initialLayouts")
      .mockImplementation(function* (...args) {
        const goal = args[6];
        if (!goal || typeof goal === "string") return;
        if (goal.goal === "series") for (let n = 1; n <= 7; n++) yield trial(n);
        if (goal.goal === "compact") yield trial(0);
      });
    try {
      const result = finishIntentV2(
        ir,
        guide,
        { columns: [], layouts: [] },
        original,
        resolver,
        options,
        (v) => {
          attempts.push(v.candidate.placements.get("b")!.position.x);
          return null;
        },
        () => original,
        stop,
      );
      expect(result).toBe(original);
      const expected = [70, 80, 90, 100, 110, 120];
      expected.splice(firstLong, 0, 60);
      expect(attempts).toEqual(expected.slice(0, 6));
    } finally {
      search.mockRestore();
    }
  },
);
