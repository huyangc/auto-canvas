import {
  findLocalBiasPortSeatV2,
  isLocalBiasOrRepeatedPortV2,
  isRepeatedPortV2,
} from "./port-local-bias.js";
import { portNet, portSymmetrySideV2 } from "./port-topology.js";
import { railPortSideV2 } from "./placement-rails.js";
import type { DerivedRect, Point } from "@icm/model";
import { compareIds } from "../recognize.js";
import type { Placement } from "../types.js";
import {
  placementEscapeBoundsV2,
  placementLabelBoundsV2,
  poseOf,
  rectsOverlap,
  snapToGrid,
} from "./placer-scoring.js";
import { crossHalfBridgeNetsV2, type TopologyState } from "./placer-stages.js";
import {
  effectivePortHostCoordV2,
  exteriorPortLabelClearV2,
  findClearExteriorPortSeatV2,
  findTakeoffAlignedPerimeterX,
  isIntermediateTapPortV2,
  localSymmetricPortSeatV2,
  placeTapPortCorridorV2,
  portPeersV2,
  preferredExteriorSignalSideV2,
  resolveBiasOrFreeHorizontalSideV2,
  rightmostSignalInputV2,
  singleHostPortSeatV2,
  type PortPeerV2,
} from "./port-seats.js";
import type {
  CompiledCircuitIR,
  CompiledInstanceV2,
  PoseOptionV2,
} from "./types.js";

function portPerimeterMarginV2(
  ir: CompiledCircuitIR,
  horizontal: boolean,
): number {
  if (
    horizontal &&
    ir.stages.some((stage) => crossHalfBridgeNetsV2(ir, stage).length)
  )
    return 2 * ir.grid;
  return (ir.instances.size <= 14 ? 4 : 6) * ir.grid;
}

export function oppositePortSeatV2(
  ir: CompiledCircuitIR,
  placements: ReadonlyMap<string, Placement>,
  port: CompiledInstanceV2,
  nearer = false,
): Placement | undefined {
  const net = portNet(ir, port);
  const at = placements.get(port.id);
  if (
    !net ||
    !at ||
    port.fixed ||
    net.isRail ||
    railPortSideV2(ir, net) ||
    portSymmetrySideV2(ir, port)
  )
    return;
  const hosts = portPeersV2(ir, net, placements);
  if (!hosts.length) return;
  const hostX = hosts.reduce((sum, { pt }) => sum + pt.x, 0) / hosts.length;
  const hostY = effectivePortHostCoordV2(hosts, "y", ir.grid, at.position.y);
  const others = [...placements].flatMap(([id, placement]) => {
    if (id === port.id) return [];
    const inst = ir.instances.get(id)!;
    const pose = poseOf(inst, placement);
    if (!pose) return [];
    const box = placementEscapeBoundsV2(pose, placement.position);
    const label = placementLabelBoundsV2(inst, pose, placement.position);
    return [{ id, kind: inst.kind, box, label }];
  });
  const core = others.filter(
    ({ kind }) => kind !== "port" && kind !== "ground" && kind !== "vdd",
  );
  const minX = Math.min(...core.map(({ box }) => box.x));
  const maxX = Math.max(...core.map(({ box }) => box.x + box.width));
  const outward = poseOf(port, at)?.pinOffsets.get("P")?.outward.x;
  const side =
    !nearer && outward === 1 && at.position.x <= minX
      ? "right"
      : !nearer && outward === -1 && at.position.x >= maxX
        ? "left"
        : hostX <= (minX + maxX) / 2
          ? "left"
          : "right";
  const pose = port.poses.find(
    (option) =>
      option.pinOffsets.get("P")?.outward.x === (side === "left" ? 1 : -1),
  );
  if (!pose) return;
  const margin = portPerimeterMarginV2(ir, true);
  const origin = {
    x: snapToGrid(
      (side === "left" ? minX - margin - pose.hitBounds.width : maxX + margin) -
        pose.hitBounds.x,
      ir.grid,
    ),
    y: snapToGrid(hostY - pose.pinOffsets.get("P")!.contact.y, ir.grid),
  };
  const labels = others.flatMap(({ label }) => label ?? []);
  const position = findClearExteriorPortSeatV2(
    ir,
    port,
    pose,
    origin,
    side,
    others,
    labels,
    (pose, position, pad) => {
      const box = placementEscapeBoundsV2(pose, position);
      return (
        !others.some((other) => rectsOverlap(box, other.box, pad)) &&
        !labels.some((label) => rectsOverlap(box, label, pad))
      );
    },
  );
  if (position)
    return { position, rotation: pose.rotation, mirror: pose.mirror };
}

