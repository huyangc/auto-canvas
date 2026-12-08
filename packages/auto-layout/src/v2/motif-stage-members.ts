import type { Instance, SchematicDocument } from "@icm/model";
import { validInductorCouplings } from "../recognize.js";
import type { Stack } from "../stack-snap.js";
import type {
  dcBranchPeersV2,
  railBranchTerminalsV2,
} from "./motif-dc-branches.js";
import type {
  CompiledCircuitIR,
  MirrorGroupV2,
  SymmetryUnitV2,
} from "./types.js";

export function mergeConductingStagesV2(
  document: SchematicDocument,
  stageMembers: { devices: Instance[] }[],
  symByDevice: ReadonlyMap<string, SymmetryUnitV2>,
  passSwitches: CompiledCircuitIR["passSwitches"],
  alignmentStacks: readonly Stack[],
  railBranches: ReturnType<typeof railBranchTerminalsV2>,
  branchPeers: ReturnType<typeof dcBranchPeersV2>,
  currentSourcePeers: ReadonlyMap<string, Stack["b"]>,
  fixed: ReadonlySet<string>,
  mirrorGroups: readonly MirrorGroupV2[],
): void {
  const stageOfDevice = new Map<string, number>();
  stageMembers.forEach((s, idx) => {
    for (const d of s.devices) stageOfDevice.set(d.id, idx);
  });
  const mergeStageInto = (target: number, source: number) => {
    const moved = stageMembers[source]!.devices.splice(0);
    stageMembers[target]!.devices.push(...moved);
    for (const device of moved) stageOfDevice.set(device.id, target);
  };
  const moveCurrentSource = (id: string, target: number) => {
    const owner = stageOfDevice.get(id);
    if (
      owner === undefined ||
      owner === target ||
      fixed.has(id) ||
      symByDevice.has(id)
    )
      return;
    const devices = stageMembers[owner]!.devices;
    const index = devices.findIndex((device) => device.id === id);
    const [device] = devices.splice(index, 1);
    stageMembers[target]!.devices.push(device!);
    stageOfDevice.set(id, target);
  };
  for (const [id, peer] of currentSourcePeers) {
    const target = stageOfDevice.get(peer.id);
    if (target !== undefined) moveCurrentSource(id, target);
  }
  for (const [a, b] of passSwitches.complements) {
    const first = stageOfDevice.get(a);
    const second = stageOfDevice.get(b);
    if (first !== undefined && second !== undefined && first !== second) {
      mergeStageInto(Math.min(first, second), Math.max(first, second));
    }
  }
  for (const c of validInductorCouplings(document)) {
    const i0 = stageOfDevice.get(c.members[0].instanceId);
    const i1 = stageOfDevice.get(c.members[1].instanceId);
    if (i0 !== undefined && i1 !== undefined && i0 !== i1) {
      const target = Math.min(i0, i1);
      const src = Math.max(i0, i1);
      mergeStageInto(target, src);
    }
  }
  // Merge vertical stack pairs across stages when they don't span distinct symmetry units
  for (const st of alignmentStacks) {
    if (
      [st.a.id, st.b.id].some(
        (id) =>
          currentSourcePeers.has(id) && !symByDevice.has(id) && !fixed.has(id),
      )
    )
      continue;
    const i0 = stageOfDevice.get(st.a.id);
    const i1 = stageOfDevice.get(st.b.id);
    if (i0 === undefined || i1 === undefined || i0 === i1) continue;
    const su0 = stageMembers[i0]!.devices.map((d) =>
      symByDevice.get(d.id),
    ).find(Boolean);
    const su1 = stageMembers[i1]!.devices.map((d) =>
      symByDevice.get(d.id),
    ).find(Boolean);
    if (su0 && su1 && su0 !== su1) continue;
    const target = Math.min(i0, i1);
    const src = Math.max(i0, i1);
    mergeStageInto(target, src);
  }

  // Shared tail nodes can have several conducting peers in the same stage.
  // Move a rail source only when those peers identify a single owner.
  for (const { id, kind, net } of railBranches) {
    if (kind !== "current-source" || currentSourcePeers.has(id)) continue;
    const targets = new Set(
      (branchPeers.get(net) ?? []).flatMap(
        (peer) => stageOfDevice.get(peer.id) ?? [],
      ),
    );
    const [target] = targets;
    if (targets.size === 1 && target !== undefined)
      moveCurrentSource(id, target);
  }

  // A dedicated mirror reference can share its axis follower's lower band
  // even when the control net alone does not join their conducting stages.
  for (const { diodeId, memberIds } of mirrorGroups) {
    if (!diodeId) continue;
    const source = stageOfDevice.get(diodeId);
    if (
      source === undefined ||
      stageMembers[source]!.devices.some((d) => symByDevice.has(d.id))
    )
      continue;
    const followers = memberIds.filter((id) => id !== diodeId);
    const target = followers.length
      ? stageOfDevice.get(followers[0]!)
      : undefined;
    if (
      target !== undefined &&
      target !== source &&
      followers.every(
        (id) =>
          stageOfDevice.get(id) === target &&
          symByDevice.get(id)?.axis.includes(id),
      )
    ) {
      mergeStageInto(target, source);
    }
  }
}
