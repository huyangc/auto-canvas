import { bridgeRowOriginsV2, crossHalfBridgeNetsV2 } from "./motif-bridge.js";
import { prefersOutwardGatesV2 } from "./symmetry-chirality.js";
import {
  flowEdgesBetweenNodesV2,
  isHorizontalSignalBridgeV2,
  topologicalOrderNodesV2,
} from "./dc-spine-compaction.js";
import {
  isTrueRailV2,
  railCurrentSourcePoseIndexV2,
} from "./placement-rails.js";
import { reflectOrientation, type Instance, type Point } from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { filterLegalPosesV2 } from "./motif-poses.js";
import { orderColumnVertical } from "./placer-column-order.js";
import { hasLocalGroundTerminalV2 } from "./motif-columns.js";
import { compareIds } from "../recognize.js";
import type { Placement } from "../types.js";
import {
  placementEscapeBoundsV2,
  preservesMirrorFacingV2,
  rectAt,
  sameHalfMirrorDirection,
  snapToGrid,
} from "./placer-scoring.js";
import {
  mutatePortSideV2,
  initialPortSideV2,
  type PortSideV2,
} from "./port-seats.js";
import type {
  CompiledCircuitIR,
  CompiledInstanceV2,
  PoseOptionV2,
  VerticalColumnV2,
} from "./types.js";

export interface StageSectionV2 {
  stageIndex: number;
  columns: readonly number[];
}

export interface TopologyState {
  stageOrder: number[];
  stageMirror: boolean[];
  colOrders: number[][];
  colYSteps: Map<string, number>;
  poseIndex: Map<string, number>;
  feedbackAbove: Map<string, boolean>;
  portEdgeSide: Map<string, PortSideV2>;
  flippedHorizontalPorts: Set<string>;
  bandCount: 1 | 2;
  /** Explicit ordered sections for macro seeds. Symmetric stages stay whole. */
  stageSections?: readonly StageSectionV2[];
  /** Split offset in stageSections, or stageOrder if sections are absent. */
  bandSplitStageIndex?: number;
}

