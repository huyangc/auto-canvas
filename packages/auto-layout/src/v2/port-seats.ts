import type { TopologyState } from "./placer-stages.js";
import type { Placement } from "../types.js";
import type { DerivedRect, Point } from "@icm/model";
import {
  outputExitsDownV2,
  portNet,
  portSymmetrySideV2,
  symmetricOutputPartnerV2,
} from "./port-topology.js";
import type { PortExteriorV2 } from "./energy-envelope.js";
import {
  placementEscapeBoundsV2,
  placementLabelBoundsV2,
  poseOf,
  rectAt,
  rectsOverlap,
  snapToGrid,
} from "./placer-scoring.js";
import type {
  CompiledCircuitIR,
  CompiledInstanceV2,
  CompiledNetV2,
  PoseOptionV2,
} from "./types.js";

function distPointToRect(pt: Point, r: DerivedRect): number {
  const dx = Math.max(r.x - pt.x, 0, pt.x - (r.x + r.width));
  const dy = Math.max(r.y - pt.y, 0, pt.y - (r.y + r.height));
  return Math.hypot(dx, dy);
}

function rectsOverlapPad(a: DerivedRect, b: DerivedRect, pad = 0): boolean {
  return (
    a.x < b.x + b.width + pad &&
    b.x < a.x + a.width + pad &&
    a.y < b.y + b.height + pad &&
    b.y < a.y + a.height + pad
  );
}

function orthoSegHitsRect(
  a: Point,
  b: Point,
  r: DerivedRect,
  pad = 1,
): boolean {
  const minX = Math.min(a.x, b.x);
  const maxX = Math.max(a.x, b.x);
  const minY = Math.min(a.y, b.y);
  const maxY = Math.max(a.y, b.y);
  return (
    maxX >= r.x - pad &&
    minX <= r.x + r.width + pad &&
    maxY >= r.y - pad &&
    minY <= r.y + r.height + pad
  );
}

type PerimeterSide = "left" | "right" | "top" | "bottom";
export type PortSideV2 = PerimeterSide | "corridor";

function isActiveStageInstance(
  inst: CompiledInstanceV2 | undefined,
): inst is CompiledInstanceV2 {
  return inst?.kind === "mos" || inst?.kind === "bjt" || inst?.kind === "block";
}

function isTerminalStageFeedbackOutputV2(
  ir: CompiledCircuitIR,
  net: CompiledNetV2,
): boolean {
  if (net.isRail || net.diodeOnlyDriver) return false;
  const activeRanks = new Set<number>();
  for (const [id, rank] of ir.forwardRanks) {
    if (Number.isFinite(rank) && isActiveStageInstance(ir.instances.get(id))) {
      activeRanks.add(rank);
    }
  }
  if (activeRanks.size < 2) return false;
  const maxRank = Math.max(...activeRanks);

  let hasTerminalDriver = false;
  for (const { instanceId, pinName, role } of net.terminals) {
    const inst = ir.instances.get(instanceId);
    if (!isActiveStageInstance(inst)) continue;
    const rank = ir.forwardRanks.get(instanceId);
    const ch = inst.channel;
    if (
      (ch?.gate === pinName || role.includes("input")) &&
      (rank === undefined || !Number.isFinite(rank) || rank >= maxRank)
    ) {
      return false;
    }
    if (
      rank === maxRank &&
      (ch?.drain === pinName || role.includes("output")) &&
      !(
        ch?.drain === pinName &&
        ir.logicalRoles.pinNet(instanceId, ch.gate) === net.logicalNetId
      )
    ) {
      hasTerminalDriver = true;
    }
  }
  return hasTerminalDriver;
}

function horizontalSideLock(
  ir: CompiledCircuitIR,
  inst: CompiledInstanceV2,
  net: CompiledNetV2,
): "left" | "right" | "fixed" | undefined {
  const symmetry = portSymmetrySideV2(ir, inst);
  if (symmetry) return symmetry;
  if (net.isRail || net.role === "supply" || net.role === "ground")
    return "fixed";
  const isBiasRef =
    Boolean(net.diodeOnlyDriver) ||
    ir.mirrorGroups.some((group) => group.gateNetId === net.logicalNetId);
  const terminals = ir.cleaned.netlist?.terminals ?? [];
  const ownsNet = (terminal: (typeof terminals)[number]) =>
    terminal.interfaceInstanceIds.includes(inst.id) ||
    terminal.netId === net.netId ||
    ir.nets.get(terminal.netId)?.logicalNetId === net.logicalNetId;
  if (
    terminals.some((t) => ownsNet(t) && t.direction === "output") ||
    (net.role === "output" && net.hasNonDiodeDriver) ||
    isTerminalStageFeedbackOutputV2(ir, net)
  ) {
    return "right";
  }
  if (isBiasRef) return undefined;
  if (
    terminals.some((t) => ownsNet(t) && t.direction === "input") ||
    net.role === "input"
  ) {
    return "left";
  }
  return undefined;
}

