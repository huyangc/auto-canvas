import { deriveElectricalTopologyProjection } from "@icm/derived";
import {
  projectScalarCellInterface,
  type CircuitProject,
  type Instance,
  type SchematicDocument,
} from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import type { NetRoles } from "../net-roles.js";
import { devicePins, isSignalBlock } from "../placement-connectivity.js";
import {
  channelPinsV2,
  isMarkerV2,
  isSourceV2,
  polarityV2,
} from "./energy-device-roles.js";
import { floatingSupplyNetsV2 } from "./energy-floating-supplies.js";
import {
  BIAS_CONTROL_PORT_NAME,
  deviceClassV2,
  electricalNamesV2,
  isSignalPortV2,
  netPinOwnersV2,
  STIMULUS_SOURCE_NAME,
} from "./energy-net-conventions.js";

type ProjectDefs = Pick<CircuitProject, "componentDefinitions">;

export function stimulusSourceNetsV2(
  document: SchematicDocument,
  resolver: SymbolResolver,
  roles: Pick<NetRoles, "pinNet" | "byNet">,
  project: ProjectDefs | undefined,
  names: ReturnType<typeof electricalNamesV2>,
): Map<string, string> {
  const stimuli = new Map<string, string>();
  const owners = netPinOwnersV2(document.instances, resolver, roles);
  const isReturn = (net: string | undefined): boolean => {
    if (!net) return false;
    const role = roles.byNet.get(net);
    if (role === "ground") return true;
    if (role === "input" || role === "output" || role === "supply")
      return false;
    const branches = owners.get(net) ?? [];
    return (
      new Set(branches.map(({ instance }) => instance.id)).size >= 3 &&
      branches.every(({ instance, pin }) => {
        if (isMarkerV2(instance, resolver, project)) return false;
        const channel = channelPinsV2(instance, resolver, project);
        if (channel)
          return (
            polarityV2(instance, resolver, project) === "n" &&
            pin.name === channel.source
          );
        return !pin.role.includes("input") && !pin.role.includes("output");
      })
    );
  };
  const isRail = (net: string) =>
    ["supply", "ground"].includes(roles.byNet.get(net) ?? "");
  for (const instance of document.instances) {
    const kind = deviceClassV2(instance, resolver, project);
    if (kind !== "voltage-source" && kind !== "current-source") continue;
    if (!names.instanceMatches(instance, STIMULUS_SOURCE_NAME)) continue;
    const pos = roles.pinNet(instance.id, "+");
    const neg = roles.pinNet(instance.id, "-");
    const posGrounded = roles.byNet.get(pos ?? "") === "ground";
    const negGrounded = roles.byNet.get(neg ?? "") === "ground";
    const positiveReturn =
      posGrounded ||
      (!negGrounded &&
        isReturn(pos) &&
        (!isReturn(neg) ||
          (owners.get(pos!)?.length ?? 0) > (owners.get(neg!)?.length ?? 0)));
    const net = kind === "current-source" && positiveReturn ? neg : pos;
    if (net && !isRail(net) && roles.byNet.get(net) !== "output")
      stimuli.set(instance.id, net);
  }
  return stimuli;
}

