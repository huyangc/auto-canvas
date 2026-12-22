import { deriveElectricalTopologyProjection } from "@icm/derived";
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

export function isControlReceiver(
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

type End = { id: string; name: string };
type Signal = {
  drivers: End[];
  receivers: End[];
  candidates: End[];
  declared: boolean;
  ambiguous: boolean;
};

function controlSignals(model: ContactModel) {
  const { document, resolver, logical, project, passSwitches } = model;
  const signals = new Map<string, Signal>();
  function signal(net: string): Signal {
    const prior = signals.get(net);
    if (prior) return prior;
    const created: Signal = {
      drivers: [],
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
  const declaredInputs = new Set<string>();
  for (const t of document.netlist?.terminals ?? []) {
    if (t.direction === "passive") continue;
    const state = signal(aliases.get(t.netId) ?? t.netId);
    state.declared = true;
    if (t.direction === "inout") state.ambiguous = true;
    if (t.direction === "input")
      for (const id of t.interfaceInstanceIds) declaredInputs.add(id);
  }
  for (const device of document.instances) {
    const { id } = device;
    const ch = channelPinsV2(device, resolver, project);
    const kind = deviceClassV2(device, resolver, project);
    for (const pin of devicePins(device, resolver)) {
      const { name, role } = pin;
      const net = logical.pinNet(id, name);
      if (!net || model.rails.has(net)) continue;
      const state = signal(net);
      const end = { id, name };
      if (isSignalPortV2(device)) {
        (declaredInputs.has(id) ? state.drivers : state.candidates).push(end);
      } else if (isControlReceiver(kind, ch?.gate, pin)) {
        state.receivers.push(end);
      } else if (kind === "switch" || sources.has(kind)) {
        // A closed switch can introduce another driver.
        state.ambiguous = true;
      } else if (
        name === ch?.source ||
        name === ch?.drain ||
        role === "drain" ||
        role === "source" ||
        role === "collector" ||
        role === "emitter"
      ) {
        if (passSwitches.has(id)) state.ambiguous = true;
        else state.drivers.push(end);
      } else if (role.includes("output")) state.drivers.push(end);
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
    let drivers = state.drivers;
    if (
      !drivers.length &&
      !state.declared &&
      model.logical.byNet.get(net) !== "output" &&
      !names.netMatches(net, BIAS_CONTROL_PORT_NAME) &&
      !names.netMatches(net, OUTPUT_NAME)
    )
      drivers = state.candidates;
    const [driver] = drivers;
    if (
      drivers.length !== 1 ||
      !driver ||
      state.receivers.some((pin) => pin.id === driver.id)
    )
      continue;
    const tree = treeAt(driver.id, driver.name);
    if (tree === undefined) continue;
    const inputs = state.receivers
      .filter((p) => treeAt(p.id, p.name) === tree)
      .map((p) => ({ ...p, tree }));
    if (inputs.length) yield { net, tree, from: { ...driver, tree }, inputs };
  }
}
