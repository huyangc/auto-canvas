import { deriveElectricalTopologyProjection } from "@icm/derived";
import type {
  CircuitProject,
  Instance,
  Point,
  SchematicDocument,
} from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import type { NetRoles } from "../net-roles.js";
import { pinExit, type pinPoints } from "../geometry.js";
import { devicePins } from "../placement-connectivity.js";
import { channelPinsV2, polarityV2 } from "./energy-device-roles.js";
import { deviceClassV2 } from "./energy-net-conventions.js";
import { pinFlowRole } from "./energy-signal-flow.js";

// The differential switch symbol gives both control pins passive roles.
export const isSwitchControl = (
  kind: ReturnType<typeof deviceClassV2>,
  name: string,
) => kind === "switch" && (name === "CP" || name === "CN");

export type Contact = { name: string; net: string; point: Point };
export type Element = {
  id: string;
  kind: string;
  inner: Contact;
  outer: Contact;
};
type Interface = {
  name: string;
  id: string;
  control: ReturnType<typeof channelContacts>;
  point: Point;
  tree: string;
  exit: Point;
};
export type Drive = {
  channels: Interface[];
  outputs: Interface[];
  inputs: Interface[];
  sourceEnds: Interface[];
  passGates: Interface[];
  unknownDriver: boolean;
  readonly ambiguous: boolean;
};
export type Channel = {
  end: Contact;
  polarity: string;
  source: boolean;
  control: string;
  far: Contact;
};
export type Group = {
  count: number;
  conducting: number;
  passives: Element[];
  drains: Element[];
  across: Element[];
  paths: Channel[];
};

export interface ContactModel {
  document: SchematicDocument;
  devices: readonly Instance[];
  pins: ReturnType<typeof pinPoints>;
  base: NetRoles;
  logical: NetRoles;
  rails: ReadonlyMap<string, "supply" | "ground">;
  resolver: SymbolResolver;
  passSwitches: ReadonlySet<string>;
  project: Pick<CircuitProject, "componentDefinitions"> | undefined;
}

function channelContacts(
  model: ContactModel,
  device: Instance,
  contacts: Contact[],
) {
  const pins = channelPinsV2(device, model.resolver, model.project);
  if (!pins) return;
  return {
    ...pins,
    drainPoint: contacts.find((p) => p.name === pins.drain)?.point,
    sourcePoint: contacts.find((p) => p.name === pins.source)?.point,
  };
}

function signalInterface(
  model: ContactModel,
  drives: Map<string, Drive>,
  device: Instance,
  contact: Contact,
  tree: string,
  pin: ReturnType<typeof devicePins>[number],
  channel: ReturnType<typeof channelContacts>,
  independent: boolean,
) {
  if (!device.placement) return;
  const { net, name, point } = contact;
  const { logical, resolver, project, passSwitches } = model;
  const reading: Drive = drives.get(tree) ?? {
    inputs: [],
    outputs: [],
    channels: [],
    sourceEnds: [],
    passGates: [],
    unknownDriver: false,
    // Stage alignment requires a drain or an active block output. A
    // follower can drive a path without establishing stage orientation.
    get ambiguous() {
      return (
        this.unknownDriver ||
        this.sourceEnds.length > 0 ||
        this.passGates.length > 0
      );
    },
  };
  drives.set(tree, reading);
  // Do not infer an input-only tap on a driven node. Use the same
  // directional classification as the signal graph for channel ties.
  const pass = passSwitches.has(device.id);
  if (independent || (pass && name !== channel?.gate)) {
    reading.unknownDriver = true;
    return reading;
  }
  const role = pinFlowRole(device, net, logical, resolver, new Map(), project);
  const end = {
    name,
    id: device.id,
    control: channel,
    point,
    tree,
    exit: pinExit(pin, device.placement),
  };
  if (
    role.active &&
    role.receive &&
    (channel ? name === channel.gate : pin.role.includes("input"))
  )
    (pass ? reading.passGates : reading.inputs).push(end);
  else if (role.active && role.drive && !channel && pin.role.includes("output"))
    reading.outputs.push(end);
  else if (role.active && role.drive && channel && name === channel.drain)
    reading.channels.push(end);
  else if (role.active && role.drive && channel && name === channel.source)
    reading.sourceEnds.push(end);
  else reading.unknownDriver = true;
  return reading;
}

function addChannel(
  model: ContactModel,
  group: Group,
  device: Instance,
  p: Contact,
  ch: NonNullable<ReturnType<typeof channelPinsV2>>,
  contacts: Contact[],
) {
  const { id } = device;
  const { logical, rails, resolver, project, passSwitches } = model;
  group.conducting++;
  const source = p.name === ch.source;
  const other = contacts.find(
    (t) => t.name === (source ? ch.drain : ch.source),
  );
  if (!other || other.net === p.net) return;
  const branch = { id, inner: p, outer: other };
  group.across.push({ ...branch, kind: "channel" });
  const control = logical.pinNet(id, ch.gate);
  const polarity = polarityV2(device, resolver, project);
  if (
    !polarity ||
    !control ||
    control === p.net ||
    control === other.net ||
    passSwitches.has(id)
  )
    return;
  group.paths.push({ end: p, source, control, polarity, far: other });
  if (!source && rails.has(other.net) && !rails.has(control))
    group.drains.push({ ...branch, kind: polarity });
}

