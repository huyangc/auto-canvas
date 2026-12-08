import { builtInModelContract, subcircuitDescriptor } from "@icm/devices";
import type { CircuitProject, Instance, SchematicDocument } from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import type { NetRoles } from "../net-roles.js";
import { devicePins } from "../placement-connectivity.js";
import { symmetryTopology } from "../symmetry.js";
import {
  channelPinsV2,
  polarityV2,
  toRecognizerProxyDoc,
} from "./energy-device-roles.js";
import {
  BIAS_CONTROL_PORT_NAME,
  deviceClassV2,
  electricalNamesV2,
  isSignalPortV2,
  netPinOwnersV2,
  passiveNetLinksV2,
} from "./energy-net-conventions.js";

type ProjectDefs = Pick<CircuitProject, "componentDefinitions">;
type Rails = ReadonlyMap<string, "supply" | "ground">;
type PinOwners = ReturnType<typeof netPinOwnersV2>;

function isStackFeedbackV2(
  instance: Instance,
  midpoint: string,
  context: ReturnType<typeof passSwitchContext>,
): boolean {
  const { owners, channels, resolver, project, rails } = context;
  if (rails.has(midpoint)) return false;
  const peers = (owners.get(midpoint) ?? []).flatMap(({ instance: peer }) => {
    if (
      peer.id === instance.id ||
      deviceClassV2(peer, resolver, project) !== "mos"
    )
      return [];
    const channel = channels.get(peer.id);
    const polarity = polarityV2(peer, resolver, project);
    return polarity && channel && channel.drain !== channel.source
      ? [{ ...channel, polarity }]
      : [];
  });
  return peers.some(
    (near) =>
      near.drain === midpoint &&
      peers.some(
        (far) =>
          far.polarity === near.polarity &&
          far.source === midpoint &&
          far.drain !== near.source,
      ),
  );
}

function bridgesPeerNodesV2(
  instance: Instance,
  a: string,
  b: string,
  context: ReturnType<typeof passSwitchContext>,
): boolean {
  const { owners, rails, channels, resolver, project } = context;
  if (rails.has(a) || rails.has(b)) return false;
  const sourcePolarities = (net: string) =>
    new Set(
      (owners.get(net) ?? []).flatMap(({ instance: peer, pin }) => {
        const channel = channels.get(peer.id);
        const polarity = polarityV2(peer, resolver, project);
        return peer.id !== instance.id &&
          channel?.source === net &&
          channel.drain !== net &&
          pin.name === channelPinsV2(peer, resolver, project)?.source &&
          polarity
          ? [polarity]
          : [];
      }),
    );
  const left = sourcePolarities(a);
  return (
    [...sourcePolarities(b)].some((polarity) => left.has(polarity)) ||
    context.reflectedNets().get(a)?.has(b) === true
  );
}

