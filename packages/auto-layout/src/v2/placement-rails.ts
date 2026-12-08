import { resolveDocumentLogicalNets } from "@icm/derived";
import { scalarConnectivityEvidence } from "@icm/model";
import type { Instance, SchematicDocument } from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import type { NetRoles } from "../net-roles.js";
import { deviceNets } from "../placement-connectivity.js";
import type {
  CompiledCircuitIR,
  CompiledInstanceV2,
  CompiledNetV2,
} from "./types.js";

const supplyName = /^(vdd|vcc|vpwr|avdd|dvdd|v\+|[+-]?\d+(\.\d+)?v)$/iu;

export function sourceOnlyNetsV2(
  devices: Instance[],
  kinds: ReadonlyMap<string, CompiledInstanceV2["kind"]>,
  resolver: SymbolResolver,
  roles: NetRoles,
): Set<string> {
  const sourceNets = new Set<string>();
  const activeNets = new Set<string>();
  for (const device of devices) {
    const kind = kinds.get(device.id);
    if (kind === "source") {
      for (const net of deviceNets(device, resolver, roles))
        sourceNets.add(net);
    } else if (kind === "mos" || kind === "bjt" || kind === "block") {
      for (const net of deviceNets(device, resolver, roles))
        activeNets.add(net);
    }
  }
  for (const net of activeNets) sourceNets.delete(net);
  return sourceNets;
}

/** A grounded voltage source can give its signal net an inferred supply role. */
export function passiveModuleRolesV2(
  doc: SchematicDocument,
  roles: NetRoles,
  sourceOnlyNets: ReadonlySet<string>,
): NetRoles {
  const logicalNets = resolveDocumentLogicalNets(doc);
  const namedSupplies = new Set(
    doc.instances
      .filter((inst) => inst.symbolId === "vdd-port")
      .map((inst) => roles.pinNet(inst.id, "P")),
  );
  for (const evidence of scalarConnectivityEvidence(doc)) {
    if (
      evidence.kind === "net-name-hint" &&
      supplyName.test(evidence.sourceName)
    ) {
      namedSupplies.add(logicalNets.byBaseNetId.get(evidence.netId)?.id);
    }
  }
  const rails = new Map(roles.rails);
  for (const net of sourceOnlyNets) {
    if (rails.get(net) !== "supply" || namedSupplies.has(net)) continue;
    const logical = logicalNets.byId.get(net);
    if (!logical || logical.powerDomain !== "none") continue;
    if (
      [net, logical.name ?? "", ...logical.baseNetIds].some((id) =>
        supplyName.test(id),
      )
    )
      continue;
    rails.delete(net);
  }
  return { ...roles, rails };
}

export function isTrueRailV2(
  ir: CompiledCircuitIR,
  netId: string | undefined,
): "supply" | "ground" | undefined {
  if (!netId) return undefined;
  const rail = ir.effectiveRails.get(netId);
  if (rail !== "supply") return rail;
  const net =
    ir.nets.get(netId) ??
    [...ir.nets.values()].find((n) => n.logicalNetId === netId);
  if (net?.markerSymbolId === "vdd-port") return "supply";
  const hasActiveDevice = [...ir.instances.values()].some(
    ({ kind }) => kind === "mos" || kind === "bjt" || kind === "block",
  );
  if (!hasActiveDevice) return undefined;

  if (
    !net ||
    net.terminals.length > 3 ||
    supplyName.test(net.netId) ||
    supplyName.test(net.logicalNetId)
  ) {
    return "supply";
  }
  let hasSource = false;
  for (const { instanceId, pinName, role } of net.terminals) {
    const inst = ir.instances.get(instanceId);
    if (inst?.kind === "source") hasSource = true;
    if (
      inst?.kind === "source" ||
      inst?.kind === "port" ||
      inst?.kind === "passive"
    )
      continue;
    if (
      inst?.conductingChannel?.includes(pinName) ||
      !/^(gate|base|input)(?:$|-)/u.test(role)
    ) {
      return "supply";
    }
  }
  return hasSource ? undefined : "supply";
}

/** A current source can have either terminal on a rail. Keep that terminal outside the stage. */
export function railCurrentSourcePoseIndexV2(
  ir: CompiledCircuitIR,
  inst: CompiledInstanceV2,
): number {
  const pins = [...(inst.poses[0]?.pinOffsets ?? [])].filter(
    ([, pin]) => pin.visible,
  );
  if (pins.length !== 2) return -1;
  const [a, b] = pins.map(([name]) => name);
  if (!a || !b) return -1;
  const railA = isTrueRailV2(ir, ir.logicalRoles.pinNet(inst.id, a));
  const railB = isTrueRailV2(ir, ir.logicalRoles.pinNet(inst.id, b));
  if (!!railA === !!railB) return -1;
  const aAbove = railA === "supply" || railB === "ground";
  return inst.poses.findIndex(({ pinOffsets }) => {
    const first = pinOffsets.get(a);
    const second = pinOffsets.get(b);
    return (
      first &&
      second &&
      (second.contact.y - first.contact.y) * (aAbove ? 1 : -1) > 0
    );
  });
}

/** Shared imported supply/return nodes cut DC stages even before markers exist. */
export function stageRailCutsV2(
  document: SchematicDocument,
  roles: NetRoles,
  effectiveRails: CompiledCircuitIR["effectiveRails"],
  devices: ReadonlyMap<string, CompiledInstanceV2>,
): NetRoles {
  const rails = new Map(effectiveRails);
  const sourcePolarities = new Map<string, Set<string>>();
  for (const inst of devices.values()) {
    if (!inst.channel || !inst.polarity) continue;
    const net = roles.pinNet(inst.id, inst.channel.source);
    if (!net) continue;
    const polarities = sourcePolarities.get(net) ?? new Set<string>();
    polarities.add(inst.polarity);
    sourcePolarities.set(net, polarities);
  }
  const logical = resolveDocumentLogicalNets(document);
  for (const hint of scalarConnectivityEvidence(document)) {
    if (hint.kind !== "net-name-hint") continue;
    const net = logical.byBaseNetId.get(hint.netId)?.id;
    if (!net || rails.has(net)) continue;
    const polarity = sourcePolarities.get(net);
    if (polarity?.size !== 1) continue;
    if (supplyName.test(hint.sourceName) && polarity.has("p"))
      rails.set(net, "supply");
    if (
      /^(?:[ad]?vss|[ad]?gnd|ground|0)$/iu.test(hint.sourceName) &&
      polarity.has("n")
    ) {
      rails.set(net, "ground");
    }
  }
  return { ...roles, rails };
}

/** Rail interface roles take precedence over signal-side preferences. */
export function railPortSideV2(
  ir: CompiledCircuitIR,
  net: CompiledNetV2 | undefined,
): "top" | "bottom" | undefined {
  if (!net) return;
  const rail = ir.effectiveRails.get(net.logicalNetId) ?? net.role;
  if (rail === "ground") return "bottom";
  if (rail === "supply") return "top";
}
