import { isTrueRailV2 } from "./placement-rails.js";
import type { TopologyState } from "./placer-stages.js";
import type { DerivedRect, Point } from "@icm/model";
import { reflectOrientation } from "@icm/model";
import type { Placement } from "../types.js";
import { countBlockFlowInversionsV2 } from "./energy-signal-flow.js";
import {
  localSymmetryAxesV2,
  symmetryAxisOffsetsV2,
} from "./energy-symmetry.js";
import { v2StackHolds } from "./energy-helpers.js";
import type {
  CompiledCircuitIR,
  CompiledInstanceV2,
  PoseOptionV2,
  PlacementCandidateV2,
} from "./types.js";

export const snapToGrid = (v: number, grid: number): number =>
  Math.round(v / grid) * grid;

export function rectAt(rect: DerivedRect, pos: Point): DerivedRect {
  return {
    x: rect.x + pos.x,
    y: rect.y + pos.y,
    width: rect.width,
    height: rect.height,
  };
}

/** Enclose the body and the full pin escape segments used by the router. */
export function placementEscapeBoundsV2(pose: PoseOptionV2, position: Point) {
  const box = rectAt(pose.hitBounds, position);
  let { x, y } = box;
  let right = x + box.width,
    bottom = y + box.height;
  for (const { visible, contact, landing } of pose.pinOffsets.values()) {
    if (!visible) continue;
    const cx = contact.x + position.x,
      cy = contact.y + position.y,
      lx = landing.x + position.x,
      ly = landing.y + position.y;
    x = Math.min(x, cx, lx);
    y = Math.min(y, cy, ly);
    right = Math.max(right, cx, lx);
    bottom = Math.max(bottom, cy, ly);
  }
  return { x, y, width: right - x, height: bottom - y };
}

export function rectsOverlap(a: DerivedRect, b: DerivedRect, pad = 0): boolean {
  return (
    a.x < b.x + b.width + pad &&
    b.x < a.x + a.width + pad &&
    a.y < b.y + b.height + pad &&
    b.y < a.y + a.height + pad
  );
}

export function placementLabelBoundsV2(
  inst: CompiledInstanceV2,
  pose: PoseOptionV2,
  position: Point,
): DerivedRect | undefined {
  const { width, height } = inst.labelSize;
  if (width <= 0) return;
  const box = rectAt(pose.hitBounds, position);
  let side = inst.preferredLabelSide;
  const outward = inst.kind === "port" && pose.pinOffsets.get("P")?.outward;
  if (outward) {
    if (outward.x < 0) side = "right";
    else if (outward.x > 0) side = "left";
    else if (outward.y < 0) side = "bottom";
    else side = "top";
  }
  const x =
    side === "right"
      ? box.x + box.width + 6
      : side === "left"
        ? box.x - width - 6
        : box.x;
  const y =
    side === "bottom"
      ? box.y + box.height + 6
      : side === "top"
        ? box.y - height - 6
        : box.y;
  return { x, y, width, height };
}

