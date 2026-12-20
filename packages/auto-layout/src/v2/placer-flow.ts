import type { AutoLayoutOptions } from "../types.js";
import { findGainStagesV2 } from "./cascade-rows.js";
import { realizeCoordinatesV2 } from "./parametric-placer.js";
import { canSearchSignalFlow } from "./placer-flow-contacts.js";
import { signalOrdersV2 } from "./placer-flow-order.js";
import { polishPlacementV2 } from "./placer-local-polish.js";
import { columnUnits } from "./placer-macro-floorplan.js";
import { polishPinAlignmentV2 } from "./placer-pin-alignment.js";
import { placementSignatureV2 } from "./placer-small-exact.js";
import {
  buildInitialState,
  mirrorPoseIndex,
  type TopologyState,
} from "./placer-stages.js";
import type { CompiledCircuitIR, PlacementCandidateV2 } from "./types.js";

// Face the control of an independent transistor toward its peers only
// if all external contacts agree. Never rotate the current path or
// flip one half of a matched stage, a shared axis or a pass switch.
function faceControls(
  ir: CompiledCircuitIR,
  state: TopologyState,
  ordered: ReturnType<typeof columnUnits>,
) {
  const rank = new Map(
    ordered.flatMap((unit, i) => unit.members.map((id) => [id, i] as const)),
  );
  for (const net of ir.nets.values()) {
    if (
      net.isRail ||
      ir.effectiveRails.has(net.logicalNetId) ||
      net.policy === "local-port-clusters"
    )
      continue;
    const peers = net.terminals.flatMap((t) => rank.get(t.instanceId) ?? []);
    if (peers.length < 2) continue;
    const left = Math.min(...peers),
      right = Math.max(...peers);
    if (left === right) continue;
    for (const { instanceId: id, pinName } of net.terminals) {
      const inst = ir.instances.get(id);
      if (
        !inst?.channel ||
        inst.channel.gate !== pinName ||
        ir.passSwitches.ids.has(id)
      )
        continue;
      const i = rank.get(id);
      if (i !== left && i !== right) continue;
      const unit = ordered[i]!;
      if (
        unit.sections.some(
          (s) =>
            !s.auxiliary &&
            (ir.stages[s.stageIndex]!.symmetry ||
              ir.sharedStageAxes.has(ir.stages[s.stageIndex]!.id)),
        )
      )
        continue;
      const pose = inst.poses[state.poseIndex.get(id) ?? 0]!;
      const side = i === left ? 1 : -1;
      if (pose.pinOffsets.get(pinName)?.outward.x !== -side) continue;
      const other = mirrorPoseIndex(inst, pose, false);
      if (other >= 0) state.poseIndex.set(id, other);
    }
  }
}

/** Additional initial placements. Do not consume a guaranteed primary slot. */
export function signalStartsV2(
  ir: CompiledCircuitIR,
  options: AutoLayoutOptions,
  originals: readonly PlacementCandidateV2[],
  primary = originals[0],
): PlacementCandidateV2[] {
  const stop = () => !!options.search?.signal?.aborted;
  // The primary may be a retry with different local rail clusters.
  if (!canSearchSignalFlow(ir, options, primary)) return [];
  const base = buildInitialState(ir, "flow");
  const units = columnUnits(ir, base, true);
  // Subset masks are positive 32-bit integers. Bound the perimeter of
  // the search as well as the number of retained states at each step.
  if (units.length < 3 || units.length > 28 || stop()) return [];
  const unitOf = new Map(
    units.flatMap((unit, i) => unit.members.map((id) => [id, i] as const)),
  );
  const gains = findGainStagesV2(ir);
  const seed =
    originals.find((c) => c.tag === "macro-1row") ??
    realizeCoordinatesV2(ir, { ...base, bandCount: 1 }, gains, []);
  const orders = signalOrdersV2(ir, units, unitOf, seed, stop);
  const seen = new Set(originals.map(placementSignatureV2));
  const choices: PlacementCandidateV2[] = [];
  for (const [index, order] of orders.entries()) {
    if (stop()) return [];
    const ordered = order.map((i) => units[i]!);
    const state: TopologyState = {
      ...base,
      poseIndex: new Map(base.poseIndex),
      bandCount: 1,
      stageSections: ordered.flatMap((unit) => unit.sections),
      feedbackAbove: new Map(
        [...base.feedbackAbove.keys()].map((id) => [id, false]),
      ),
    };
    faceControls(ir, state, ordered);
    const raw = realizeCoordinatesV2(ir, state, gains, [], true);
    if (stop()) return [];
    const starts = [polishPlacementV2(ir, raw, options.search)];
    if (!stop()) starts.push(polishPinAlignmentV2(ir, raw, () => !stop()));
    if (stop()) return [];
    for (const c of starts) {
      const sig = placementSignatureV2(c);
      if (seen.has(sig)) continue;
      seen.add(sig);
      choices.push({
        ...c,
        tag: index === 0 ? "signal-strip" : "signal-return",
        compactSpacing: true,
      });
    }
  }
  return choices;
}
