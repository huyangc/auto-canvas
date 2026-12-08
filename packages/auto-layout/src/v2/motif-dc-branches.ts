import type { Instance } from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { compareIds } from "../recognize.js";
import type { MirrorGroupV2 } from "./types.js";
import type { NetRoles } from "../net-roles.js";
import { devicePins } from "../placement-connectivity.js";
import type { Stack } from "../stack-snap.js";
import { channelPinsV2, polarityV2 } from "./energy-device-roles.js";
import { deviceClassV2 } from "./energy-net-conventions.js";

type Rails = ReadonlyMap<string, "supply" | "ground">;
type Channel = ReturnType<typeof indexTransistorChannelsV2>[number];

export function isFoldedChannelJunctionV2(
  a: Channel | undefined,
  b: Channel | undefined,
  net: string,
): boolean {
  return !!(
    a?.polarity &&
    b?.polarity &&
    a.polarity !== b.polarity &&
    ((a.drainNet === net && b.sourceNet === net) ||
      (a.sourceNet === net && b.drainNet === net))
  );
}

function channelEndsByNet(channels: readonly Channel[], rails: Rails) {
  const byNet = new Map<string, Channel[]>();
  for (const channel of channels) {
    for (const net of [channel.drainNet, channel.sourceNet]) {
      if (!net || rails.has(net)) continue;
      const ends = byNet.get(net) ?? [];
      ends.push(channel);
      byNet.set(net, ends);
    }
  }
  return byNet;
}

export function indexTransistorChannelsV2(
  devices: readonly Instance[],
  resolver: SymbolResolver,
  roles: NetRoles,
) {
  return devices.flatMap((device) => {
    const channel = channelPinsV2(device, resolver);
    if (!channel) return [];
    const pins = devicePins(device, resolver);
    const drain = pins.find(({ name }) => name === channel.drain);
    const source = pins.find(({ name }) => name === channel.source);
    if (!drain || !source) return [];
    return [
      {
        id: device.id,
        polarity: polarityV2(device, resolver),
        drain,
        source,
        drainNet: roles.pinNet(device.id, drain.name),
        sourceNet: roles.pinNet(device.id, source.name),
      },
    ];
  });
}

/** Follow unbranched same-polarity channels from a rail-terminated DC load. */
export function loadedSeriesChannelIdsV2(
  channels: ReturnType<typeof indexTransistorChannelsV2>,
  stacks: readonly Stack[],
  rails: Rails,
): Set<string> {
  const byId = new Map(channels.map((channel) => [channel.id, channel]));
  const byNet = channelEndsByNet(
    channels.filter(({ drainNet, sourceNet }) => drainNet !== sourceNet),
    rails,
  );
  const series = new Set<string>();
  for (const { b, net } of stacks) {
    const start = byId.get(b.id);
    if (!start) continue;
    let current = start;
    let incoming = net;
    const chain = new Set([current.id]);
    for (;;) {
      const fromDrain = current.drainNet === incoming;
      const outgoing = fromDrain ? current.sourceNet : current.drainNet;
      const ends = outgoing ? byNet.get(outgoing) : undefined;
      if (!outgoing || ends?.length !== 2) break;
      const next = ends.find(({ id }) => id !== current.id)!;
      if (
        chain.has(next.id) ||
        current.polarity !== next.polarity ||
        (fromDrain ? next.drainNet : next.sourceNet) !== outgoing
      )
        break;
      chain.add(next.id);
      current = next;
      incoming = outgoing;
    }
    if (chain.size > 1) for (const id of chain) series.add(id);
  }
  return series;
}

/**
 * A lateral channel joins two distinct branches at corresponding DC terminals.
 * A series stage meets a neighbouring device at the opposite channel terminal.
 */
