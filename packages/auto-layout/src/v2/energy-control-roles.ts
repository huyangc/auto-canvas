import { deriveElectricalTopologyProjection } from "@icm/derived";
import {
  foldNetName,
  projectCellInterface,
  projectScalarCellInterface,
  scalarCellTerminals,
  type CircuitProject,
  type Instance,
} from "@icm/model";
import { devicePins } from "../placement-connectivity.js";
import type { ContactModel, SignalGroups } from "./energy-contact-groups.js";
import { channelPinsV2 } from "./energy-device-roles.js";
import {
  BIAS_CONTROL_PORT_NAME,
  deviceClassV2,
  electricalNamesV2,
  isSignalPortV2,
  OUTPUT_NAME,
} from "./energy-net-conventions.js";

type DeviceClass = ReturnType<typeof deviceClassV2>;
type Pin = ReturnType<typeof devicePins>[number];

function isControlReceiver(
  kind: DeviceClass,
  gate: string | undefined,
  { name, role }: Pin,
) {
  return (
    name === gate ||
    role === "gate" ||
    role === "base" ||
    role.includes("input") ||
    role === "clock" ||
    role === "reset" ||
    role === "reference" ||
    // The differential switch symbol gives both control pins passive roles.
    (kind === "switch" && (name === "CP" || name === "CN"))
  );
}

// Neither end of a two-terminal source is an undriven input. Pin
// polarity alone also describes some passive meters, so use the class.
const sources = new Set<DeviceClass>([
  "voltage-source",
  "current-source",
  "vcvs",
  "ccvs",
  "vccs",
  "cccs",
]);

// Generated Cell symbols keep one generic pin role. Use the same
// aggregate formal interface that supplies the symbol pin names.
export function controlRole(model: ContactModel, device: Instance) {
  const { resolver, project } = model;
  const binding = device.netlist?.binding;
  // SPICE can retain a subcircuit binding on a recognized primitive.
  // The wrapper's passive formal pins do not replace its physical roles.
  if (
    binding?.kind === "subcircuit" &&
    devicePins(device, resolver).every((p) => p.role === "hierarchical-port")
  ) {
    const context:
      | Partial<Pick<CircuitProject, "documents" | "componentDefinitions">>
      | undefined = project;
    const child = (
      context?.documents ?? resolver.projectContext?.documents
    )?.find((d) => d.id === binding.childDocumentId);
    const directions = new Map(
      projectCellInterface(child?.netlist).ports.map((p) => [
        p.key,
        p.direction,
      ]),
    );
    return ({ name }: Pin) => directions.get(foldNetName(name)) ?? "inout";
  }
  const channel = channelPinsV2(device, resolver, project);
  const kind = deviceClassV2(device, resolver, project);
  return (pin: Pin) => {
    const { name, role } = pin;
    if (isControlReceiver(kind, channel?.gate, pin)) return "input";
    if (kind === "switch" || sources.has(kind)) return "inout";
    if (
      name === channel?.source ||
      name === channel?.drain ||
      role === "drain" ||
      role === "source" ||
      role === "collector" ||
      role === "emitter"
    )
      return model.passSwitches.has(device.id) ? "inout" : "output";
    return role.includes("output") ? "output" : "passive";
  };
}

type End = { id: string; name: string };
type Signal = {
  drivers: End[];
  inputs: Map<string, { glyphs: Set<string>; roots: End[] }>;
  receivers: End[];
  candidates: End[];
  declared: boolean;
  ambiguous: boolean;
};

function controlSignals(model: ContactModel) {
  const { document, resolver, logical } = model;
  const signals = new Map<string, Signal>();
  function signal(net: string): Signal {
    const prior = signals.get(net);
    if (prior) return prior;
    const created: Signal = {
      drivers: [],
      inputs: new Map(),
      receivers: [],
      candidates: [],
      declared: false,
      ambiguous: false,
    };
    signals.set(net, created);
    return created;
  }
  const aliases = deriveElectricalTopologyProjection(
    document,
    resolver,
  ).logicalNetByBaseNet;
  for (const t of scalarCellTerminals(document.netlist)) {
    if (t.direction === "passive") continue;
    const state = signal(aliases.get(t.netId) ?? t.netId);
    state.declared = true;
    if (t.direction === "inout") state.ambiguous = true;
  }
  // Formal ports may be drawn more than once. The projection owns their
  // identity and treats conflicting direction hints as passive.
  // A label-owned declaration competes with other drivers even though
  // it cannot supply an endpoint for a physical path.
  for (const port of projectScalarCellInterface(document.netlist).ports) {
    if (port.direction !== "input") continue;
    for (const base of port.netIds)
      signal(aliases.get(base) ?? base).inputs.set(port.key, {
        glyphs: new Set(port.interfaceInstanceIds),
        roots: [],
      });
  }
  for (const device of document.instances) {
    const { id } = device;
    const roleOf = controlRole(model, device);
    for (const pin of devicePins(device, resolver)) {
      const { name } = pin;
      const net = logical.pinNet(id, name);
      if (!net || model.rails.has(net)) continue;
      const state = signal(net);
      const end = { id, name };
      if (isSignalPortV2(device)) {
        const input = [...state.inputs.values()].find((group) =>
          group.glyphs.has(id),
        );
        if (input) input.roots.push(end);
        else state.candidates.push(end);
        continue;
      }
      const role = roleOf(pin);
      if (role === "input") state.receivers.push(end);
      else if (role === "inout") state.ambiguous = true;
      else if (role === "output") state.drivers.push(end);
    }
  }
  return signals;
}

// Driver identity belongs to the whole logical signal, including
// unplaced sources and named islands. Trace only the physical subtree
// containing both ends. Stage alignment uses its own stricter roles.
export function* controlPaths(
  model: ContactModel,
  treeAt: SignalGroups["treeAt"],
) {
  const names = electricalNamesV2(
    model.document,
    model.resolver,
    model.logical,
  );
  for (const [net, state] of controlSignals(model)) {
    if (state.ambiguous || !state.receivers.length) continue;
    if (state.drivers.length + state.inputs.size > 1) continue;
    const [copies] = state.inputs.values();
    let drivers = copies?.roots ?? state.drivers;
    if (
      !drivers.length &&
      state.candidates.length === 1 &&
      !state.declared &&
      model.logical.byNet.get(net) !== "output" &&
      !names.netMatches(net, BIAS_CONTROL_PORT_NAME) &&
      !names.netMatches(net, OUTPUT_NAME)
    )
      drivers = state.candidates;
    if (drivers.some((d) => state.receivers.some((p) => p.id === d.id)))
      continue;
    // When multiple glyphs of the same input reach a single tree, no
    // unique source on that tree can be chosen by declaration order.
    const roots = new Map<string, End | undefined>();
    for (const driver of drivers) {
      const tree = treeAt(driver.id, driver.name);
      if (tree !== undefined)
        roots.set(tree, roots.has(tree) ? undefined : driver);
    }
    for (const [tree, driver] of roots) {
      if (!driver) continue;
      const inputs = state.receivers
        .filter((p) => treeAt(p.id, p.name) === tree)
        .map((p) => ({ ...p, tree }));
      if (inputs.length) yield { net, tree, from: { ...driver, tree }, inputs };
    }
  }
}
