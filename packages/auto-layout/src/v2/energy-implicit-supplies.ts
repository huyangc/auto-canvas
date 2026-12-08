import {
  drawnSupplyNet,
  drawsSupply,
  libraryPartRetarget,
  mosBulkKind,
  resolveCommittedDocumentLogicalNets,
  resolveMosBulkConnection,
} from "@icm/derived";
import {
  bindsExternalByPartPins,
  bindsProjectCell,
  deviceDescriptor,
  drawnSwitchControl,
  matchGateCellPins,
  matchGateExternalPins,
  ADDER_TARGET,
  IDEAL_COMPARATOR_TARGET,
  adderBodyFor,
  adderBodySigns,
  adderInputSigns,
  boundPartParameters,
  builtInModelContract,
  callsIdealComparatorBody,
  idealComparatorBodyFor,
  idealComparatorModelTarget,
  idealComparatorReadsSupply,
  instanceBuiltInSubcircuit,
  isIdealComparatorBody,
  isIdealOpampBody,
  isLibraryPart,
  libraryPartBinding,
  resolveReviewedExternalBinding,
  type BuiltInSubcircuitDescriptor,
  type InputSign,
} from "@icm/devices";
import {
  deriveStableId,
  foldNetName,
  projectScalarCellInterface,
  spellGreekLetters,
  type CircuitProject,
  type ConnectivityEvidence,
  type Instance,
  type Net,
  type SchematicDocument,
} from "@icm/model";
import type { SymbolResolverProjectContext } from "@icm/symbols";

interface ImplicitSupplyOptions {
  format: "spice" | "spectre";
  rootDocumentId: string;
  rootAsTopLevel: boolean;
  groundPin: "pin" | "global";
}

export type ExportFormat = "spice" | "spectre";
export type NamingProfile = "native" | "cadence-bang";
export type PortCaseMode = "none" | "upper" | "lower";

const GROUND_PORT_NAME = "VSS";
const NGSPICE_TOKEN = /^[A-Za-z0-9_!+./:$-]+$/u;
const NGSPICE_BUS_BRACKET = /[<>[\]]/gu;
const SPECTRE_PLAIN_TOKEN = /^[A-Za-z0-9_!]+$/u;
const SPECTRE_ESCAPABLE = new Set([
  "+",
  "-",
  ".",
  "/",
  ":",
  "<",
  ">",
  "[",
  "]",
]);
const SPECTRE_RESERVED = new Set([
  "ends",
  "global",
  "parameters",
  "simulator",
  "subckt",
]);

function asciiFullWidth(name: string): string {
  return name.replace(/[！-～]/gu, (ch) =>
    String.fromCharCode(ch.charCodeAt(0) - 0xfee0),
  );
}

function profileSpelling(
  name: string,
  scope: "local" | "global",
  profile: NamingProfile,
): string {
  if (
    profile !== "cadence-bang" ||
    scope !== "global" ||
    name === "0" ||
    name.endsWith("!")
  ) {
    return name;
  }
  return `${name}!`;
}

export function encodeNetName(
  name: string,
  scope: "local" | "global",
  format: ExportFormat,
  profile: NamingProfile,
): { ok: true; token: string; collisionKey: string } | { ok: false } {
  const spelling = profileSpelling(
    spellGreekLetters(asciiFullWidth(name.trim())),
    scope,
    profile,
  );
  if (!spelling) return { ok: false };
  if (spelling === "0") return { ok: true, token: "0", collisionKey: "0" };
  if (format === "spice") {
    const token = spelling.replace(NGSPICE_BUS_BRACKET, "_");
    if (!NGSPICE_TOKEN.test(token)) return { ok: false };
    return { ok: true, token, collisionKey: token.toLowerCase() };
  }
  if (SPECTRE_RESERVED.has(spelling.toLowerCase())) return { ok: false };
  if (SPECTRE_PLAIN_TOKEN.test(spelling)) {
    return { ok: true, token: spelling, collisionKey: spelling };
  }
  let token = "";
  for (const ch of spelling) {
    if (/[A-Za-z0-9_!]/u.test(ch)) {
      token += ch;
    } else if (SPECTRE_ESCAPABLE.has(ch)) {
      token += `\\${ch}`;
    } else {
      return { ok: false };
    }
  }
  return { ok: true, token, collisionKey: token };
}

