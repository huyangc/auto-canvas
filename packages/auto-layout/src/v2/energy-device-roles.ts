import { deriveElectricalTopologyProjection } from "@icm/derived";
import {
  deviceDescriptor,
  deviceRegistry,
  drawnMagneticNetwork,
} from "@icm/devices";
import {
  type CircuitProject,
  type Instance,
  type SchematicDocument,
} from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { rightFacingBlocks } from "../directed-blocks.js";
import {
  channelPins,
  classifyNets,
  polarity,
  type NetRoles,
} from "../net-roles.js";
import { devicePins, isMarker, isSource } from "../placement-connectivity.js";
import { compareIds } from "../recognize.js";
import type { NetRole } from "../types.js";

import {
  BIAS_CONTROL_PORT_NAME,
  deviceClassV2,
  electricalNamesV2,
  isSignalPortV2,
  netPinOwnersV2,
  OUTPUT_NAME,
  passiveNetLinksV2,
  reachesNetV2,
  STIMULUS_SOURCE_NAME,
} from "./energy-net-conventions.js";

import { stimulusSourceNetsV2 } from "./energy-signal-distances.js";

export { signalDistancesV2 } from "./energy-signal-distances.js";

const SUPPLY_NAME = /^(?:[ad]?vdd|vcc|vpwr|vpos|vplus|pwr)/iu;
const GROUND_NAME = /^(?:[ad]?vss|[ad]?gnd|vee|vgnd|vneg|ground)|^0$/iu;

const PROXY_VARIANT_PREFIX = "__v2_proxy__:";

type Rail = "supply" | "ground";

type ProjectDefs = Pick<CircuitProject, "componentDefinitions">;

function effectiveProjectArg(
  resolver: SymbolResolver,
  project?: ProjectDefs,
): ProjectDefs | undefined {
  const defs =
    project?.componentDefinitions ??
    resolver.projectContext?.componentDefinitions;
  return defs !== undefined ? { componentDefinitions: defs } : undefined;
}

export function isMarkerV2(
  inst: Instance,
  resolver: SymbolResolver,
  project?: ProjectDefs,
): boolean {
  if (isMarker(inst)) return true;
  return (
    deviceDescriptor(inst.symbolId, effectiveProjectArg(resolver, project))
      ?.deviceClass === "net-marker"
  );
}

export function isSourceV2(
  inst: Instance,
  resolver: SymbolResolver,
  project?: ProjectDefs,
): boolean {
  if (isSource(inst)) return true;
  const dc = deviceDescriptor(
    inst.symbolId,
    effectiveProjectArg(resolver, project),
  )?.deviceClass;
  return dc === "voltage-source" || dc === "current-source";
}

export function channelPinsV2(
  inst: Instance,
  resolver: SymbolResolver,
  project?: ProjectDefs,
): { drain: string; gate: string; source: string } | undefined {
  const builtIn = channelPins(inst.symbolId);
  if (builtIn) return builtIn;
  const desc = deviceDescriptor(
    inst.symbolId,
    effectiveProjectArg(resolver, project),
  );
  if (desc?.deviceClass === "mos")
    return { drain: "D", gate: "G", source: "S" };
  if (desc?.deviceClass === "bjt")
    return { drain: "C", gate: "B", source: "E" };
  return undefined;
}

