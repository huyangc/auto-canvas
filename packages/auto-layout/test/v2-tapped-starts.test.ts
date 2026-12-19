import { createEmptyProject } from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { expect, it } from "vitest";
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