export function signalDistancesV2(
  document: SchematicDocument,
  devices: Instance[],
  resolver: SymbolResolver,
  roles: NetRoles,
  project?: ProjectDefs,
  effectiveRails: ReadonlyMap<string, "supply" | "ground"> = roles.rails,
) {
  const proj = deriveElectricalTopologyProjection(document, resolver);
  const logicalOf = (netId: string) =>
    proj.logicalNetByBaseNet.get(netId) ?? netId;
  const isRolePower = (net: string) =>
    ["supply", "ground"].includes(roles.byNet.get(net) ?? "");
  const roots = new Set(
    [...roles.byNet].filter(([, role]) => role === "input").map(([net]) => net),
  );
  const names = electricalNamesV2(document, resolver, roles);
  const stimulusNets = stimulusSourceNetsV2(
    document,
    resolver,
    roles,
    project,
    names,
  );
  for (const [id, net] of stimulusNets) {
    if (devices.some((device) => device.id === id)) roots.add(net);
  }
  const scalarPorts = projectScalarCellInterface(document.netlist).ports;
  const outputs = new Set(
    devices.flatMap((i) =>
      devicePins(i, resolver)
        .filter((p) => p.role.includes("output"))
        .flatMap((p) => roles.pinNet(i.id, p.name) ?? []),
    ),
  );
  const isBias = (net: string) => names.netMatches(net, BIAS_CONTROL_PORT_NAME);
  const canSeed = (net: string) =>
    !isRolePower(net) && roles.byNet.get(net) !== "output" && !outputs.has(net);
  for (const port of scalarPorts) {
    if (port.direction === "output" || BIAS_CONTROL_PORT_NAME.test(port.name))
      continue;
    for (const rawNetId of port.netIds) {
      const net = logicalOf(rawNetId);
      if (canSeed(net) && !isBias(net)) roots.add(net);
    }
  }
  if (!roots.size) {
    for (const i of document.instances) {
      const voltage = deviceClassV2(i, resolver, project) === "voltage-source";
      const net = roles.pinNet(i.id, voltage ? "+" : "P");
      if (!net || !canSeed(net)) continue;
      if (
        voltage &&
        roles.byNet.get(roles.pinNet(i.id, "-") ?? "") === "ground"
      )
        roots.add(net);
      if (isSignalPortV2(i) && !isBias(net)) roots.add(net);
    }
  }
  const floating = floatingSupplyNetsV2(
    netPinOwnersV2(document.instances, resolver, roles),
    resolver,
    roles,
    (net) => effectiveRails.has(net) || isRolePower(net),
    project,
  );
  const isPower = (net: string) => isRolePower(net) || floating.has(net);
  for (const net of roots) if (isPower(net)) roots.delete(net);
  const nets = new Map([...roots].map((net) => [net, 0]));
  const paths = devices.map((instance) => {
    const block = isSignalBlock(instance, resolver);
    const gate = channelPinsV2(instance, resolver, project)?.gate;
    const inputs = new Set<string>();
    const outputs = new Set<string>();
    for (const pin of devicePins(instance, resolver)) {
      const net = roles.pinNet(instance.id, pin.name);
      if (!net || isPower(net)) continue;
      const control = pin.role.includes("input") || pin.name === gate;
      if (control || (!block && roles.byNet.get(net) !== "output"))
        inputs.add(net);
      if (!block || pin.role.includes("output")) outputs.add(net);
    }
    // A shunt load can sit at the end of the signal path without propagating
    // that output rank back into another signal net.
    const shunt =
      outputs.size === 1 &&
      ["resistor", "capacitor", "inductor"].includes(
        deviceClassV2(instance, resolver, project) ?? "",
      );
    return { instance, inputs: [...inputs], outputs, shunt };
  });
  const distance = (inputs: readonly string[]) =>
    Math.min(...inputs.map((net) => nets.get(net) ?? Infinity));
  const propagators = paths.filter(
    ({ instance }) => !isSourceV2(instance, resolver, project),
  );
  for (let pass = 0; pass < devices.length; pass++) {
    let updated = false;
    for (const { inputs, outputs } of propagators) {
      const d = distance(inputs);
      if (!Number.isFinite(d)) continue;
      for (const n of outputs) {
        if ((nets.get(n) ?? Infinity) > d + 1) {
          nets.set(n, d + 1);
          updated = true;
        }
      }
    }
    if (!updated) break;
  }
  const devicesByDistance = new Map(
    paths.map(({ instance, inputs, outputs, shunt }) => [
      instance.id,
      distance(shunt ? [...outputs] : inputs),
    ]),
  );
  return { nets, devices: devicesByDistance, isPower, stimulusNets, roots };
}
