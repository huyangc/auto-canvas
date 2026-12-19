import { reflectOrientation } from "@icm/model";
import type {
  CircuitProject,
  Instance,
  Point,
  SchematicDocument,
} from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { pinPoints } from "../geometry.js";
import type { NetRoles } from "../net-roles.js";
import { devicePins, isSignalBlock } from "../placement-connectivity.js";
import type { SymmetryComponent } from "../types.js";
import { compareIds } from "../recognize.js";
import { channelPinsV2, signalDistancesV2 } from "./energy-device-roles.js";
import {
  deviceClassV2,
  isSignalPortV2,
  netPinOwnersV2,
} from "./energy-net-conventions.js";

type ProjectDefs = Pick<CircuitProject, "componentDefinitions">;
type FlowPair = { aId: string; bId: string; sign: 1 | -1 };

export function pinFlowRole(
  device: Instance,
  net: string,
  roles: NetRoles,
  resolver: SymbolResolver,
  stimulusNets: ReadonlyMap<string, string>,
  project?: ProjectDefs,
) {
  const ch = channelPinsV2(device, resolver, project);
  if (ch) {
    const gate = roles.pinNet(device.id, ch.gate) === net;
    const channel = [ch.drain, ch.source].some(
      (pin) => roles.pinNet(device.id, pin) === net,
    );
    const drain = roles.pinNet(device.id, ch.drain) === net;
    // A drain tied to its gate is an output-to-input edge on the same net.
    return {
      drive: channel && !gate,
      receive: gate && !channel,
      active: true,
      returnOnNet: drain && gate,
    };
  }
  if (deviceClassV2(device, resolver, project) === "current-source") {
    return {
      drive: stimulusNets.get(device.id) === net,
      receive: false,
      active: false,
    };
  }
  const pins = devicePins(device, resolver);
  if (
    pins.some(
      (pin) => pin.role.includes("input") || pin.role.includes("output"),
    )
  ) {
    const onNet = pins.filter(
      (pin) => roles.pinNet(device.id, pin.name) === net,
    );
    const input = onNet.some((pin) => pin.role.includes("input"));
    const output = onNet.some((pin) => pin.role.includes("output"));
    return {
      drive: output && !input,
      receive: input && !output,
      active: true,
      returnOnNet: input && output,
    };
  }
  return { drive: true, receive: true, active: false };
}

export function isDirectionalSignalPairOnNet(
  a: Instance,
  b: Instance,
  net: string,
  roles: NetRoles,
  resolver: SymbolResolver,
  stimulusNets: ReadonlyMap<string, string>,
  project?: ProjectDefs,
): boolean {
  const ra = pinFlowRole(a, net, roles, resolver, stimulusNets, project);
  const rb = pinFlowRole(b, net, roles, resolver, stimulusNets, project);
  return (ra.drive && rb.receive) || (rb.drive && ra.receive);
}

/** Tarjan's algorithm records only components containing a feedback cycle. */
function feedbackComponents(
  adjacency: ReadonlyMap<string, ReadonlySet<string>>,
) {
  const indices = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const sccOf = new Map<string, string>();
  const visit = (id: string) => {
    const index = indices.size;
    indices.set(id, index);
    low.set(id, index);
    stack.push(id);
    onStack.add(id);
    for (const next of adjacency.get(id) ?? []) {
      if (!indices.has(next)) {
        visit(next);
        low.set(id, Math.min(low.get(id)!, low.get(next)!));
      } else if (onStack.has(next)) {
        low.set(id, Math.min(low.get(id)!, indices.get(next)!));
      }
    }
    if (low.get(id) !== index) return;
    const members: string[] = [];
    let member: string;
    do {
      member = stack.pop()!;
      onStack.delete(member);
      members.push(member);
    } while (member !== id);
    if (members.length > 1) for (const node of members) sccOf.set(node, id);
  };
  for (const id of adjacency.keys()) if (!indices.has(id)) visit(id);
  return sccOf;
}