export function lateralChannelIdsV2(
  channels: ReturnType<typeof indexTransistorChannelsV2>,
  rails: Rails,
  switches: ReadonlySet<string>,
  railLoadNets: ReadonlySet<string>,
): Set<string> {
  const lateral = new Set<string>();
  const byNet = channelEndsByNet(channels, rails);
  for (const { id, drainNet, sourceNet, polarity } of channels) {
    if (
      !drainNet ||
      !sourceNet ||
      drainNet === sourceNet ||
      rails.has(drainNet) ||
      rails.has(sourceNet) ||
      switches.has(id)
    )
      continue;
    const peersAt = (net: string) =>
      (byNet.get(net) ?? []).filter(
        (peer) => peer.id !== id && peer.polarity === polarity,
      );
    const drainPeers = peersAt(drainNet);
    const sourcePeers = peersAt(sourceNet);
    const drainLoad = railLoadNets.has(drainNet);
    // Each rail load carries branch current independently of a bridge.
    const independentBranches = drainLoad && railLoadNets.has(sourceNet);
    const feedsSeries = drainPeers.some((peer) => peer.sourceNet === drainNet);
    if (
      !independentBranches &&
      ((drainPeers.length === 1 && feedsSeries) ||
        (sourcePeers.length === 1 && sourcePeers[0]?.drainNet === sourceNet) ||
        ((feedsSeries || drainLoad) &&
          sourcePeers.some(
            (peer) =>
              peer.sourceNet === sourceNet && peer.drainNet !== drainNet,
          )))
    )
      continue;
    for (const [end, other] of [
      ["sourceNet", "drainNet"],
      ["drainNet", "sourceNet"],
    ] as const) {
      const hasPeer = (net: string, peers: readonly Channel[]) =>
        peers.some(
          (peer) =>
            !switches.has(peer.id) &&
            peer[end] === net &&
            peer[other] &&
            peer[other] !== drainNet &&
            peer[other] !== sourceNet,
        );
      if (hasPeer(drainNet, drainPeers) && hasPeer(sourceNet, sourcePeers))
        lateral.add(id);
    }
  }
  return lateral;
}

export function railBranchTerminalsV2(
  devices: readonly Instance[],
  resolver: SymbolResolver,
  roles: NetRoles,
  rails: Rails,
) {
  return devices.flatMap((device) => {
    const kind = deviceClassV2(device, resolver);
    if (
      kind !== "resistor" &&
      kind !== "inductor" &&
      kind !== "diode" &&
      kind !== "current-source" &&
      kind !== "voltage-source"
    )
      return [];
    const pins = devicePins(device, resolver);
    if (pins.length !== 2) return [];
    const pin = pins.find((pin) => {
      const net = roles.pinNet(device.id, pin.name);
      return net && !rails.has(net);
    });
    if (!pin) return [];
    const railPin = pins.find((other) => other !== pin);
    const rail =
      railPin && rails.get(roles.pinNet(device.id, railPin.name) ?? "");
    const net = roles.pinNet(device.id, pin.name);
    return rail && net ? [{ id: device.id, kind, net, pin }] : [];
  });
}

export function dcBranchPeersV2(
  devices: readonly Instance[],
  channels: readonly Channel[],
  resolver: SymbolResolver,
  roles: NetRoles,
  rails: Rails,
  excludedChannels: ReadonlySet<string>,
): Map<string, Stack["b"][]> {
  const ends = new Map<string, Stack["b"][]>();
  const add = (net: string | undefined, end: Stack["b"]) => {
    if (!net || rails.has(net)) return;
    const peers = ends.get(net) ?? [];
    peers.push(end);
    ends.set(net, peers);
  };
  for (const { id, drain, source, drainNet, sourceNet } of channels) {
    if (excludedChannels.has(id) || drainNet === sourceNet) continue;
    add(drainNet, { id, pin: drain, transistor: true });
    add(sourceNet, { id, pin: source, transistor: true });
  }
  for (const device of devices) {
    if (deviceClassV2(device, resolver) !== "switch") continue;
    const pins = devicePins(device, resolver);
    if (pins.length !== 2) continue;
    const [a, b] = pins;
    if (!a || !b) continue;
    const netA = roles.pinNet(device.id, a.name);
    const netB = roles.pinNet(device.id, b.name);
    if (netA === netB) continue;
    add(netA, { id: device.id, pin: a, transistor: false });
    add(netB, { id: device.id, pin: b, transistor: false });
  }
  return ends;
}

