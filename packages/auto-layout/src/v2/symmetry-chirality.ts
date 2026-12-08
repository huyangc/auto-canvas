import type { CompiledCircuitIR, CompiledInstanceV2 } from "./types.js";
import type { CircuitProject, Instance } from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import type { NetRoles } from "../net-roles.js";
import { devicePins } from "../placement-connectivity.js";
import { compareIds } from "../recognize.js";
import {
  channelPinsV2,
  conductingPinsV2,
  isMarkerV2,
  polarityV2,
} from "./energy-device-roles.js";
import { deviceClassV2 } from "./energy-net-conventions.js";

import { groupTailSubpairsV2 } from "./tail-subpairs.js";

type Pair = [string, string];
type Side = -1 | 1;

/** Orient the strongest electrical couplings first, then propagate their signs. */
export function canonicalizeSymmetryPairsV2(
  pairs: readonly Pair[],
  axis: readonly string[],
  devices: readonly Instance[],
  resolver: SymbolResolver,
  logicalRoles: NetRoles,
  effectiveRails: ReadonlyMap<string, "supply" | "ground">,
  project?: Pick<CircuitProject, "componentDefinitions">,
): { pairs: Pair[]; halfSideByDevice: Map<string, Side> } {
  const ordered = pairs
    .map(([a, b]): Pair => (compareIds(a, b) <= 0 ? [a, b] : [b, a]))
    .sort(([a, b], [c, d]) => compareIds(a, c) || compareIds(b, d));
  const axisIds = new Set(axis);
  const pairedIds = new Set(ordered.flat());
  const axisNets = new Set<string>();
  const diodeNets = new Set<string>();
  const netKinds = new Map<string, Map<string, { control: boolean }>>();
  for (const device of devices) {
    if (!axisIds.has(device.id) && !pairedIds.has(device.id)) continue;
    const channel = channelPinsV2(device, resolver, project);
    if (channel) {
      const gate = logicalRoles.pinNet(device.id, channel.gate);
      if (gate && gate === logicalRoles.pinNet(device.id, channel.drain))
        diodeNets.add(gate);
    }
    const nets = new Map<string, { control: boolean }>();
    for (const pin of devicePins(device, resolver)) {
      const net = logicalRoles.pinNet(device.id, pin.name);
      if (!net || effectiveRails.has(net) || logicalRoles.rails.has(net))
        continue;
      if (axisIds.has(device.id)) axisNets.add(net);
      const kind = nets.get(net) ?? { control: false };
      kind.control ||= pin.name === channel?.gate || pin.role.includes("input");
      nets.set(net, kind);
    }
    netKinds.set(device.id, nets);
  }
  const coupling = (a: string, b: string) => {
    let weight = 0;
    for (const [net, pa] of netKinds.get(a) ?? []) {
      const pb = netKinds.get(b)?.get(net);
      if (!pb || axisNets.has(net)) continue;
      // A diode reference also touches its own drain. A drain-only device
      // on that node is a conducting peer, while the mirror gate is a control peer.
      if (pa.control && pb.control) weight += 6;
      else if ((pa.control || pb.control) && !diodeNets.has(net)) weight += 3;
      else weight += logicalRoles.byNet.get(net) === "output" ? 2 : 1;
    }
    return weight;
  };

  const edges: { a: number; b: number; sign: number }[] = [];
  ordered.forEach(([a, b], i) => {
    for (let j = i + 1; j < ordered.length; j++) {
      const [c, d] = ordered[j]!;
      const sign =
        coupling(a, c) + coupling(b, d) - coupling(a, d) - coupling(b, c);
      if (sign) edges.push({ a: i, b: j, sign });
    }
  });
  edges.sort(
    (a, b) => Math.abs(b.sign) - Math.abs(a.sign) || a.a - b.a || a.b - b.b,
  );
  const parent = ordered.map((_, i) => i);
  const root = (i: number): number => {
    if (parent[i] !== i) parent[i] = root(parent[i]!);
    return parent[i]!;
  };
  const neighbors = ordered.map(() => new Map<number, number>());
  for (const { a, b, sign } of edges) {
    const ra = root(a);
    const rb = root(b);
    if (ra === rb) continue;
    parent[rb] = ra;
    neighbors[a]!.set(b, Math.sign(sign));
    neighbors[b]!.set(a, Math.sign(sign));
  }

  const directions = new Map<number, number>();
  for (const i of ordered.keys()) {
    if (directions.has(i)) continue;
    directions.set(i, 1);
    const queue = [i];
    for (const a of queue) {
      for (const [b, sign] of neighbors[a]!) {
        if (directions.has(b)) continue;
        directions.set(b, directions.get(a)! * sign);
        queue.push(b);
      }
    }
  }
  const halfSideByDevice = new Map<string, Side>();
  const oriented = ordered.map(([a, b], i): Pair => {
    const [left, right] = directions.get(i) === 1 ? [a, b] : [b, a];
    halfSideByDevice.set(left, -1);
    halfSideByDevice.set(right, 1);
    return [left, right];
  });
  return { pairs: oriented, halfSideByDevice };
}