function canFlipHorizontalPortV2(
  ir: CompiledCircuitIR,
  inst: CompiledInstanceV2,
  side: PortSideV2 | undefined,
): boolean {
  if (
    inst.kind !== "port" ||
    inst.fixed ||
    (side !== "left" && side !== "right")
  )
    return false;
  const net = portNet(ir, inst);
  return net !== undefined && !horizontalSideLock(ir, inst, net);
}

export function resolveBiasOrFreeHorizontalSideV2(
  ir: CompiledCircuitIR,
  inst: CompiledInstanceV2,
  hostX: number | undefined,
  curEnv: { minX: number; maxX: number } | undefined,
  preferredSide: PerimeterSide,
  hostPoints: readonly Point[] = [],
  flip = false,
): PerimeterSide {
  if (preferredSide !== "left" && preferredSide !== "right")
    return preferredSide;
  const net = portNet(ir, inst);
  if (!net) return preferredSide;
  const lock = horizontalSideLock(ir, inst, net);
  if (lock) return lock === "fixed" ? preferredSide : lock;
  let side: PerimeterSide = preferredSide;
  if (hostX !== undefined && curEnv) {
    const mid = (curEnv.minX + curEnv.maxX) / 2;
    const oneHalf =
      hostPoints.length > 0 &&
      (hostPoints.every((point) => point.x <= mid - ir.grid) ||
        hostPoints.every((point) => point.x >= mid + ir.grid));
    const bias =
      net.diodeOnlyDriver ||
      ir.mirrorGroups.some((group) => group.gateNetId === net.logicalNetId);
    if (bias || oneHalf) side = hostX <= mid ? "left" : "right";
  }
  return flip ? (side === "left" ? "right" : "left") : side;
}

/** Seat a reflected interface before an intervening column when its local escape is clear. */
export function localSymmetricPortSeatV2(
  ir: CompiledCircuitIR,
  port: CompiledInstanceV2,
  net: CompiledNetV2 | undefined,
  peers: readonly PortPeerV2[],
  bounds: readonly { id: string; box: DerivedRect }[],
  isSeatClear: (pose: PoseOptionV2, point: Point, padding: number) => boolean,
): { pos: Point; pose: PoseOptionV2 } | undefined {
  if (!peers.length || (net?.role !== "input" && net?.role !== "output"))
    return undefined;
  const side = portSymmetrySideV2(ir, port);
  if (!side) return undefined;
  const dir = side === "right" ? 1 : -1;
  const grid = ir.grid;
  if (peers.some(({ outward }) => outward?.x === -dir)) return undefined;
  const hostIds = new Set(peers.map(({ instanceId }) => instanceId));
  const takeoffs = peers.map(({ pt, outward }) => ({
    x: pt.x + (outward?.x ?? 0) * grid,
    y: pt.y + (outward?.y ?? 0) * grid,
  }));
  const outerX = dir * Math.max(...takeoffs.map(({ x }) => x * dir));
  const obstacles = bounds.filter(({ id }) => !hostIds.has(id));
  const loY = Math.min(...takeoffs.map(({ y }) => y));
  const hiY = Math.max(...takeoffs.map(({ y }) => y));
  if (
    !obstacles.some(
      ({ box }) =>
        (dir > 0 ? box.x + box.width > outerX : box.x < outerX) &&
        box.y <= hiY + grid &&
        box.y + box.height >= loY - grid,
    )
  )
    return undefined;

  const pose = port.poses.find(
    (option) => option.pinOffsets.get("P")?.outward.x === -dir,
  );
  const pin = pose?.pinOffsets.get("P");
  if (!pose || !pin) return undefined;
  const y = snapToGrid((loY + hiY) / 2 - pin.contact.y, grid);
  for (const steps of [3, 2, 1]) {
    const trunkX = snapToGrid(outerX + dir * steps * grid, grid);
    const pos = {
      x: snapToGrid(trunkX + dir * grid - pin.contact.x, grid),
      y,
    };
    if (!isSeatClear(pose, pos, 2)) continue;
    const landing = { x: pos.x + pin.landing.x, y: pos.y + pin.landing.y };
    const segments = takeoffs.flatMap((takeoff, i) => [
      { from: peers[i]!.pt, to: takeoff, host: peers[i]!.instanceId },
      {
        from: takeoff,
        to: { x: landing.x, y: takeoff.y },
        host: peers[i]!.instanceId,
      },
    ]);
    segments.push({
      from: { x: landing.x, y: Math.min(loY, landing.y) },
      to: { x: landing.x, y: Math.max(hiY, landing.y) },
      host: "",
    });
    if (
      segments.every(
        ({ from, to, host }) =>
          !bounds.some(
            ({ id, box }) => id !== host && orthoSegHitsRect(from, to, box),
          ),
      )
    )
      return { pos, pose };
  }
  return undefined;
}

