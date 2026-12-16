import type { Instance, SchematicDocument, SymbolDefinition } from "@icm/model";
import { deviceDescriptor } from "@icm/devices";
import { hierarchicalSymbolId } from "@icm/symbols";
import { netsRequiringVisibleContact } from "./device-nets.js";
import type { Snapshot } from "./snapshot.js";
import { compareText, digest } from "./python-json.js";

const positive = ["vdd", "vcc", "avdd", "dvdd", "vpwr", "vdd!", "vcc!"];
const low = ["vss", "vss!", "gnds", "agnd", "dgnd", "gnd", "gnd!"];
const supply = new Set(["0", "vee", ...positive, ...low]);
type Resolved = Snapshot["symbols"][string];
type Definition = {
  symbol: Pick<
    SymbolDefinition,
    "id" | "name" | "viewBox" | "primitives" | "defaultVariantId"
  > & {
    pins: Pick<
      SymbolDefinition["pins"][number],
      "name" | "at" | "direction" | "presentation"
    >[];
    variants: { id: string; hiddenPinNames?: string[] }[];
  };
};
interface Component {
  instance_id: string;
  symbol_id: string;
  canonical: string;
  pins: string[];
  native_pin_names?: Record<string, string>;
  hidden_supply_nets?: Record<string, string | null>;
}
interface Marker {
  instance_id: string;
  pin: string;
  net_id: string;
  symbol_id: string;
  original_symbol_id?: string;
  interface?: true;
}
interface Port extends Marker {
  direction: string;
  terminal_id: string;
  symbol: Resolved;
}
export interface Profile {
  protocol_version: number;
  document_id: string;
  expected_revision: number;
  project_id: string;
  source: Snapshot["source"];
  components: Record<string, Component>;
  net_names: Record<string, string>;
  /** Private layout-only nodes for contacts with no authored net. */
  floating_nodes?: string[];
  markers: Marker[];
  ports: Port[];
  definitions: Record<string, Definition>;
  netlist: string;
}

function sorted<T extends { id: string }>(items: readonly T[]) {
  return [...items].sort((a, b) => compareText(a.id, b.id));
}
// Only folds that can map non-ASCII into this adapter's fixed ASCII vocabularies matter.
const fold = (text: string) =>
  text.toLowerCase().replaceAll("ſ", "s").replaceAll("ß", "ss");
const suffix = (value: unknown) => digest(value).slice(0, 12);
function assignRail(
  hint: string,
  aliases: string[],
  used: ReadonlyMap<string, string | undefined>,
  error: string,
) {
  const chosen =
    aliases.includes(hint) && !used.has(hint)
      ? hint
      : aliases.find((n) => !used.has(n));
  if (!chosen) throw new Error(error);
  return chosen;
}

function mapNets(document: SchematicDocument, snapshot: Snapshot) {
  const groups = new Map<string, Snapshot["logicalNets"][number]>();
  for (const group of snapshot.logicalNets) {
    if (group.conflicts.length)
      throw new Error("Conflicting native net identities cannot be laid out");
    for (const id of group.baseNetIds) groups.set(id, group);
  }
  const names: Record<string, string> = Object.create(null);
  const aliasGroups = new Map<string, string | undefined>();
  const terminals = new Map<string, Map<string, string>>();
  for (const net of sorted(document.nets)) {
    const group = groups.get(net.id);
    const evidence = document.connectivityEvidence.find(
      (e) => e.netId === net.id && e.kind === "net-name-hint",
    );
    const hint =
      group?.name ||
      (evidence?.kind === "net-name-hint" ? evidence.sourceName : "");
    const lower = fold(hint);
    let alias: string;
    const repeatedName = group && aliasGroups.get(lower) === group.id;
    if (lower === "vee" || (lower === "0" && !repeatedName)) alias = lower;
    else if (
      group?.powerDomain === "ground" ||
      lower === "0" ||
      (repeatedName && low.includes(lower))
    )
      alias = assignRail(
        lower,
        low,
        aliasGroups,
        "Too many distinct low supply rails for the engine vocabulary",
      );
    else if (group?.powerDomain === "vdd" || positive.includes(lower))
      alias = assignRail(
        lower,
        positive,
        aliasGroups,
        "Too many distinct supply nets for the canonical engine role vocabulary",
      );
    else
      alias = /^[A-Za-z_][A-Za-z0-9_+.!-]*$/u.test(hint)
        ? lower
        : "n_" + suffix(net.id);
    if (
      aliasGroups.has(alias) &&
      ((!group?.name && !["0", "vee", ...positive].includes(alias)) ||
        (repeatedName && !supply.has(alias)))
    )
      alias = "n_" + suffix(net.id);
    if (aliasGroups.has(alias))
      throw new Error("Distinct native nets cannot share a layout alias");
    aliasGroups.set(alias, group?.id);
    names[net.id] = alias;
    for (const t of net.terminals) {
      if (t.memberId)
        throw new Error("Bus members require a separate native adapter");
      const pins = terminals.get(t.instanceId) ?? new Map<string, string>();
      if (pins.has(t.pinName))
        throw new Error("A native pin belongs to more than one Base Net");
      pins.set(t.pinName, net.id);
      terminals.set(t.instanceId, pins);
    }
  }
  return { names, terminals };
}

