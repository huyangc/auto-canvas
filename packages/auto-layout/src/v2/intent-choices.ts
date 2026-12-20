import { keepLocalStubs } from "./intent-stubs.js";
import type { SymbolResolver } from "@icm/symbols";
import { functionalEnergy } from "../drawing-guards.js";
import type { Drawing } from "./topology-captions.js";
import { branchClearance } from "./intent-clearance.js";
import type { Graph, Pin } from "./topology-graph.js";
import type { CompiledCircuitIR, EnergyBreakdownV2 } from "./types.js";
import { compareEnergyV2 } from "./energy.js";
import {
  companionRows,
  branchSpacing,
  type BranchPaths,
} from "./intent-spacing.js";

// Compare every spacing alternative against the same completed drawing.
// A safer landing must not hide an extra crossing or break a signal path.
type Term = keyof EnergyBreakdownV2["details"];
// The envelope and detour ratios change with the drawing extent.
// Wires and turns have explicit allowances below.
const separateTerms = new Set<Term>([
  "normalizedDetour",
  "aspectRatio",
  "voidRatio",
  "forwardFlowOpportunities",
  "bends",
  "visibleCorners",
  "wireLength",
]);

// Without a simpler path, compaction alone cannot displace a readable
// row. Require an actual local clearance or reference improvement.
const pathTerms = [
  "visibleCorners",
  "crossings",
  "crowdedCrossings",
  "collinearAbutments",
  "displacedBridges",
  "tailOffset",
  "splitDividers",
  "unalignedMirrorGates",
] as const satisfies readonly Term[];

export function branchChoices(
  ir: CompiledCircuitIR,
  paths: BranchPaths,
  original: Drawing,
  prior: Graph,
  resolver: SymbolResolver,
) {
  const initial = branchSpacing(ir, paths, prior);
  const choices = [{ drawing: original, graph: prior }];
  return {
    // Collect only verified complete drawings. Keep the ordinary
    // search and its emission budget independent of this comparison.
    fits: initial.keeps,
    projection: initial.projection,
    record(drawing: Drawing, graph: Graph) {
      if (!initial.keeps(graph)) return false;
      choices.push({ drawing, graph });
      return true;
    },
    choose(incumbent: Drawing, start: Graph, stop: () => boolean) {
      if (stop()) return incumbent;
      const before = functionalEnergy(incumbent.final, resolver);
      const protectedTerms = (Object.keys(before.details) as Term[]).filter(
        (k) => !separateTerms.has(k),
      );
      const stubs = keepLocalStubs(ir, start);
      const active = branchSpacing(ir, paths, start);
      const peers = [...companionRows(ir, paths, start.parts)];
      const room = branchClearance(ir, start, stop);
      let best = incumbent;
      // An intact winner can only lose on score. If an earlier move
      // consumed the landing, rank the verified repairs against one
      // another. The incumbent remains the fallback if none qualify.
      let score = initial.keeps(start) ? before : undefined;
      for (const { drawing, graph } of choices) {
        if (stop()) return incumbent;
        if (drawing === incumbent) continue;
        const next = functionalEnergy(drawing.final, resolver);
        if (
          score &&
          (next.total > score.total ||
            (next.total === score.total && compareEnergyV2(next, score) >= 0))
        )
          continue;
        if (!active.keeps(graph) || (stubs && !stubs(graph))) continue;
        const y = (p: Pin) => graph.parts.get(p.id)?.pins.get(p.name)?.y;
        const a = before.details,
          b = next.details;
        if (protectedTerms.some((k) => b[k] > a[k])) continue;
        // One additional turn is an option only when recovering
        // an entire row of excess length on the same reference.
        const turns = b.visibleCorners - a.visibleCorners;
        if (
          b.wireLength > a.wireLength + 4 * ir.grid ||
          b.bends > a.bends + Math.max(0, turns) ||
          turns > 1 ||
          (turns > 0 && !initial.recoversRow(start, graph))
        )
          continue;
        const simpler = pathTerms.some((k) => b[k] < a[k]);
        const space = branchClearance(ir, graph, stop);
        if (space.taps > room.taps) continue;
        if (!simpler) {
          if (peers.some(([a, b]) => y(a) !== y(b))) continue;
          if (
            space.near > room.near ||
            space.tips > room.tips ||
            space.adjacent > room.adjacent ||
            (space.adjacent === room.adjacent && space.close > room.close)
          )
            continue;
          if (
            !active.improves(graph) &&
            space.taps === room.taps &&
            space.adjacent === room.adjacent &&
            space.near === room.near
          )
            continue;
        }
        best = drawing;
        score = next;
      }
      return stop() ? incumbent : best;
    },
  };
}