export function netCollisionKey(name: string, format: ExportFormat): string {
  return format === "spice" ? name.toLowerCase() : name;
}

export function spellPortCase(name: string, portCase: PortCaseMode): string {
  if (portCase === "none") return name;
  const overbar = name.length > 4 && name.endsWith("_bar");
  const body = overbar ? name.slice(0, -4) : name;
  return (
    (portCase === "upper" ? body.toUpperCase() : body.toLowerCase()) +
    (overbar ? "_bar" : "")
  );
}

export function withPowerMarkerClaims(
  document: SchematicDocument,
  project?: Pick<CircuitProject, "componentDefinitions">,
): SchematicDocument {
  const logicalNets = resolveCommittedDocumentLogicalNets(document);
  const claimedMarkers = new Set(
    document.connectivityEvidence.flatMap((evidence) =>
      evidence.kind === "name-claim" && evidence.owner.kind === "power-marker"
        ? [evidence.owner.objectId]
        : [],
    ),
  );
  const additions: ConnectivityEvidence[] = [];
  for (const instance of document.instances) {
    const ground = instance.symbolId === "ground";
    if (
      (!ground && instance.symbolId !== "vdd-port") ||
      claimedMarkers.has(instance.id)
    ) {
      continue;
    }
    const pinName = deviceDescriptor(instance.symbolId, project)?.pinOrder[0];
    if (!pinName) continue;
    const nets = document.nets.filter((net) =>
      net.terminals.some(
        (terminal) =>
          terminal.instanceId === instance.id && terminal.pinName === pinName,
      ),
    );
    if (nets.length !== 1) continue;
    const logicalNet = logicalNets.byBaseNetId.get(nets[0]!.id);
    if (
      !logicalNet ||
      logicalNet.name ||
      logicalNet.powerDomain !== "none" ||
      logicalNet.conflicts.length > 0
    ) {
      continue;
    }
    additions.push({
      id: deriveStableId(
        "connectivity-evidence",
        "netlist-power-marker",
        document.id,
        instance.id,
      ),
      kind: "name-claim",
      netId: nets[0]!.id,
      name: ground ? "0" : "VDD",
      scope: "global",
      powerDomain: ground ? "ground" : "vdd",
      owner: { kind: "power-marker", objectId: instance.id },
    });
  }
  return additions.length === 0
    ? document
    : {
        ...document,
        connectivityEvidence: [...document.connectivityEvidence, ...additions],
      };
}

export function groundPinNameForDocument(document: SchematicDocument): string {
  const names = new Map<string, string>();
  const logical = resolveCommittedDocumentLogicalNets(document);
  const isGround = (name: string | undefined) =>
    name !== undefined && foldNetName(name) === foldNetName("0");
  for (const group of logical.groups) {
    if (group.name && !isGround(group.name)) {
      names.set(foldNetName(group.name), group.name);
    }
  }
  for (const terminal of document.netlist?.terminals ?? []) {
    names.set(foldNetName(terminal.name), terminal.name);
  }
  const pinned = new Set(
    (document.netlist?.terminals ?? []).map(
      (terminal) => logical.byBaseNetId.get(terminal.netId)?.id,
    ),
  );
  for (const evidence of document.connectivityEvidence) {
    if (evidence.kind !== "net-name-hint") continue;
    const group = logical.byBaseNetId.get(evidence.netId);
    if (group?.name || pinned.has(group?.id)) continue;
    if (!names.has(foldNetName(evidence.sourceName))) {
      names.set(foldNetName(evidence.sourceName), evidence.sourceName);
    }
  }
  if (!names.has(foldNetName(GROUND_PORT_NAME))) return GROUND_PORT_NAME;
  for (let index = 1; ; index += 1) {
    const candidate = index === 1 ? "GND" : `GND__${index}`;
    if (!names.has(foldNetName(candidate))) return candidate;
  }
}