type Device = {
  prefix: string;
  canonical: string;
  pins: string[];
  nativeOpamp?: boolean;
  nativePinNames?: Record<string, string>;
};
const simple = new Map<string, [string, string[]]>([
  ["resistor", ["R", ["1", "2"]]],
  ["capacitor", ["C", ["1", "2"]]],
  ["inductor", ["L", ["1", "2"]]],
  ["diode", ["D", ["A", "K"]]],
  ["voltage-source", ["V", ["+", "-"]]],
  ["current-source", ["I", ["+", "-"]]],
]);
function samePins(actual: string[], expected: string[]) {
  const visible = new Set(actual);
  return (
    actual.length === expected.length &&
    visible.size === expected.length &&
    expected.every((pin) => visible.has(pin))
  );
}
function footprintDevice(instance: Instance, resolved: Resolved): Device {
  // Native names may contain spaces or netlist punctuation. Use positional
  // tokens in the private card and restore the names at the native boundary.
  const pins = resolved.pins.map((_, i) => "P" + (i + 1));
  const geometry = resolved.pins.map(({ name, at, landing, direction }) => ({
    name,
    at,
    ...(at.x !== landing.x || at.y !== landing.y ? { landing } : {}),
    direction,
  }));
  return {
    prefix: "Y",
    canonical:
      "footprint_" +
      digest([
        instance.symbolId,
        geometry,
        resolved.definition.viewBox,
        ...(resolved.variant &&
        resolved.variant.id !== resolved.definition.defaultVariantId
          ? [resolved.variant.id]
          : []),
      ]),
    pins,
    nativePinNames: Object.fromEntries(
      pins.map((pin, i) => [pin, resolved.pins[i]!.name]),
    ),
  };
}
function deviceFor(
  instance: Instance,
  resolved: Resolved,
  snapshot: Snapshot,
  connectedPins: Iterable<string>,
  cellSymbolIds: ReadonlySet<string>,
): Device {
  const binding = instance.netlist?.binding;
  const local = snapshot.project.componentDefinitions?.find(
    (d) => d.symbol.id === instance.symbolId,
  );
  // Raw example files can omit the definitions embedded by the project
  // writer. An external MOS also needs an explicit D/G/S/B master interface.
  // Only the layout uses this class. Keep the authored master and parameters.
  const builtin =
    !local && !resolved.builtInSubcircuit
      ? deviceDescriptor(instance.symbolId)
      : undefined;
  const mosMaster =
    builtin?.deviceClass === "mos" &&
    binding?.kind === "external-subcircuit" &&
    snapshot.project.externalSubcircuitDefinitions?.some(
      (d) =>
        d.id === binding.definitionId &&
        samePins(
          d.terminals.map((t) => t.name),
          ["D", "G", "S", "B"],
        ),
    );
  const electrical = local
    ? local.electrical
    : !binding || mosMaster
      ? builtin
      : undefined;
  const descriptor = resolved.builtInSubcircuit;
  if (electrical?.targetPolicy === "child-cell")
    throw new Error(`Unsupported native instance binding: ${instance.id}`);
  const kind =
    (binding && "deviceClass" in binding && binding.deviceClass) ||
    electrical?.deviceClass;
  const model = instance.importProvenance?.modelType ?? instance.symbolId;
  if (kind === "mos") {
    const canonical = fold(electrical?.mosBulkClass || model);
    if (!["nmos", "pmos"].includes(canonical))
      throw new Error(
        "MOS polarity must be declared by its native symbol/model",
      );
    const pins = ["D", "G", "S"];
    if (resolved.pins.some((pin) => pin.name === "B")) pins.push("B");
    return { prefix: "M", canonical, pins };
  }
  if (kind === "bjt") {
    const canonical = fold(model);
    if (!["npn", "pnp"].includes(canonical))
      throw new Error(
        "BJT polarity must be declared by its native symbol/model",
      );
    return { prefix: "Q", canonical, pins: ["C", "B", "E"] };
  }
  const nativeOpamp =
    (!binding ||
      (binding.kind === "unresolved-subcircuit" &&
        fold(binding.name) === "opamp")) &&
    descriptor?.target === "opamp" &&
    descriptor.symbolId === instance.symbolId &&
    samePins(
      descriptor.ports.map((p) => ("pinName" in p ? p.pinName : p.supply)),
      ["IN+", "IN-", "OUT", "VDD", "VSS"],
    );
  const pins = ["OUT", "IN+", "IN-"];
  if (
    nativeOpamp ||
    (kind === "vcvs" &&
      samePins(
        resolved.pins.map((p) => p.name),
        pins,
      ))
  )
    return { prefix: "E", canonical: "opamp", pins, nativeOpamp };
  const entry = kind && simple.get(kind);
  const drawn = resolved.pins.map((pin) => pin.name);
  if (cellSymbolIds.has(instance.symbolId)) {
    const cell = snapshot.project.documents.find(
      (d) =>
        d.netlist && hierarchicalSymbolId(d.netlist.name) === instance.symbolId,
    );
    throw new Error(
      `This sheet contains a Project Cell (${instance.id}). Open “${cell?.name ?? instance.symbolId}” and run Auto Layout there.`,
    );
  }
  const subcircuit =
    binding?.kind === "subcircuit" ||
    binding?.kind === "external-subcircuit" ||
    binding?.kind === "unresolved-subcircuit";
  if (
    (kind === "switch" ||
      (kind === "vccs" && samePins(drawn, ["+", "-"])) ||
      (kind === "inductor" && drawn.length > 2) ||
      (subcircuit && !(entry && samePins(drawn, entry[1]))) ||
      (!binding && !kind && descriptor && descriptor.target !== "opamp")) &&
    drawn.length &&
    new Set(drawn).size === drawn.length &&
    [...connectedPins].every((pin) => drawn.includes(pin))
  ) {
    return footprintDevice(instance, resolved);
  }
  if (!binding && !electrical?.deviceClass && descriptor?.target !== "opamp")
    throw new Error(`Unsupported native instance binding: ${instance.id}`);
  if (!kind || !entry)
    throw new Error(
      `Unsupported native device class: ${kind ? "'" + kind + "'" : "None"}`,
    );
  return { prefix: entry[0], canonical: kind, pins: entry[1] };
}