function isPassSwitchTransistorV2(
  instance: Instance,
  context: ReturnType<typeof passSwitchContext>,
): boolean {
  const { resolver, roles, rails, owners, names, project, channels, dcLinks } =
    context;
  const channel = channels.get(instance.id);
  if (!channel || deviceClassV2(instance, resolver, project) !== "mos")
    return false;
  const { drain, source, gate } = channel;
  if (!drain || !source) return false;
  // A MOS capacitor (drain and source shorted together) has no vertical DC
  // conduction channel and is legitimately drawn horizontally in charge pumps
  // and decoupling cells.
  if (drain === source) return Boolean(gate && gate !== drain);
  const horizontal =
    instance.placement?.rotation === 90 || instance.placement?.rotation === 270;
  if (
    horizontal &&
    (bridgesPeerNodesV2(instance, drain, source, context) ||
      (rails.has(source) && isStackFeedbackV2(instance, drain, context)) ||
      (rails.has(drain) && isStackFeedbackV2(instance, source, context)))
  )
    return true;
  const adjacent = owners.get(drain) ?? [];
  if (
    !rails.has(drain) &&
    !rails.has(source) &&
    adjacent.some(({ instance: other }) => {
      const pair = channels.get(other.id);
      return (
        other.id !== instance.id &&
        pair &&
        deviceClassV2(other, resolver, project) === "mos" &&
        polarityV2(other, resolver, project) !==
          polarityV2(instance, resolver, project) &&
        ((pair.drain === drain && pair.source === source) ||
          (pair.source === drain && pair.drain === source))
      );
    })
  )
    return true;

  if (!gate) return false;
  if (
    adjacent.some(({ instance: other }) => {
      const pair = channels.get(other.id);
      return (
        other.id !== instance.id &&
        pair &&
        deviceClassV2(other, resolver, project) === "mos" &&
        polarityV2(other, resolver, project) !==
          polarityV2(instance, resolver, project) &&
        pair.drain === drain &&
        pair.gate === gate &&
        pair.source !== source
      );
    })
  )
    return false;
  const nonRailChannel = !rails.has(drain) && !rails.has(source);
  const diodeTied = gate === drain || gate === source;
  if (diodeTied && (!nonRailChannel || !horizontal)) return false;
  const gatePins = owners.get(gate) ?? [];
  const digitalControl = gatePins.some(({ instance: driver, pin }) => {
    if (!pin.role.includes("output")) return false;
    const descriptor = subcircuitDescriptor(
      driver.symbolId,
      project ?? resolver.projectContext,
    );
    return (
      descriptor !== undefined &&
      builtInModelContract(descriptor.target)?.family === "logic"
    );
  });
  const portControl =
    roles.byNet.get(gate) !== "output" &&
    !rails.has(gate) &&
    gatePins.some(({ instance: port }) => isSignalPortV2(port)) &&
    gatePins.every(
      ({ instance: peer, pin }) =>
        isSignalPortV2(peer) ||
        pin.role.includes("input") ||
        pin.name === channelPinsV2(peer, resolver, project)?.gate,
    );
  const filterNode = (net: string) =>
    (owners.get(net) ?? []).some(({ instance: load }) => {
      const kind = deviceClassV2(load, resolver, project);
      return kind === "capacitor" || kind === "inductor";
    });
  const controlled = names.netMatches(gate, BIAS_CONTROL_PORT_NAME);
  const polarity = polarityV2(instance, resolver, project);
  const currentBiased =
    [drain, source].some((net) =>
      (owners.get(net) ?? []).some(
        ({ instance: peer }) =>
          deviceClassV2(peer, resolver, project) === "current-source",
      ),
    ) ||
    (owners.get(source) ?? []).some(({ instance: peer }) => {
      const pair = channels.get(peer.id);
      return (
        peer.id !== instance.id &&
        pair?.drain === source &&
        polarityV2(peer, resolver, project) === polarity &&
        rails.get(pair.source) === (polarity === "p" ? "supply" : "ground")
      );
    });
  const highImpedance = (net: string) => {
    const loads = (owners.get(net) ?? []).filter(
      ({ instance: load }) => load.id !== instance.id,
    );
    return (
      loads.length > 0 &&
      loads.every(
        ({ instance: load, pin }) =>
          isSignalPortV2(load) ||
          pin.role.includes("input") ||
          pin.name === channelPinsV2(load, resolver, project)?.gate ||
          context.capacitorOtherNet(load, pin.name, (other) =>
            rails.has(other),
          ),
      )
    );
  };
  if (rails.has(drain) || rails.has(source)) {
    if (rails.has(drain) && rails.has(source)) return false;
    const signal = rails.has(drain) ? source : drain;
    const hasHoldCap = owners
      .get(signal)
      ?.some(({ instance: load, pin }) =>
        context.capacitorOtherNet(load, pin.name, (other) => rails.has(other)),
      );
    return (
      !!hasHoldCap &&
      (controlled || digitalControl || horizontal) &&
      highImpedance(signal)
    );
  }
  const hasRailResistorLoad = (net: string) =>
    (owners.get(net) ?? []).some(({ instance: load, pin }) => {
      if (deviceClassV2(load, resolver, project) !== "resistor") return false;
      const otherPins = devicePins(load, resolver).filter(
        (p) => p.name !== pin.name,
      );
      return otherPins.some((p) => {
        const otherNet = roles.pinNet(load.id, p.name);
        return Boolean(otherNet && rails.has(otherNet));
      });
    });
  const filteredControl =
    !diodeTied &&
    !currentBiased &&
    !hasRailResistorLoad(drain) &&
    !hasRailResistorLoad(source) &&
    (rails.has(gate) || portControl || controlled) &&
    (filterNode(drain) || filterNode(source));
  if (!rails.size)
    return (
      filteredControl ||
      (horizontal &&
        (diodeTied ||
          digitalControl ||
          portControl ||
          filterNode(drain) ||
          filterNode(source)))
    );

  const bootstrap = gatePins.some(({ instance: load, pin }) =>
    context.capacitorOtherNet(
      load,
      pin.name,
      (other) => other === drain || other === source,
    ),
  );
  if (bootstrap) return true;
  const reachableRails = (net: string) => {
    const reached = new Set<"supply" | "ground">();
    const queue = [net];
    const seen = new Set(queue);
    for (const current of queue) {
      const role = rails.get(current);
      if (role) {
        reached.add(role);
        if (reached.size === 2) break;
        continue;
      }
      for (const adjacent of dcLinks.get(current) ?? []) {
        if (seen.has(adjacent)) continue;
        seen.add(adjacent);
        queue.push(adjacent);
      }
      for (const { instance: other, pin } of owners.get(current) ?? []) {
        if (other.id === instance.id) continue;
        const pair = channels.get(other.id);
        const pins = channelPinsV2(other, resolver, project);
        const next =
          pin.name === pins?.drain
            ? pair?.source
            : pin.name === pins?.source
              ? pair?.drain
              : undefined;
        if (!next || seen.has(next)) continue;
        seen.add(next);
        queue.push(next);
      }
    }
    return reached;
  };
  const drainRails = reachableRails(drain);
  const sourceRails = reachableRails(source);
  const crossesRails =
    (drainRails.has("supply") && sourceRails.has("ground")) ||
    (sourceRails.has("supply") && drainRails.has("ground"));
  // A diode-connected MOS is a two-terminal device. A conducting bias
  // branch between opposite rails still belongs to the DC stack.
  if (diodeTied) return horizontal && !crossesRails && !currentBiased;
  const feedsLcFilter = (net: string) =>
    (owners.get(net) ?? []).some(({ instance: load, pin }) => {
      if (deviceClassV2(load, resolver, project) !== "inductor") return false;
      const peer = devicePins(load, resolver).find(
        ({ name }) => name !== pin.name,
      );
      const filtered = peer && roles.pinNet(load.id, peer.name);
      return (
        filtered !== undefined &&
        (owners.get(filtered) ?? []).some(({ instance: cap, pin: capPin }) =>
          context.capacitorOtherNet(cap, capPin.name, (other) =>
            rails.has(other),
          ),
        )
      );
    });
  if (crossesRails)
    return (
      (digitalControl || portControl) &&
      (feedsLcFilter(drain) || feedsLcFilter(source))
    );
  // A current-source-fed channel belongs to a bias branch even when there
  // is just one rail and its gate is driven from an external signal port.
  return (
    digitalControl ||
    filteredControl ||
    (horizontal &&
      !currentBiased &&
      (portControl || (drainRails.size < 2 && sourceRails.size < 2)))
  );
}