function lCrosses(a0: Point, a1: Point, b0: Point, b1: Point): boolean {
  const cross = (p: Point, q: Point, r: Point) =>
    (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  return (
    cross(a0, a1, b0) * cross(a0, a1, b1) < 0 &&
    cross(b0, b1, a0) * cross(b0, b1, a1) < 0
  );
}

export function poseOf(
  inst: CompiledInstanceV2,
  p: Placement,
): PoseOptionV2 | undefined {
  return (
    inst.poses.find(
      (x) => x.rotation === p.rotation && x.mirror === p.mirror,
    ) ?? inst.poses[0]
  );
}

function isSymPairPoseMirrored(
  aInst: CompiledInstanceV2,
  aPlace: Placement,
  bInst: CompiledInstanceV2,
  bPlace: Placement,
  ir: CompiledCircuitIR,
): boolean {
  const ref = reflectOrientation(aPlace, "left-right");
  if (ref.rotation === bPlace.rotation && ref.mirror === bPlace.mirror) {
    return true;
  }
  const pa = poseOf(aInst, aPlace);
  const pb = poseOf(bInst, bPlace);
  if (!pa || !pb) return false;
  const match = (u: Point, v: Point) =>
    Math.abs(-u.x - v.x) <= 1e-3 && Math.abs(u.y - v.y) <= 1e-3;
  if (
    aInst.symbolId === bInst.symbolId &&
    pa.pinOffsets.size > 0 &&
    pa.pinOffsets.size === pb.pinOffsets.size &&
    [...pa.pinOffsets].every(([name, pin]) => {
      const other = pb.pinOffsets.get(name);
      return other && match(pin.contact, other.contact);
    })
  ) {
    return true;
  }
  if (
    !ir.nonPolarPassiveIds.has(aInst.id) ||
    !ir.nonPolarPassiveIds.has(bInst.id)
  ) {
    return false;
  }
  const va = [...pa.pinOffsets.values()].filter((v) => v.visible);
  const vb = [...pb.pinOffsets.values()].filter((v) => v.visible);
  if (va.length !== 2 || vb.length !== 2) return false;
  return (
    (match(va[0]!.contact, vb[0]!.contact) &&
      match(va[1]!.contact, vb[1]!.contact)) ||
    (match(va[0]!.contact, vb[1]!.contact) &&
      match(va[1]!.contact, vb[0]!.contact))
  );
}

/**
 * Preserve established facing within each half of a symmetric stage.
 */
export function preservesMirrorFacingV2(
  ir: CompiledCircuitIR,
  state: Pick<TopologyState, "colOrders" | "poseIndex">,
  id: string,
  pose: PoseOptionV2,
): boolean {
  const inst = ir.instances.get(id)!;
  const gate = (p: PoseOptionV2) =>
    inst.channel ? p.pinOffsets.get(inst.channel.gate)?.outward.x : undefined;
  for (let index = 0; index < ir.stages.length; index++) {
    const stage = ir.stages[index]!;
    const half = stage.symmetry?.pairs.find(([l, r]) => l === id || r === id);
    if (!half) continue;
    const side = half[0] === id ? 0 : 1;
    const halfIds = stage.symmetry!.pairs.map((pair) => pair[side]);
    const column = (member: string) =>
      state.colOrders[index]!.findIndex((c) =>
        stage.columns[c]!.members.includes(member),
      );
    const ownColumn = column(id);
    const direction = sameHalfMirrorDirection(
      ir,
      id,
      halfIds,
      column,
      ownColumn,
    );
    if (
      direction &&
      gate(inst.poses[state.poseIndex.get(id) ?? 0]!) === direction
    ) {
      return gate(pose) === direction;
    }
  }
  return true;
}

export function sameHalfMirrorDirection(
  ir: CompiledCircuitIR,
  id: string,
  half: readonly string[],
  xOf: (id: string) => number | undefined,
  x: number,
): number {
  for (const mirror of ir.mirrorGroups) {
    const diode = mirror.diodeId;
    if (!diode || !half.includes(diode) || !mirror.memberIds.includes(id))
      continue;
    const peers =
      id === diode
        ? mirror.memberIds.filter((p) => p !== id && half.includes(p))
        : [diode];
    let delta = Infinity;
    for (const peer of peers) {
      const peerX = xOf(peer);
      if (peerX === undefined || peerX === x) continue;
      const diff = peerX - x;
      if (Math.abs(diff) < Math.abs(delta)) delta = diff;
    }
    if (Number.isFinite(delta)) return Math.sign(delta);
  }
  return 0;
}

function edgeBendAndJog(a: Point, b: Point, oa?: Point, ob?: Point) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  if (dx === 0 && dy === 0) return { bends: 0, jogs: 0 };
  const ax = dx !== 0 && oa?.x === Math.sign(dx);
  const ay = dy !== 0 && oa?.y === Math.sign(dy);
  const bx = dx !== 0 && ob?.x === -Math.sign(dx);
  const by = dy !== 0 && ob?.y === -Math.sign(dy);
  if (dx === 0 || dy === 0) {
    const misaligned = Number(!!oa && !ax && !ay) + Number(!!ob && !bx && !by);
    return { bends: misaligned, jogs: misaligned };
  }
  if (!oa || !ob) {
    const jogs = Number(Boolean(oa || ob) && !(ax || ay || bx || by));
    return { bends: 1 + jogs, jogs };
  }
  if ((ax && by) || (ay && bx)) return { bends: 1, jogs: 0 };
  return { bends: 2, jogs: Number(!((ax && bx) || (ay && by))) };
}