function deviceDefinition(
  device: Device,
  resolved: Resolved,
  nativePinNames?: Record<string, string>,
): Definition {
  const { pins, canonical } = device;
  const visible = new Map(resolved.pins.map((p) => [p.name, p]));
  if (
    !samePins(
      [...visible.keys()],
      pins.map((p) => nativePinNames?.[p] ?? p),
    )
  )
    throw new Error(
      `Drawn native pins do not match the supported ${canonical} interface`,
    );
  const { definition: symbol, variant } = resolved;
  const hidden = new Set(variant?.hiddenPrimitiveParts);
  return {
    symbol: {
      id: canonical,
      name: canonical,
      viewBox: symbol.viewBox,
      pins: pins.map((name) => {
        const contact = visible.get(nativePinNames?.[name] ?? name);
        if (!contact) throw new Error(`Missing ${canonical} contact ${name}`);
        const { landing: at, direction } = contact;
        return { name, at, direction, presentation: { visibility: "visible" } };
      }),
      primitives: [
        ...(variant?.primitives ?? symbol.primitives),
        ...(variant?.additionalPrimitives ?? []),
      ].filter((primitive) => !primitive.part || !hidden.has(primitive.part)),
      variants: [{ id: "adapter-visible", hiddenPinNames: [] }],
      defaultVariantId: "adapter-visible",
    },
  };
}