/** Orient placement pairs by DC connectivity before considering control wiring. */
export function alignSymmetryPairsForPlacementV2(
  pairs: readonly Pair[],
  devices: readonly Instance[],
  resolver: SymbolResolver,
  roles: NetRoles,
  rails: ReadonlyMap<string, "supply" | "ground">,
) {
  const isRail = (net: string) => rails.has(net) || roles.rails.has(net);
  const grouped = groupTailSubpairsV2(
    pairs,
    pairs.length < 3
      ? []
      : devices.flatMap((device) => {
          const channel = channelPinsV2(device, resolver);
          const polarity = polarityV2(device, resolver);
          if (!channel || !polarity) return [];
          return [
            {
              id: device.id,
              polarity,
              source: roles.pinNet(device.id, channel.source),
              drain: roles.pinNet(device.id, channel.drain),
              gate: roles.pinNet(device.id, channel.gate),
            },
          ];
        }),
    isRail,
  );
  const ordered = grouped.pairs
    .map(([a, b]): Pair => (compareIds(a, b) <= 0 ? [a, b] : [b, a]))
    .sort(([a, b], [c, d]) => compareIds(a, c) || compareIds(b, d));
  const paired = new Set(ordered.flat());
  const byDevice = new Map<
    string,
    Map<string, { dc: boolean; control: boolean }>
  >();
  for (const device of devices) {
    if (!paired.has(device.id)) continue;
    const pins = devicePins(device, resolver);
    const netAt = (pin: string) => roles.pinNet(device.id, pin);
    const channel = channelPinsV2(device, resolver);
    const conducting = new Set(
      conductingPinsV2(device, resolver).map(({ name }) => name),
    );
    const railAnchored =
      pins.length === 2 &&
      pins.some(({ name }) => isRail(netAt(name) ?? "")) &&
      ["current-source", "voltage-source"].includes(
        deviceClassV2(device, resolver) ?? "",
      );
    const nets = new Map<string, { dc: boolean; control: boolean }>();
    for (const { name, role } of pins) {
      const net = netAt(name);
      if (!net || isRail(net)) continue;
      const kind = nets.get(net) ?? { dc: false, control: false };
      kind.dc ||= conducting.has(name) || railAnchored;
      kind.control ||= name === channel?.gate || role.includes("input");
      nets.set(net, kind);
    }
    byDevice.set(device.id, nets);
  }

  const axisNets = new Set<string>();
  for (const [a, b] of ordered) {
    for (const [net, first] of byDevice.get(a) ?? []) {
      const second = byDevice.get(b)?.get(net);
      // Cross-coupled gate/drain connections exchange roles under reflection.
      if (second && first.dc === second.dc && first.control === second.control)
        axisNets.add(net);
    }
  }
  const coupling = (a: string, b: string) => {
    let weight = 0;
    for (const [net, first] of byDevice.get(a) ?? []) {
      const second = byDevice.get(b)?.get(net);
      if (!second || axisNets.has(net)) continue;
      weight +=
        first.dc && second.dc ? 8 : first.control || second.control ? 3 : 1;
    }
    return weight;
  };
  const edges = ordered.flatMap(([a, b], i) =>
    ordered.slice(i + 1).flatMap(([c, d], offset) => {
      const weight =
        coupling(a, c) + coupling(b, d) - coupling(a, d) - coupling(b, c);
      return weight ? [{ i, j: i + offset + 1, weight }] : [];
    }),
  );
  const tailEdges = grouped.tailSubpairs.flatMap(({ first: [tail, a, b] }) => {
    const indexOf = (id: string) =>
      ordered.findIndex((pair) => pair.includes(id));
    const i = indexOf(tail);
    return [a, b].map((id) => {
      const j = indexOf(id);
      const sameOrientation =
        ordered[i]!.indexOf(tail) === ordered[j]!.indexOf(id);
      return { i, j, weight: sameOrientation ? 1 : -1 };
    });
  });
  edges.sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight));

  // Each component tracks pair orientation relative to its earliest pair.
  const roots = ordered.map((_, index) => index);
  const signs = ordered.map(() => 1);
  const root = (index: number): number => {
    const parent = roots[index]!;
    if (parent !== index) {
      roots[index] = root(parent);
      signs[index] = signs[index]! * signs[parent]!;
    }
    return roots[index]!;
  };
  for (const { i, j, weight } of [...tailEdges, ...edges]) {
    const a = root(i);
    const b = root(j);
    if (a === b) continue;
    roots[Math.max(a, b)] = Math.min(a, b);
    signs[Math.max(a, b)] = signs[i]! * signs[j]! * Math.sign(weight);
  }
  const halfSideByDevice = new Map<string, Side>();
  const oriented = ordered.map(([a, b], i): Pair => {
    root(i);
    const [left, right] = signs[i] === 1 ? [a, b] : [b, a];
    halfSideByDevice.set(left, -1);
    halfSideByDevice.set(right, 1);
    return [left, right];
  });
  return {
    pairs: oriented,
    halfSideByDevice,
    tailSubpairs: grouped.tailSubpairs,
  };
}

