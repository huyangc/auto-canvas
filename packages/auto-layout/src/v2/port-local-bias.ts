import { foldNetName, type Point } from "@icm/model";
import { decoupledSignalPortClusters } from "../multi-port-nets.js";
import type { Placement } from "../types.js";
import {
  placementEscapeBoundsV2,
  placementLabelBoundsV2,
  poseOf,
  rectsOverlap,
  snapToGrid,
} from "./placer-scoring.js";
import type { PortPeerV2 } from "./port-seats.js";
import type {
  CompiledCircuitIR,
  CompiledInstanceV2,
  CompiledNetV2,
  PoseOptionV2,
} from "./types.js";

export function isRepeatedPortV2(
  ir: CompiledCircuitIR,
  inst: CompiledInstanceV2,
  net: CompiledNetV2,
): boolean {
  const ports = new Set(
    [...ir.nets.values()]
      .filter((peer) => peer.logicalNetId === net.logicalNetId)
      .flatMap(({ terminals }) =>
        terminals.flatMap(({ instanceId }) =>
          ir.instances.get(instanceId)?.kind === "port" ? [instanceId] : [],
        ),
      ),
  );
  if (ports.size >= 2) return true;
  const terminals = ir.cleaned.netlist?.terminals ?? [];
  const names = new Set(
    terminals
      .filter(({ interfaceInstanceIds }) =>
        interfaceInstanceIds.includes(inst.id),
      )
      .map(({ name }) => foldNetName(name)),
  );
  for (const { name, interfaceInstanceIds } of terminals) {
    if (!names.has(foldNetName(name))) continue;
    for (const id of interfaceInstanceIds)
      if (ir.instances.get(id)?.kind === "port") ports.add(id);
  }
  return ports.size >= 2;
}

export function isLocalBiasOrRepeatedPortV2(
  ir: CompiledCircuitIR,
  inst: CompiledInstanceV2,
  net: CompiledNetV2 | undefined,
): boolean {
  if (inst.kind !== "port" || !net || net.isRail) return false;
  if (isRepeatedPortV2(ir, inst, net)) return true;
  const hosts = [...ir.nets.values()]
    .filter(({ logicalNetId }) => logicalNetId === net.logicalNetId)
    .flatMap(({ terminals }) => terminals)
    .filter(({ instanceId }) => ir.instances.get(instanceId)?.kind !== "port");
  if (
    !hosts.length ||
    !hosts.every(
      ({ instanceId, pinName }) =>
        ir.instances.get(instanceId)?.channel?.gate === pinName,
    )
  )
    return false;
  if (
    [...ir.instances.values()].filter(({ kind }) => kind === "port").length >= 2
  )
    return true;

  const columns = ir.stages.flatMap(({ columns }) => columns);
  const interior = new Set(
    columns.slice(1, -1).flatMap(({ members }) => members),
  );
  return hosts.every(({ instanceId }) => interior.has(instanceId));
}

export function findLocalBiasPortSeatV2(
  ir: CompiledCircuitIR,
  inst: CompiledInstanceV2,
  net: CompiledNetV2,
  peerPts: readonly PortPeerV2[],
  placements: ReadonlyMap<string, Placement>,
  isSeatClear: (pose: PoseOptionV2, pt: Point, pad: number) => boolean,
): { pos: Point; pose: PoseOptionV2 } | undefined {
  if (net.isRail || !peerPts.length) return;
  if (net.policy === "local-port-clusters") {
    const group = ir.frozenPinGroups.find(({ netId }) => netId === net.netId);
    const cluster = decoupledSignalPortClusters(
      ir.cleaned,
      net.netId,
      net.terminals,
      ir.roles,
      group?.contacts ?? [],
      [],
      group?.portAssociations,
    )?.find(({ port }) => port.instanceId === inst.id);
    if (cluster) {
      peerPts = peerPts.filter((peer) =>
        cluster.hosts.some(
          ({ instanceId, pinName }) =>
            peer.instanceId === instanceId && peer.pinName === pinName,
        ),
      );
    }
  }
  if (!peerPts.length) return;
  const grid = ir.grid;
  const obstacles = [...placements].flatMap(([id, at]) => {
    if (id === inst.id) return [];
    const other = ir.instances.get(id)!;
    const pose = poseOf(other, at);
    if (!pose) return [];
    return [
      placementEscapeBoundsV2(pose, at.position),
      placementLabelBoundsV2(other, pose, at.position),
    ].flatMap((box) => box ?? []);
  });
  const distance = (a: Point, b: Point) =>
    Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
  const center = {
    x: peerPts.reduce((sum, { pt }) => sum + pt.x, 0) / peerPts.length,
    y: peerPts.reduce((sum, { pt }) => sum + pt.y, 0) / peerPts.length,
  };
  const nearby = [...peerPts]
    .sort((a, b) => distance(a.pt, center) - distance(b.pt, center))
    .slice(0, 3);
  const seats = nearby.flatMap(({ pt, outward }) => {
    if (!outward) return [];
    return [2, 3, 4, 5, 6].flatMap((step) =>
      [0, grid, -grid, 2 * grid, -2 * grid].map((offset) => ({
        contact: {
          x: pt.x + step * grid * outward.x + offset * outward.y,
          y: pt.y + step * grid * outward.y + offset * outward.x,
        },
        outward,
      })),
    );
  });
  if (peerPts.length === 2) {
    const [a, b] = [...peerPts].sort((a, b) => a.pt.x - b.pt.x);
    if (a?.outward?.x === 1 && b?.outward?.x === -1)
      seats.unshift({ contact: center, outward: a.outward });
  }
  const current = placements.get(inst.id);
  for (const { contact, outward } of seats) {
    const pose = inst.poses.find(({ pinOffsets }) => {
      const pin = pinOffsets.get("P");
      return pin?.outward.x === -outward.x && pin.outward.y === -outward.y;
    });
    const pin = pose?.pinOffsets.get("P");
    if (!pose || !pin) continue;
    const pos = {
      x: snapToGrid(contact.x - pin.contact.x, grid),
      y: snapToGrid(contact.y - pin.contact.y, grid),
    };
    if (
      current?.position.x === pos.x &&
      current.position.y === pos.y &&
      current.rotation === pose.rotation &&
      current.mirror === pose.mirror
    )
      continue;
    if (!isSeatClear(pose, pos, grid)) continue;
    const body = placementEscapeBoundsV2(pose, pos);
    const label = placementLabelBoundsV2(inst, pose, pos);
    if (
      obstacles.every(
        (box) =>
          !rectsOverlap(body, box, grid) &&
          (!label || !rectsOverlap(label, box, 2)),
      )
    )
      return { pos, pose };
  }
}
