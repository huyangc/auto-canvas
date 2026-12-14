import type { AutoLayoutOptions, Placement } from "../types.js";
import { translatePinAlignmentUnitV2 } from "./placer-pin-alignment.js";
import { poseOf } from "./placer-scoring.js";
import { placementSignatureV2 } from "./placer-small-exact.js";
import type { SchematicDocument } from "@icm/model";
import type { CompiledCircuitIR, PlacementCandidateV2 } from "./types.js";

export interface MatchedModuleV2 {
  center: number;
  pairs: readonly (readonly [string, string])[];
  members: Set<string>;
  axis: readonly string[];
}

// Reconstruct the reflection from the winning drawing. Stage order and
// position may have changed since the initial placement was generated.
export function matchedModulesV2(
  ir: CompiledCircuitIR,
  doc: SchematicDocument,
) {
  const points = new Map(
    doc.instances.map((i) => [i.id, i.placement?.position]),
  );
  const modules: MatchedModuleV2[] = [];
  for (const { symmetry } of ir.stages) {
    if (!symmetry?.pairs.length) continue;
    let center: number | undefined;
    const members = new Set(symmetry.axis);
    for (const [a, b] of symmetry.pairs) {
      const l = points.get(a),
        r = points.get(b);
      if (
        !l ||
        !r ||
        l.x === r.x ||
        l.y !== r.y ||
        (center !== undefined && l.x + r.x !== 2 * center)
      ) {
        center = undefined;
        break;
      }
      center = (l.x + r.x) / 2;
      members.add(a);
      members.add(b);
    }
    if (center === undefined) continue;
    modules.push({
      center,
      pairs: symmetry.pairs,
      members,
      axis: symmetry.axis,
    });
  }
  return modules.sort((a, b) => b.pairs.length - a.pairs.length).slice(0, 2);
}

// The global graph treats each symmetric stage as one unit. Here, a row
// consists of a matched pair or one of the shared devices on its axis.
// Vary the internal pitch independently of the stage's horizontal order.
export function moduleRowCandidatesV2(
  ir: CompiledCircuitIR,
  doc: SchematicDocument,
  options: AutoLayoutOptions,
  modules: readonly MatchedModuleV2[],
  previous: readonly PlacementCandidateV2[],
  stopped: () => boolean,
) {
  const { evaluations = 24, deadline } = options.search ?? {};
  const stop = () =>
    stopped() || (deadline !== undefined && Date.now() + 80 >= deadline);
  if (
    evaluations < 4 ||
    !modules.length ||
    stop() ||
    doc.instances.length !== ir.instances.size ||
    doc.drafting?.objects.some((o) => o.locked || o.kind !== "text")
  )
    return [];
  // A completed drawing alone cannot recover the tree assignments of
  // generated rail markers and split port clusters. Only replay those in place.
  let terminals = 0;
  for (const net of ir.nets.values()) {
    terminals += net.terminals.length;
    if (
      net.policy === "local-markers" ||
      net.policy === "local-port-clusters" ||
      net.terminals.length > 32 ||
      terminals > 128
    )
      return [];
  }
  const placements = new Map<string, Placement>();
  for (const { id, placement } of doc.instances) {
    const inst = ir.instances.get(id);
    if (!inst || !placement || !poseOf(inst, placement)) return [];
    placements.set(id, placement);
  }
  const seed: PlacementCandidateV2 = {
    tag: "matched-row",
    placements,
    addedMarkers: [],
    reservedLabelBoxes: [],
    proxyEnergy: 0,
  };
  const seen = new Set(previous.map(placementSignatureV2));
  const choices = new Map<string, PlacementCandidateV2>();
  let trials = 0;
  // Try a pitch across every stage before the next pitch. Even at the
  // instance limit, the first sweep fits within the common 96 trials.
  const rows = modules.flatMap(({ pairs, axis }) => [
    ...axis.map((id) => [id]),
    ...pairs,
  ]);
  candidates: for (const step of [-1, 1, -2, 2, -3, 3]) {
    for (const ids of rows) {
      if (stop()) break candidates;
      if (++trials > 96) break candidates;
      if (!ids.every((id) => placements.has(id))) continue;
      const trial = translatePinAlignmentUnitV2(
        ir,
        seed,
        ids,
        "y",
        step * ir.grid,
      );
      if (!trial) continue;
      const tag = ids.length === 1 ? "module-axis" : "module-pair";
      const best = choices.get(tag);
      if (best && trial.candidate.proxyEnergy >= best.proxyEnergy) continue;
      if (!seen.has(placementSignatureV2(trial.candidate)))
        choices.set(tag, { ...trial.candidate, tag });
    }
  }
  if (stopped()) return [];
  return [...choices.values()]
    .sort((a, b) => a.proxyEnergy - b.proxyEnergy)
    .slice(0, evaluations < 8 ? 1 : 2);
}

// Ignore a rigid translation or changes confined to another branch.
// A second module can still benefit from its own inward solve.
export function changedModulePitchV2(
  module: MatchedModuleV2,
  before: SchematicDocument,
  after: SchematicDocument,
) {
  const origin = new Map(
    before.instances.map((i) => [i.id, i.placement?.position]),
  );
  let dx: number | undefined, dy: number | undefined;
  for (const { id, placement } of after.instances) {
    if (!module.members.has(id)) continue;
    const p = origin.get(id);
    if (!p || !placement) continue;
    const x = placement.position.x - p.x,
      y = placement.position.y - p.y;
    dx ??= x;
    dy ??= y;
    if (dx !== x || dy !== y) return true;
  }
  return false;
}