/** Add unique conducting bridges between nets invariant under reflection. */
export function augmentSymmetryAxisV2(
  pairs: readonly (readonly [string, string])[],
  initialAxis: readonly string[],
  devices: readonly Instance[],
  resolver: SymbolResolver,
  logicalRoles: NetRoles,
  effectiveRails: ReadonlyMap<string, "supply" | "ground">,
  project?: Pick<CircuitProject, "componentDefinitions">,
): string[] {
  const axisSet = new Set(initialAxis);
  const pairedIds = new Set(pairs.flat());
  const selfNets = new Set(effectiveRails.keys());
  const attachedNets = new Set<string>();
  const channels = new Map(
    devices
      .filter((device) => !isMarkerV2(device, resolver, project))
      .map((device) => [
        device.id,
        new Map(
          conductingPinsV2(device, resolver, project).map(({ name }) => [
            name,
            logicalRoles.pinNet(device.id, name),
          ]),
        ),
      ]),
  );
  for (const [left, right] of pairs) {
    for (const [pin, net] of channels.get(left) ?? []) {
      if (net && channels.get(right)?.get(pin) === net) selfNets.add(net);
    }
  }
  for (const [id, pins] of channels) {
    if (!pairedIds.has(id) && !axisSet.has(id)) continue;
    for (const net of pins.values()) {
      if (!net) continue;
      attachedNets.add(net);
      if (axisSet.has(id)) selfNets.add(net);
    }
  }

  const bridges = new Map<string, { id: string; nets: [string, string] }[]>();
  for (const device of devices) {
    if (pairedIds.has(device.id) || axisSet.has(device.id)) continue;
    const pins = channels.get(device.id);
    if (pins?.size !== 2) continue;
    const [a, b] = pins.values();
    if (!a || !b || a === b) continue;
    const key = JSON.stringify([a, b].sort(compareIds));
    const candidates = bridges.get(key) ?? [];
    candidates.push({ id: device.id, nets: [a, b] });
    bridges.set(key, candidates);
  }

  const byId = new Map(devices.map((device) => [device.id, device]));
  const uniqueBridges = [...bridges.values()].flatMap((candidates) =>
    candidates.length === 1 ? candidates : [],
  );
  let changed = true;
  while (changed) {
    changed = false;
    for (const { id, nets } of uniqueBridges) {
      if (axisSet.has(id) || !nets.every((net) => selfNets.has(net))) continue;
      if (
        !nets.some((net) => !effectiveRails.has(net) && attachedNets.has(net))
      )
        continue;
      const gate = channelPinsV2(byId.get(id)!, resolver, project)?.gate;
      if (gate && nets.some((net) => logicalRoles.pinNet(id, gate) === net))
        continue;
      axisSet.add(id);
      for (const net of nets) {
        selfNets.add(net);
        attachedNets.add(net);
      }
      changed = true;
    }
  }
  return [...axisSet].sort(compareIds);
}

/** Independent control signals enter a mirrored pair from its two open sides. */
export function prefersOutwardGatesV2(
  ir: CompiledCircuitIR,
  left: CompiledInstanceV2,
  right: CompiledInstanceV2,
): boolean {
  if (!left.channel || !right.channel) return false;
  const { pinNet, rails } = ir.logicalRoles;
  const a = pinNet(left.id, left.channel.gate);
  const b = pinNet(right.id, right.channel.gate);
  return !!(
    a &&
    b &&
    a !== b &&
    !rails.has(a) &&
    !rails.has(b) &&
    !ir.effectiveRails.has(a) &&
    !ir.effectiveRails.has(b) &&
    a !== pinNet(right.id, right.channel.drain) &&
    b !== pinNet(left.id, left.channel.drain)
  );
}
