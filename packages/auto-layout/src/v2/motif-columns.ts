import { twoTerminalNetPairKeyV2 } from "./motif-passives.js";
import { deviceClassV2 } from "./energy-net-conventions.js";
import { v2StackPairs } from "./energy-helpers.js";
import { canClusterRailMarkersV2 } from "./local-rail-markers.js";
import type { Instance } from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import type { NetRoles } from "../net-roles.js";
import { devicePins } from "../placement-connectivity.js";
import { compareIds } from "../recognize.js";
import {
  indexTransistorChannelsV2,
  isFoldedChannelJunctionV2,
} from "./motif-dc-branches.js";
import type { Stack } from "../stack-snap.js";
import type {
  CompiledCircuitIR,
  StageNodeV2,
  SymmetryUnitV2,
  VerticalColumnV2,
} from "./types.js";

/** Keep branch pin alignment only when both ends were seated in one column. */
export function addColumnBranchStacksV2(
  stages: readonly StageNodeV2[],
  branchStacks: readonly Stack[],
  alignmentStacks: Stack[],
): void {
  const columnOf = new Map(
    stages.flatMap(({ columns }) =>
      columns.flatMap((column) =>
        column.members.map((id) => [id, column] as const),
      ),
    ),
  );
  for (const stack of branchStacks) {
    const column = columnOf.get(stack.a.id);
    if (
      column &&
      column === columnOf.get(stack.b.id) &&
      !alignmentStacks.some(
        ({ a, b, net }) =>
          net === stack.net &&
          ((a.id === stack.a.id && b.id === stack.b.id) ||
            (b.id === stack.a.id && a.id === stack.b.id)),
      )
    )
      alignmentStacks.push(stack);
  }
}