function passSwitchContext(
  document: SchematicDocument,
  devices: readonly Instance[],
  resolver: SymbolResolver,
  roles: NetRoles,
  rails: Rails,
  project?: ProjectDefs,
) {
  const names = electricalNamesV2(document, resolver, roles);
  const owners = netPinOwnersV2(document.instances, resolver, roles);
  const dcLinks = passiveNetLinksV2(document.instances, resolver, roles, [
    "resistor",
    "inductor",
    "diode",
    "voltage-source",
    "current-source",
    "switch",
  ]);
  const channels = new Map(
    devices.flatMap((instance) => {
      const pins = channelPinsV2(instance, resolver, project);
      if (!pins) return [];
      const drain = roles.pinNet(instance.id, pins.drain);
      const source = roles.pinNet(instance.id, pins.source);
      const gate = roles.pinNet(instance.id, pins.gate);
      return drain && source
        ? [[instance.id, { drain, source, gate }] as const]
        : [];
    }),
  );
  let reflected: Map<string, Set<string>> | undefined;
  const reflectedNets = () => {
    if (reflected) return reflected;
    reflected = new Map();
    const proxy = toRecognizerProxyDoc(document, resolver, project);
    for (const { pairs } of symmetryTopology(proxy.doc, proxy.resolver, roles)
      .components) {
      for (const [a, b] of pairs) {
        const left = proxy.doc.instances.find(({ id }) => id === a);
        if (!left) continue;
        for (const { name } of devicePins(left, proxy.resolver)) {
          const x = roles.pinNet(a, name);
          const y = roles.pinNet(b, name);
          if (!x || !y || x === y) continue;
          for (const [from, to] of [
            [x, y],
            [y, x],
          ] as const) {
            const peers = reflected.get(from) ?? new Set<string>();
            peers.add(to);
            reflected.set(from, peers);
          }
        }
      }
    }
    return reflected;
  };
  const capacitorOtherNet = (
    load: Instance,
    pin: string,
    test: (net: string) => boolean,
  ) => {
    if (deviceClassV2(load, resolver, project) !== "capacitor") return false;
    const pins = devicePins(load, resolver);
    const other = pins.find(({ name }) => name !== pin);
    const net = other && roles.pinNet(load.id, other.name);
    return pins.length === 2 && !!net && test(net);
  };
  return {
    resolver,
    roles,
    rails,
    owners,
    names,
    project,
    channels,
    dcLinks,
    capacitorOtherNet,
    reflectedNets,
  };
}