function recordInterface(
  instance: Instance,
  resolved: Resolved,
  document: SchematicDocument,
  snapshot: Snapshot,
  profile: Profile,
  netFor: (p: string) => string | undefined,
) {
  const symbol_id = instance.symbolId,
    instance_id = instance.id;
  if (symbol_id === "port" || symbol_id === "port-filled") {
    if (resolved.pins.length !== 1 || resolved.pins[0]?.name !== "P")
      throw new Error("A native Cell Pin needs one scalar P terminal");
    const net_id = netFor("P");
    if (!net_id) throw new Error("Native Cell Pin has no declared network");
    const declaration = document.netlist?.terminals.find((p) =>
      p.interfaceInstanceIds.includes(instance_id),
    );
    if (!declaration)
      throw new Error("Native Cell Pin is missing its interface declaration");
    if (supply.has(profile.net_names[net_id] ?? ""))
      profile.markers.push({
        instance_id,
        pin: "P",
        net_id,
        symbol_id: "vdd-port",
        original_symbol_id: symbol_id,
        interface: true,
      });
    else {
      let direction = declaration.direction;
      const role = snapshot.netRoles[net_id];
      if (
        direction !== "input" &&
        direction !== "output" &&
        (role === "input" || role === "output")
      )
        direction = role;
      profile.ports.push({
        instance_id,
        pin: "P",
        net_id,
        symbol_id,
        direction,
        terminal_id: declaration.id,
        symbol: resolved,
      });
    }
    return true;
  }
  if (!["ground", "vdd-port", "vdd"].includes(symbol_id)) return false;
  const contact = resolved.pins[0];
  if (resolved.pins.length !== 1 || !contact)
    throw new Error("A power marker must have exactly one drawn pin");
  const pin = contact.name,
    net_id = netFor(pin);
  if (!net_id)
    throw new Error(
      "An unconnected power marker cannot be assigned a supply role",
    );
  profile.markers.push({ instance_id, pin, net_id, symbol_id });
  return true;
}