export function polarityV2(
  inst: Instance,
  resolver: SymbolResolver,
  project?: ProjectDefs,
): "n" | "p" | undefined {
  const builtIn = polarity(inst.symbolId);
  if (builtIn) return builtIn;
  const desc = deviceDescriptor(
    inst.symbolId,
    effectiveProjectArg(resolver, project),
  );
  if (!desc) return undefined;
  if (desc.mosBulkClass === "nmos" || desc.id === "npn") return "n";
  if (desc.mosBulkClass === "pmos" || desc.id === "pnp") return "p";
  const resolved = resolver.resolve(inst.symbolId, inst.symbolVariantId);
  const pins = resolved?.definition.pins ?? [];
  if (desc.deviceClass === "bjt") {
    const pinC = pins.find((p) => p.name === "C" || p.role === "collector");
    const pinE = pins.find((p) => p.name === "E" || p.role === "emitter");
    if (pinC && pinE && pinC.at.y !== pinE.at.y) {
      return pinE.at.y < pinC.at.y ? "p" : "n";
    }
    const hint = `${desc.id} ${inst.symbolId} ${resolved?.definition.name ?? ""}`;
    if (/\bpnp\b/iu.test(hint)) return "p";
    if (/\bnpn\b/iu.test(hint)) return "n";
    return "n";
  }
  if (desc.deviceClass === "mos") {
    const pinD = pins.find((p) => p.name === "D" || p.role === "drain");
    const pinS = pins.find((p) => p.name === "S" || p.role === "source");
    if (pinD && pinS && pinD.at.y !== pinS.at.y) {
      return pinS.at.y < pinD.at.y ? "p" : "n";
    }
    const hint = `${desc.id} ${inst.symbolId} ${resolved?.definition.name ?? ""}`;
    if (/\bpmos\b/iu.test(hint)) return "p";
    if (/\bnmos\b/iu.test(hint)) return "n";
  }
  return undefined;
}

function conductingPairsV2(
  inst: Instance,
  resolver: SymbolResolver,
  project?: ProjectDefs,
): readonly (readonly string[])[] {
  const descriptor = deviceDescriptor(
    inst.symbolId,
    effectiveProjectArg(resolver, project),
  );
  if (!descriptor) return [];
  switch (descriptor.deviceClass) {
    case "mos":
    case "jfet":
      return [["D", "S"]];
    case "bjt":
      return [["C", "E"]];
    case "resistor":
    case "diode":
      return [descriptor.pinOrder.slice(0, 2)];
    case "inductor": {
      const network = drawnMagneticNetwork(descriptor);
      if (!network) {
        return descriptor.pinOrder.length === 2 ? [descriptor.pinOrder] : [];
      }
      const pins = new Map(network.ports.map((p) => [p.port, p.pinName]));
      return network.windings.map((w) => [
        pins.get(w.dotted)!,
        pins.get(w.undotted)!,
      ]);
    }
    case "switch":
    case "capacitor":
    case "cccs":
    case "ccvs":
    case "current-source":
    case "net-marker":
    case "vccs":
    case "vcvs":
    case "voltage-source":
      return [];
  }
}

export function conductingPinsV2(
  inst: Instance,
  resolver: SymbolResolver,
  project?: ProjectDefs,
) {
  const names = conductingPairsV2(inst, resolver, project).flat();
  return devicePins(inst, resolver).filter((p) => names.includes(p.name));
}

export function nonPolarPassiveV2(
  inst: Instance,
  pinCount: number,
  resolver: SymbolResolver,
  project?: ProjectDefs,
): boolean {
  return (
    pinCount === 2 &&
    ["resistor", "capacitor", "inductor"].includes(
      deviceDescriptor(inst.symbolId, effectiveProjectArg(resolver, project))
        ?.deviceClass ?? "",
    )
  );
}

/**
 * 100% placement-independent rail role derivation resolved once per logical net
 * from authoritative electrical declarations (never display text overrides or
 * split per-base-net overrides). Populated under both logicalNetId and baseNetId.
 */