export function cellReachesGround(
  docId: string,
  documentsById: ReadonlyMap<string, SchematicDocument>,
  project?: Pick<CircuitProject, "componentDefinitions">,
  seen: Set<string> = new Set(),
): boolean {
  if (seen.has(docId)) return false;
  seen.add(docId);
  const document = documentsById.get(docId);
  if (!document) return false;
  const logical = resolveCommittedDocumentLogicalNets(document);
  if (logical.groups.some((group) => group.powerDomain === "ground")) {
    return true;
  }
  if (
    document.instances.some((instance) => {
      const desc = deviceDescriptor(instance.symbolId, project);
      return desc ? drawnSwitchControl(desc) !== null : false;
    })
  ) {
    return true;
  }
  return document.instances.some((instance) => {
    const binding = instance.netlist?.binding;
    if (binding?.kind !== "subcircuit") return false;
    const child = documentsById.get(binding.childDocumentId);
    if (!child) return false;
    return addsGroundPin(child.id, documentsById, project, seen);
  });
}

export function addsGroundPin(
  docId: string,
  documentsById: ReadonlyMap<string, SchematicDocument>,
  project?: Pick<CircuitProject, "componentDefinitions">,
  seen: Set<string> = new Set(),
): boolean {
  if (!cellReachesGround(docId, documentsById, project, seen)) return false;
  const document = documentsById.get(docId);
  if (!document) return false;
  const logical = resolveCommittedDocumentLogicalNets(document);
  return !(document.netlist?.terminals ?? []).some((terminal) => {
    const name = logical.byBaseNetId.get(terminal.netId)?.name;
    return name !== undefined && foldNetName(name) === foldNetName("0");
  });
}

export function projectInstanceUsesDrawnPhase(
  project: SymbolResolverProjectContext,
  instance: Instance,
): boolean {
  if (instanceBuiltInSubcircuit(project, instance)) {
    return false;
  }
  const binding = instance.netlist?.binding;
  if (binding?.kind === "subcircuit") {
    const child = project.documents.find(
      (d) => d.id === binding.childDocumentId,
    );
    if (!child?.netlist || !bindsProjectCell(instance.symbolId)) {
      return false;
    }
    return Boolean(
      matchGateCellPins(instance.symbolId, {
        name: child.netlist.name,
        portNames: projectScalarCellInterface(child.netlist).ports.map(
          (p) => p.name,
        ),
      })?.pins.some((p) => Boolean(p.clock)),
    );
  }
  if (binding?.kind === "external-subcircuit") {
    const definition = project.externalSubcircuitDefinitions?.find(
      (d) => d.id === binding.definitionId,
    );
    const component = project.componentDefinitions?.find(
      (c) => c.symbol.id === instance.symbolId,
    );
    if (!definition || component?.circuitBinding) {
      return false;
    }
    const reviewed = definition.implementation
      ? undefined
      : resolveReviewedExternalBinding(
          definition.name,
          definition.terminals.map((t) => t.name),
          instance.symbolId,
        );
    if (reviewed) {
      return false;
    }
    if (
      bindsExternalByPartPins(
        { componentDefinitions: component ? [component] : [] },
        instance.symbolId,
      )
    ) {
      return Boolean(
        matchGateExternalPins(instance.symbolId, definition)?.pins.some((p) =>
          Boolean(p.clock),
        ),
      );
    }
    return false;
  }
  const descriptor = deviceDescriptor(instance.symbolId, project);
  const ctrl = descriptor ? drawnSwitchControl(descriptor) : null;
  return ctrl === "phase" || ctrl === "chopper";
}

export function reachableDocumentIds(
  documentsById: ReadonlyMap<string, SchematicDocument>,
  rootId: string,
): string[] {
  const ordered: string[] = [];
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (docId: string) => {
    if (visiting.has(docId) || visited.has(docId)) return;
    const doc = documentsById.get(docId);
    if (!doc) return;
    visiting.add(docId);
    const children = doc.instances
      .filter((inst) => inst.netlist?.binding?.kind === "subcircuit")
      .sort((a, b) => a.id.localeCompare(b.id));
    for (const inst of children) {
      const binding = inst.netlist?.binding;
      if (binding?.kind === "subcircuit") visit(binding.childDocumentId);
    }
    visiting.delete(docId);
    visited.add(docId);
    ordered.push(docId);
  };
  visit(rootId);
  return ordered;
}

export function implicitSupplyNetId(
  documentId: string,
  supply: "VDD" | "0",
): string {
  return deriveStableId("netlist-default-supply", documentId, supply);
}

