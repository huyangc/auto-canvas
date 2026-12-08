import type { Instance } from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { channelPins, type NetRoles } from "../net-roles.js";
import { devicePins } from "../placement-connectivity.js";
import { stackPairs, type Stack } from "../stack-snap.js";
import type { Placement } from "../types.js";
import { v2StackHolds } from "./energy-helpers.js";
import { netPinOwnersV2 } from "./energy-net-conventions.js";

/** Include alternative conducting neighbours on a net with parallel branches. */
export function stackSlotCandidatesV2(
  devices: readonly Instance[],
  resolver: SymbolResolver,
  roles: NetRoles,
  rails: ReadonlyMap<string, "supply" | "ground">,
) {
  const ordinary = stackPairs(devices, resolver, roles);
  const branches: Stack[] = [];
  for (const [net, owners] of netPinOwnersV2(devices, resolver, roles)) {
    if (owners.length < 2 || rails.has(net)) continue;
    const ends = owners.flatMap(({ instance, pin }) => {
      const channel = channelPins(instance.symbolId);
      if (
        channel
          ? pin.name !== channel.drain && pin.name !== channel.source
          : devicePins(instance, resolver).length !== 2
      )
        return [];
      return [{ id: instance.id, pin, transistor: !!channel }];
    });
    if (ends.length < 2) continue;
    for (const [index, a] of ends.entries()) {
      for (const b of ends.slice(index + 1)) {
        const transistors = Number(a.transistor) + Number(b.transistor);
        if (transistors && a.id !== b.id)
          branches.push({ net, a, b, transistors });
      }
    }
  }
  return { ordinary, branches };
}

export function countBrokenStackSlotsV2(
  stacks: readonly Stack[],
  candidates: readonly Stack[],
  placements: ReadonlyMap<string, Placement>,
): number {
  const occupied = new Set<string>();
  const slot = (net: string, end: Stack["a"]) =>
    JSON.stringify([net, end.id, end.pin.name]);
  for (const stack of candidates) {
    if (!v2StackHolds(stack, placements)) continue;
    occupied.add(slot(stack.net, stack.a));
    occupied.add(slot(stack.net, stack.b));
  }
  return stacks.filter(
    ({ net, a, b }) =>
      !occupied.has(slot(net, a)) && !occupied.has(slot(net, b)),
  ).length;
}