// Measure local fanout on each physical tree. Electrical roles and
// the presence of a driver apply to the complete logical signal.
export function groupContacts(model: ContactModel, treeAt: NetRoles["pinNet"]) {
  const { devices, pins, logical, rails, resolver, project } = model;
  const points = new Map<string, Contact[]>();
  for (const { instanceId, pinName, point } of pins) {
    const net = logical.pinNet(instanceId, pinName);
    if (net === undefined) continue;
    const list = points.get(instanceId) ?? [];
    list.push({ name: pinName, net, point });
    points.set(instanceId, list);
  }
  const drives = new Map<string, Drive>();
  // Include differential switch controls in the path assessment without
  // making them candidates for active stage alignment.
  const switchInputs = new Map<
    string,
    Pick<Interface, "id" | "name" | "tree">[]
  >();
  const switched = new Set<string>();
  const driven = new Set<string>();
  const groups = new Map<string, Group>();
  for (const device of devices) {
    const contacts = points.get(device.id);
    if (!contacts) continue;
    const channel = channelContacts(model, device, contacts);
    const kind = deviceClassV2(device, resolver, project);
    const all = devicePins(device, resolver);
    const passive =
      all.length === 2 &&
      (kind === "resistor" || kind === "capacitor" || kind === "inductor");
    const independent = kind === "voltage-source" || kind === "current-source";
    for (const p of contacts) {
      if (rails.has(p.net)) continue;
      const tree = treeAt(device.id, p.name);
      if (tree === undefined) continue;
      const group: Group = groups.get(tree) ?? {
        count: 0,
        conducting: 0,
        passives: [],
        paths: [],
        across: [],
        drains: [],
      };
      groups.set(tree, group);
      group.count++;
      const conducting =
        channel && (p.name === channel.drain || p.name === channel.source);
      if (channel && conducting)
        addChannel(model, group, device, p, channel, contacts);
      if (passive) {
        const outer = contacts.find((q) => q.name !== p.name);
        if (outer && outer.net !== p.net)
          group.passives.push({ id: device.id, kind, inner: p, outer });
      }
      if (isSwitchControl(kind, p.name)) {
        const list = switchInputs.get(tree) ?? [];
        list.push({ id: device.id, name: p.name, tree });
        switchInputs.set(tree, list);
        continue;
      }
      const pin = all.find((t) => t.name === p.name);
      // The other side can introduce a second driver when the switch
      // closes. This affects control-path certainty, not stage alignment.
      if (kind === "switch" && pin?.role === "passive") switched.add(tree);
      if (
        pin &&
        (independent ||
          conducting ||
          channel?.gate === p.name ||
          (!channel &&
            (pin.role.includes("output") || pin.role.includes("input"))))
      ) {
        const local = signalInterface(
          model,
          drives,
          device,
          p,
          tree,
          pin,
          channel,
          independent,
        );
        if (
          local &&
          (local.ambiguous || local.channels.length || local.outputs.length)
        )
          driven.add(p.net);
      }
    }
  }
  return {
    drives,
    groups,
    treeAt,
    rails,
    driven,
    switchInputs,
    switched,
  };
}
export type SignalGroups = ReturnType<typeof groupContacts>;

// Determine whether a generic interface can supply this logical net.
// Placements and route order govern path visibility, not driver identity.
export function portInferenceExclusions(model: ContactModel) {
  const { document, logical, resolver, project } = model;
  const excluded = new Set<string>();
  const aliases = deriveElectricalTopologyProjection(
    document,
    resolver,
  ).logicalNetByBaseNet;
  for (const terminal of document.netlist?.terminals ?? []) {
    if (terminal.direction !== "passive")
      excluded.add(aliases.get(terminal.netId) ?? terminal.netId);
  }
  for (const device of document.instances) {
    const ch = channelPinsV2(device, resolver, project);
    const kind = deviceClassV2(device, resolver, project);
    for (const { name, role } of devicePins(device, resolver)) {
      if (
        name === ch?.source ||
        name === ch?.drain ||
        role.includes("output") ||
        kind === "current-source" ||
        kind === "voltage-source" ||
        (kind === "switch" &&
          role === "passive" &&
          !isSwitchControl(kind, name))
      ) {
        const net = logical.pinNet(device.id, name);
        if (net !== undefined) excluded.add(net);
      }
    }
  }
  return excluded;
}