export function findRailBranchStacksV2(
  branches: ReturnType<typeof railBranchTerminalsV2>,
  channelEnds: ReadonlyMap<string, readonly Stack["b"][]>,
  sides: ReadonlyMap<string, -1 | 1>,
  members?: ReadonlySet<string>,
  currentSourcePeers?: ReadonlyMap<string, Stack["b"]>,
): Stack[] {
  return branches.flatMap(({ id, net, pin }): Stack[] => {
    if (members && !members.has(id)) return [];
    const uniquePeer = currentSourcePeers?.get(id);
    const peers = (uniquePeer ? [uniquePeer] : channelEnds.get(net))?.filter(
      (peer) =>
        (!members || members.has(peer.id)) &&
        sides.get(peer.id) === sides.get(id),
    );
    if (peers?.length !== 1) return [];
    return [
      {
        net,
        a: { id, pin, transistor: false },
        b: peers[0]!,
        transistors: peers[0]!.transistor ? 1 : 0,
      },
    ];
  });
}

/** A unique conducting transistor owns the current source even on a tapped net. */
export function currentSourceChannelPeersV2(
  branches: ReturnType<typeof railBranchTerminalsV2>,
  channels: readonly Channel[],
  rails: Rails,
): Map<string, Stack["b"]> {
  const byNet = channelEndsByNet(
    channels.filter(({ drainNet, sourceNet }) => drainNet !== sourceNet),
    rails,
  );
  const peers = new Map<string, Stack["b"]>();
  for (const { id, kind, net } of branches) {
    if (kind !== "current-source") continue;
    const ends = byNet.get(net);
    if (ends?.length !== 1) continue;
    const [peer] = ends;
    peers.set(id, {
      id: peer!.id,
      pin: peer!.drainNet === net ? peer!.drain : peer!.source,
      transistor: true,
    });
  }
  return peers;
}

export function collectMirrorGroups(
  devices: Instance[],
  resolver: SymbolResolver,
  logicalRoles: NetRoles,
  effectiveRails: ReadonlyMap<string, "supply" | "ground">,
): { groups: MirrorGroupV2[]; biasNets: Set<string> } {
  const byGate = new Map<string, { id: string; dNet?: string }[]>();
  for (const d of devices) {
    const ch = channelPinsV2(d, resolver);
    const pol = polarityV2(d, resolver);
    if (!ch || !pol) continue;
    const gNet = logicalRoles.pinNet(d.id, ch.gate);
    if (!gNet || effectiveRails.has(gNet)) continue;
    const dNet = logicalRoles.pinNet(d.id, ch.drain);
    const key = `${pol}\u0000${gNet}`;
    const list = byGate.get(key) ?? [];
    list.push({ id: d.id, ...(dNet ? { dNet } : {}) });
    byGate.set(key, list);
  }

  const groups: MirrorGroupV2[] = [];
  const biasNets = new Set<string>();
  let idx = 0;
  for (const [key, members] of [...byGate.entries()].sort(([a], [b]) =>
    compareIds(a, b),
  )) {
    if (members.length < 2) continue;
    const gateNetId = key.split("\u0000")[1]!;
    const diode = members.find((m) => m.dNet === gateNetId)?.id;
    biasNets.add(gateNetId);
    groups.push({
      id: `mirror-${idx++}`,
      ...(diode ? { diodeId: diode } : {}),
      memberIds: members.map((m) => m.id).sort(compareIds),
      gateNetId,
    });
  }
  return { groups, biasNets };
}