export function signalFlowGraphV2(
  document: SchematicDocument,
  devices: Instance[],
  resolver: SymbolResolver,
  roles: NetRoles,
  rails: ReadonlyMap<string, "supply" | "ground">,
  project?: ProjectDefs,
) {
  const activeIds = new Set(
    devices
      .filter(
        (device) =>
          channelPinsV2(device, resolver, project) ||
          isSignalBlock(device, resolver),
      )
      .map(({ id }) => id),
  );
  if (!activeIds.size)
    return {
      pairs: [],
      sccOf: new Map<string, string>(),
      topologyEdges: [],
      feedbackNets: new Set<string>(),
    };
  const distances = signalDistancesV2(
    document,
    devices,
    resolver,
    roles,
    project,
    rails,
  );
  const starterNets = new Map(distances.stimulusNets);
  for (const device of devices) {
    if (deviceClassV2(device, resolver, project) !== "voltage-source") continue;
    const pos = roles.pinNet(device.id, "+");
    const neg = roles.pinNet(device.id, "-");
    if (pos && neg && distances.roots.has(pos) && rails.has(neg))
      starterNets.set(device.id, pos);
  }
  const rank = (id: string) =>
    starterNets.has(id) ? -1 : (distances.devices.get(id) ?? Infinity);
  const owners = netPinOwnersV2(devices, resolver, roles);
  const pairs: (FlowPair & { net: string; ranked: boolean })[] = [];
  const topologyEdges: { from: string; to: string; net: string }[] = [];
  const adjacency = new Map<string, Set<string>>();
  const deviceNode = (id: string) => "device:" + id;
  const netNode = (net: string) => "net:" + net;
  const isPower = (net: string) => rails.has(net) || distances.isPower(net);
  const add = (from: string, to: string) => {
    const edges = adjacency.get(from) ?? new Set<string>();
    edges.add(to);
    adjacency.set(from, edges);
  };
  for (const device of devices) {
    const kind = deviceClassV2(device, resolver, project);
    if (
      kind !== "resistor" &&
      kind !== "capacitor" &&
      kind !== "inductor" &&
      kind !== "switch"
    )
      continue;
    const pins = devicePins(device, resolver);
    if (pins.length !== 2) continue;
    const a = roles.pinNet(device.id, pins[0]!.name);
    const b = roles.pinNet(device.id, pins[1]!.name);
    if (!a || !b || a === b || isPower(a) || isPower(b)) continue;
    for (const net of [a, b]) {
      add(netNode(net), deviceNode(device.id));
      add(deviceNode(device.id), netNode(net));
    }
  }
  for (const [net, pins] of [...owners].sort(([a], [b]) => compareIds(a, b))) {
    if (isPower(net)) continue;
    const participants = [
      ...new Map(pins.map(({ instance }) => [instance.id, instance])).values(),
    ]
      .sort((a, b) => compareIds(a.id, b.id))
      .filter((instance) => {
        if (starterNets.has(instance.id)) return true;
        const kind = deviceClassV2(instance, resolver, project);
        if (
          ![
            "resistor",
            "inductor",
            "capacitor",
            "diode",
            "current-source",
          ].includes(kind ?? "")
        )
          return true;
        const pins = devicePins(instance, resolver);
        return (
          pins.length !== 2 ||
          !pins.some((pin) => {
            const peer = roles.pinNet(instance.id, pin.name);
            return peer !== undefined && rails.has(peer);
          })
        );
      })
      .map((instance) => ({
        id: instance.id,
        block: isSignalBlock(instance, resolver),
        ...(starterNets.has(instance.id)
          ? {
              drive: starterNets.get(instance.id) === net,
              receive: false,
              active: false,
              returnOnNet: false,
            }
          : pinFlowRole(instance, net, roles, resolver, starterNets, project)),
      }));
    for (const { id, active, drive, receive, returnOnNet } of participants) {
      if (!active || !activeIds.has(id)) continue;
      if (drive || returnOnNet) add(deviceNode(id), netNode(net));
      if (receive || returnOnNet) add(netNode(net), deviceNode(id));
    }
    for (let i = 0; i < participants.length; i++) {
      const a = participants[i]!;
      for (const b of participants.slice(i + 1)) {
        const forward = a.drive && b.receive;
        const reverse = b.drive && a.receive;
        if (!forward && !reverse) continue;
        if (a.active && b.active) {
          if (forward) topologyEdges.push({ from: a.id, to: b.id, net });
          if (reverse) topologyEdges.push({ from: b.id, to: a.id, net });
        }
        const da = rank(a.id);
        const db = rank(b.id);
        const ranked = Number.isFinite(da) && Number.isFinite(db) && da !== db;
        const sign =
          a.block && b.block && forward !== reverse
            ? forward
              ? 1
              : -1
            : ranked
              ? da < db
                ? 1
                : -1
              : a.active && b.active && forward !== reverse
                ? forward
                  ? 1
                  : -1
                : undefined;
        if (sign === undefined) continue;
        pairs.push({ aId: a.id, bId: b.id, sign, net, ranked });
      }
    }
  }
  const components = feedbackComponents(adjacency);
  // Bidirectional passive links form graph cycles on their own. A signal
  // feedback component must also carry a path through an active stage.
  const activeCycles = new Set(
    [...activeIds].flatMap((id) => components.get(deviceNode(id)) ?? []),
  );
  const cycle = (node: string) => {
    const component = components.get(node);
    return component !== undefined && activeCycles.has(component)
      ? component
      : undefined;
  };
  const sccOf = new Map(
    devices.flatMap(({ id }) => {
      const component = cycle(deviceNode(id));
      return component === undefined ? [] : [[id, component] as const];
    }),
  );
  const sameCycle = (a: string, b: string) =>
    sccOf.has(a) && sccOf.get(a) === sccOf.get(b);
  return {
    pairs: pairs.filter(({ aId, bId }) => !sameCycle(aId, bId)),
    sccOf,
    topologyEdges,
    feedbackNets: new Set(
      [...owners.keys()].filter((net) => cycle(netNode(net)) !== undefined),
    ),
  };
}