export function classifyPassSwitchesV2(
  document: SchematicDocument,
  devices: readonly Instance[],
  resolver: SymbolResolver,
  roles: NetRoles,
  rails: Rails,
  project?: ProjectDefs,
) {
  const context = passSwitchContext(
    document,
    devices,
    resolver,
    roles,
    rails,
    project,
  );
  const switches = devices.filter((device) =>
    isPassSwitchTransistorV2(device, context),
  );
  const ids = new Set(switches.map(({ id }) => id));
  const complements = new Map<string, string>();
  for (const a of switches) {
    const left = context.channels.get(a.id)!;
    const partners = switches.filter((b) => {
      if (polarityV2(a, resolver, project) === polarityV2(b, resolver, project))
        return false;
      const right = context.channels.get(b.id)!;
      return (
        (left.drain === right.drain && left.source === right.source) ||
        (left.drain === right.source && left.source === right.drain)
      );
    });
    if (partners.length === 1) complements.set(a.id, partners[0]!.id);
  }
  for (const [a, b] of complements)
    if (complements.get(b) !== a) complements.delete(a);
  return { ids, complements };
}

export function isDcStackDeviceV2(
  instance: Instance,
  resolver: SymbolResolver,
  roles: NetRoles,
  owners: PinOwners,
  passSwitchIds: ReadonlySet<string>,
  project?: ProjectDefs,
): boolean {
  const kind = deviceClassV2(instance, resolver, project);
  const channel = kind === "mos" && channelPinsV2(instance, resolver, project);
  if (channel) {
    const drain = roles.pinNet(instance.id, channel.drain);
    if (
      drain !== undefined &&
      drain === roles.pinNet(instance.id, channel.source)
    )
      return false;
  }
  if (
    kind === "capacitor" ||
    kind === "switch" ||
    passSwitchIds.has(instance.id)
  )
    return false;
  if (kind !== "resistor" && kind !== "inductor") return true;
  const pins = devicePins(instance, resolver);
  if (pins.length !== 2) return true;
  const a = roles.pinNet(instance.id, pins[0]!.name);
  const b = roles.pinNet(instance.id, pins[1]!.name);
  if (!a || !b || a === b) return true;
  return !(owners.get(a) ?? []).some(({ instance: active }) => {
    const ch = channelPinsV2(active, resolver, project);
    if (!ch) return false;
    const gate = roles.pinNet(active.id, ch.gate);
    return (
      (gate === a || gate === b) &&
      [ch.drain, ch.source].some(
        (pin) => roles.pinNet(active.id, pin) === (gate === a ? b : a),
      )
    );
  });
}
