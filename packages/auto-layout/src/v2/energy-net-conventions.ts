import {
  isSchematicAnnotationVisible,
  resolveAnnotationText,
  resolveCommittedDocumentLogicalNets,
} from "@icm/derived";
import { deviceDescriptor } from "@icm/devices";
import {
  flattenRichText,
  type CircuitProject,
  type Instance,
  type SchematicDocument,
} from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import type { NetRoles } from "../net-roles.js";
import { devicePins } from "../placement-connectivity.js";

export const STIMULUS_SOURCE_NAME =
  /^(?:v_?in[pn+-]?|v_?sig|v_?s|v_?rf|v_?ac|v_?os|i_?in[pn+-]?|i_?sig|i_?s|i_?rf|in[pn+-]?)$/iu;
export const BIAS_CONTROL_PORT_NAME =
  /^(?:v_?b(?:ias)?\d*|i_?b(?:ias)?\d*|v_?cont\d*|v_?ctrl\d*|v_?ref\d*|clk\w*|ck\w*|clkb\w*|en\w*|rst\w*|phi\w*|sel\w*|v_?sel\w*)$/iu;
export const OUTPUT_NAME = /^(?:v?o(?:ut)?[pn+-]?|q|qb|qn|y|z)$|^v?out/iu;

export function deviceClassV2(
  instance: Instance,
  resolver: SymbolResolver,
  project:
    | Pick<CircuitProject, "componentDefinitions">
    | undefined = resolver.projectContext,
) {
  return deviceDescriptor(instance.symbolId, project)?.deviceClass;
}

export function isSignalPortV2(instance: Instance): boolean {
  return instance.symbolId === "port" || instance.symbolId === "port-filled";
}

export function electricalNamesV2(
  document: SchematicDocument,
  resolver: SymbolResolver,
  roles: Pick<NetRoles, "pinNet">,
) {
  const byInstance = new Map<string, string[]>();
  const byNet = new Map<string, string[]>();
  const logical = resolveCommittedDocumentLogicalNets(document);
  const add = (map: Map<string, string[]>, id: string, name: unknown) => {
    if (typeof name !== "string" || !name.trim()) return;
    const names = map.get(id) ?? [];
    names.push(name.trim());
    map.set(id, names);
  };
  const addBaseName = (base: string, name: unknown) =>
    add(byNet, logical.byBaseNetId.get(base)?.id ?? base, name);
  for (const inst of document.instances) {
    const legacy =
      "parameters" in inst
        ? (inst.parameters as Record<string, unknown> | undefined)
        : undefined;
    const parameters = inst.netlist?.parameters;
    for (const name of [
      inst.reference,
      parameters?.label,
      parameters?.name,
      legacy?.label,
      legacy?.name,
    ]) {
      add(byInstance, inst.id, name);
    }
  }
  for (const net of logical.byId.values()) add(byNet, net.id, net.name);
  for (const terminal of document.netlist?.terminals ?? [])
    addBaseName(terminal.netId, terminal.name);
  for (const evidence of document.connectivityEvidence) {
    if (evidence.kind === "net-name-hint")
      addBaseName(evidence.netId, evidence.sourceName);
  }
  for (const annotation of document.annotations) {
    if (annotation.kind !== "instance-label" && annotation.kind !== "net-label")
      continue;
    if (
      !isSchematicAnnotationVisible(
        document,
        annotation,
        logical,
        undefined,
        resolver,
      )
    )
      continue;
    const name = flattenRichText(
      resolveAnnotationText(document, annotation, logical),
    );
    if (annotation.anchor.kind === "object")
      add(byInstance, annotation.anchor.objectId, name);
    if (
      annotation.binding?.kind === "instance-reference" ||
      annotation.binding?.kind === "instance-value"
    ) {
      add(byInstance, annotation.binding.instanceId, name);
    }
    const netId =
      annotation.binding?.kind === "net-name"
        ? annotation.binding.netId
        : annotation.netId;
    if (annotation.kind === "net-label" && netId) addBaseName(netId, name);
  }
  for (const port of document.instances.filter(isSignalPortV2)) {
    const net = roles.pinNet(port.id, "P");
    if (net)
      for (const name of byInstance.get(port.id) ?? []) add(byNet, net, name);
  }
  return {
    instanceMatches: (instance: Instance, pattern: RegExp) =>
      (byInstance.get(instance.id) ?? []).some((name) => pattern.test(name)),
    netMatches: (net: string, pattern: RegExp) =>
      (byNet.get(net) ?? []).some((name) => pattern.test(name)),
  };
}

export function netPinOwnersV2(
  devices: readonly Instance[],
  resolver: SymbolResolver,
  roles: Pick<NetRoles, "pinNet">,
) {
  const owners = new Map<
    string,
    { instance: Instance; pin: ReturnType<typeof devicePins>[number] }[]
  >();
  for (const instance of devices) {
    for (const pin of devicePins(instance, resolver)) {
      const net = roles.pinNet(instance.id, pin.name);
      if (!net) continue;
      const onNet = owners.get(net) ?? [];
      onNet.push({ instance, pin });
      owners.set(net, onNet);
    }
  }
  return owners;
}

export function passiveNetLinksV2(
  devices: readonly Instance[],
  resolver: SymbolResolver,
  roles: Pick<NetRoles, "pinNet">,
  classes: readonly string[] = ["resistor", "capacitor", "inductor"],
) {
  const links = new Map<string, Set<string>>();
  for (const instance of devices) {
    if (!classes.includes(deviceClassV2(instance, resolver) ?? "")) continue;
    const pins = devicePins(instance, resolver);
    if (pins.length !== 2) continue;
    const a = roles.pinNet(instance.id, pins[0]!.name);
    const b = roles.pinNet(instance.id, pins[1]!.name);
    if (!a || !b || a === b) continue;
    for (const [from, to] of [
      [a, b],
      [b, a],
    ] as const) {
      const neighbours = links.get(from) ?? new Set();
      neighbours.add(to);
      links.set(from, neighbours);
    }
  }
  return links;
}

export function reachesNetV2(
  start: string,
  links: ReadonlyMap<string, ReadonlySet<string>>,
  matches: (net: string) => boolean,
  stop: (net: string) => boolean,
  throughBridge = false,
): boolean {
  const seen = new Set([start]);
  const queue = [start];
  for (const net of queue) {
    if (stop(net)) continue;
    if ((!throughBridge || net !== start) && matches(net)) return true;
    for (const next of links.get(net) ?? []) {
      if (seen.has(next)) continue;
      seen.add(next);
      queue.push(next);
    }
  }
  return false;
}