function collinearAbutmentPenalty(
  ir: CompiledCircuitIR,
  coords: ReadonlyMap<string, Point>,
  outward: ReadonlyMap<string, Point>,
): number {
  const lines = new Map<
    string,
    { coord: number; sign: number; net: string }[]
  >();
  for (const { logicalNetId, terminals } of ir.nets.values()) {
    for (const { instanceId, pinName } of terminals) {
      const key = `${instanceId}:${pinName}`;
      const pt = coords.get(key);
      const out = outward.get(key);
      if (!pt || !out || (!out.x && !out.y)) continue;
      const lineKey = out.x ? `y:${pt.y}` : `x:${pt.x}`;
      const line = lines.get(lineKey) ?? [];
      line.push({
        coord: out.x ? pt.x : pt.y,
        sign: out.x || out.y,
        net: logicalNetId,
      });
      lines.set(lineKey, line);
    }
  }
  let count = 0;
  for (const line of lines.values()) {
    line.sort((a, b) => a.coord - b.coord);
    for (const [index, a] of line.entries()) {
      if (a.sign !== 1) continue;
      for (let j = index + 1; j < line.length; j++) {
        const b = line[j]!;
        const distance = b.coord - a.coord;
        if (distance > 2.5 * ir.grid) break;
        if (distance > 0 && b.sign === -1 && a.net !== b.net) count++;
      }
    }
  }
  return count * 360;
}

export function scorePlacementProxyV2(
  ir: CompiledCircuitIR,
  placements: ReadonlyMap<string, Placement>,
  localRailClusters?: PlacementCandidateV2["localRailClusters"],
): number {
  return measurePlacementProxyV2(ir, placements, localRailClusters).score;
}