export function deriveEffectiveRails(
  document: SchematicDocument,
  resolver: SymbolResolver,
  roles: NetRoles,
): Map<string, "supply" | "ground"> {
  const projection = deriveElectricalTopologyProjection(document, resolver);
  const logicalOf = (baseNet: string) =>
    projection.logicalNetByBaseNet.get(baseNet) ?? baseNet;

  const logicalToBases = new Map<string, string[]>();
  const recordBase = (baseNet: string) => {
    const logical = logicalOf(baseNet);
    const list = logicalToBases.get(logical) ?? [];
    if (!list.includes(baseNet)) list.push(baseNet);
    logicalToBases.set(logical, list);
  };
  for (const net of document.nets) recordBase(net.id);
  for (const base of projection.logicalNetByBaseNet.keys()) recordBase(base);
  for (const base of roles.rails.keys()) recordBase(base);

  const explicitGround = new Set<string>();
  const explicitSupply = new Set<string>();
  const inferredGround = new Set<string>();
  const inferredSupply = new Set<string>();

  for (const [base, role] of roles.rails) {
    if (role === "ground") inferredGround.add(logicalOf(base));
    else if (role === "supply") inferredSupply.add(logicalOf(base));
  }

  for (const inst of document.instances) {
    if (inst.symbolId === "ground") {
      const net = roles.pinNet(inst.id, "0");
      if (net) explicitGround.add(logicalOf(net));
    } else if (inst.symbolId === "vdd-port") {
      const net = roles.pinNet(inst.id, "P");
      if (net) {
        const logical = logicalOf(net);
        const ownerClaim = projection.nameClaimsByOwner.get(inst.id);
        const isGroundBar =
          ownerClaim?.powerDomain === "ground" ||
          (ownerClaim !== undefined && GROUND_NAME.test(ownerClaim.name));
        if (isGroundBar) explicitGround.add(logical);
        else explicitSupply.add(logical);
      }
    }
  }

  for (const claim of projection.nameClaimsByOwner.values()) {
    const logical = logicalOf(claim.netId);
    if (claim.powerDomain === "ground") {
      explicitGround.add(logical);
    } else if (claim.powerDomain === "vdd") {
      explicitSupply.add(logical);
    } else if (GROUND_NAME.test(claim.name)) {
      inferredGround.add(logical);
    } else if (SUPPLY_NAME.test(claim.name)) {
      inferredSupply.add(logical);
    }
  }

  for (const terminal of document.netlist?.terminals ?? []) {
    const logical = logicalOf(terminal.netId);
    if (GROUND_NAME.test(terminal.name)) inferredGround.add(logical);
    else if (SUPPLY_NAME.test(terminal.name)) inferredSupply.add(logical);
  }

  const effective = new Map<string, "supply" | "ground">();
  for (const [logical, bases] of logicalToBases) {
    const hasExpG = explicitGround.has(logical);
    const hasExpS = explicitSupply.has(logical);
    let role: "supply" | "ground" | undefined;
    if (hasExpG && !hasExpS) role = "ground";
    else if (hasExpS && !hasExpG) role = "supply";
    else if (hasExpG && hasExpS) role = undefined;
    else {
      role = inferredGround.has(logical)
        ? "ground"
        : inferredSupply.has(logical)
          ? "supply"
          : undefined;
    }
    if (!role) continue;
    effective.set(logical, role);
    for (const base of bases) effective.set(base, role);
  }
  return effective;
}

/**
 * Uniform, instance-count-independent high->low conducting pin inference.
 * Handles rail-connected transistors, 2-pin rail shunts, and BFS-directed
 * internal series 2-terminal devices without an N=40 cliff.
 */
