import type { Point } from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { draftingBounds } from "../geometry.js";
import { compareIds } from "../recognize.js";
import type { AutoLayoutOptions, Placement } from "../types.js";
import { isMarkerV2 } from "./energy-device-roles.js";
import { parallelPassiveGroupsV2 } from "./motif-passives.js";
import { isTrueRailV2 } from "./placement-rails.js";
import {
  complementaryInverterPairsV2,
  hasAlignedBlockFlowV2,
} from "./placer-pin-alignment.js";
import {
  placementEscapeBoundsV2,
  placementLabelBoundsV2,
  poseOf,
  rectsOverlap,
  scorePlacementProxyV2,
} from "./placer-scoring.js";
import type {
  CompiledCircuitIR,
  CompiledNetV2,
  PlacementCandidateV2,
} from "./types.js";

export function worldPin(
  ir: CompiledCircuitIR,
  candidate: PlacementCandidateV2,
  id: string,
  name: string,
) {
  const at = candidate.placements.get(id);
  const pin = at && poseOf(ir.instances.get(id)!, at)?.pinOffsets.get(name);
  if (!at || !pin?.visible) return;
  return {
    contact: {
      x: at.position.x + pin.contact.x,
      y: at.position.y + pin.contact.y,
    },
    outward: pin.outward,
  };
}

export function perturbation(
  ir: CompiledCircuitIR,
  candidate: PlacementCandidateV2,
  moves: ReadonlyMap<string, Placement>,
  rigidGroups: readonly (readonly string[])[] = [],
): PlacementCandidateV2 | undefined {
  const placements = new Map(candidate.placements);
  for (const [id, at] of moves) placements.set(id, at);
  const boxes = [...placements].flatMap(([id, at]) => {
    const pose = poseOf(ir.instances.get(id)!, at);
    return pose
      ? [{ id, box: placementEscapeBoundsV2(pose, at.position) }]
      : [];
  });
  for (const a of boxes) {
    if (!moves.has(a.id)) continue;
    if (
      boxes.some(
        (b) =>
          b.id !== a.id &&
          !rigidGroups.some(
            (group) => group.includes(a.id) && group.includes(b.id),
          ) &&
          rectsOverlap(a.box, b.box, ir.grid),
      )
    )
      return;
  }
  return {
    ...candidate,
    placements,
    reservedLabelBoxes: [...placements].flatMap(([id, at]) => {
      const inst = ir.instances.get(id)!;
      const pose = poseOf(inst, at);
      return (pose && placementLabelBoundsV2(inst, pose, at.position)) ?? [];
    }),
    proxyEnergy: scorePlacementProxyV2(
      ir,
      placements,
      candidate.localRailClusters,
    ),
  };
}