export function measurePlacementProxyV2(
  ir: CompiledCircuitIR,
  placements: ReadonlyMap<string, Placement>,
  localRailClusters?: PlacementCandidateV2["localRailClusters"],
) {
  const grid = ir.grid;
  const pinCoords = new Map<string, Point>();
  const pinOut = new Map<string, Point>();
  const devCenters = new Map<string, Point>();
  const devHitBoxes = new Map<string, DerivedRect>();
  const poseMap = new Map<string, PoseOptionV2>();

  for (const [id, p] of placements) {
    const inst = ir.instances.get(id);
    if (!inst) {
      devCenters.set(id, p.position);
      continue;
    }
    const pose = poseOf(inst, p);
    if (!pose) {
      devCenters.set(id, p.position);
      continue;
    }
    poseMap.set(id, pose);
    devHitBoxes.set(id, rectAt(pose.hitBounds, p.position));

    let sumX = 0;
    let sumY = 0;
    let visCount = 0;
    for (const [pinName, off] of pose.pinOffsets) {
      if (!off.visible) continue;
      const wx = p.position.x + off.contact.x;
      const wy = p.position.y + off.contact.y;
      pinCoords.set(`${id}:${pinName}`, { x: wx, y: wy });
      pinOut.set(`${id}:${pinName}`, off.outward);
      sumX += wx;
      sumY += wy;
      visCount++;
    }
    devCenters.set(
      id,
      visCount > 0 ? { x: sumX / visCount, y: sumY / visCount } : p.position,
    );
  }

  // Build non-rail Prim MST + rail-trunk edges and estimate bends & pin-alignment jogs
  const edges: {
    netId: string;
    isRail: boolean;
    a: Point;
    b: Point;
    oa?: Point | undefined;
  }[] = [];
  let wireEst = 0;
  let bendEst = 0;
  let pinJogEst = 0;
  const addBendsAndJogs = (a: Point, b: Point, oa?: Point, ob?: Point) => {
    const { bends, jogs } = edgeBendAndJog(a, b, oa, ob);
    bendEst += bends;
    pinJogEst += jogs;
  };

  for (const net of ir.nets.values()) {
    const pts = net.terminals.flatMap((t) => {
      const pt = pinCoords.get(`${t.instanceId}:${t.pinName}`);
      return pt
        ? [{ pt, out: pinOut.get(`${t.instanceId}:${t.pinName}`)! }]
        : [];
    });
    if (pts.length < 2) continue;

    const clusters = localRailClusters?.get(net.netId);
    if (clusters) {
      for (const [marker, ...hosts] of clusters) {
        const markerPin = `${marker!.instanceId}:${marker!.pinName}`;
        const seat = pinCoords.get(markerPin);
        if (!seat) continue;
        for (const host of hosts) {
          const pin = `${host.instanceId}:${host.pinName}`;
          const point = pinCoords.get(pin);
          if (!point) continue;
          const oa = pinOut.get(pin);
          const ob = pinOut.get(markerPin);
          edges.push({
            netId: net.netId,
            isRail: true,
            a: point,
            b: seat,
            oa,
          });
          addBendsAndJogs(point, seat, oa, ob);
          wireEst += Math.abs(seat.x - point.x) + Math.abs(seat.y - point.y);
        }
      }
      continue;
    }
    if (net.isRail && isTrueRailV2(ir, net.logicalNetId)) {
      const xs = pts.map((p) => p.pt.x);
      const minX = Math.min(...xs);
      const maxX = Math.max(...xs);
      const isGround = net.role === "ground";
      const trunkY = isGround
        ? Math.max(...pts.map((p) => p.pt.y)) + 2 * grid
        : Math.min(...pts.map((p) => p.pt.y)) - 2 * grid;
      if (maxX > minX) {
        edges.push({
          netId: net.netId,
          isRail: true,
          a: { x: minX, y: trunkY },
          b: { x: maxX, y: trunkY },
        });
      }
      for (const p of pts) {
        if (p.pt.y !== trunkY) {
          const drop = { x: p.pt.x, y: trunkY };
          edges.push({ netId: net.netId, isRail: true, a: p.pt, b: drop });
          addBendsAndJogs(p.pt, drop, p.out);
          wireEst += Math.abs(p.pt.y - trunkY);
        }
      }
      wireEst += maxX - minX;
      continue;
    }

    const used = new Set<number>([0]);
    while (used.size < pts.length) {
      let bestU = -1;
      let bestV = -1;
      let bestD = Infinity;
      for (const u of used) {
        for (let v = 0; v < pts.length; v++) {
          if (used.has(v)) continue;
          const d =
            Math.abs(pts[u]!.pt.x - pts[v]!.pt.x) +
            Math.abs(pts[u]!.pt.y - pts[v]!.pt.y);
          if (d < bestD) {
            bestD = d;
            bestU = u;
            bestV = v;
          }
        }
      }
      if (bestV < 0) break;
      used.add(bestV);
      if (bestD === 0) continue;
      wireEst += bestD;
      const a = pts[bestU]!;
      const b = pts[bestV]!;
      edges.push({
        netId: net.netId,
        isRail: false,
        a: a.pt,
        b: b.pt,
        oa: a.out,
      });

      addBendsAndJogs(a.pt, b.pt, a.out, b.out);
    }
  }

  // Identify cross-coupled signal net pairs eligible for 1 exempted crossing
  const crossCoupledNetSets = ir.crossCoupledPairs.map(([aId, bId]) => {
    const netSet = new Set<string>();
    for (const id of [aId, bId]) {
      const ch = ir.instances.get(id)?.channel;
      if (!ch) continue;
      const dn = ir.logicalRoles.pinNet(id, ch.drain);
      const gn = ir.logicalRoles.pinNet(id, ch.gate);
      if (dn && !ir.effectiveRails.has(dn)) netSet.add(dn);
      if (gn && !ir.effectiveRails.has(gn)) netSet.add(gn);
    }
    return netSet;
  });

  let sigCross = 0;
  let railCross = 0;
  const ccExemptUsed = crossCoupledNetSets.map(() => false);
  const bendCorner = (e: (typeof edges)[number]): Point =>
    e.oa && e.oa.y !== 0 ? { x: e.a.x, y: e.b.y } : { x: e.b.x, y: e.a.y };
  const netOwnersMap = new Map<string, Set<string>>();
  const portSignalNets = new Set<string>();
  for (const net of ir.nets.values()) {
    const owners = new Set(net.terminals.map((t) => t.instanceId));
    netOwnersMap.set(net.netId, owners);
    if (
      !net.isRail &&
      net.terminals.some((t) => ir.instances.get(t.instanceId)?.kind === "port")
    ) {
      portSignalNets.add(net.netId);
    }
  }
  let bodyCrossPen = 0;
  const orthoHitsRect = (p0: Point, p1: Point, r: DerivedRect) =>
    Math.max(p0.x, p1.x) >= r.x + 2 &&
    Math.min(p0.x, p1.x) <= r.x + r.width - 2 &&
    Math.max(p0.y, p1.y) >= r.y + 2 &&
    Math.min(p0.y, p1.y) <= r.y + r.height - 2;

  const edgeGeometry = edges.map((edge) => {
    const { a, b } = edge;
    const corner = bendCorner(edge);
    const segments: [Point, Point][] =
      a.x === b.x || a.y === b.y
        ? [[a, b]]
        : [
            [a, corner],
            [corner, b],
          ];
    return {
      ...edge,
      segments,
      minX: Math.min(a.x, b.x),
      maxX: Math.max(a.x, b.x),
      minY: Math.min(a.y, b.y),
      maxY: Math.max(a.y, b.y),
    };
  });
  for (let i = 0; i < edgeGeometry.length; i++) {
    const e1 = edgeGeometry[i]!;
    const s1 = e1.segments;
    if (portSignalNets.has(e1.netId)) {
      const owners = netOwnersMap.get(e1.netId);
      for (const [devId, hb] of devHitBoxes) {
        if (owners?.has(devId)) continue;
        const k = ir.instances.get(devId)?.kind;
        if (k === "port" || k === "ground" || k === "vdd") continue;
        if (s1.some(([p0, p1]) => orthoHitsRect(p0!, p1!, hb))) {
          bodyCrossPen += 2_400;
        }
      }
    }
    for (let j = i + 1; j < edgeGeometry.length; j++) {
      const e2 = edgeGeometry[j]!;
      if (
        e1.netId === e2.netId ||
        e1.maxX <= e2.minX ||
        e2.maxX <= e1.minX ||
        e1.maxY <= e2.minY ||
        e2.maxY <= e1.minY
      )
        continue;
      const s2 = e2.segments;
      let hits = 0;
      for (const [p0, p1] of s1) {
        for (const [q0, q1] of s2) {
          if (lCrosses(p0!, p1!, q0!, q1!)) hits++;
        }
      }
      if (hits > 0) {
        if (e1.isRail || e2.isRail) {
          railCross += hits;
        } else {
          const ccIdx = crossCoupledNetSets.findIndex(
            (set, idx) =>
              !ccExemptUsed[idx] && set.has(e1.netId) && set.has(e2.netId),
          );
          if (ccIdx >= 0) {
            ccExemptUsed[ccIdx] = true;
            sigCross += hits - 1;
          } else {
            sigCross += hits;
          }
        }
      }
    }
  }

  // Orientation & Potential inversions (matching energy.ts exact logic)
  let oriViol = 0;
  let potInv = 0;
  const logicalNetOwners = new Map<string, Set<string>>();

  for (const inst of ir.instances.values()) {
    if (inst.kind === "ground" || inst.kind === "vdd") continue;
    const pose = poseMap.get(inst.id);
    if (!pose) continue;

    for (const [pinName, off] of pose.pinOffsets) {
      if (!off.visible) continue;
      const lNet = ir.logicalRoles.pinNet(inst.id, pinName);
      if (lNet) {
        if (!logicalNetOwners.has(lNet)) logicalNetOwners.set(lNet, new Set());
        logicalNetOwners.get(lNet)!.add(inst.id);
      }
    }

    if (inst.channel && inst.conductingChannel) {
      const lowPin = pose.pinOffsets.get(inst.conductingChannel[1]);
      if (lowPin && lowPin.outward.y !== 1) oriViol++;
      const hiPt = pinCoords.get(`${inst.id}:${inst.conductingChannel[0]}`);
      const loPt = pinCoords.get(`${inst.id}:${inst.conductingChannel[1]}`);
      if (hiPt && loPt && hiPt.y >= loPt.y) potInv++;
    } else if (inst.deviceClass === "voltage-source") {
      const plus = pinCoords.get(`${inst.id}:+`);
      const minus = pinCoords.get(`${inst.id}:-`);
      if (plus && minus && plus.y > minus.y) oriViol++;
    }
  }

  for (const [net, owners] of logicalNetOwners) {
    const ownerList = [...owners];
    const rail = isTrueRailV2(ir, net);
    if (!rail) {
      for (const a of ownerList) {
        const ia = ir.instances.get(a);
        const ca = ia?.conductingChannel;
        if (!ca) continue;
        if (ir.logicalRoles.pinNet(a, ca[1]) !== net) continue;
        for (const b of ownerList) {
          if (a === b) continue;
          const ib = ir.instances.get(b);
          const cb = ib?.conductingChannel;
          if (!cb || ir.logicalRoles.pinNet(b, cb[0]) !== net) continue;
          if (devCenters.get(a)!.y > devCenters.get(b)!.y) potInv++;
        }
      }
    } else {
      for (const id of ownerList) {
        const inst = ir.instances.get(id);
        const pose = poseMap.get(id);
        if (
          !pose ||
          !inst ||
          !["resistor", "inductor", "diode"].includes(inst.deviceClass ?? "")
        )
          continue;
        const vis = [...pose.pinOffsets.entries()].filter(([, v]) => v.visible);
        if (vis.length !== 2) continue;
        const pRail = vis.find(
          ([n]) => ir.logicalRoles.pinNet(id, n) === net,
        )?.[0];
        const pOther = vis.find(
          ([n]) => ir.logicalRoles.pinNet(id, n) !== net,
        )?.[0];
        if (!pRail || !pOther) continue;
        const railPt = pinCoords.get(`${id}:${pRail}`);
        const otherPt = pinCoords.get(`${id}:${pOther}`);
        if (!railPt || !otherPt) continue;
        if (rail === "supply" && railPt.y > otherPt.y) potInv++;
        if (rail === "ground" && railPt.y < otherPt.y) potInv++;
      }
    }
  }

  // A signed block output has a physical forward direction even when a
  // source-sense feedback loop removes the connection from the acyclic graph.
  const stageByDevice = new Map(
    ir.stages.flatMap((stage) =>
      stage.memberIds.map((id) => [id, stage] as const),
    ),
  );
  for (const net of ir.nets.values()) {
    if (net.isRail) continue;
    const gates = net.terminals.filter(
      ({ instanceId, pinName }) =>
        ir.instances.get(instanceId)?.channel?.gate === pinName,
    );
    if (!gates.length) continue;
    for (const { instanceId, pinName, role } of net.terminals) {
      const driver = ir.instances.get(instanceId);
      if (
        driver?.kind !== "block" ||
        !driver.rightFacing ||
        !role.includes("output")
      )
        continue;
      const output = pinCoords.get(`${instanceId}:${pinName}`);
      if (!output || pinOut.get(`${instanceId}:${pinName}`)?.x !== 1) continue;
      for (const gate of gates) {
        if (
          stageByDevice.get(gate.instanceId) === stageByDevice.get(instanceId)
        )
          continue;
        const receiver = devCenters.get(gate.instanceId);
        if (receiver && receiver.x < output.x) oriViol++;
      }
    }
  }

  // Forward signal flow violations
  let flowInv = 0;
  let flowTie = 0;
  const sharedAxes = new Map(
    ir.stages.flatMap((stage) => {
      const axis = ir.sharedStageAxes.get(stage.id);
      return axis ? stage.memberIds.map((id) => [id, axis] as const) : [];
    }),
  );
  for (const fp of ir.flowPairs) {
    const cA = devCenters.get(fp.aId);
    const cB = devCenters.get(fp.bId);
    if (!cA || !cB) continue;
    const blockLink =
      ir.instances.get(fp.aId)?.kind === "block" &&
      ir.instances.get(fp.bId)?.kind === "block";
    const axis = blockLink ? undefined : sharedAxes.get(fp.aId);
    const delta =
      axis && axis === sharedAxes.get(fp.bId) ? cB.y - cA.y : cB.x - cA.x;
    const prod = delta * fp.sign;
    if (prod < 0) flowInv++;
    else if (prod === 0) flowTie += 0.25;
  }
  flowInv += countBlockFlowInversionsV2(ir, placements, poseMap);

  // Tier 1: bilateral symmetry
  let symViol = 0;
  const symCompOf = new Map<string, number>();
  ir.stages.forEach((st, idx) => {
    if (!st.symmetry) return;
    for (const [l, r] of st.symmetry.pairs) {
      symCompOf.set(l, idx);
      symCompOf.set(r, idx);
    }
    for (const ax of st.symmetry.axis) symCompOf.set(ax, idx);
    if (!st.symmetry.pairs.length) return;
    const channels = new Map(
      st.memberIds.flatMap((id) => {
        const pins = ir.instances.get(id)?.channel;
        const conducting = ir.instances.get(id)?.conductingChannel;
        return conducting && pins ? [[id, conducting] as const] : [];
      }),
    );
    const { axes, tailAxis } = localSymmetryAxesV2(
      st.symmetry.pairs,
      devCenters,
      channels,
      ir.logicalRoles,
      ir.effectiveRails,
      ir.stacks,
      "proposal",
    );
    for (const [index, [aId, bId]] of st.symmetry.pairs.entries()) {
      const ia = ir.instances.get(aId);
      const ib = ir.instances.get(bId);
      const paPlace = placements.get(aId);
      const pbPlace = placements.get(bId);
      const ca = devCenters.get(aId);
      const cb = devCenters.get(bId);
      if (!ia || !ib || !paPlace || !pbPlace || !ca || !cb) {
        symViol++;
        continue;
      }
      if (
        Math.abs(ca.x + cb.x - 2 * axes[index]!) > 40 ||
        Math.abs(ca.y - cb.y) > 20 ||
        !isSymPairPoseMirrored(ia, paPlace, ib, pbPlace, ir)
      ) {
        symViol++;
      }
    }
    const contacts = st.symmetry.axis.flatMap((axId) => {
      const inst = ir.instances.get(axId);
      const pin = inst?.conductingChannel?.[0] ?? inst?.channel?.drain;
      const contact = pin && pinCoords.get(`${axId}:${pin}`);
      return contact ? [contact] : [];
    });
    symViol += symmetryAxisOffsetsV2(contacts, tailAxis, axes).filter(
      (offset) => offset > 60,
    ).length;
  });

  let brokenStacks = 0;
  for (const st of ir.stacks) {
    if (!v2StackHolds(st, placements)) brokenStacks++;
  }

  let unalignedMir = 0;
  for (const mg of ir.mirrorGroups) {
    const ys: number[] = [];
    for (const id of mg.memberIds) {
      const ch = ir.instances.get(id)?.channel;
      if (!ch) continue;
      const gp = pinCoords.get(`${id}:${ch.gate}`);
      if (gp) ys.push(gp.y);
    }
    if (ys.length >= 2 && Math.max(...ys) - Math.min(...ys) > grid) {
      unalignedMir++;
    }
  }

  let motifIntrusions = 0;
  let motifFacingPen = 0;
  for (const { a, b } of ir.stacks) {
    const aGate = ir.instances.get(a.id)?.channel?.gate;
    const bGate = ir.instances.get(b.id)?.channel?.gate;
    if (!aGate || !bGate) continue;
    const net = ir.logicalRoles.pinNet(a.id, aGate);
    if (!net || net !== ir.logicalRoles.pinNet(b.id, bGate)) continue;
    const ax = pinOut.get(`${a.id}:${aGate}`)?.x ?? 0;
    const bx = pinOut.get(`${b.id}:${bGate}`)?.x ?? 0;
    if (ax * bx < 0) motifFacingPen += 1_600;
  }
  const ccSet = new Set(ir.crossCoupledPairs.flat());
  for (const stage of ir.stages) {
    if (!stage.symmetry) continue;
    for (const side of [0, 1] as const) {
      const half = stage.symmetry.pairs.map((pair) => pair[side]);
      const xOf = (id: string) => placements.get(id)?.position.x;
      for (const id of half) {
        const gate = ir.instances.get(id)?.channel?.gate;
        const x = xOf(id);
        if (!gate || x === undefined) continue;
        const direction = sameHalfMirrorDirection(ir, id, half, xOf, x);
        if (direction && pinOut.get(`${id}:${gate}`)?.x !== direction) {
          motifFacingPen += 800;
        }
      }
    }
  }
  for (const g of ir.groups) {
    const members = new Set([
      ...g.members,
      ...(g.extraMemberIds ?? []),
      ...(g.tailInstanceId ? [g.tailInstanceId] : []),
    ]);
    const own = [...members].flatMap((id) => devHitBoxes.get(id) ?? []);
    if (own.length >= 2) {
      const comps = new Set(
        [...members].flatMap((id) =>
          symCompOf.has(id) ? [symCompOf.get(id)!] : [],
        ),
      );
      const sharedComp = comps.size === 1 ? [...comps][0]! : undefined;
      const minX = Math.min(...own.map((b) => b.x));
      const minY = Math.min(...own.map((b) => b.y));
      const maxX = Math.max(...own.map((b) => b.x + b.width));
      const maxY = Math.max(...own.map((b) => b.y + b.height));
      for (const [id, b] of devHitBoxes) {
        if (members.has(id)) continue;
        const inst = ir.instances.get(id);
        if (
          !inst ||
          inst.kind === "ground" ||
          inst.kind === "vdd" ||
          inst.kind === "port"
        )
          continue;
        if (sharedComp !== undefined && symCompOf.get(id) === sharedComp) {
          continue;
        }
        if (
          b.x >= minX &&
          b.y >= minY &&
          b.x + b.width <= maxX &&
          b.y + b.height <= maxY
        ) {
          motifIntrusions++;
        }
      }
    }

    if (
      (g.kind === "current-mirror" || g.kind === "differential-pair") &&
      g.members.length >= 2
    ) {
      const sorted = [...g.members]
        .filter((id) => placements.has(id))
        .sort(
          (a, b) =>
            placements.get(a)!.position.x - placements.get(b)!.position.x,
        );
      if (sorted.length >= 2) {
        const lId = sorted[0]!;
        const rId = sorted.at(-1)!;
        const lCh = ir.instances.get(lId)?.channel;
        const rCh = ir.instances.get(rId)?.channel;
        if (lCh && rCh) {
          const lG = pinCoords.get(`${lId}:${lCh.gate}`);
          const lD = pinCoords.get(`${lId}:${lCh.drain}`);
          const rG = pinCoords.get(`${rId}:${rCh.gate}`);
          const rD = pinCoords.get(`${rId}:${rCh.drain}`);
          if (lG && lD && rG && rD && Math.abs(lD.x - rD.x) >= 2 * grid) {
            const wantInward =
              g.kind === "current-mirror" || (ccSet.has(lId) && ccSet.has(rId));
            if (wantInward) {
              if (lG.x < lD.x) motifFacingPen += 1000;
              if (rG.x > rD.x) motifFacingPen += 1000;
            } else {
              if (lG.x > lD.x) motifFacingPen += 800;
              if (rG.x < rD.x) motifFacingPen += 800;
            }
          }
        }
      }
    }
  }

  const allBoxes = [...devHitBoxes.values()];
  const minX = allBoxes.length ? Math.min(...allBoxes.map((b) => b.x)) : 0;
  const maxX = allBoxes.length
    ? Math.max(...allBoxes.map((b) => b.x + b.width))
    : 80;
  const minY = allBoxes.length ? Math.min(...allBoxes.map((b) => b.y)) : 0;
  const maxY = allBoxes.length
    ? Math.max(...allBoxes.map((b) => b.y + b.height))
    : 80;
  const W = Math.max(40, maxX - minX);
  const H = Math.max(40, maxY - minY);
  const aspectPen = 250 * Math.abs(Math.log(W / H / 1.35));

  const score =
    potInv * 2_400 +
    oriViol * 2_400 +
    symViol * 1_600 +
    flowInv * 600 +
    flowTie * 120 +
    brokenStacks * 600 +
    motifIntrusions * 500 +
    unalignedMir * 400 +
    motifFacingPen +
    bodyCrossPen +
    sigCross * 1_600 +
    railCross * 2_400 +
    bendEst * 220 +
    pinJogEst * 260 +
    collinearAbutmentPenalty(ir, pinCoords, pinOut) +
    (wireEst / Math.max(1, grid)) * 4 +
    aspectPen;
  return {
    potInv,
    oriViol,
    symViol,
    brokenStacks,
    flowInv,
    unalignedMir,
    score,
    sigCross,
    railCross,
    bodyCrossPen,
    wireEst,
    bendEst,
  };
}