export function buildColumnsForDevices(
  devices: Instance[],
  resolver: SymbolResolver,
  logicalRoles: NetRoles,
  effectiveRails: ReadonlyMap<string, "supply" | "ground">,
  sym: SymmetryUnitV2 | undefined,
  halfSideByDevice: ReadonlyMap<string, -1 | 1>,
  biasNets: ReadonlySet<string>,
  tappedStacks: readonly Stack[],
  passSwitches: CompiledCircuitIR["passSwitches"],
  nonStackChannels: ReadonlySet<string>,
  railBranchStacks: readonly Stack[],
  fixed: ReadonlySet<string>,
): VerticalColumnV2[] {
  if (!devices.length) return [];
  const ids = devices.map((d) => d.id).sort(compareIds);
  const uf = new Map(ids.map((id) => [id, id]));
  const find = (x: string): string => {
    const p = uf.get(x)!;
    if (p !== x) uf.set(x, find(p));
    return uf.get(x)!;
  };
  const partner = new Map(
    sym?.pairs.flatMap(
      ([l, r]) =>
        [
          [l, r],
          [r, l],
        ] as const,
    ),
  );
  const axis = new Set(sym?.axis);
  const sizes = new Map(ids.map((id) => [id, 1]));
  const union = (a: string, b: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return;
    uf.set(rb, ra);
    sizes.set(ra, sizes.get(ra)! + sizes.get(rb)!);
  };
  const joinColumns = (a: string, b: string) => {
    const side = halfSideByDevice.get(a);
    if (side !== halfSideByDevice.get(b) || axis.has(a) !== axis.has(b)) return;
    union(a, b);
    const pa = partner.get(a);
    const pb = partner.get(b);
    if (pa && pb) union(pa, pb);
  };

  const axisBridges = new Map<string, string>();
  const bridgeKeys = new Map<string, string>();
  for (const device of devices) {
    if (!axis.has(device.id) || fixed.has(device.id)) continue;
    const kind = deviceClassV2(device, resolver);
    if (
      kind !== "resistor" &&
      kind !== "capacitor" &&
      kind !== "inductor" &&
      kind !== "diode"
    )
      continue;
    const nets = devicePins(device, resolver).map(({ name }) =>
      logicalRoles.pinNet(device.id, name),
    );
    if (nets.some((net) => net && effectiveRails.has(net))) continue;
    const key = twoTerminalNetPairKeyV2(nets);
    if (!key) continue;
    bridgeKeys.set(device.id, key);
    const peer = axisBridges.get(key);
    if (peer) joinColumns(peer, device.id);
    else axisBridges.set(key, device.id);
  }

  const channels = indexTransistorChannelsV2(devices, resolver, logicalRoles);
  const channelById = new Map(channels.map((channel) => [channel.id, channel]));
  for (const { a, b, net } of v2StackPairs(
    devices,
    resolver,
    logicalRoles,
    effectiveRails,
    [],
    nonStackChannels,
  )) {
    if (
      !isFoldedChannelJunctionV2(
        channelById.get(a.id),
        channelById.get(b.id),
        net,
      )
    )
      joinColumns(a.id, b.id);
  }
  for (const { a, b } of tappedStacks) {
    if (!uf.has(a.id) || !uf.has(b.id)) continue;
    if (axis.has(b.id) && !partner.has(a.id) && !halfSideByDevice.has(a.id)) {
      union(a.id, b.id);
    } else {
      joinColumns(a.id, b.id);
    }
  }
  const canBind = (load: string, active: string) =>
    uf.has(load) &&
    uf.has(active) &&
    (find(load) === find(active) || sizes.get(find(load)) === 1);
  const branchTargets = new Map(
    railBranchStacks.map(({ a, b }) => [a.id, b.id]),
  );
  for (const { a, b } of railBranchStacks) {
    if (!canBind(a.id, b.id)) continue;
    const pa = partner.get(a.id);
    const pb = partner.get(b.id);
    if (
      (pa || pb) &&
      (!pa || !pb || branchTargets.get(pa) !== pb || !canBind(pa, pb))
    )
      continue;
    if (axis.has(b.id) && !halfSideByDevice.has(a.id)) union(a.id, b.id);
    else joinColumns(a.id, b.id);
  }
  for (const [a, b] of passSwitches.complements)
    if (uf.has(a) && uf.has(b)) joinColumns(a, b);
  const condByNet = new Map<string, string[]>();
  for (const { id, drainNet, sourceNet } of channels) {
    if (nonStackChannels.has(id)) continue;
    for (const net of new Set([drainNet, sourceNet])) {
      if (!net || effectiveRails.has(net)) continue;
      const list = condByNet.get(net) ?? [];
      list.push(id);
      condByNet.set(net, list);
    }
  }
  const crossHalf: [string, string][] = [];
  for (const [net, list] of condByNet) {
    if (list.length !== 2) continue;
    const [a, b] = [list[0]!, list[1]!];
    const chA = channelById.get(a)!;
    const chB = channelById.get(b)!;
    if (!chA.polarity || !chB.polarity || chA.polarity === chB.polarity)
      continue;
    if (
      !(chA.drainNet === net && chB.drainNet === net) &&
      !(chA.sourceNet === net && chB.sourceNet === net)
    )
      continue;
    const aSide = halfSideByDevice.get(a);
    const bSide = halfSideByDevice.get(b);
    if (aSide && bSide && aSide !== bSide) crossHalf.push([a, b]);
    else joinColumns(a, b);
  }

  // A complementary bridge is routed across the axis. Its reflected endpoint
  // instead provides a geometric column mate for an otherwise unstacked device.
  const mates = new Map<string, Set<string>>();
  for (const [a, b] of crossHalf) {
    const pb = partner.get(b)!;
    const left = halfSideByDevice.get(a) === -1 ? a : partner.get(a)!;
    const right = halfSideByDevice.get(a) === -1 ? pb : b;
    for (const [x, y] of [
      [left, right],
      [right, left],
    ] as const) {
      const candidates = mates.get(x) ?? new Set<string>();
      candidates.add(y);
      mates.set(x, candidates);
    }
  }
  for (const [a, candidates] of mates) {
    const b = candidates.values().next().value!;
    if (candidates.size !== 1 || mates.get(b)?.size !== 1) continue;
    if (sizes.get(find(a)) === 1 && sizes.get(find(b)) === 1) {
      joinColumns(a, b);
    }
  }

  const colMap = new Map<string, string[]>();
  for (const id of ids) {
    const root = find(id);
    const list = colMap.get(root) ?? [];
    list.push(id);
    colMap.set(root, list);
  }

  const byId = new Map(devices.map((d) => [d.id, d]));
  const columns: VerticalColumnV2[] = [];
  for (const [root, members] of colMap) {
    const touchesBias = members.some((id) =>
      devicePins(byId.get(id)!, resolver).some((p) => {
        const net = logicalRoles.pinNet(id, p.name);
        return net && biasNets.has(net);
      }),
    );
    const isTail = sym?.axis.some((id) => members.includes(id)) ?? false;
    const bridge = bridgeKeys.get(root);
    const parallelPassives =
      bridge &&
      members.length > 1 &&
      members.every((id) => bridgeKeys.get(id) === bridge);
    columns.push({
      ...(parallelPassives ? { parallelPassives: true } : {}),
      id: `col-${root}`,
      members: members.sort(compareIds),
      role: isTail ? "tail" : touchesBias ? "bias" : "signal",
    });
  }
  return columns.sort((a, b) => compareIds(a.id, b.id));
}

export function hasLocalGroundTerminalV2(
  ir: CompiledCircuitIR,
  id: string,
): boolean {
  return [...ir.nets.values()].some(
    (net) =>
      net.markerSymbolId === "ground" &&
      net.terminals.some((term) => term.instanceId === id) &&
      canClusterRailMarkersV2(ir, net),
  );
}
