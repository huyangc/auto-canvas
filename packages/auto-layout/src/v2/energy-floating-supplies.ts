import { deviceDescriptor } from "@icm/devices";
import type { CircuitProject } from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import type { NetRoles } from "../net-roles.js";
import { devicePins } from "../placement-connectivity.js";
import { channelPinsV2, polarityV2 } from "./energy-device-roles.js";
import { deviceClassV2, netPinOwnersV2 } from "./energy-net-conventions.js";

const reservoirPassives = ["capacitor", "resistor", "inductor", "diode"];

/** Follow a reservoir's conduction path without traversing the loads' channels. */
export function floatingSupplyNetsV2(
  owners: ReturnType<typeof netPinOwnersV2>,
  resolver: SymbolResolver,
  roles: NetRoles,
  isRail: (net: string) => boolean,
  project?: Pick<CircuitProject, "componentDefinitions">,
): ReadonlySet<string> {
  const sourceLoads = new Map<string, Set<string>>();
  for (const [net, pins] of owners) {
    if (isRail(net)) continue;
    const byPolarity = new Map<string, Set<string>>();
    for (const { instance, pin } of pins) {
      const channel = channelPinsV2(instance, resolver, project);
      const polarity = polarityV2(instance, resolver, project);
      if (!channel || !polarity || pin.name !== channel.source) continue;
      const loads = byPolarity.get(polarity) ?? new Set<string>();
      loads.add(instance.id);
      byPolarity.set(polarity, loads);
    }
    for (const loads of byPolarity.values()) {
      if (loads.size < 2) continue;
      sourceLoads.set(
        net,
        new Set([...(sourceLoads.get(net) ?? []), ...loads]),
      );
    }
  }
  const supplies = new Set<string>();
  for (const start of sourceLoads.keys()) {
    if (supplies.has(start)) continue;
    const visited = new Set([start]);
    let reachesRail = false;
    const trace = (net: string, queue: string[]) => {
      if (roles.byNet.get(net) === "input" || roles.byNet.get(net) === "output")
        return false;
      for (const { instance, pin } of owners.get(net) ?? []) {
        const channel = channelPinsV2(instance, resolver, project);
        if (
          channel?.source === pin.name &&
          sourceLoads.get(net)?.has(instance.id)
        )
          continue;
        if (channel && pin.role === "bulk") continue;
        const kind = deviceClassV2(instance, resolver, project);
        let other: string | undefined;
        if (
          kind === "mos" &&
          channel &&
          (pin.name === channel.source || pin.name === channel.drain)
        ) {
          const gate = roles.pinNet(instance.id, channel.gate);
          const next =
            pin.name === channel.source ? channel.drain : channel.source;
          other = roles.pinNet(instance.id, next);
          if (!gate || gate === other) return false;
        } else if (kind === "switch") {
          const pair = deviceDescriptor(
            instance.symbolId,
            project ?? resolver.projectContext,
          )?.pinOrder;
          // A two-terminal switch or a controlled P/N channel carries supply current.
          const terminals =
            pair?.length === 2
              ? pair
              : pair?.filter((name) => name === "P" || name === "N");
          const peer = terminals?.find((name) => name !== pin.name);
          if (terminals?.length !== 2 || !terminals.includes(pin.name) || !peer)
            return false;
          other = roles.pinNet(instance.id, peer);
        } else if (kind && reservoirPassives.includes(kind)) {
          const pins = devicePins(instance, resolver);
          const peer = pins.find(({ name }) => name !== pin.name);
          if (pins.length !== 2 || !peer) return false;
          other = roles.pinNet(instance.id, peer.name);
        } else {
          return false;
        }
        if (!other) return false;
        if (isRail(other)) reachesRail = true;
        else if (!visited.has(other)) {
          visited.add(other);
          queue.push(other);
        }
      }
      return true;
    };
    const queue = [start];
    let isolated = true;
    for (const net of queue) {
      if (trace(net, queue)) continue;
      isolated = false;
      break;
    }
    if (isolated && reachesRail) for (const net of visited) supplies.add(net);
  }
  return supplies;
}
