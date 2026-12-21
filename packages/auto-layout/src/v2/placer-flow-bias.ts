import {
  type BranchPaths,
  branchPins,
  branchPressure,
  companionRows,
  intervals,
  leadRoom,
  referenceColumns,
  rowPitch,
} from "./intent-spacing.js";
import { graphParts } from "./topology-graph.js";
import type { CompiledCircuitIR, PlacementCandidateV2 } from "./types.js";

// Use the same physical branch definitions and grid intervals as the
// later spacing search. A new floorplan can translate a reference,
// but should not detach its driver or collapse the landings.
export function biasColumns(
  ir: CompiledCircuitIR,
  paths: BranchPaths,
  seed: PlacementCandidateV2,
) {
  const columns = referenceColumns(ir);
  if (!paths.length && !columns.length) return;
  const prior = graphParts(ir, seed.placements);
  if (!prior) return;
  const { bounds, staggered } = intervals(
    ir.grid,
    [...paths.filter((pair) => pair.axis === "x"), ...columns],
    prior,
  );
  const references = bounds.filter(
    (span) => span.axis === "y" && span.reference,
  );
  const controls = bounds.filter((span) => span.axis === "x");
  // Follow the two distinct drain paths to the matching tier.
  // A common supply alone does not identify two companion devices.
  const rows = [
    ...controls,
    ...Array.from(companionRows(ir, paths, prior), ([a, b]) => ({ a, b })),
    ...staggered.filter((s) => s.axis === "x" && s.reference),
  ];
  const outputs = paths.filter(({ a, b, axis }) => {
    if (axis !== "y") return false;
    const p = ir.instances.get(a.id),
      q = ir.instances.get(b.id);
    return (
      p?.channel?.drain === a.name &&
      q?.channel?.drain === b.name &&
      p.polarity !== q.polarity
    );
  });
  function cost(candidate: PlacementCandidateV2) {
    const parts = graphParts(ir, candidate.placements);
    if (!parts) return Infinity;
    for (const { a, b, min, max } of references) {
      const p = parts.get(a.id)?.pins.get(a.name),
        q = parts.get(b.id)?.pins.get(b.name);
      if (!p || !q || p.x !== q.x || q.y - p.y < min || q.y - p.y > max)
        return Infinity;
    }
    for (const pair of staggered) {
      if (pair.axis !== "y") continue;
      const pins = branchPins(parts, pair);
      if (!pins || pins.p.x !== pins.q.x) continue;
      const gap = ((pins.q.y - pins.p.y) * pins.p.outward.y) / ir.grid;
      if (gap < leadRoom || gap > rowPitch) return Infinity;
    }
    let penalty = branchPressure(ir.grid, paths, parts);
    for (const { a, b } of rows) {
      const p = parts.get(a.id)?.pins.get(a.name),
        q = parts.get(b.id)?.pins.get(b.name);
      if (p && q && p.y !== q.y) penalty++;
    }
    for (const pair of outputs) {
      const pins = branchPins(parts, pair);
      if (pins && pins.p.x !== pins.q.x) penalty += 5;
    }
    return penalty;
  }
  return { references, controls, rows, outputs, cost };
}
export type BiasColumns = ReturnType<typeof biasColumns>;