export function compileSnapshot(snapshot: Snapshot): Profile {
  if (snapshot.protocolVersion !== 1)
    throw new Error("Unsupported native adapter protocol version");
  const document = snapshot.project.documents.find(
    (d) => d.id === snapshot.documentId,
  );
  if (!document) throw new Error("Selected Document is absent");
  if (document.constraints.length)
    throw new Error(
      "Native layout constraints require an explicit adapter policy; input left unchanged",
    );
  if (document.inductorCouplings?.length)
    throw new Error(
      "Coupled inductors are not supported by this engine adapter",
    );
  const { names, terminals } = mapNets(document, snapshot);
  const nativeAliases = new Set(Object.values(names));
  // A generated node must never coincide with a native net's alias, or the
  // engine would see a connection the Document does not have.
  const synthetic = (name: string) => {
    if (nativeAliases.has(name))
      throw new Error("Distinct native nets cannot share a layout alias");
    return name;
  };
  const profile: Profile = {
    protocol_version: 1,
    document_id: document.id,
    expected_revision: document.revision,
    project_id: snapshot.project.id,
    source: snapshot.source,
    components: {},
    net_names: names,
    markers: [],
    ports: [],
    definitions: {},
    netlist: "",
  };
  const models = new Map<string, string>();
  const statements: string[] = [];
  const contactNodes = new Set<string>();
  const cellSymbolIds = new Set(
    snapshot.project.documents.flatMap((cell) =>
      cell.netlist ? [hierarchicalSymbolId(cell.netlist.name)] : [],
    ),
  );
  const firstGeometry = new Map<string, string>();
  for (const [idx, instance] of sorted(document.instances).entries()) {
    const resolved = snapshot.symbols[instance.id];
    if (!resolved)
      throw new Error(`Missing symbol snapshot for ${instance.id}`);
    const connected = terminals.get(instance.id);
    const netFor = (pin: string) => connected?.get(pin);
    if (
      recordInterface(instance, resolved, document, snapshot, profile, netFor)
    )
      continue;
    const device = deviceFor(
      instance,
      resolved,
      snapshot,
      connected?.keys() ?? [],
      cellSymbolIds,
    );
    const { prefix, canonical, pins } = device;
    // Only primitive and inferred passives use the legacy P1/P2 map.
    const binding = instance.netlist?.binding;
    const nativePinNames =
      device.nativePinNames ??
      ((!binding || "deviceClass" in binding) &&
      (canonical === "resistor" || canonical === "capacitor") &&
      ["variable-resistor", "variable-capacitor"].includes(instance.symbolId) &&
      samePins(
        resolved.pins.map((p) => p.name),
        ["P1", "P2"],
      )
        ? { "1": "P1", "2": "P2" }
        : undefined);
    const definition = deviceDefinition(device, resolved, nativePinNames);
    const geometry = digest({
      pins: definition.symbol.pins,
      viewBox: definition.symbol.viewBox,
      primitives: definition.symbol.primitives,
    });
    // Instances are sorted by stable native ID, including after a reorder.
    if (!firstGeometry.has(canonical)) firstGeometry.set(canonical, geometry);
    const symbolId =
      firstGeometry.get(canonical) === geometry
        ? canonical
        : canonical + "_" + geometry;
    definition.symbol.id = symbolId;
    profile.definitions[symbolId] = definition;
    const engineId = prefix + String(idx + 1);
    const component: Component = {
      instance_id: instance.id,
      symbol_id: instance.symbolId,
      canonical: symbolId,
      pins: [...pins],
      ...(nativePinNames && { native_pin_names: nativePinNames }),
    };
    profile.components[engineId] = component;
    const aliasFor = (pin: string) => {
      const id = netFor(component.native_pin_names?.[pin] ?? pin);
      return id === undefined ? undefined : names[id];
    };
    const nodeOrder = device.nativeOpamp ? ["IN+", "IN-", "OUT"] : pins;
    const nodes = nodeOrder.map((pin) => {
      const connected = aliasFor(pin);
      if (connected !== undefined) return connected;
      const floating = synthetic("floating_" + suffix([instance.id, pin]));
      (profile.floating_nodes ??= []).push(floating);
      return floating;
    });
    for (const node of nodes) contactNodes.add(node);
    const drawnBulk = prefix === "M" && pins.includes("B");
    if (prefix === "M" && !drawnBulk) {
      const bulk = aliasFor("B") ?? synthetic("bulk_" + suffix(instance.id));
      nodes.push(bulk);
    }
    if (prefix === "Y") {
      statements.push(
        [engineId, symbolId, ...pins.flatMap((pin, i) => [pin, nodes[i]])].join(
          " ",
        ),
      );
      continue;
    }
    const params = instance.netlist?.parameters ?? {};
    let tail: string;
    if (["M", "Q", "D"].includes(prefix)) {
      tail =
        "layout_model_" +
        suffix([canonical, digest(instance.netlist?.binding ?? null)]);
      models.set(
        tail,
        ".model " +
          tail +
          " " +
          (canonical === "diode" ? "D" : canonical.toUpperCase()),
      );
    } else if (device.nativeOpamp) {
      const VDD = netFor("VDD") ?? null,
        VSS = netFor("VSS") ?? null;
      component.hidden_supply_nets = { VDD, VSS };
      const vdd = aliasFor("VDD"),
        vss = aliasFor("VSS");
      if (vdd && vss) nodes.unshift(vdd, vss);
      tail = "opamp";
    } else if (prefix === "E") {
      nodes.splice(1, 0, "0");
      tail = "1";
    } else {
      const value =
        params[prefix === "V" || prefix === "I" ? "dc" : "value"] ?? "1";
      tail = /^[+-]?[0-9.]+(?:[eE][+-]?[0-9]+)?[a-zA-Z]*$/u.test(value)
        ? value
        : "1";
    }
    const parameters: string[] = [];
    if (prefix === "M" || prefix === "Q") {
      for (const [key, value] of Object.entries(params).sort(([a], [b]) =>
        compareText(a, b),
      )) {
        if (
          ["w", "l", "m", "nf"].includes(fold(key)) &&
          /^[0-9.eE+-]+[a-zA-Z]*$/u.test(value)
        )
          parameters.push(key.toUpperCase() + "=" + value);
      }
    }
    statements.push([engineId, ...nodes, tail, ...parameters].join(" "));
    if (symbolId !== canonical || drawnBulk)
      statements.push(
        [
          ".layout_symbol",
          engineId,
          symbolId,
          ...(drawnBulk ? ["bulk"] : []),
        ].join(" "),
      );
  }
  if (!statements.length)
    throw new Error("No supported electrical devices in the selected Document");
  const required = netsRequiringVisibleContact(snapshot.project, document);
  for (const marker of [...profile.ports, ...profile.markers]) {
    const hosts = required.get(marker.net_id);
    if (hosts && !hosts.some((id) => contactNodes.has(names[id]!))) {
      const kind =
        "terminal_id" in marker || marker.interface
          ? "Cell Pin"
          : "power marker";
      throw new Error(
        `No staged device contact for connected ${kind} ${marker.instance_id} on net ${marker.net_id}`,
      );
    }
  }
  for (const id of ["ground", "vdd-port"]) {
    const found = snapshot.markerSymbols[id];
    if (!found) throw new Error(`The native resolver lacks ${id}`);
    const symbol = { ...found.definition, id };
    const landing = found.contact?.landing;
    if (landing)
      symbol.pins = symbol.pins.map((pin) => ({
        ...pin,
        at: landing,
      }));
    profile.definitions[id] = { symbol };
  }
  profile.netlist = [
    "* Layout-only topology; native model parameters are preserved in the output project.",
    ...models.values(),
    ...statements,
    ".end",
    "",
  ].join("\n");
  return structuredClone(profile);
}