export function deriveRailAwareChannels(
  devices: Instance[],
  resolver: SymbolResolver,
  roles: NetRoles,
  effectiveRails: ReadonlyMap<string, "supply" | "ground">,
  passSwitchIds: ReadonlySet<string>,
  project?: ProjectDefs,
): Map<string, readonly [string, string]> {
  const orderedDevices = devices
    .filter((device) => !passSwitchIds.has(device.id))
    .sort((a, b) => compareIds(a.id, b.id));
  const result = new Map<string, readonly [string, string]>();

  for (const inst of orderedDevices) {
    const ch = channelPinsV2(inst, resolver, project);
    const dir = polarityV2(inst, resolver, project);
    if (ch && dir) {
      const drain = roles.pinNet(inst.id, ch.drain);
      if (
        drain !== undefined &&
        drain === roles.pinNet(inst.id, ch.source) &&
        deviceClassV2(inst, resolver, project) === "mos"
      )
        continue;
      const highNom = dir === "n" ? ch.drain : ch.source;
      const lowNom = dir === "n" ? ch.source : ch.drain;
      const rHigh = effectiveRails.get(roles.pinNet(inst.id, highNom) ?? "");
      const rLow = effectiveRails.get(roles.pinNet(inst.id, lowNom) ?? "");
      if (
        (rLow === "supply" && rHigh !== "supply") ||
        (rHigh === "ground" && rLow !== "ground")
      ) {
        result.set(inst.id, [lowNom, highNom]);
      } else {
        result.set(inst.id, [highNom, lowNom]);
      }
      continue;
    }
    if (isSourceV2(inst, resolver, project)) continue;
    const cond = conductingPinsV2(inst, resolver, project);
    if (cond.length !== 2) continue;
    const p0 = cond[0]!.name;
    const p1 = cond[1]!.name;
    const r0 = effectiveRails.get(roles.pinNet(inst.id, p0) ?? "");
    const r1 = effectiveRails.get(roles.pinNet(inst.id, p1) ?? "");
    if (r0 && r0 !== r1) {
      result.set(inst.id, r0 === "supply" ? [p0, p1] : [p1, p0]);
    } else if (r1 && r1 !== r0) {
      result.set(inst.id, r1 === "supply" ? [p1, p0] : [p0, p1]);
    }
  }

  // Uniform BFS rail-distance inference across internal 2-terminal conducting devices
  const neighbours = new Map<string, Set<string>>();
  for (const inst of orderedDevices) {
    const cond = conductingPinsV2(inst, resolver, project);
    if (cond.length !== 2) continue;
    const a = roles.pinNet(inst.id, cond[0]!.name);
    const b = roles.pinNet(inst.id, cond[1]!.name);
    if (!a || !b || a === b) continue;
    for (const [u, v] of [
      [a, b],
      [b, a],
    ] as const) {
      const set = neighbours.get(u) ?? new Set<string>();
      set.add(v);
      neighbours.set(u, set);
    }
  }

  const bfsDistances = (railKind: "supply" | "ground") => {
    const dist = new Map<string, number>();
    const queue: string[] = [];
    for (const [net, role] of [...effectiveRails.entries()].sort(([a], [b]) =>
      compareIds(a, b),
    )) {
      if (role === railKind) {
        dist.set(net, 0);
        queue.push(net);
      }
    }
    for (let qi = 0; qi < queue.length; qi++) {
      const net = queue[qi]!;
      const railRole = effectiveRails.get(net);
      if (railRole && railRole !== railKind) continue;
      for (const next of [...(neighbours.get(net) ?? [])].sort(compareIds)) {
        if (dist.has(next)) continue;
        dist.set(next, dist.get(net)! + 1);
        queue.push(next);
      }
    }
    return dist;
  };

  const supplyDist = bfsDistances("supply");
  const groundDist = bfsDistances("ground");

  for (const inst of orderedDevices) {
    if (result.has(inst.id) || isSourceV2(inst, resolver, project)) continue;
    const cond = conductingPinsV2(inst, resolver, project);
    if (cond.length !== 2) continue;
    const p0 = cond[0]!.name;
    const p1 = cond[1]!.name;
    const a = roles.pinNet(inst.id, p0);
    const b = roles.pinNet(inst.id, p1);
    if (!a || !b || a === b || effectiveRails.has(a) || effectiveRails.has(b)) {
      continue;
    }
    if (
      !supplyDist.has(a) &&
      !supplyDist.has(b) &&
      !groundDist.has(a) &&
      !groundDist.has(b)
    ) {
      continue;
    }
    const top =
      (supplyDist.get(a) ?? Infinity) - (supplyDist.get(b) ?? Infinity);
    const bottom =
      (groundDist.get(b) ?? Infinity) - (groundDist.get(a) ?? Infinity);
    const direction = Number.isNaN(top) || top === 0 ? bottom : top;
    if (!direction || Number.isNaN(direction)) continue;
    result.set(inst.id, direction < 0 ? [p0, p1] : [p1, p0]);
  }

  return result;
}