export function countSignalDirectionV2(
  document: SchematicDocument,
  devices: readonly Instance[],
  resolver: SymbolResolver,
  roles: NetRoles,
  centres: ReadonlyMap<string, Point>,
  sccOf: ReadonlyMap<string, string>,
  mirroredBlocks: ReadonlySet<string>,
  components: readonly SymmetryComponent[],
) {
  const result = { violations: 0, opportunities: 0 };
  const count = (inverted: boolean) => {
    result.opportunities++;
    if (inverted) result.violations++;
  };
  const points = new Map(
    pinPoints(document, resolver).map((p) => [
      p.instanceId + ":" + p.pinName,
      p.point,
    ]),
  );
  const leftToRight = new Set<string>();
  for (const instance of devices) {
    if (!isSignalBlock(instance, resolver)) continue;
    const placement = instance.placement!;
    if (
      placement.rotation === 90 ||
      placement.rotation === 270 ||
      mirroredBlocks.has(instance.id)
    )
      continue;
    const pins = devicePins(instance, resolver);
    const inputs = pins.filter((pin) => pin.role.includes("input"));
    const outputs = pins.filter((pin) => pin.role.includes("output"));
    let horizontal = inputs.length > 0 && outputs.length > 0;
    for (const input of inputs) {
      for (const output of outputs) {
        const a = points.get(instance.id + ":" + input.name);
        const b = points.get(instance.id + ":" + output.name);
        horizontal &&= !!a && !!b && a.x < b.x;
        if (a && b && !sccOf.has(instance.id)) count(b.x < a.x);
      }
    }
    if (horizontal && placement.mirror === "none") leftToRight.add(instance.id);
  }
  const portNet = (instance: Instance) => roles.pinNet(instance.id, "P") ?? "";
  const ports = document.instances.filter(
    (instance) => instance.placement && isSignalPortV2(instance),
  );
  const inputs = ports.filter(
    (port) => roles.byNet.get(portNet(port)) === "input",
  );
  const outputs = ports.filter(
    (port) => roles.byNet.get(portNet(port)) === "output",
  );
  if (inputs.length === 1 && outputs.length === 1) {
    count(
      outputs[0]!.placement!.position.x <= inputs[0]!.placement!.position.x,
    );
  }

  const owners = netPinOwnersV2(devices, resolver, roles);
  const hosts = (port: Instance) =>
    new Set(
      (owners.get(portNet(port)) ?? []).map(({ instance }) => instance.id),
    );
  const bilateralPorts = (sidePorts: readonly Instance[]) => {
    const paired = new Set<string>();
    const hostSets = sidePorts.map(hosts);
    for (const { pairs } of components) {
      const mates = new Map<string, string>();
      for (const [a, b] of pairs) {
        const left = centres.get(a);
        const right = centres.get(b);
        if (!left || !right || left.x === right.x) continue;
        mates.set(a, b);
        mates.set(b, a);
      }
      for (const [index, ids] of hostSets.entries()) {
        if (!ids.size || ![...ids].every((id) => mates.has(id))) continue;
        const partner = hostSets.findIndex(
          (other, j) =>
            j !== index &&
            other.size === ids.size &&
            [...ids].every((id) => other.has(mates.get(id)!) && !other.has(id)),
        );
        if (partner !== -1) paired.add(sidePorts[index]!.id);
      }
    }
    return paired;
  };
  const bilateralInputs = bilateralPorts(inputs);
  const bilateralOutputs = bilateralPorts(outputs);
  for (const port of inputs) {
    if (bilateralInputs.has(port.id)) continue;
    const connections = owners.get(portNet(port)) ?? [];
    const host = connections[0]?.instance.id;
    if (
      host &&
      leftToRight.has(host) &&
      connections.every(
        ({ instance, pin }) =>
          instance.id === host && pin.role.includes("input"),
      )
    ) {
      count(port.placement!.position.x > centres.get(host)!.x);
    }
  }
  const coreXs = [...centres.values()].map(({ x }) => x);
  const coreMidX = coreXs.length
    ? (Math.min(...coreXs) + Math.max(...coreXs)) / 2
    : 0;
  const coreSpanX = coreXs.length
    ? Math.max(...coreXs) - Math.min(...coreXs)
    : 0;
  for (const port of outputs) {
    if (bilateralOutputs.has(port.id)) continue;
    const onNet = owners.get(portNet(port)) ?? [];
    const drivers = onNet.filter(
      ({ instance, pin }) =>
        leftToRight.has(instance.id) && pin.role.includes("output"),
    );
    if (drivers.length) {
      count(
        drivers.some(
          ({ instance }) =>
            port.placement!.position.x < centres.get(instance.id)!.x,
        ),
      );
    } else if (
      coreSpanX >= 6 * document.presentation.grid &&
      !onNet.some(({ instance }) => sccOf.has(instance.id))
    ) {
      const hostXs = onNet
        .map(({ instance }) => centres.get(instance.id)?.x)
        .filter((x): x is number => x !== undefined);
      if (hostXs.length) {
        const px = port.placement!.position.x;
        if (px < Math.min(...hostXs) && px < coreMidX) count(true);
      }
    }
  }
  return result;
}