function builtInBlockCallTarget(
  instance: SchematicDocument["instances"][number],
  descriptor: BuiltInSubcircuitDescriptor,
): string {
  const binding = instance.netlist?.binding;
  const target =
    binding?.kind === "unresolved-subcircuit" &&
    typeof binding.name === "string"
      ? binding.name
      : descriptor.target;
  if (callsIdealComparatorBody(descriptor, target)) {
    return idealComparatorBodyFor(
      instance.netlist?.parameters,
      idealComparatorModelTarget(target),
    );
  }
  if (
    descriptor.target !== ADDER_TARGET ||
    target.toLowerCase() !== ADDER_TARGET
  ) {
    return target;
  }
  const signs = adderInputSigns(instance.netlist?.parameters).map(
    (input) => input.sign,
  );
  if (!signs.every((sign): sign is InputSign => sign !== null)) return target;
  const body = adderBodyFor(signs);
  return body === ADDER_TARGET ? target : body;
}

function bodySupplies(
  target: string,
  format: "spice" | "spectre",
): readonly ("VDD" | "VSS")[] {
  if (
    isIdealComparatorBody(target) &&
    (target !== IDEAL_COMPARATOR_TARGET || format === "spice")
  ) {
    return idealComparatorReadsSupply(target) ? ["VDD"] : [];
  }
  if (isIdealOpampBody(target)) return [];
  if (builtInModelContract(target)?.family === "passive") return [];
  const linearName = adderBodySigns(target) ? ADDER_TARGET : target;
  const isLinear = builtInModelContract(linearName)?.family === "linear";
  return isLinear ||
    (format === "spice" &&
      (target === "multiplier" || target === IDEAL_COMPARATOR_TARGET))
    ? []
    : ["VDD", "VSS"];
}

function blockSuppliesToDefault(
  source: CircuitProject,
  options: ImplicitSupplyOptions,
): {
  documentId: string;
  instanceId: string;
  supply: "VDD" | "VSS";
  reads: readonly ("VDD" | "VSS")[];
}[] {
  return source.documents.flatMap((document) => {
    let logical:
      ReturnType<typeof resolveCommittedDocumentLogicalNets> | undefined;
    const drawn = new Map<"vdd" | "ground", boolean>();
    const domainDrawn = (domain: "vdd" | "ground") => {
      logical ??= resolveCommittedDocumentLogicalNets(document);
      if (!drawn.has(domain)) {
        drawn.set(domain, drawsSupply(document, domain, logical));
      }
      return drawn.get(domain)!;
    };
    return document.instances.flatMap((instance) => {
      const descriptor = instanceBuiltInSubcircuit(source, instance);
      if (!descriptor) return [];
      const reads = isLibraryPart(source, instance.symbolId)
        ? bodySupplies(
            builtInBlockCallTarget(instance, descriptor),
            options.format,
          )
        : (["VDD", "VSS"] as const);
      return descriptor.ports.flatMap((port) => {
        const supply = port.supply;
        if (!supply || !reads.includes(supply)) return [];
        const bound = document.nets.some((net) =>
          net.terminals.some(
            (pin) => pin.instanceId === instance.id && pin.pinName === supply,
          ),
        );
        if (bound || domainDrawn(supply === "VDD" ? "vdd" : "ground")) {
          return [];
        }
        return [
          { documentId: document.id, instanceId: instance.id, supply, reads },
        ];
      });
    });
  });
}

function boundGateRails(
  source: CircuitProject,
  instance: SchematicDocument["instances"][number],
): readonly ("VDD" | "VSS")[] {
  const binding = instance.netlist?.binding;
  const bound = libraryPartBinding(source, instance);
  if (bound || binding?.kind === "subcircuit") {
    return (
      bound?.match.pins.flatMap((pin) => (pin.supply ? [pin.supply] : [])) ?? []
    );
  }
  if (binding?.kind !== "external-subcircuit") return [];
  const definition = source.externalSubcircuitDefinitions.find(
    (candidate) => candidate.id === binding.definitionId,
  );
  if (!definition || definition.implementation) return [];
  const reviewed = resolveReviewedExternalBinding(
    definition.name,
    definition.terminals.map((terminal) => terminal.name),
    instance.symbolId,
  );
  return (
    reviewed?.terminals.flatMap((terminal) =>
      terminal.supply ? [terminal.supply] : [],
    ) ?? []
  );
}