export function deriveLogicalNetRolesV2(
  document: SchematicDocument,
  resolver: SymbolResolver,
  project?: ProjectDefs,
): {
  logicalRoles: NetRoles;
  baseRoles: NetRoles;
  anyDrains: ReadonlySet<string>;
  nonDiodeDrains: ReadonlySet<string>;
} {
  const projection = deriveElectricalTopologyProjection(document, resolver);
  const baseRoles = classifyNets(document, resolver);
  const effProject = effectiveProjectArg(resolver, project);
  const logicalOf = (baseNet: string) =>
    projection.logicalNetByBaseNet.get(baseNet) ?? baseNet;
  const pinNet = (instanceId: string, pinName: string): string | undefined => {
    const base = baseRoles.pinNet(instanceId, pinName);
    return base ? logicalOf(base) : undefined;
  };

  const byNet = new Map<string, NetRole>(
    document.nets.map(({ id }) => [logicalOf(id), "internal"]),
  );
  const names = electricalNamesV2(document, resolver, { pinNet });
  const owners = netPinOwnersV2(document.instances, resolver, { pinNet });
  const anyDrains = new Set<string>();
  const nonDiodeDrains = new Set<string>();
  const gates = new Set<string>();
  for (const instance of document.instances) {
    const channel = channelPinsV2(instance, resolver, effProject);
    if (!channel) continue;
    const gate = pinNet(instance.id, channel.gate);
    if (gate) gates.add(gate);
    const drain = pinNet(instance.id, channel.drain);
    if (!drain) continue;
    anyDrains.add(drain);
    if (drain !== gate) nonDiodeDrains.add(drain);
  }
  for (const terminal of document.netlist?.terminals ?? []) {
    const net = logicalOf(terminal.netId);
    if (
      terminal.direction === "output" ||
      OUTPUT_NAME.test(terminal.name) ||
      (nonDiodeDrains.has(net) && terminal.direction !== "input")
    ) {
      byNet.set(net, "output");
    } else if (
      (terminal.direction === "input" ||
        (gates.has(net) && !nonDiodeDrains.has(net))) &&
      !names.netMatches(net, BIAS_CONTROL_PORT_NAME)
    ) {
      byNet.set(net, "input");
    }
  }
  const nameRole = (netId: string, name: string, powerDomain?: string) => {
    if (powerDomain === "ground" || GROUND_NAME.test(name)) {
      byNet.set(netId, "ground");
    } else if (powerDomain === "vdd" || SUPPLY_NAME.test(name)) {
      byNet.set(netId, "supply");
    } else if (OUTPUT_NAME.test(name) && byNet.get(netId) === "internal") {
      byNet.set(netId, "output");
    }
  };
  for (const claim of projection.nameClaimsByOwner.values()) {
    nameRole(logicalOf(claim.netId), claim.name, claim.powerDomain);
  }
  for (const terminal of document.netlist?.terminals ?? []) {
    nameRole(logicalOf(terminal.netId), terminal.name);
  }
  for (const instance of document.instances) {
    if (instance.symbolId === "ground" || instance.symbolId === "vdd-port") {
      const net = pinNet(
        instance.id,
        instance.symbolId === "ground" ? "0" : "P",
      );
      if (net) {
        byNet.set(net, instance.symbolId === "ground" ? "ground" : "supply");
      }
    }
  }

  const isRail = (net: string) =>
    byNet.get(net) === "ground" || byNet.get(net) === "supply";
  const links = passiveNetLinksV2(document.instances, resolver, { pinNet });
  const controls = (net: string) =>
    owners
      .get(net)
      ?.some(
        ({ instance, pin }) =>
          pin.name === channelPinsV2(instance, resolver, effProject)?.gate ||
          pin.role.includes("input"),
      ) ?? false;
  const drivenBlockOutputs = new Set<string>();
  for (const [net, pins] of owners) {
    if (
      !isRail(net) &&
      pins.some(({ pin }) => pin.role.includes("output")) &&
      !controls(net)
    ) {
      drivenBlockOutputs.add(net);
      byNet.set(net, "output");
    }
  }
  const ports = document.instances.filter(isSignalPortV2).flatMap((inst) => {
    const net = pinNet(inst.id, "P");
    return net ? [net] : [];
  });
  for (const net of ports) {
    if (!isRail(net) && names.netMatches(net, OUTPUT_NAME))
      byNet.set(net, "output");
  }
  const hasOutputPort = ports.some((net) => byNet.get(net) === "output");
  for (const net of ports) {
    if (isRail(net) || byNet.get(net) === "output") continue;
    if (names.netMatches(net, BIAS_CONTROL_PORT_NAME)) {
      byNet.set(net, "internal");
    } else if (
      names.netMatches(net, STIMULUS_SOURCE_NAME) ||
      (hasOutputPort &&
        !anyDrains.has(net) &&
        reachesNetV2(
          net,
          links,
          (next) =>
            controls(next) ||
            (owners
              .get(next)
              ?.some(
                ({ instance, pin }) =>
                  pin.name ===
                  channelPinsV2(instance, resolver, effProject)?.source,
              ) ??
              false) ||
            (links.get(next)?.size ?? 0) > 1,
          isRail,
          true,
        ))
    ) {
      byNet.set(net, "input");
    }
  }
  for (const instance of document.instances) {
    if (deviceClassV2(instance, resolver, effProject) !== "voltage-source")
      continue;
    const positive = pinNet(instance.id, "+");
    if (
      !positive ||
      drivenBlockOutputs.has(positive) ||
      isRail(positive) ||
      byNet.get(pinNet(instance.id, "-") ?? "") !== "ground"
    )
      continue;
    const channelPins = (owners.get(positive) ?? []).filter(
      ({ instance: load, pin }) => {
        const channel = channelPinsV2(load, resolver, effProject);
        return (
          channel && (pin.name === channel.source || pin.name === channel.drain)
        );
      },
    );
    const pullUp = channelPins.some(({ instance: load, pin }) => {
      const channel = channelPinsV2(load, resolver, effProject)!;
      const polarity = polarityV2(load, resolver, effProject);
      const kind = deviceClassV2(load, resolver, effProject);
      return (
        (kind === "mos" && polarity === "p" && pin.name === channel.source) ||
        (kind === "bjt" && polarity === "n" && pin.name === channel.drain)
      );
    });
    const feedsBranches = channelPins.length >= 2 || pullUp;
    if (
      names.instanceMatches(instance, STIMULUS_SOURCE_NAME) ||
      (!feedsBranches && reachesNetV2(positive, links, controls, isRail))
    ) {
      byNet.set(positive, "input");
    } else if (
      feedsBranches ||
      (owners.get(positive) ?? []).some(({ instance: load, pin }) => {
        if (deviceClassV2(load, resolver, effProject) !== "resistor")
          return false;
        const pins = devicePins(load, resolver);
        return (
          pins.length === 2 &&
          pins.some(
            (other) =>
              other.name !== pin.name &&
              anyDrains.has(pinNet(load.id, other.name) ?? ""),
          )
        );
      })
    ) {
      byNet.set(positive, "supply");
    }
  }
  const roleLookup = { byNet, pinNet };
  for (const net of stimulusSourceNetsV2(
    document,
    resolver,
    roleLookup,
    effProject,
    names,
  ).values()) {
    if (!isRail(net) && byNet.get(net) !== "output") byNet.set(net, "input");
  }
  const rails = new Map<string, Rail>();
  for (const [net, role] of byNet) {
    if (role === "supply" || role === "ground") rails.set(net, role);
  }

  const locked = new Set(
    [...(document.layoutGroups ?? []), ...(document.constraints ?? [])].flatMap(
      (o) => (o.locked ? o.objectIds : []),
    ),
  );
  const logicalRoles: NetRoles = {
    byNet,
    rails,
    pinNet,
    instanceCount: document.instances.length,
    rightFacing: rightFacingBlocks(
      document.instances,
      resolver,
      { pinNet },
      locked,
    ),
  };
  return { anyDrains, nonDiodeDrains, logicalRoles, baseRoles };
}