export function countBlockFlowInversionsV2(
  ir: import("./types.js").CompiledCircuitIR,
  placements: ReadonlyMap<string, import("../types.js").Placement>,
  poses: ReadonlyMap<string, import("./types.js").PoseOptionV2>,
): number {
  const mirrored = new Set<string>();
  for (const { symmetry } of ir.stages) {
    for (const [a, b] of symmetry?.pairs ?? []) {
      if (
        ir.instances.get(a)?.kind !== "block" ||
        ir.instances.get(b)?.kind !== "block"
      )
        continue;
      const left = placements.get(a);
      const right = placements.get(b);
      if (!left || !right) continue;
      const reflected = reflectOrientation(left, "left-right");
      if (
        reflected.rotation === right.rotation &&
        reflected.mirror === right.mirror
      ) {
        mirrored.add(a);
        mirrored.add(b);
      }
    }
  }
  let inversions = 0;
  for (const [id, pose] of poses) {
    if (
      ir.instances.get(id)?.kind !== "block" ||
      ir.feedbackDevices.has(id) ||
      mirrored.has(id) ||
      pose.rotation === 90 ||
      pose.rotation === 270
    )
      continue;
    const pins = [...pose.pinOffsets.values()].filter(({ visible }) => visible);
    for (const input of pins.filter(({ role }) => role.includes("input"))) {
      for (const output of pins.filter(({ role }) => role.includes("output"))) {
        if (output.contact.x < input.contact.x) inversions++;
      }
    }
  }
  return inversions;
}