function boundGateSuppliesToDefault(source: CircuitProject): {
  documentId: string;
  instanceId: string;
  supply: "VDD" | "VSS";
}[] {
  return source.documents.flatMap((document) => {
    let logical:
      ReturnType<typeof resolveCommittedDocumentLogicalNets> | undefined;
    const domainDrawn = (supply: "VDD" | "VSS") =>
      drawsSupply(
        document,
        supply === "VDD" ? "vdd" : "ground",
        (logical ??= resolveCommittedDocumentLogicalNets(document)),
      );
    return document.instances.flatMap((instance) => {
      const rails = new Set(boundGateRails(source, instance));
      return [...rails].flatMap((supply) =>
        document.nets.some((net) =>
          net.terminals.some(
            (pin) => pin.instanceId === instance.id && pin.pinName === supply,
          ),
        ) || domainDrawn(supply)
          ? []
          : [{ documentId: document.id, instanceId: instance.id, supply }],
      );
    });
  });
}

export function withRetargetBindings(project: CircuitProject): CircuitProject {
  let changed = false;
  const documents = project.documents.map((document) => {
    let instances = document.instances;
    document.instances.forEach((instance, index) => {
      const retarget = libraryPartRetarget(project, instance);
      if (!retarget) return;
      if (instances === document.instances) instances = [...instances];
      instances[index] = {
        ...instance,
        netlist: {
          ...instance.netlist,
          binding: retarget.binding,
          parameters: boundPartParameters(
            instance.netlist?.parameters ?? {},
            retarget.formalParameters,
          ),
        },
      };
      changed = true;
    });
    return instances === document.instances
      ? document
      : { ...document, instances };
  });
  return changed ? { ...project, documents } : project;
}