export function placePerimeterPortsV2(
  ir: CompiledCircuitIR,
  state: TopologyState,
  placements: ReadonlyMap<string, Placement>,
  devEnv: { minX: number; maxX: number; minY: number; maxY: number },
  fixedCoreBounds: readonly { id: string; box: DerivedRect }[],
  placedDeviceBounds: readonly { id: string; box: DerivedRect }[],
  reservedLabelBoxes: readonly DerivedRect[],
  placedPinPts: readonly { netId: string | undefined; pt: Point }[],
  recordDevice: (id: string, pos: Point, pose: PoseOptionV2) => void,
  isSeatClear: (pose: PoseOptionV2, pt: Point, pad?: number) => boolean,
  findClearSeat: (
    pose: PoseOptionV2,
    x: number,
    y: number,
    dir: 1,
    pad: number,
  ) => Point,
): void {
  const grid = ir.grid;
  const edgeQueues: Record<
    "left" | "right" | "top" | "bottom",
    {
      inst: CompiledInstanceV2;
      hostY: number;
      hostX: number;
      netId: string | undefined;
      peerPts: PortPeerV2[];
    }[]
  > = { left: [], right: [], top: [], bottom: [] };

  const curEnv = placedDeviceBounds.length
    ? {
        minX: Math.min(...placedDeviceBounds.map((b) => b.box.x)),
        maxX: Math.max(...placedDeviceBounds.map((b) => b.box.x + b.box.width)),
        minY: Math.min(...placedDeviceBounds.map((b) => b.box.y)),
        maxY: Math.max(
          ...placedDeviceBounds.map((b) => b.box.y + b.box.height),
        ),
      }
    : devEnv;

  const core = {
    minX: Math.min(devEnv.minX, ...fixedCoreBounds.map(({ box }) => box.x)),
    maxX: Math.max(
      devEnv.maxX,
      ...fixedCoreBounds.map(({ box }) => box.x + box.width),
    ),
  };
  for (const inst of [...ir.instances.values()].sort((a, b) =>
    compareIds(a.id, b.id),
  )) {
    if (inst.kind !== "port" || (inst.fixed && placements.has(inst.id))) {
      continue;
    }
    const baseNetEntry = [...ir.nets.values()].find((n) =>
      n.terminals.some((t) => t.instanceId === inst.id),
    );
    const netId = baseNetEntry?.netId ?? ir.roles.pinNet(inst.id, "P");
    const net = netId ? ir.nets.get(netId) : undefined;
    const railSide = railPortSideV2(ir, net);
    const isRail =
      !!railSide ||
      (net?.isRail ?? (netId ? ir.roles.rails.has(netId) : false));
    const peerPts = portPeersV2(ir, net, placements);
    const exterior = preferredExteriorSignalSideV2(ir, inst, net);
    const side =
      railSide ?? exterior ?? state.portEdgeSide.get(inst.id) ?? "left";
    const localSeat =
      !isRail &&
      side !== "bottom" &&
      (!exterior || portSymmetrySideV2(ir, inst)) &&
      localSymmetricPortSeatV2(
        ir,
        inst,
        net,
        peerPts,
        placedDeviceBounds,
        isSeatClear,
      );
    if (localSeat) {
      recordDevice(inst.id, localSeat.pos, localSeat.pose);
      continue;
    }
    if (side === "corridor" && netId && !isRail) {
      const corridorSeat = placeTapPortCorridorV2(
        ir,
        inst,
        netId,
        peerPts,
        placedDeviceBounds,
        reservedLabelBoxes,
        placedPinPts,
        isSeatClear,
        net?.role === "output" && portSymmetrySideV2(ir, inst) !== undefined,
      );
      if (corridorSeat) {
        recordDevice(inst.id, corridorSeat.pos, corridorSeat.pose);
        continue;
      }
    }
    if (net && !isRail && isLocalBiasOrRepeatedPortV2(ir, inst, net)) {
      const inset = ({ pt }: PortPeerV2) =>
        Math.min(pt.x - core.minX, core.maxX - pt.x);
      const interiorPeers = peerPts.every((peer) => inset(peer) > 2 * grid)
        ? peerPts
        : isRepeatedPortV2(ir, inst, net)
          ? peerPts.filter((peer) => inset(peer) > 4 * grid)
          : [];
      if (interiorPeers.length) {
        const seat = findLocalBiasPortSeatV2(
          ir,
          inst,
          net,
          interiorPeers,
          placements,
          isSeatClear,
        );
        if (seat) {
          recordDevice(inst.id, seat.pos, seat.pose);
          continue;
        }
      }
    }
    const hostX = effectivePortHostCoordV2(
      peerPts,
      "x",
      grid,
      (curEnv.minX + curEnv.maxX) / 2,
    );
    const hostY = effectivePortHostCoordV2(
      peerPts,
      "y",
      grid,
      (curEnv.minY + curEnv.maxY) / 2,
    );
    const edgeSide =
      exterior ??
      resolveBiasOrFreeHorizontalSideV2(
        ir,
        inst,
        hostX,
        curEnv,
        side === "corridor" ? "top" : side,
        peerPts.map(({ pt }) => pt),
        state.flippedHorizontalPorts.has(inst.id),
      );
    const [peer] = peerPts;
    if (!isRail && peer && peerPts.length === 1 && exterior !== "right") {
      const seat = singleHostPortSeatV2(
        ir,
        inst,
        peer.pt,
        peer.outward,
        exterior && !portSymmetrySideV2(ir, inst) ? core : devEnv,
        edgeSide,
        (pose, point, pad) =>
          isSeatClear(pose, point, pad) &&
          (!exterior ||
            exteriorPortLabelClearV2(
              inst,
              pose,
              point,
              exterior,
              [...placedDeviceBounds, ...fixedCoreBounds],
              reservedLabelBoxes,
            )),
      );
      if (seat) {
        recordDevice(inst.id, seat.pos, seat.pose);
        continue;
      }
    }
    edgeQueues[edgeSide].push({ inst, hostY, hostX, netId, peerPts });
  }

  for (const side of ["left", "right", "top", "bottom"] as const) {
    const queue = edgeQueues[side];
    if (!queue.length) continue;
    const horiz = side === "left" || side === "right";
    if (!horiz) {
      // Spread repeated rail ports on the same rail net across their host columns
      // instead of clumping every duplicate VDD/VSS port at the global centroid.
      const byRailNet = new Map<string, typeof queue>();
      for (const item of queue) {
        const net = item.netId ? ir.nets.get(item.netId) : undefined;
        const isRail =
          !!railPortSideV2(ir, net) ||
          (net?.isRail ??
            (item.netId ? ir.roles.rails.has(item.netId) : false));
        if (!isRail || !item.netId || item.peerPts.length < 2) continue;
        const list = byRailNet.get(item.netId) ?? [];
        list.push(item);
        byRailNet.set(item.netId, list);
      }
      for (const group of byRailNet.values()) {
        if (group.length < 2) continue;
        const hostXs = [
          ...new Set(
            group[0]!.peerPts.map(({ pt }) => Math.round(pt.x / grid) * grid),
          ),
        ].sort((a, b) => a - b);
        if (hostXs.length < 2) continue;
        group.sort((a, b) => compareIds(a.inst.id, b.inst.id));
        const k = group.length;
        for (let i = 0; i < k; i++) {
          const lo = Math.floor((i * hostXs.length) / k);
          const hi = Math.max(
            lo + 1,
            Math.floor(((i + 1) * hostXs.length) / k),
          );
          const slice = hostXs.slice(lo, hi);
          const targetX = slice[Math.floor(slice.length / 2)]!;
          group[i]!.hostX = targetX;
        }
      }
    }
    queue.sort((a, b) =>
      horiz
        ? a.hostY - b.hostY || compareIds(a.inst.id, b.inst.id)
        : a.hostX - b.hostX || compareIds(a.inst.id, b.inst.id),
    );
    let lastCoord = -Infinity;
    for (const { inst, hostY, hostX, netId, peerPts } of queue) {
      const wantPose =
        side === "left"
          ? inst.poses.find((p) => (p.pinOffsets.get("P")?.outward.x ?? 0) > 0)
          : side === "right"
            ? inst.poses.find(
                (p) => (p.pinOffsets.get("P")?.outward.x ?? 0) < 0,
              )
            : side === "top"
              ? inst.poses.find(
                  (p) => (p.pinOffsets.get("P")?.outward.y ?? 0) > 0,
                )
              : inst.poses.find(
                  (p) => (p.pinOffsets.get("P")?.outward.y ?? 0) < 0,
                );
      const pose = wantPose ?? inst.poses[0];
      if (!pose) continue;
      const pPin = pose.pinOffsets.get("P")?.contact ?? { x: 0, y: 0 };
      const margin = portPerimeterMarginV2(ir, horiz);
      const exterior = preferredExteriorSignalSideV2(
        ir,
        inst,
        netId ? ir.nets.get(netId) : undefined,
      );
      const useFixedCore = exterior && !portSymmetrySideV2(ir, inst);
      let x: number;
      let y: number;
      if (horiz) {
        const inputRight =
          side === "right" && exterior === "right"
            ? rightmostSignalInputV2(ir, placements)
            : -Infinity;
        x =
          side === "left"
            ? snapToGrid(
                (useFixedCore
                  ? Math.min(curEnv.minX, core.minX)
                  : curEnv.minX) -
                  margin -
                  (pose.hitBounds.x + pose.hitBounds.width),
                grid,
              )
            : snapToGrid(
                Math.max(
                  curEnv.maxX,
                  useFixedCore ? core.maxX : -Infinity,
                  inputRight,
                ) +
                  margin -
                  pose.hitBounds.x,
                grid,
              );
        const minSpacing = Math.max(5 * grid, inst.labelSize.height + 3 * grid);
        y = snapToGrid(Math.max(hostY - pPin.y, lastCoord + minSpacing), grid);
        lastCoord = y;
      } else {
        y =
          side === "top"
            ? snapToGrid(
                curEnv.minY -
                  margin -
                  (pose.hitBounds.y + pose.hitBounds.height),
                grid,
              )
            : snapToGrid(curEnv.maxY + margin - pose.hitBounds.y, grid);
        const alignedX = isIntermediateTapPortV2(ir, inst)
          ? findTakeoffAlignedPerimeterX(
              grid,
              y + pPin.y,
              peerPts,
              hostX,
              placedDeviceBounds,
              placedPinPts.filter((p) => p.netId !== netId).map((p) => p.pt),
            )
          : hostX;
        x = snapToGrid(Math.max(alignedX - pPin.x, lastCoord + 6 * grid), grid);
        lastCoord = x;
      }
      const seat =
        (exterior &&
          findClearExteriorPortSeatV2(
            ir,
            inst,
            pose,
            { x, y },
            exterior,
            placedDeviceBounds,
            reservedLabelBoxes,
            isSeatClear,
          )) ??
        findClearSeat(pose, x, y, 1, 2);
      recordDevice(inst.id, seat, pose);
    }
  }
}