function canonicalBuiltInProxySymbol(
  inst: Instance,
  resolver: SymbolResolver,
  effProject: ProjectDefs | undefined,
): string | undefined {
  if (deviceRegistry.bySymbolId(inst.symbolId)) return undefined;
  const desc = deviceDescriptor(inst.symbolId, effProject);
  if (!desc) return undefined;
  switch (desc.deviceClass) {
    case "mos":
      return polarityV2(inst, resolver, effProject) === "p" ? "pmos" : "nmos";
    case "bjt":
      return polarityV2(inst, resolver, effProject) === "p" ? "pnp" : "npn";
    case "net-marker":
      return "port";
    case "capacitor":
    case "cccs":
    case "ccvs":
    case "current-source":
    case "diode":
    case "inductor":
    case "jfet":
    case "resistor":
    case "switch":
    case "vccs":
    case "vcvs":
    case "voltage-source":
      return deviceRegistry.descriptors.find(
        (d) => d.deviceClass === desc.deviceClass,
      )?.symbolId;
  }
}

function createRecognizerProxyState(
  instances: readonly Instance[],
  resolver: SymbolResolver,
  project?: ProjectDefs,
): { instances: Instance[]; resolver: SymbolResolver } {
  const effProject = effectiveProjectArg(resolver, project);
  const proxyTargets = new Map<string, string>();
  const customTargetSymbols = new Set<string>();
  const variantOriginals = new Map<
    string,
    { symbolId: string; variantId: string | undefined }
  >();
  const origById = new Map<string, Instance>();

  for (let i = 0; i < instances.length; i++) {
    const inst = instances[i]!;
    origById.set(inst.id, inst);
    const target = canonicalBuiltInProxySymbol(inst, resolver, effProject);
    if (target) {
      proxyTargets.set(inst.id, target);
      customTargetSymbols.add(target);
    }
  }
  if (proxyTargets.size === 0) {
    return { instances: [...instances], resolver };
  }

  let seq = 0;
  const proxyInstances = instances.map((inst): Instance => {
    const target = proxyTargets.get(inst.id);
    const deviceClass = deviceDescriptor(
      inst.symbolId,
      effProject,
    )?.deviceClass;
    if (!target) {
      if (
        customTargetSymbols.has(inst.symbolId) &&
        !inst.netlist?.binding &&
        deviceClass
      ) {
        return {
          ...inst,
          netlist: {
            ...(inst.netlist ?? { parameters: {} }),
            binding: {
              kind: "model",
              deviceClass,
              name: `__v2_builtin__:${inst.symbolId}`,
            },
          },
        };
      }
      return inst;
    }
    const token = `${PROXY_VARIANT_PREFIX}${seq++}`;
    variantOriginals.set(token, {
      symbolId: inst.symbolId,
      variantId: inst.symbolVariantId,
    });
    return {
      ...inst,
      symbolId: target,
      symbolVariantId: token,
      ...(inst.netlist?.binding || !deviceClass
        ? {}
        : {
            netlist: {
              ...(inst.netlist ?? { parameters: {} }),
              binding: {
                kind: "model",
                deviceClass,
                name: `__v2_custom__:${inst.symbolId}`,
              },
            },
          }),
    };
  });

  const proxyResolver: SymbolResolver = {
    resolve: (symbolId, variantId) => {
      if (variantId && variantOriginals.has(variantId)) {
        const orig = variantOriginals.get(variantId)!;
        return resolver.resolve(orig.symbolId, orig.variantId);
      }
      return resolver.resolve(symbolId, variantId);
    },
    ...(resolver.resolvePhaseControl
      ? {
          resolvePhaseControl: (owner) =>
            resolver.resolvePhaseControl!(
              origById.get((owner as Instance).id) ?? owner,
            ),
        }
      : {}),
    ...(resolver.resolveParameters
      ? {
          resolveParameters: (owner) =>
            resolver.resolveParameters!(
              origById.get((owner as Instance).id) ?? owner,
            ),
        }
      : {}),
    ...(resolver.projectContext
      ? { projectContext: resolver.projectContext }
      : {}),
  };

  return { instances: proxyInstances, resolver: proxyResolver };
}

export function toRecognizerProxyInstances(
  instances: readonly Instance[],
  resolver: SymbolResolver,
  project?: ProjectDefs,
): { instances: Instance[]; resolver: SymbolResolver } {
  return createRecognizerProxyState(instances, resolver, project);
}

export function toRecognizerProxyDoc(
  document: SchematicDocument,
  resolver: SymbolResolver,
  project?: ProjectDefs,
): { doc: SchematicDocument; resolver: SymbolResolver } {
  const state = createRecognizerProxyState(
    document.instances,
    resolver,
    project,
  );
  if (state.resolver === resolver) {
    return { doc: document, resolver };
  }
  return {
    doc: { ...document, instances: state.instances },
    resolver: state.resolver,
  };
}