export function singleHostPortSeatV2(
  ir: CompiledCircuitIR,
  port: CompiledInstanceV2,
  host: Point,
  outward: Point | undefined,
  envelope: { minX: number; maxX: number },
  side: PerimeterSide,
  isSeatClear: (pose: PoseOptionV2, point: Point, padding: number) => boolean,
): { pos: Point; pose: PoseOptionV2 } | undefined {
  if (!outward || outward.y !== 0 || outward.x === 0) return undefined;
  if (side !== (outward.x < 0 ? "left" : "right")) return undefined;
  const distance = (ir.instances.size <= 40 ? 4 : 6) * ir.grid;
  const x = host.x + outward.x * distance;
  if (outward.x < 0 ? x > envelope.minX : x < envelope.maxX) return undefined;
  const pose =
    port.poses.find(
      (option) => option.pinOffsets.get("P")?.outward.x === -outward.x,
    ) ?? port.poses[0]!;
  const pin = pose.pinOffsets.get("P")?.contact ?? { x: 0, y: 0 };
  const pos = {
    x: snapToGrid(x - pin.x, ir.grid),
    y: snapToGrid(host.y - pin.y, ir.grid),
  };
  if (isSeatClear(pose, pos, 2)) return { pos, pose };
}

export function initialPortSideV2(
  ir: CompiledCircuitIR,
  inst: CompiledInstanceV2,
  variant: "flow" | "compact" | "folded",
): PortSideV2 {
  if (isIntermediateTapPortV2(ir, inst))
    return variant === "flow" ? "corridor" : "top";
  const net = portNet(ir, inst);
  if (net?.role === "supply") return "top";
  if (net?.role === "ground") return "bottom";
  const half = portSymmetrySideV2(ir, inst);
  if (net?.role === "output" && half) {
    if (variant !== "folded" && outputExitsDownV2(ir, net)) return "bottom";
    return variant === "compact" ? "top" : "corridor";
  }
  const peers = net?.terminals.filter((t) => t.instanceId !== inst.id) ?? [];
  const hasInputPeer = peers.some(
    (t) =>
      t.role.includes("input") ||
      ir.instances.get(t.instanceId)?.channel?.gate === t.pinName,
  );
  const hasOutputPeer =
    net?.hasNonDiodeDriver || peers.some((t) => t.role.includes("output"));
  const preferred =
    half ??
    (net?.role === "output" || (hasOutputPeer && !hasInputPeer)
      ? "right"
      : "left");
  return resolveBiasOrFreeHorizontalSideV2(
    ir,
    inst,
    undefined,
    undefined,
    preferred,
  );
}

/**
 * Identify a formal Cell Pin port whose net both receives from an upstream driver
 * (drain/collector/output/earlier rank) and feeds a downstream receiver (gate/base/input/later rank).
 */