function alignmentShifts(
  ir: CompiledCircuitIR,
  candidate: PlacementCandidateV2,
  id: string,
  nets: readonly CompiledNetV2[],
  trouble: ReadonlyMap<string, { corners: number }>,
  axes: readonly ("x" | "y")[],
) {
  const alignments = nets.flatMap((net) => {
    const corners = trouble.get(net.logicalNetId)?.corners ?? 0;
    if (corners < 2) return [];
    const pins = net.terminals.flatMap(({ instanceId, pinName }) => {
      const pin = worldPin(ir, candidate, instanceId, pinName);
      return pin ? [{ ...pin, instanceId }] : [];
    });
    return pins
      .filter((pin) => pin.instanceId === id)
      .flatMap((own) =>
        pins
          .filter((pin) => pin.instanceId !== id)
          .flatMap((peer) =>
            axes.flatMap((axis) => {
              const along = axis === "x" ? "y" : "x";
              const distance = peer.contact[along] - own.contact[along];
              const delta = peer.contact[axis] - own.contact[axis];
              const maxShift =
                ir.instances.size >= 16 ? 6 * ir.grid : 4 * ir.grid;
              const facing =
                distance * own.outward[along] > 0 &&
                own.outward[along] === -peer.outward[along];
              const perpAlign =
                corners >= 3 &&
                ir.instances.size >= 16 &&
                own.outward[along] !== 0 &&
                peer.outward[axis] !== 0 &&
                distance * own.outward[along] > 0;
              if (
                (!facing && !perpAlign) ||
                Math.abs(delta) < ir.grid ||
                Math.abs(delta) > maxShift ||
                delta % ir.grid !== 0
              )
                return [];
              return [{ axis, delta, corners, distance: Math.abs(distance) }];
            }),
          ),
      );
  });
  alignments.sort(
    (a, b) =>
      b.corners - a.corners ||
      a.distance - b.distance ||
      Math.abs(a.delta) - Math.abs(b.delta) ||
      compareIds(a.axis, b.axis) ||
      a.delta - b.delta,
  );
  const seen = new Set<string>();
  return alignments
    .filter(({ axis, delta }) => {
      const key = axis + delta;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 3);
}

/** Try short translations whose facing signal pins would line up after the move. */
export function runPinAlignmentMicroShiftV2(
  ir: CompiledCircuitIR,
  initial: PlacementCandidateV2,
  resolver: SymbolResolver,
  options: AutoLayoutOptions,
  trouble: ReadonlyMap<string, { corners: number }>,
  hasTime: () => boolean,
  tryCandidate: (candidate: PlacementCandidateV2) => boolean,
): void {
  const markers = ir.cleaned.instances.filter((inst) =>
    isMarkerV2(inst, resolver),
  );
  const locked = new Set([
    ...markers.map(({ id }) => id),
    ...parallelPassiveGroupsV2(ir).flat(),
    ...ir.stages.flatMap(({ columns, symmetry }) => [
      ...(symmetry?.axis ?? []),
      ...columns.flatMap(({ members, parallelPassives }) =>
        parallelPassives ? members : [],
      ),
    ]),
    ...(initial.alignedStageRowIds ?? []),
    ...[...(initial.localRailClusters?.values() ?? [])]
      .flat(2)
      .map(({ instanceId }) => instanceId),
  ]);
  const columnMembers = new Set([
    ...[...ir.stacks, ...ir.columnAlignmentStacks].flatMap(({ a, b }) => [
      a.id,
      b.id,
    ]),
    ...complementaryInverterPairsV2(ir).flatMap((pair) =>
      pair.map(({ id }) => id),
    ),
  ]);
  const partners = new Map<string, string>();
  for (const { symmetry } of ir.stages) {
    for (const [a, b] of symmetry?.pairs ?? []) {
      partners.set(a, b);
      partners.set(b, a);
    }
  }
  const movable = (id: string) =>
    initial.placements.has(id) &&
    !ir.instances.get(id)?.fixed &&
    !options.fixedInstanceIds?.has(id) &&
    !locked.has(id);
  const netsByDevice = new Map<string, CompiledNetV2[]>();
  for (const net of ir.nets.values()) {
    if (net.isRail || isTrueRailV2(ir, net.logicalNetId)) continue;
    for (const id of new Set(
      net.terminals.map(({ instanceId }) => instanceId),
    )) {
      const nets = netsByDevice.get(id) ?? [];
      nets.push(net);
      netsByDevice.set(id, nets);
    }
  }
  const ranked = [...netsByDevice].flatMap(([id, nets]) => {
    const partner = partners.get(id);
    if (!movable(id) || (partner && !movable(partner))) return [];
    const devices = partner ? [id, partner] : [id];
    const axes: ("x" | "y")[] = [];
    if (!partner && !columnMembers.has(id)) axes.push("x");
    if (
      !devices.some((member) =>
        hasAlignedBlockFlowV2(ir, initial.placements, member),
      )
    )
      axes.push("y");
    const corners = [
      ...new Set(nets.map(({ logicalNetId }) => logicalNetId)),
    ].reduce((sum, net) => sum + (trouble.get(net)?.corners ?? 0), 0);
    return corners >= 2 && axes.length
      ? [{ id, nets, devices, axes, corners }]
      : [];
  });
  ranked.sort((a, b) => b.corners - a.corners || compareIds(a.id, b.id));

  const indirectLocked = new Set<string>(options.fixedInstanceIds ?? []);
  for (const owner of [...ir.cleaned.layoutGroups, ...ir.cleaned.constraints]) {
    if (owner.locked) {
      for (const id of owner.objectIds) indirectLocked.add(id);
    }
  }
  const lockedDrafting = new Set(
    (ir.cleaned.drafting?.objects ?? [])
      .filter(({ id, locked }) => locked || indirectLocked.has(id))
      .map(({ id }) => id),
  );
  const obstacles = lockedDrafting.size
    ? draftingBounds(ir.cleaned, resolver).filter(({ id }) =>
        lockedDrafting.has(id),
      )
    : [];
  let current = initial;
  const moved = new Set<string>();
  const maxRanked = ir.instances.size >= 16 ? 10 : 6;
  for (const { id, nets, devices, axes } of ranked.slice(0, maxRanked)) {
    if (!hasTime()) break;
    if (devices.some((member) => moved.has(member))) continue;
    for (const { axis, delta } of alignmentShifts(
      ir,
      current,
      id,
      nets,
      trouble,
      axes,
    )) {
      if (!hasTime()) return;
      const moves = new Map(
        devices.map((member) => {
          const at = current.placements.get(member)!;
          const position: Point = {
            ...at.position,
            [axis]: at.position[axis] + delta,
          };
          return [member, { ...at, position }] as const;
        }),
      );
      if (
        [...moves].some(([member, at]) => {
          const pose = poseOf(ir.instances.get(member)!, at);
          return (
            !pose ||
            obstacles.some(({ bounds }) =>
              rectsOverlap(
                placementEscapeBoundsV2(pose, at.position),
                bounds,
                ir.grid,
              ),
            )
          );
        })
      )
        continue;
      const candidate = perturbation(ir, current, moves, [devices]);
      if (candidate && tryCandidate(candidate)) {
        current = candidate;
        devices.forEach((member) => moved.add(member));
        break;
      }
    }
  }
}