export interface PlacedCol {
  colIdx: number;
  colId: string;
  ids: string[];
  localPos: Map<string, Point>;
  originX: number;
  shiftY: number;
  axisHead?: boolean;
  parallelPassives?: true;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

function cloneState(s: TopologyState): TopologyState {
  return {
    stageOrder: [...s.stageOrder],
    stageMirror: [...s.stageMirror],
    colOrders: s.colOrders.map((c) => [...c]),
    colYSteps: new Map(s.colYSteps),
    poseIndex: new Map(s.poseIndex),
    feedbackAbove: new Map(s.feedbackAbove),
    portEdgeSide: new Map(s.portEdgeSide),
    flippedHorizontalPorts: new Set(s.flippedHorizontalPorts),
    bandCount: s.bandCount,
  };
}

function mirrorPoseIndex(
  inst: CompiledInstanceV2,
  base: PoseOptionV2,
  nonPolar: boolean,
  preferredIndex = -1,
): number {
  const target = reflectOrientation(base, "left-right");
  const exact = inst.poses.findIndex(
    (p) => p.rotation === target.rotation && p.mirror === target.mirror,
  );
  if (!nonPolar) return exact;
  const pins = [...base.pinOffsets.values()].filter((p) => p.visible);
  const matchesReflectedPins = (pose: PoseOptionV2) => {
    const other = [...pose.pinOffsets.values()].filter((p) => p.visible);
    return (
      pins.length === 2 &&
      other.length === 2 &&
      [other, [...other].reverse()].some((order) =>
        pins.every(
          ({ contact }, idx) =>
            contact.x === -order[idx]!.contact.x &&
            contact.y === order[idx]!.contact.y,
        ),
      )
    );
  };
  const preferred = inst.poses[preferredIndex];
  if (preferred && matchesReflectedPins(preferred)) return preferredIndex;
  return exact >= 0 ? exact : inst.poses.findIndex(matchesReflectedPins);
}

export function getPose(
  ir: CompiledCircuitIR,
  state: TopologyState,
  id: string,
): PoseOptionV2 {
  const inst = ir.instances.get(id)!;
  const idx = state.poseIndex.get(id) ?? 0;
  return inst.poses[idx] ?? inst.poses[0]!;
}

export function netMinForwardRank(
  ir: CompiledCircuitIR,
  netId: string | undefined,
): number {
  if (!netId) return 999;
  const role = ir.logicalRoles.byNet.get(netId);
  if (role === "input") return -1;
  if (role === "output") return 998;
  const net = ir.nets.get(netId);
  if (!net) return 999;
  let best = 999;
  for (const t of net.terminals) {
    const r = ir.forwardRanks.get(t.instanceId);
    if (r !== undefined && r < best) best = r;
  }
  return best;
}

function gateOutwardSign(inst: CompiledInstanceV2, pose: PoseOptionV2): number {
  if (!inst.channel) return 0;
  const g = pose.pinOffsets.get(inst.channel.gate);
  const d = pose.pinOffsets.get(inst.channel.drain);
  if (g && d && g.contact.x !== d.contact.x) {
    return Math.sign(g.contact.x - d.contact.x);
  }
  return g?.outward.x ?? 0;
}

function feedbackPinNames(pose: PoseOptionV2 | undefined) {
  const pins = pose?.pinOffsets;
  const positive = pins?.has("IN+") ? "IN+" : "INP";
  const negative = pins?.has("IN-") ? "IN-" : "INN";
  const output = pins?.has("OUT") ? "OUT" : "OUTP";
  return [positive, negative, output].every((name) => pins?.get(name)?.visible)
    ? { positive, negative, output }
    : undefined;
}

/** Resolve the explicit mirror with the same geometry builder as authored poses. */
export function includeFeedbackMirrorV2(
  instance: Instance,
  poses: PoseOptionV2[],
  resolver: SymbolResolver,
  grid: number,
) {
  if (!feedbackPinNames(poses[0])) return;
  const orientation = { rotation: 0, mirror: "vertical" } as const;
  if (
    poses.some(
      (p) =>
        p.rotation === orientation.rotation && p.mirror === orientation.mirror,
    )
  )
    return;
  const [mirror] = filterLegalPosesV2(
    { ...instance, placement: { position: { x: 0, y: 0 }, ...orientation } },
    "block",
    resolver,
    new Set([instance.id]),
    false,
    grid,
  );
  if (mirror) poses.push(mirror);
}

function orientFeedbackInputsV2(
  ir: CompiledCircuitIR,
  poseIndex: Map<string, number>,
  feedbackAbove: Map<string, boolean>,
) {
  const pinNet = ir.logicalRoles.pinNet;
  for (const inst of ir.instances.values()) {
    if (inst.kind !== "block" || inst.fixed || inst.poses.length < 2) continue;
    const names = feedbackPinNames(inst.poses[0]);
    if (!names) continue;
    const { positive, negative, output } = names;
    const out = pinNet(inst.id, output);
    const outPeers = out
      ? [...ir.nets.values()]
          .filter((net) => net.logicalNetId === out)
          .flatMap((net) => net.terminals)
      : [];
    const preferences = [positive, negative].map((name, index, inputs) => {
      const net = pinNet(inst.id, name);
      if (!net) return 0;
      const rail = isTrueRailV2(ir, net);
      if (rail) return rail === "ground" ? 1 : -1;
      const module = ir.feedbackModules.find(
        ({ netA, netB }) =>
          (netA === net && netB === out) || (netA === out && netB === net),
      );
      if (module) {
        const peer = pinNet(inst.id, inputs[1 - index]!);
        const peerRail = isTrueRailV2(ir, peer);
        const externalDriver = [...ir.nets.values()].some(
          (n) =>
            n.logicalNetId === net &&
            n.terminals.some(
              (t) => t.instanceId !== inst.id && t.role.includes("output"),
            ),
        );
        if (peerRail || externalDriver)
          feedbackAbove.set(module.id, peerRail !== "supply");
        return (feedbackAbove.get(module.id) ?? true) ? -2 : 2;
      }
      const passive = outPeers.some(({ instanceId, pinName }) => {
        const other = ir.instances.get(instanceId);
        const offsets = other?.poses[0]?.pinOffsets;
        return (
          other?.kind === "passive" &&
          offsets?.size === 2 &&
          [...offsets.keys()].some(
            (pin) => pin !== pinName && pinNet(instanceId, pin) === net,
          )
        );
      });
      return net === out || passive ? -2 : 0;
    });
    const direction = preferences[0]! - preferences[1]!;
    if (!direction) continue;
    const index = inst.poses.findIndex(
      (pose) =>
        pose.rotation === 0 &&
        (pose.mirror === "none" || pose.mirror === "vertical") &&
        pose.pinOffsets.get(output)?.outward.x === 1 &&
        (pose.pinOffsets.get(positive)!.contact.y -
          pose.pinOffsets.get(negative)!.contact.y) *
          direction >
          0,
    );
    if (index >= 0) poseIndex.set(inst.id, index);
  }
}

export function buildInitialState(
  ir: CompiledCircuitIR,
  variant: "flow" | "compact" | "folded",
): TopologyState {
  const stageOf = new Map(
    ir.stages.flatMap((stage, i) =>
      stage.memberIds.map((id) => [id, i] as const),
    ),
  );
  const stageOrder = topologicalOrderNodesV2(
    ir.stages.map((_, i) => i),
    flowEdgesBetweenNodesV2(ir, stageOf),
    (i) => {
      const stage = ir.stages[i]!;
      return (
        stage.rank + (stage.rank >= 0 && stage.role === "output" ? 0.1 : 0)
      );
    },
  );
  const stageMirror = ir.stages.map(() => false);
  const colOrders = ir.stages.map((st) => st.columns.map((_, i) => i));
  const colYSteps = new Map<string, number>();

  ir.stages.forEach((st, sIdx) => {
    for (const c of st.columns) colYSteps.set(c.id, 0);
    if (!st.symmetry) {
      const colRank = (cIdx: number) => {
        const rs = st.columns[cIdx]!.members.map(
          (id) => ir.forwardRanks.get(id) ?? 999,
        ).filter(Number.isFinite);
        return rs.length ? Math.min(...rs) : 999;
      };
      const colOf = new Map(
        st.columns.flatMap((column, i) =>
          column.members.map((id) => [id, i] as const),
        ),
      );
      colOrders[sIdx] = topologicalOrderNodesV2(
        colOrders[sIdx]!,
        flowEdgesBetweenNodesV2(ir, colOf),
        colRank,
      );
      return;
    }
    const colOf = new Map(
      st.columns.flatMap((c, i) => c.members.map((id) => [id, i] as const)),
    );
    const diodeIds = new Set(ir.mirrorGroups.flatMap((g) => g.diodeId ?? []));
    const columnTier = (id: string) => {
      const { members } = st.columns[colOf.get(id)!]!;
      const isPassiveOrDiode = members.every((member) => {
        const { kind, channel } = ir.instances.get(member)!;
        if (kind === "passive" || kind === "diode") return true;
        if (!channel) return false;
        const gateNet = ir.logicalRoles.pinNet(member, channel.gate);
        return (
          gateNet !== undefined &&
          gateNet === ir.logicalRoles.pinNet(member, channel.drain)
        );
      });
      if (!isPassiveOrDiode) return 0;
      return members.some((member) => diodeIds.has(member)) ? 1 : 2;
    };
    // Both halves are sorted from the axis out. A pair of columns takes
    // the inner tier if either half carries an active channel.
    const pairTier = ([left, right]: readonly [string, string]) =>
      Math.min(columnTier(left), columnTier(right));
    const pairs = [...st.symmetry.pairs].sort(
      (a, b) => pairTier(a) - pairTier(b),
    );
    const halfColumns = (side: 0 | 1) => {
      const columns = [...new Set(pairs.map((pair) => colOf.get(pair[side])!))];
      for (const { first, second } of st.symmetry?.tailSubpairs ?? []) {
        const [tail, a, b] = columns.includes(colOf.get(first[0])!)
          ? first
          : second;
        const group = [...new Set([a, tail, b].map((id) => colOf.get(id)!))];
        const start = columns.findIndex((column) => group.includes(column));
        if (start < 0 || !group.every((column) => columns.includes(column)))
          continue;
        const retained = columns.filter((column) => !group.includes(column));
        retained.splice(start, 0, ...group);
        columns.splice(0, columns.length, ...retained);
      }
      return columns;
    };
    const leftCols = halfColumns(0);
    const rightCols = halfColumns(1);
    const axisCols = [...new Set(st.symmetry.axis.map((id) => colOf.get(id)!))];
    const assigned = new Set([...leftCols, ...rightCols, ...axisCols]);
    const otherCols = colOrders[sIdx]!.filter((c) => !assigned.has(c));
    colOrders[sIdx] = [
      ...otherCols.filter((c) => st.columns[c]?.role === "bias"),
      ...leftCols.reverse(),
      ...axisCols,
      ...rightCols,
      ...otherCols.filter((c) => st.columns[c]?.role !== "bias"),
    ];
  });

  const parallelPassives = new Set(
    ir.stages.flatMap(({ columns }) =>
      columns.flatMap(({ members, parallelPassives }) =>
        parallelPassives ? members : [],
      ),
    ),
  );
  const poseIndex = new Map<string, number>();
  for (const inst of ir.instances.values()) poseIndex.set(inst.id, 0);

  for (const inst of ir.instances.values()) {
    if (inst.deviceClass === "current-source" && !inst.fixed) {
      const index = railCurrentSourcePoseIndexV2(ir, inst);
      if (index >= 0) poseIndex.set(inst.id, index);
      continue;
    }
    if (
      (inst.kind !== "passive" && inst.kind !== "diode") ||
      inst.fixed ||
      inst.poses.length <= 1
    ) {
      continue;
    }
    const pins = [...(inst.poses[0]?.pinOffsets.entries() ?? [])].filter(
      ([, v]) => v.visible,
    );
    if (pins.length !== 2) {
      const switchInput = pins.find(([name]) => name === "COM" || name === "P");
      const switchOutput = pins.find(([name]) => name === "A" || name === "N");
      if (
        switchInput &&
        switchOutput &&
        pins.some(([name]) => name === "B" || name === "CP" || name === "CTRL")
      ) {
        const a = ir.logicalRoles.pinNet(inst.id, switchInput[0]);
        const b = ir.logicalRoles.pinNet(inst.id, switchOutput[0]);
        const ra = isTrueRailV2(ir, a);
        const rb = isTrueRailV2(ir, b);
        const vertical = ra !== rb && !!(ra || rb);
        const aFirst = vertical
          ? ra === "supply" || rb === "ground"
          : netMinForwardRank(ir, a) <= netMinForwardRank(ir, b);
        const select = (vertical: boolean) =>
          inst.poses.findIndex((pose) => {
            const first = pose.pinOffsets.get(switchInput[0])!.contact;
            const second = pose.pinOffsets.get(switchOutput[0])!.contact;
            const delta = vertical ? second.y - first.y : second.x - first.x;
            const axis = vertical
              ? Math.abs(first.y - second.y) > Math.abs(first.x - second.x)
              : Math.abs(first.x - second.x) > Math.abs(first.y - second.y);
            return axis && delta * (aFirst ? 1 : -1) > 0;
          });
        const preferred = select(vertical);
        const index = preferred >= 0 ? preferred : select(false);
        if (index >= 0) poseIndex.set(inst.id, index);
      }
      continue;
    }
    const p0Name = pins[0]![0];
    const p1Name = pins[1]![0];
    const n0 = ir.logicalRoles.pinNet(inst.id, p0Name);
    const n1 = ir.logicalRoles.pinNet(inst.id, p1Name);
    const r0 = isTrueRailV2(ir, n0);
    const r1 = isTrueRailV2(ir, n1);
    const pr0 = n0 ? (ir.potentialRanks.get(n0) ?? 50) : 50;
    const pr1 = n1 ? (ir.potentialRanks.get(n1) ?? 50) : 50;
    const railStack =
      inst.deviceClass === "switch"
        ? ir.columnAlignmentStacks.find(({ b }) => b.id === inst.id)
        : undefined;
    const loadPose = railStack && ir.instances.get(railStack.a.id)?.poses[0];
    const loadRail =
      railStack &&
      [...(loadPose?.pinOffsets ?? [])]
        .map(([pin]) =>
          isTrueRailV2(ir, ir.logicalRoles.pinNet(railStack.a.id, pin)),
        )
        .find(Boolean);
    const wantVertical =
      !!loadRail ||
      (!parallelPassives.has(inst.id) &&
        !isHorizontalSignalBridgeV2(ir, inst, n0, n1) &&
        (ir.columnStackPassiveIds.has(inst.id) ||
          Boolean(r0 || r1 || inst.conductingChannel)));

    const wantIdx = inst.poses.findIndex((p) => {
      const o0 = p.pinOffsets.get(p0Name);
      const o1 = p.pinOffsets.get(p1Name);
      if (!o0 || !o1) return false;
      const isVertical = Math.abs(o0.contact.x - o1.contact.x) < 1;
      if (wantVertical) {
        if (!isVertical) return false;
        if (loadRail && railStack)
          return (
            o0.contact.y < o1.contact.y ===
            ((railStack.b.pin.name === p0Name) === (loadRail === "supply"))
          );
        if (inst.conductingChannel) {
          const [high, low] = inst.conductingChannel;
          return (
            p.pinOffsets.get(high)!.contact.y < p.pinOffsets.get(low)!.contact.y
          );
        }
        if (r0 === "ground") return o0.contact.y > o1.contact.y;
        if (r1 === "ground") return o1.contact.y > o0.contact.y;
        if (r0 === "supply") return o0.contact.y < o1.contact.y;
        if (r1 === "supply") return o1.contact.y < o0.contact.y;
        if (pr0 !== pr1) {
          return pr0 < pr1
            ? o0.contact.y < o1.contact.y
            : o1.contact.y < o0.contact.y;
        }
        return o0.contact.y < o1.contact.y;
      }
      if (isVertical) return false;
      const fr0 = netMinForwardRank(ir, n0);
      const fr1 = netMinForwardRank(ir, n1);
      if (fr0 !== fr1) {
        return fr0 < fr1
          ? o0.contact.x < o1.contact.x
          : o1.contact.x < o0.contact.x;
      }
      if (parallelPassives.has(inst.id) && n0 && n1)
        return o0.contact.x < o1.contact.x === compareIds(n0, n1) < 0;
      return o0.contact.x < o1.contact.x;
    });
    if (wantIdx >= 0) poseIndex.set(inst.id, wantIdx);
  }

  for (let sIdx = 0; sIdx < ir.stages.length; sIdx++) {
    const st = ir.stages[sIdx]!;
    if (!st.symmetry) continue;
    const colPosRank = new Map<number, number>();
    colOrders[sIdx]!.forEach((cIdx, posIdx) => colPosRank.set(cIdx, posIdx));
    const devPosRank = (id: string) => {
      const cIdx = st.columns.findIndex((c) => c.members.includes(id));
      return colPosRank.get(cIdx) ?? 0;
    };
    const leftIds = st.symmetry.pairs.map(([l]) => l);
    for (const [lId, rId] of st.symmetry.pairs) {
      const lInst = ir.instances.get(lId)!;
      const rInst = ir.instances.get(rId)!;
      const nonPolar =
        ir.nonPolarPassiveIds.has(lId) && ir.nonPolarPassiveIds.has(rId);
      if (lInst.fixed && rInst.fixed) continue;
      const initialL = poseIndex.get(lId) ?? 0;
      const initialR = poseIndex.get(rId) ?? 0;
      let preferredL = initialL;
      if (lInst.channel && rInst.channel && !lInst.fixed) {
        const peerDirection = sameHalfMirrorDirection(
          ir,
          lId,
          leftIds,
          devPosRank,
          devPosRank(lId),
        );
        const wantLeftDir = prefersOutwardGatesV2(ir, lInst, rInst)
          ? -1
          : peerDirection || 1;
        const lIdx = lInst.poses.findIndex(
          (p) => gateOutwardSign(lInst, p) === wantLeftDir,
        );
        if (lIdx >= 0) preferredL = lIdx;
      }
      const choices = [preferredL, ...lInst.poses.keys()];
      for (const lIdx of choices) {
        const rIdx = mirrorPoseIndex(
          rInst,
          lInst.poses[lIdx]!,
          nonPolar,
          initialR,
        );
        if (rIdx < 0) continue;
        poseIndex.set(lId, lIdx);
        poseIndex.set(rId, rIdx);
        break;
      }
    }
  }

  for (const mg of ir.mirrorGroups) {
    if (!mg.diodeId) continue;
    const diode = ir.instances.get(mg.diodeId);
    if (!diode || diode.fixed || !diode.channel) continue;
    const alreadySym = ir.stages.some((st) =>
      st.symmetry?.pairs.some(([l, r]) => l === mg.diodeId || r === mg.diodeId),
    );
    if (alreadySym) continue;
    const idx = diode.poses.findIndex((p) => gateOutwardSign(diode, p) > 0);
    if (idx >= 0) poseIndex.set(diode.id, idx);
    for (const mId of mg.memberIds) {
      if (mId === mg.diodeId) continue;
      const peer = ir.instances.get(mId);
      if (!peer || peer.fixed || !peer.channel) continue;
      const peerSym = ir.stages.some((st) =>
        st.symmetry?.pairs.some(([l, r]) => l === mId || r === mId),
      );
      if (peerSym) continue;
      const pidx = peer.poses.findIndex((p) => gateOutwardSign(peer, p) < 0);
      if (pidx >= 0) poseIndex.set(peer.id, pidx);
    }
  }

  const mirrorMembers = new Set(
    ir.mirrorGroups
      .filter((g) => g.memberIds.length >= 2)
      .flatMap((g) => g.memberIds),
  );
  ir.stages.forEach((stage, stageIndex) => {
    if (stage.symmetry) return;
    const columns = colOrders[stageIndex]!;
    columns.forEach((columnIndex, position) => {
      for (const id of stage.columns[columnIndex]!.members) {
        const inst = ir.instances.get(id);
        if (
          !inst?.channel ||
          inst.fixed ||
          mirrorMembers.has(id) ||
          ir.passSwitches.ids.has(id)
        )
          continue;
        const { gate, drain, source } = inst.channel;
        const pinNet = ir.logicalRoles.pinNet;
        const gateNet = pinNet(id, gate);
        const selfTied =
          gateNet &&
          (gateNet === pinNet(id, drain) || gateNet === pinNet(id, source));
        let direction = inst.rightFacing ? 1 : -1;
        if (selfTied && columns.length > 1) {
          if (position === 0) direction = -1;
          else if (position === columns.length - 1) direction = 1;
        }
        const index = inst.poses.findIndex(
          (pose) => gateOutwardSign(inst, pose) === direction,
        );
        if (index >= 0) poseIndex.set(id, index);
      }
    });
  });

  for (const id of ir.passSwitches.ids) {
    const device = ir.instances.get(id);
    if (!device?.channel || device.fixed) continue;
    const { drain, source, gate } = device.channel;
    const a = ir.logicalRoles.pinNet(id, drain);
    const b = ir.logicalRoles.pinNet(id, source);
    const rankA = a ? netMinForwardRank(ir, a) : Infinity;
    const rankB = b ? netMinForwardRank(ir, b) : Infinity;
    const drainLeft =
      rankA === rankB ? compareIds(a ?? "", b ?? "") <= 0 : rankA < rankB;
    const gateY = device.polarity === "p" ? -1 : 1;
    const index = device.poses.findIndex(
      (pose) =>
        pose.pinOffsets.get(drain)?.outward.x === (drainLeft ? -1 : 1) &&
        pose.pinOffsets.get(source)?.outward.x === (drainLeft ? 1 : -1) &&
        pose.pinOffsets.get(gate)?.outward.y === gateY,
    );
    if (index >= 0) poseIndex.set(id, index);
  }

  const feedbackAbove = new Map<string, boolean>();
  ir.feedbackModules.forEach((m, idx) => {
    feedbackAbove.set(m.id, variant === "compact" ? idx % 2 === 1 : true);
  });

  orientFeedbackInputsV2(ir, poseIndex, feedbackAbove);
  for (const bridge of ir.closedBridges ?? []) {
    for (const [id, index] of bridge.poses) poseIndex.set(id, index);
  }

  const portEdgeSide = new Map<string, PortSideV2>();
  for (const inst of ir.instances.values()) {
    if (inst.kind === "port")
      portEdgeSide.set(inst.id, initialPortSideV2(ir, inst, variant));
  }

  const totalCols = ir.stages.reduce((s, st) => s + st.columns.length, 0);
  const bandCount: 1 | 2 = (
    variant === "flow"
      ? totalCols > 36
      : variant === "folded"
        ? totalCols >= 6
        : totalCols > 18
  )
    ? 2
    : 1;

  return {
    stageOrder,
    stageMirror,
    colOrders,
    colYSteps,
    poseIndex,
    feedbackAbove,
    portEdgeSide,
    flippedHorizontalPorts: new Set(),
    bandCount,
  };
}

export { crossHalfBridgeNetsV2 } from "./motif-bridge.js";

export function estimateCorridorTracksX(
  ir: CompiledCircuitIR,
  leftIds: ReadonlySet<string>,
  rightIds: ReadonlySet<string>,
): number {
  let count = 0;
  for (const net of ir.nets.values()) {
    if (net.isRail) continue;
    const l = net.terminals.some((t) => leftIds.has(t.instanceId));
    const r = net.terminals.some((t) => rightIds.has(t.instanceId));
    if (l && r) count++;
  }
  return count;
}

export function buildColumnBox(
  ir: CompiledCircuitIR,
  state: TopologyState,
  col: VerticalColumnV2,
  colIdx: number,
  fixedPlacements: ReadonlyMap<string, Placement>,
  tight = false,
): PlacedCol {
  const grid = ir.grid;
  const stage = ir.stages.find((s) => s.columns.includes(col));
  const bridge = ir.closedBridges?.find((entry) => entry.stage === stage);
  const rows = bridge && bridgeRowOriginsV2(ir, bridge);
  const vIds = bridge ? col.members : orderColumnVertical(ir, col.members);
  const tracks =
    stage && vIds.length > 1 && !col.parallelPassives
      ? crossHalfBridgeNetsV2(ir, stage).length
      : 0;
  const corridor = tracks ? Math.max(4, 2 * tracks + 3) : 0;
  const pairs = stage?.symmetry?.pairs ?? [];
  const hasLeft = pairs.some(([id]) => col.members.includes(id));
  const hasRight = pairs.some(([, id]) => col.members.includes(id));
  const localPos = new Map<string, Point>();
  let colAnchorPinX: number | undefined;
  let curY = 0;

  for (let rIdx = 0; rIdx < vIds.length; rIdx++) {
    const id = vIds[rIdx]!;
    const inst = ir.instances.get(id)!;
    if (rows) {
      localPos.set(id, { x: 0, y: rows[rIdx]! });
      continue;
    }
    if (inst.fixed && fixedPlacements.has(id)) {
      localPos.set(id, fixedPlacements.get(id)!.position);
      continue;
    }
    const pose = getPose(ir, state, id);
    let dx = 0;
    if (rIdx === 0) {
      const refName =
        inst.conductingChannel?.[0] ??
        inst.channel?.drain ??
        [...pose.pinOffsets.entries()].find(([, v]) => v.visible)?.[0];
      const refPin = refName ? pose.pinOffsets.get(refName) : undefined;
      colAnchorPinX = refPin ? refPin.contact.x : 0;
      dx = 0;
      curY = -pose.hitBounds.y;
    } else {
      const prevId = vIds[rIdx - 1]!;
      const prevPos = localPos.get(prevId)!;
      const prevPose = getPose(ir, state, prevId);
      const prevInst = ir.instances.get(prevId)!;
      const sharedStack = ir.columnAlignmentStacks.find(
        (s) =>
          (s.a.id === prevId && s.b.id === id) ||
          (s.b.id === prevId && s.a.id === id),
      );
      let alignedX: number | undefined;
      if (sharedStack) {
        const myPin =
          sharedStack.a.id === id
            ? sharedStack.a.pin.name
            : sharedStack.b.pin.name;
        const prevPin =
          sharedStack.a.id === prevId
            ? sharedStack.a.pin.name
            : sharedStack.b.pin.name;
        const myOff = pose.pinOffsets.get(myPin);
        const prevOff = prevPose.pinOffsets.get(prevPin);
        if (myOff && prevOff) {
          alignedX = prevPos.x + prevOff.contact.x - myOff.contact.x;
        }
      }
      if (alignedX === undefined) {
        const refName = inst.conductingChannel?.[0] ?? inst.channel?.drain;
        const refPin = refName ? pose.pinOffsets.get(refName) : undefined;
        alignedX =
          colAnchorPinX !== undefined && refPin
            ? colAnchorPinX - refPin.contact.x
            : 0;
      }
      dx = snapToGrid(alignedX, grid);
      const prevBottom =
        prevPos.y + prevPose.hitBounds.y + prevPose.hitBounds.height;
      const localGround = hasLocalGroundTerminalV2(ir, prevId);
      const clearance =
        sharedStack || col.parallelPassives
          ? 2 * grid
          : Math.max(
              3 * grid,
              Math.ceil(prevInst.labelSize.height / grid) * grid,
            ) + (localGround ? 4 * grid : 0);
      if (tight && !sharedStack && !col.parallelPassives) {
        const prev = placementEscapeBoundsV2(prevPose, prevPos);
        const next = placementEscapeBoundsV2(pose, { x: dx, y: 0 });
        const gap = (Math.max(2, tracks + 1) + (localGround ? 4 : 0)) * grid;
        curY = Math.ceil((prev.y + prev.height + gap - next.y) / grid) * grid;
      } else {
        const corridorGap =
          tight && sharedStack ? tracks * grid : corridor * grid;
        const needGap = Math.max(clearance, corridorGap);
        curY = snapToGrid(prevBottom + needGap - pose.hitBounds.y, grid);
      }
    }
    localPos.set(id, { x: dx, y: curY });
  }

  const SPINE_Y = 60;
  for (const id of vIds) {
    const inst = ir.instances.get(id)!;
    if (inst.fixed || vIds.length !== 1) continue;
    const p = localPos.get(id)!;
    const pose = getPose(ir, state, id);
    if (inst.kind === "mos" || inst.kind === "bjt") {
      const hiPin = inst.conductingChannel?.[0];
      const topNet = hiPin ? ir.logicalRoles.pinNet(id, hiPin) : undefined;
      const pRank = topNet ? ir.potentialRanks.get(topNet) : undefined;
      if (pRank !== undefined && pRank > 0 && pRank < 10) {
        const targetY = snapToGrid(pRank * 80, grid);
        if (targetY > p.y) localPos.set(id, { x: p.x, y: targetY });
      }
    } else if (inst.kind === "source") {
      const plus = pose.pinOffsets.get("+");
      if (plus) {
        localPos.set(id, {
          x: p.x,
          y: snapToGrid(SPINE_Y - plus.contact.y, grid),
        });
      }
    } else if (inst.kind === "passive") {
      const vis = [...pose.pinOffsets.entries()].filter(([, v]) => v.visible);
      if (vis.length === 2) {
        const [n0, o0] = vis[0]!;
        const [n1, o1] = vis[1]!;
        if (Math.abs(o0.contact.y - o1.contact.y) < 1) {
          localPos.set(id, {
            x: p.x,
            y: snapToGrid(SPINE_Y - o0.contact.y, grid),
          });
        } else {
          const r0 = isTrueRailV2(ir, ir.logicalRoles.pinNet(id, n0));
          const r1 = isTrueRailV2(ir, ir.logicalRoles.pinNet(id, n1));
          const sigOff =
            r0 === "ground" ? o1 : r1 === "ground" ? o0 : undefined;
          if (sigOff) {
            localPos.set(id, {
              x: p.x,
              y: snapToGrid(SPINE_Y + 2 * grid - sigOff.contact.y, grid),
            });
          }
        }
      }
    } else if (inst.kind === "block") {
      const outs = [...pose.pinOffsets.values()].filter(
        (v) => v.visible && v.role.includes("output"),
      );
      const ins = [...pose.pinOffsets.values()].filter(
        (v) => v.visible && v.role.includes("input"),
      );
      const refPins = outs.length ? outs : ins;
      if (refPins.length) {
        const avgY =
          refPins.reduce((s, v) => s + v.contact.y, 0) / refPins.length;
        localPos.set(id, { x: p.x, y: snapToGrid(SPINE_Y - avgY, grid) });
      }
    }
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [id, p] of localPos) {
    const pose = getPose(ir, state, id);
    const inst = ir.instances.get(id)!;
    const hb = tight
      ? placementEscapeBoundsV2(pose, p)
      : rectAt(pose.hitBounds, p);
    const interiorLabel =
      (hasLeft && !hasRight && inst.preferredLabelSide === "right") ||
      (hasRight && !hasLeft && inst.preferredLabelSide === "left");
    const lPad = corridor
      ? 0
      : Math.min(interiorLabel ? 24 : 36, inst.labelSize.width);
    minX = Math.min(
      minX,
      hb.x - (inst.preferredLabelSide === "left" ? lPad : 0),
    );
    maxX = Math.max(
      maxX,
      hb.x + hb.width + (inst.preferredLabelSide === "right" ? lPad : 0),
    );
    minY = Math.min(minY, hb.y);
    maxY = Math.max(maxY, hb.y + hb.height);
  }
  const extraY = (state.colYSteps.get(col.id) ?? 0) * grid;
  return {
    colIdx,
    colId: col.id,
    ids: vIds,
    ...(col.parallelPassives ? { parallelPassives: true } : {}),
    localPos,
    originX: 0,
    shiftY: Math.max(0, extraY),
    minX,
    maxX,
    minY,
    maxY,
  };
}

export {
  alignCrossColumnMirrorsInBand,
  layoutSymmetricStageColumns,
} from "./placer-symmetric-stage.js";

export function mutateTopology(
  ir: CompiledCircuitIR,
  base: TopologyState,
  rng: () => number,
): TopologyState {
  const next = cloneState(base);
  const symMap = new Map<string, string>();
  const colPartner = new Map<string, string>();
  for (const st of ir.stages) {
    if (!st.symmetry) continue;
    for (const [l, r] of st.symmetry.pairs) {
      symMap.set(l, r);
      symMap.set(r, l);
      const lc = st.columns.find((c) => c.members.includes(l));
      const rc = st.columns.find((c) => c.members.includes(r));
      if (lc && rc && lc !== rc) {
        colPartner.set(lc.id, rc.id);
        colPartner.set(rc.id, lc.id);
      }
    }
  }

  const moveType = rng();
  if (moveType < 0.25) {
    const allCols = ir.stages.flatMap((st) => st.columns);
    if (allCols.length) {
      const col = allCols[Math.floor(rng() * allCols.length)]!;
      const step = Math.floor(rng() * 5) * 2;
      next.colYSteps.set(col.id, step);
      const peer = colPartner.get(col.id);
      if (peer) next.colYSteps.set(peer, step);
    }
  } else if (moveType < 0.5) {
    const movable = [...ir.instances.values()].filter(
      (i) =>
        !i.fixed &&
        !ir.closedBridges?.some(({ poses }) => poses.has(i.id)) &&
        i.poses.length > 1 &&
        !ir.instances.get(symMap.get(i.id) ?? "")?.fixed &&
        i.kind !== "port" &&
        i.kind !== "passive" &&
        i.kind !== "source",
    );
    if (movable.length) {
      const pick = movable[Math.floor(rng() * movable.length)]!;
      const cur = next.poseIndex.get(pick.id) ?? 0;
      const alt = Math.floor(rng() * pick.poses.length);
      if (alt !== cur) {
        const peerId = symMap.get(pick.id);
        const peer = peerId ? ir.instances.get(peerId)! : undefined;
        const reflected = peer
          ? mirrorPoseIndex(peer, pick.poses[alt]!, false)
          : -1;
        if (
          (!peer ||
            (reflected >= 0 &&
              preservesMirrorFacingV2(
                ir,
                base,
                peer.id,
                peer.poses[reflected]!,
              ))) &&
          preservesMirrorFacingV2(ir, base, pick.id, pick.poses[alt]!)
        ) {
          next.poseIndex.set(pick.id, alt);
          if (peer) next.poseIndex.set(peer.id, reflected);
        }
      }
    }
  } else if (moveType < 0.7 && ir.stages.length >= 1) {
    const sIdx = Math.floor(rng() * ir.stages.length);
    const st = ir.stages[sIdx]!;
    if (!st.symmetry && next.colOrders[sIdx]!.length >= 2) {
      const cols = next.colOrders[sIdx]!;
      const i = Math.floor(rng() * cols.length);
      const j = Math.floor(rng() * cols.length);
      const tmp = cols[i]!;
      cols[i] = cols[j]!;
      cols[j] = tmp;
    } else if (!st.symmetry) {
      next.stageMirror[sIdx] = !next.stageMirror[sIdx];
    }
  } else if (moveType < 0.85 && ir.feedbackModules.length > 0) {
    const mod =
      ir.feedbackModules[Math.floor(rng() * ir.feedbackModules.length)]!;
    next.feedbackAbove.set(mod.id, !(next.feedbackAbove.get(mod.id) ?? true));
  } else if (moveType < 0.93 && mutatePortSideV2(ir, next, rng)) {
    return next;
  } else if (next.stageOrder.length >= 6 && rng() < 0.5) {
    next.bandCount = next.bandCount === 1 ? 2 : 1;
  } else if (next.stageOrder.length >= 2) {
    const i = Math.floor(rng() * (next.stageOrder.length - 1));
    [next.stageOrder[i], next.stageOrder[i + 1]] = [
      next.stageOrder[i + 1]!,
      next.stageOrder[i]!,
    ];
  }
  orientFeedbackInputsV2(ir, next.poseIndex, next.feedbackAbove);
  return next;
}