export function isIntermediateTapPortV2(
  ir: CompiledCircuitIR,
  inst: CompiledInstanceV2,
): boolean {
  if (inst.kind !== "port" || inst.fixed) return false;
  const baseNetEntry = [...ir.nets.values()].find((n) =>
    n.terminals.some((t) => t.instanceId === inst.id),
  );
  const netId = baseNetEntry?.netId ?? ir.roles.pinNet(inst.id, "P");
  if (!netId || baseNetEntry?.isRail || ir.effectiveRails.has(netId)) {
    return false;
  }
  if (
    ir.roles.byNet.get(netId) === "input" ||
    (baseNetEntry &&
      (baseNetEntry.diodeOnlyDriver ||
        isTerminalStageFeedbackOutputV2(ir, baseNetEntry)))
  )
    return false;
  const peers = (baseNetEntry?.terminals ?? []).filter((t) => {
    const ti = ir.instances.get(t.instanceId);
    return (
      ti &&
      t.instanceId !== inst.id &&
      ti.kind !== "port" &&
      ti.kind !== "ground" &&
      ti.kind !== "vdd"
    );
  });
  if (peers.length < 2) return false;
  const driverIds = new Set<string>();
  const receiverIds = new Set<string>();
  for (const t of peers) {
    const ti = ir.instances.get(t.instanceId);
    if (!ti) continue;
    const ch = ti.channel;
    const isDiodeDrain =
      ch !== undefined &&
      ch.drain === t.pinName &&
      ir.logicalRoles.pinNet(t.instanceId, ch.gate) === netId;
    if (
      !isDiodeDrain &&
      (ch?.drain === t.pinName ||
        ti.kind === "source" ||
        t.role.includes("output") ||
        (ti.conductingChannel?.includes(t.pinName) &&
          ch?.gate !== t.pinName &&
          (!ch || ir.logicalRoles.pinNet(t.instanceId, ch.gate) !== netId)))
    ) {
      driverIds.add(t.instanceId);
    }
    if (ch?.gate === t.pinName || t.role.includes("input")) {
      receiverIds.add(t.instanceId);
    }
  }
  if (driverIds.size === 0 || receiverIds.size === 0) return false;
  for (const dId of driverIds) {
    for (const rId of receiverIds) {
      if (dId !== rId) return true;
    }
  }
  return false;
}

export interface PortPeerV2 {
  instanceId: string;
  pinName: string;
  pt: Point;
  outward?: Point;
}

export function portPeersV2(
  ir: CompiledCircuitIR,
  net: CompiledNetV2 | undefined,
  placements: ReadonlyMap<string, Placement>,
): PortPeerV2[] {
  return (net?.terminals ?? []).flatMap(({ instanceId, pinName }) => {
    const inst = ir.instances.get(instanceId);
    const placed = placements.get(instanceId);
    if (
      !inst ||
      !placed ||
      inst.kind === "port" ||
      inst.kind === "ground" ||
      inst.kind === "vdd"
    )
      return [];
    const pose = inst.poses.find(
      (p) => p.rotation === placed.rotation && p.mirror === placed.mirror,
    );
    const pin = pose?.pinOffsets.get(pinName);
    if (!pin?.visible) return [];
    return [
      {
        instanceId,
        pinName,
        outward: pin.outward,
        pt: {
          x: placed.position.x + pin.contact.x,
          y: placed.position.y + pin.contact.y,
        },
      },
    ];
  });
}

export function effectivePortHostCoordV2(
  peers: readonly PortPeerV2[],
  axis: "x" | "y",
  grid: number,
  fallback: number,
): number {
  if (!peers.length) return fallback;
  return (
    peers.reduce(
      (sum, { pt, outward }) => sum + pt[axis] + (outward?.[axis] ?? 0) * grid,
      0,
    ) / peers.length
  );
}

function tapSpanTakeoff(
  a: Point,
  b: Point,
  landing: Point,
  outward: Point,
  grid: number,
): Point | undefined {
  const fixed = a.x === b.x ? "x" : a.y === b.y ? "y" : undefined;
  if (
    !fixed ||
    Math.sign(a[fixed] - landing[fixed]) !== outward[fixed] ||
    a[fixed] === landing[fixed]
  ) {
    return undefined;
  }
  const along = fixed === "x" ? "y" : "x";
  if (
    Math.abs(a[along] - b[along]) < 2 * grid ||
    landing[along] <= Math.min(a[along], b[along]) ||
    landing[along] >= Math.max(a[along], b[along])
  ) {
    return undefined;
  }
  return { ...landing, [fixed]: a[fixed] };
}

/**
 * Generate and rank an interior corridor seat for an intermediate tap port,
 * checking body clearance, obstacle-free L-escape to a net peer, and label ownership.
 */