export function withImplicitMosSupplies(
  source: CircuitProject,
  options: ImplicitSupplyOptions,
): {
  project: CircuitProject;
  implicitTerminalTagsByDoc: Map<string, Map<string, string[]>>;
} {
  const blockSupplies = blockSuppliesToDefault(source, options);
  const cellRails = boundGateSuppliesToDefault(source);
  const missing = source.documents.flatMap((document) => {
    const logical = resolveCommittedDocumentLogicalNets(document);
    return document.instances.flatMap((instance) =>
      mosBulkKind(instance) &&
      resolveMosBulkConnection(document, instance, logical)?.status ===
        "unresolved"
        ? [{ documentId: document.id, instanceId: instance.id }]
        : [],
    );
  });
  const implicitTerminalTagsByDoc = new Map<string, Map<string, string[]>>();
  const recordImplicitPin = (
    documentId: string,
    netId: string,
    tag: string,
  ) => {
    let byNet = implicitTerminalTagsByDoc.get(documentId);
    if (!byNet) {
      byNet = new Map();
      implicitTerminalTagsByDoc.set(documentId, byNet);
    }
    const list = byNet.get(netId) ?? [];
    if (!list.includes(tag)) list.push(tag);
    byNet.set(netId, list);
  };
  if (!missing.length && !blockSupplies.length && !cellRails.length) {
    return { project: source, implicitTerminalTagsByDoc };
  }

  const project = structuredClone(source);
  const addedVddPorts = new Set<string>();
  const supplies = new Map<string, { nmos?: Net; pmos?: Net }>();

  function supply(document: SchematicDocument, positive: boolean): Net {
    const logical = resolveCommittedDocumentLogicalNets(document);
    const drawn = drawnSupplyNet(
      document,
      positive ? "vdd" : "ground",
      logical,
    );
    if (drawn) return drawn;
    const name = positive ? "VDD" : "0";
    const named = logical.groups.filter(
      (group) => group.name?.toUpperCase() === (positive ? "VDD" : "VSS"),
    );
    if (named.length === 1 && !named[0]!.conflicts.length) {
      return document.nets.find((net) =>
        named[0]!.baseNetIds.includes(net.id),
      )!;
    }
    const netId = implicitSupplyNetId(document.id, name);
    const ownerId = deriveStableId(
      "netlist-default-supply-owner",
      document.id,
      name,
    );
    const net: Net = {
      id: netId,
      terminals: [{ instanceId: ownerId, pinName: positive ? "P" : "0" }],
    };
    document.nets.push(net);
    document.instances.push({
      id: ownerId,
      symbolId: positive ? "vdd-port" : "ground",
      placement: null,
    });
    const formal =
      positive &&
      options.groundPin === "pin" &&
      !(options.rootAsTopLevel && document.id === options.rootDocumentId) &&
      document.netlist;
    if (formal) {
      formal.terminals.unshift({
        id: `${ownerId}-port`,
        name,
        netId,
        direction: "inout",
        interfaceInstanceIds: [ownerId],
      });
      addedVddPorts.add(document.id);
    } else {
      document.connectivityEvidence.push({
        id: `${ownerId}-claim`,
        kind: "name-claim",
        netId,
        name,
        scope: "global",
        powerDomain: positive ? "vdd" : "ground",
        owner: { kind: "power-marker", objectId: ownerId },
      });
    }
    recordImplicitPin(document.id, netId, `implicit-supply:${name}`);
    return net;
  }

  function defaultSupply(document: SchematicDocument, positive: boolean): Net {
    let result = supplies.get(document.id);
    if (!result) supplies.set(document.id, (result = {}));
    return positive
      ? (result.pmos ??= supply(document, true))
      : (result.nmos ??= supply(document, false));
  }

  function defaults(document: SchematicDocument) {
    return {
      pmos: defaultSupply(document, true),
      nmos: defaultSupply(document, false),
    };
  }

  for (const item of missing) {
    const document = project.documents.find((d) => d.id === item.documentId)!;
    const instance = document.instances.find((i) => i.id === item.instanceId)!;
    const kind = mosBulkKind(instance)!;
    const configuredId =
      kind === "nmos"
        ? document.mosBulkDefaults?.nmosNetId
        : document.mosBulkDefaults?.pmosNetId;
    const configured = document.nets.find(
      (candidate) => candidate.id === configuredId,
    );
    const net = configured ?? defaults(document)[kind];
    for (const candidate of document.nets) {
      candidate.terminals = candidate.terminals.filter(
        (pin) => pin.instanceId !== instance.id || pin.pinName !== "B",
      );
    }
    net.terminals.push({ instanceId: instance.id, pinName: "B" });
    recordImplicitPin(document.id, net.id, `bulk:${instance.id}:B`);
  }
  for (const item of blockSupplies) {
    const document = project.documents.find((d) => d.id === item.documentId)!;
    for (const read of item.reads) defaultSupply(document, read === "VDD");
    const targetNet = defaultSupply(document, item.supply === "VDD");
    targetNet.terminals.push({
      instanceId: item.instanceId,
      pinName: item.supply,
    });
    recordImplicitPin(
      document.id,
      targetNet.id,
      `block:${item.instanceId}:${item.supply}`,
    );
  }
  for (const item of cellRails) {
    const document = project.documents.find((d) => d.id === item.documentId)!;
    const targetNet = defaultSupply(document, item.supply === "VDD");
    targetNet.terminals.push({
      instanceId: item.instanceId,
      pinName: item.supply,
    });
    recordImplicitPin(
      document.id,
      targetNet.id,
      `gate:${item.instanceId}:${item.supply}`,
    );
  }

  let changed = true;
  while (changed) {
    changed = false;
    for (const document of project.documents) {
      for (const instance of [...document.instances]) {
        const binding = instance.netlist?.binding;
        if (binding?.kind !== "subcircuit") continue;
        const child = supplies.get(binding.childDocumentId);
        if (!child) continue;
        const caller = supplies.get(document.id);
        if ((child.pmos && !caller?.pmos) || (child.nmos && !caller?.nmos)) {
          if (child.pmos) defaultSupply(document, true);
          if (child.nmos) defaultSupply(document, false);
          changed = true;
        }
        if (!addedVddPorts.has(binding.childDocumentId)) continue;
        if (
          document.nets.some((net) =>
            net.terminals.some(
              (pin) => pin.instanceId === instance.id && pin.pinName === "VDD",
            ),
          )
        ) {
          continue;
        }
        const targetNet = defaultSupply(document, true);
        targetNet.terminals.push({
          instanceId: instance.id,
          pinName: "VDD",
        });
        recordImplicitPin(document.id, targetNet.id, `sub-vdd:${instance.id}`);
        changed = true;
      }
    }
  }

  return { project, implicitTerminalTagsByDoc };
}