export function placeTapPortCorridorV2(
  ir: CompiledCircuitIR,
  inst: CompiledInstanceV2,
  netId: string,
  peerPts: readonly PortPeerV2[],
  placedDeviceBounds: readonly { id: string; box: DerivedRect }[],
  reservedLabelBoxes: readonly DerivedRect[],
  placedPinPts: readonly { netId: string | undefined; pt: Point }[],
  isSeatClear: (pose: PoseOptionV2, pt: Point, pad?: number) => boolean,
  allowInteriorLabel = false,
): { pos: Point; pose: PoseOptionV2 } | undefined {
  if (peerPts.length < 2) return undefined;
  const grid = ir.grid;
  const xs = peerPts.map((p) => p.pt.x);
  const ys = peerPts.map((p) => p.pt.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const midX = snapToGrid((minX + maxX) / 2, grid);
  const midY = snapToGrid((minY + maxY) / 2, grid);

  const symSpanBoxes: DerivedRect[] = [];
  for (const st of ir.stages) {
    if (!st.symmetry) continue;
    for (const [lId, rId] of st.symmetry.pairs) {
      const lb = placedDeviceBounds.find((b) => b.id === lId)?.box;
      const rb = placedDeviceBounds.find((b) => b.id === rId)?.box;
      if (!lb || !rb) continue;
      symSpanBoxes.push({
        x: Math.min(lb.x, rb.x),
        y: Math.min(lb.y, rb.y),
        width:
          Math.max(lb.x + lb.width, rb.x + rb.width) - Math.min(lb.x, rb.x),
        height:
          Math.max(lb.y + lb.height, rb.y + rb.height) - Math.min(lb.y, rb.y),
      });
    }
  }

  const candXs = new Set<number>([midX]);
  for (let dx = -3; dx <= 3; dx++) candXs.add(midX + dx * grid);
  for (const px of xs) {
    for (let dx = -2; dx <= 2; dx++) {
      const x = snapToGrid(px, grid) + dx * grid;
      if (x >= minX - 2 * grid && x <= maxX + 2 * grid) candXs.add(x);
    }
  }
  const candYs = new Set<number>([midY]);
  for (const py of ys) candYs.add(snapToGrid(py, grid));
  for (let dy = -3; dy <= 3; dy++) {
    candYs.add(midY + dy * grid);
    candYs.add(snapToGrid(minY, grid) + dy * grid);
    candYs.add(snapToGrid(maxY, grid) + dy * grid);
  }

  const spans = peerPts.flatMap(({ pt: a }, i) =>
    peerPts
      .slice(i + 1)
      .flatMap(({ pt: b }) => (a.x === b.x || a.y === b.y ? [{ a, b }] : [])),
  );
  for (const { a, b } of spans) {
    if (a.x === b.x) {
      candYs.add(snapToGrid((a.y + b.y) / 2, grid));
      const x = snapToGrid(a.x, grid);
      for (const steps of [-6, -5, -4, 4, 5, 6]) candXs.add(x + steps * grid);
    }
    if (a.y === b.y) {
      candXs.add(snapToGrid((a.x + b.x) / 2, grid));
      const y = snapToGrid(a.y, grid);
      for (const steps of [-6, -5, -4, 4, 5, 6]) candYs.add(y + steps * grid);
    }
  }

  const lw = Math.max(20, inst.labelSize.width || 24);
  const lh = Math.max(12, inst.labelSize.height || 14);
  const foreignPins = placedPinPts.filter((p) => p.netId !== netId);

  let best: { pos: Point; pose: PoseOptionV2; cost: number } | undefined;

  for (const x of candXs) {
    for (const y of candYs) {
      for (const pose of inst.poses) {
        const pOff = pose.pinOffsets.get("P");
        if (!pOff) continue;
        const pos = {
          x: snapToGrid(x - pOff.contact.x, grid),
          y: snapToGrid(y - pOff.contact.y, grid),
        };
        if (!isSeatClear(pose, pos, Math.max(2, Math.floor(grid * 0.8)))) {
          continue;
        }
        const contact = {
          x: pos.x + pOff.contact.x,
          y: pos.y + pOff.contact.y,
        };
        const landing = {
          x: pos.x + pOff.landing.x,
          y: pos.y + pOff.landing.y,
        };
        if (
          placedDeviceBounds.some((b) =>
            orthoSegHitsRect(landing, landing, b.box, 2),
          )
        ) {
          continue;
        }

        // Obstacle-aware L-escape check to at least one peer pin
        let minEscCost = Infinity;
        for (const peer of peerPts) {
          const dist =
            Math.abs(landing.x - peer.pt.x) + Math.abs(landing.y - peer.pt.y);
          const lCands: Point[][] =
            landing.x === peer.pt.x || landing.y === peer.pt.y
              ? [[landing, peer.pt]]
              : [
                  [landing, { x: peer.pt.x, y: landing.y }, peer.pt],
                  [landing, { x: landing.x, y: peer.pt.y }, peer.pt],
                ];
          for (const path of lCands) {
            const d0x = Math.sign(path[1]!.x - landing.x);
            const d0y = Math.sign(path[1]!.y - landing.y);
            if (d0x === -pOff.outward.x && d0y === -pOff.outward.y) continue;
            const sidewaysExit =
              d0x !== pOff.outward.x || d0y !== pOff.outward.y;
            let blocked = false;
            for (let k = 1; k < path.length; k++) {
              const s0 = path[k - 1]!;
              const s1 = path[k]!;
              if (
                placedDeviceBounds.some(
                  (b) =>
                    b.id !== peer.instanceId &&
                    orthoSegHitsRect(s0, s1, b.box, 1),
                )
              ) {
                blocked = true;
                break;
              }
            }
            if (!blocked) {
              const bends = Math.max(0, path.length - 2);
              const lastStart = path[path.length - 2]!;
              const sideways =
                peer.outward &&
                (Math.sign(peer.pt.x - lastStart.x) !== -peer.outward.x ||
                  Math.sign(peer.pt.y - lastStart.y) !== -peer.outward.y);
              minEscCost = Math.min(
                minEscCost,
                dist +
                  bends * 40 +
                  120 * (Number(sidewaysExit) + Number(sideways ?? false)),
              );
            }
          }
        }
        for (const { a, b } of spans) {
          const takeoff = tapSpanTakeoff(a, b, landing, pOff.outward, grid);
          if (
            !takeoff ||
            placedDeviceBounds.some(({ box }) =>
              orthoSegHitsRect(landing, takeoff, box, 1),
            )
          )
            continue;
          const dist =
            Math.abs(landing.x - takeoff.x) + Math.abs(landing.y - takeoff.y);
          minEscCost = Math.min(minEscCost, dist);
        }
        if (!Number.isFinite(minEscCost)) continue;

        // Label clearance & ownership check (outward tail + compact middle slots)
        const ox = contact.x;
        const oy = contact.y;
        const labelCands: DerivedRect[] = [
          {
            x: ox - lw / 2,
            y: oy - 12 - lh / 2,
            width: lw,
            height: lh,
          },
          {
            x: ox - lw / 2,
            y: oy + 12 - lh / 2,
            width: lw,
            height: lh,
          },
          ...(pOff.outward.x < 0
            ? [{ x: ox + 8, y: oy - lh / 2, width: lw, height: lh }]
            : pOff.outward.x > 0
              ? [{ x: ox - 8 - lw, y: oy - lh / 2, width: lw, height: lh }]
              : []),
        ];
        const hasValidLabel = labelCands.some((lb) => {
          const ownD = distPointToRect(contact, lb);
          if (ownD > grid) return false;
          if (placedDeviceBounds.some((b) => rectsOverlapPad(lb, b.box, 2))) {
            return false;
          }
          if (reservedLabelBoxes.some((r) => rectsOverlapPad(lb, r, 2))) {
            return false;
          }
          if (
            !allowInteriorLabel &&
            symSpanBoxes.some((sb) => rectsOverlapPad(lb, sb, 0))
          ) {
            return false;
          }
          if (
            foreignPins.some((fp) => distPointToRect(fp.pt, lb) <= ownD + 2)
          ) {
            return false;
          }
          return true;
        });
        if (!hasValidLabel) continue;

        const outBonus = pOff.outward.x !== 0 ? 0 : 12;
        const cost = minEscCost + outBonus + Math.abs(x - midX) * 0.25;
        if (!best || cost < best.cost) {
          best = { pos, pose, cost };
        }
      }
    }
  }
  return best ? { pos: best.pos, pose: best.pose } : undefined;
}

/** Pick a top/bottom takeoff X avoiding intervening device bodies and foreign pin columns. */
export function findTakeoffAlignedPerimeterX(
  grid: number,
  perimeterY: number,
  peerPts: readonly { instanceId: string; pt: Point }[],
  fallbackHostX: number,
  placedDeviceBounds: readonly { id: string; box: DerivedRect }[],
  foreignPins: readonly Point[],
): number {
  if (!peerPts.length) return snapToGrid(fallbackHostX, grid);
  const xs = peerPts.map((p) => p.pt.x);
  const center = snapToGrid((Math.min(...xs) + Math.max(...xs)) / 2, grid);
  const cands = new Set<number>([center, snapToGrid(fallbackHostX, grid)]);
  for (const p of peerPts) cands.add(snapToGrid(p.pt.x, grid));
  for (let d = -6; d <= 6; d++) cands.add(center + d * grid);

  let bestX = snapToGrid(fallbackHostX, grid);
  let bestScore = Infinity;
  for (const x of cands) {
    const closest = [...peerPts].sort(
      (a, b) => Math.abs(a.pt.x - x) - Math.abs(b.pt.x - x),
    )[0]!;
    const v0 = { x, y: perimeterY };
    const v1 = { x, y: closest.pt.y };
    const bodyHits = placedDeviceBounds.filter(
      (b) => b.id !== closest.instanceId && orthoSegHitsRect(v0, v1, b.box, 1),
    ).length;
    const pinColHits = foreignPins.filter(
      (fp) =>
        Math.abs(fp.x - x) < grid &&
        fp.y >= Math.min(v0.y, v1.y) &&
        fp.y <= Math.max(v0.y, v1.y),
    ).length;
    const score =
      bodyHits * 1000 +
      pinColHits * 100 +
      Math.abs(x - closest.pt.x) +
      Math.abs(x - center) * 0.1;
    if (score < bestScore) {
      bestScore = score;
      bestX = x;
    }
  }
  return bestX;
}

/** Retain both best interior-corridor and best perimeter tap-port candidates for Stage 3 routing. */
export function ensureTapPortFinalistDiversityV2(
  ir: CompiledCircuitIR,
  pool: readonly import("./types.js").PlacementCandidateV2[],
  finalists: import("./types.js").PlacementCandidateV2[],
  polishFn: (
    ir: CompiledCircuitIR,
    c: import("./types.js").PlacementCandidateV2,
  ) => import("./types.js").PlacementCandidateV2,
): import("./types.js").PlacementCandidateV2[] {
  const tapIds = [...ir.instances.values()]
    .filter((i) => isIntermediateTapPortV2(ir, i))
    .map((i) => i.id);
  if (!tapIds.length || pool.length <= 1 || !finalists.length) {
    return finalists;
  }
  const devXs = (c: import("./types.js").PlacementCandidateV2) =>
    [...c.placements.entries()]
      .filter(([id]) => {
        const k = ir.instances.get(id)?.kind;
        return k && k !== "port" && k !== "ground" && k !== "vdd";
      })
      .map(([, p]) => p.position.x);
  const isInteriorTap = (c: import("./types.js").PlacementCandidateV2) => {
    const xs = devXs(c);
    if (!xs.length) return false;
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    return tapIds.some((id) => {
      const px = c.placements.get(id)?.position.x;
      return px !== undefined && px >= minX && px <= maxX;
    });
  };
  const out = [...finalists];
  for (const wantInterior of [true, false]) {
    if (out.some((c) => isInteriorTap(c) === wantInterior)) continue;
    const alt = pool.find((c) => isInteriorTap(c) === wantInterior);
    if (alt) out[out.length - 1] = polishFn(ir, alt);
  }
  return out;
}

/** Formal directions take precedence over inferred signal roles. */
function signalDirectionV2(
  ir: CompiledCircuitIR,
  port: CompiledInstanceV2,
  net: CompiledNetV2 | undefined,
): "input" | "output" | undefined {
  if (!net || net.isRail || net.role === "ground" || net.role === "supply")
    return;
  const terminals = ir.cleaned.netlist?.terminals ?? [];
  const terminal =
    terminals.find((t) => t.interfaceInstanceIds.includes(port.id)) ??
    terminals.find((t) => t.netId === net.netId);
  const direction = terminal?.direction ?? net.role;
  if (direction === "input" || direction === "output") return direction;
}

export function preferredExteriorSignalSideV2(
  ir: CompiledCircuitIR,
  port: CompiledInstanceV2,
  net: CompiledNetV2 | undefined,
): "left" | "right" | undefined {
  const direction = signalDirectionV2(ir, port, net);
  if (!direction || isIntermediateTapPortV2(ir, port)) return;
  const half = portSymmetrySideV2(ir, port);
  if (direction === "input") return half ?? "left";
  // Paired outputs retain their reflected interface; a lone output exits downstream.
  return half ? undefined : "right";
}

export function rightmostSignalInputV2(
  ir: CompiledCircuitIR,
  placements: ReadonlyMap<string, Placement>,
): number {
  return Math.max(
    -Infinity,
    ...[...ir.instances.values()].flatMap((port) => {
      if (
        port.kind !== "port" ||
        signalDirectionV2(ir, port, portNet(ir, port)) !== "input"
      )
        return [];
      const placement = placements.get(port.id);
      return placement ? [placement.position.x] : [];
    }),
  );
}

export function exteriorPortLabelClearV2(
  port: CompiledInstanceV2,
  pose: PoseOptionV2,
  point: Point,
  side: "left" | "right",
  bodies: readonly { box: DerivedRect }[],
  labels: readonly DerivedRect[],
): boolean {
  const { width, height } = port.labelSize;
  if (!width || !height) return true;
  const body = rectAt(pose.hitBounds, point);
  const box = {
    x: side === "left" ? body.x - 6 - width : body.x + body.width + 6,
    y: body.y,
    width,
    height,
  };
  return (
    !labels.some((label) => rectsOverlapPad(box, label, 2)) &&
    !bodies.some(({ box: obstacle }) => rectsOverlapPad(box, obstacle, 2))
  );
}

export function findClearExteriorPortSeatV2(
  ir: CompiledCircuitIR,
  port: CompiledInstanceV2,
  pose: PoseOptionV2,
  point: Point,
  side: "left" | "right",
  bodies: readonly { box: DerivedRect }[],
  labels: readonly DerivedRect[],
  isClear: (pose: PoseOptionV2, point: Point, pad: number) => boolean,
): Point | undefined {
  const dx = side === "left" ? -ir.grid : ir.grid;
  for (let step = 0; step <= 18; step++) {
    const seat = { x: point.x + step * dx, y: point.y };
    if (
      isClear(pose, seat, 2) &&
      exteriorPortLabelClearV2(port, pose, seat, side, bodies, labels)
    )
      return seat;
  }
}

export function pushedOutPortSeatV2(
  ir: CompiledCircuitIR,
  placements: ReadonlyMap<string, Placement>,
  obstruction: PortExteriorV2 & { id: string; depth: number },
): Placement | undefined {
  const { id, axis, contact, depth, direction } = obstruction;
  const port = ir.instances.get(id);
  const at = placements.get(id);
  if (!port || !at) return;
  const pose = poseOf(port, at);
  const pin = pose?.pinOffsets.get("P");
  if (!pose || !pin || pin.outward[axis] !== -direction) return;
  const grid = ir.grid;
  const origin =
    contact[axis] + direction * (depth + 2 * grid) - pin.contact[axis];
  const coordinate = direction * Math.ceil((direction * origin) / grid) * grid;
  if ((coordinate - at.position[axis]) * direction <= 0) return;

  const position = { ...at.position, [axis]: coordinate };
  const body = placementEscapeBoundsV2(pose, position);
  const label = placementLabelBoundsV2(port, pose, position);
  for (const [peerId, peerAt] of placements) {
    if (peerId === id) continue;
    const peer = ir.instances.get(peerId);
    if (!peer) continue;
    const peerPose = poseOf(peer, peerAt);
    if (!peerPose) continue;
    const peerBody = placementEscapeBoundsV2(peerPose, peerAt.position);
    const peerLabel = placementLabelBoundsV2(peer, peerPose, peerAt.position);
    if (
      (label && rectsOverlap(label, peerBody, 2)) ||
      (peerLabel && rectsOverlap(body, peerLabel, 2)) ||
      (label && peerLabel && rectsOverlap(label, peerLabel, 2))
    )
      return;
  }
  return { ...at, position };
}

export function mutatePortSideV2(
  ir: CompiledCircuitIR,
  next: TopologyState,
  rng: () => number,
): boolean {
  const partnerOf = new Map(
    [...ir.instances.values()].flatMap((inst) => {
      if (!next.portEdgeSide.has(inst.id) || inst.fixed) return [];
      const partner = symmetricOutputPartnerV2(ir, inst);
      return partner && !ir.instances.get(partner)?.fixed
        ? [[inst.id, partner] as const]
        : [];
    }),
  );
  const ports = [...ir.instances.values()].filter(
    (inst) =>
      partnerOf.has(inst.id) ||
      isIntermediateTapPortV2(ir, inst) ||
      canFlipHorizontalPortV2(ir, inst, next.portEdgeSide.get(inst.id)),
  );
  if (!ports.length) return false;
  const pick = ports[Math.floor(rng() * ports.length)]!;
  const partner = partnerOf.get(pick.id);
  if (partner || isIntermediateTapPortV2(ir, pick)) {
    const sides: PortSideV2[] = ["corridor", "top", "bottom"];
    if (!partner) sides.push("left", "right");
    const others = sides.filter(
      (side) => side !== next.portEdgeSide.get(pick.id),
    );
    const side = others[Math.floor(rng() * others.length)]!;
    next.portEdgeSide.set(pick.id, side);
    if (partner) next.portEdgeSide.set(partner, side);
  } else if (!next.flippedHorizontalPorts.delete(pick.id)) {
    next.flippedHorizontalPorts.add(pick.id);
  }
  return true;
}
