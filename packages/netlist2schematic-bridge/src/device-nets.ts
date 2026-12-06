import {
  isVisibleEndpoint,
  mosBulkKind,
  resolveCommittedDocumentLogicalNets,
} from "@icm/derived";
import { callsIdealOpampBody, instanceBuiltInSubcircuit } from "@icm/devices";
import {
  isPowerMarkerSymbol,
  type CircuitProject,
  type SchematicDocument,
} from "@icm/model";
import {
  analyzeDesignNetlistForAuthoring,
  withNetlistPowerMarkerClaims,
} from "@icm/netlist";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";

export function markerInstanceIds(document: SchematicDocument) {
  const ids = new Set(
    document.netlist?.terminals.flatMap((p) => p.interfaceInstanceIds),
  );
  for (const instance of document.instances)
    if (isPowerMarkerSymbol(instance.symbolId) || instance.symbolId === "vdd")
      ids.add(instance.id);
  return ids;
}

/** For each Base Net needing a visible contact, the conductors that can host it. */
export function netsRequiringVisibleContact(
  project: CircuitProject,
  document: SchematicDocument,
) {
  const { ir, diagnostics } = analyzeDesignNetlistForAuthoring(project, {
    rootDocumentId: document.id,
    format: "spectre",
    groundPin: "pin",
  });
  const cell = ir?.cells.find((c) => c.id === document.id);
  if (!cell)
    throw new Error(
      `Cannot analyze device nets for Document ${document.id}: ${diagnostics[0]?.message ?? "No netlist Cell"}`,
    );
  const instances = new Map(document.instances.map((i) => [i.id, i]));
  const resolver = createProjectSymbolResolver(project, builtInSymbols);
  const visible = (instanceId: string, pinName: string) =>
    isVisibleEndpoint(document, resolver, {
      kind: "terminal",
      instanceId,
      pinName,
    });
  const required = new Set<string>();
  for (const device of cell.instances) {
    const source = instances.get(device.id);
    const block = source && instanceBuiltInSubcircuit(project, source);
    const supplyPorts =
      block && device.target && callsIdealOpampBody(block, device.target)
        ? block.ports
        : [];
    for (const node of device.nodes) {
      const supply = supplyPorts.find(
        (port) => port.name === node.pinName,
      )?.supply;
      const pin = supply ?? node.canvasPinName ?? node.pinName;
      const body =
        pin === "B" &&
        (device.deviceClass === "mos" || (source && mosBulkKind(source)));
      // A hidden body or native supply is handled separately by the native
      // layout. Other exported uses include switch phases and VCCS control nets.
      if ((supply || body) && !visible(device.id, pin)) continue;
      required.add(node.netName);
    }
  }
  // The exporter names logical conductors after recovering legacy marker
  // claims. Its IR net IDs are the representatives of those same groups.
  const { byId, byBaseNetId } = resolveCommittedDocumentLogicalNets(
    withNetlistPowerMarkerClaims(document, project),
  );
  const hosts = new Map<string, readonly string[]>();
  const requireGroup = (ids: readonly string[]) => {
    for (const id of ids) hosts.set(id, ids);
  };
  for (const { id, name } of cell.nets) {
    const group = byId.get(id);
    if (group && required.has(name)) requireGroup(group.baseNetIds);
  }

  const markers = markerInstanceIds(document);
  for (const net of document.nets) {
    if (
      net.terminals.some(
        (t) => !markers.has(t.instanceId) && visible(t.instanceId, t.pinName),
      )
    )
      requireGroup(byBaseNetId.get(net.id)?.baseNetIds ?? [net.id]);
  }
  // Interfaces wired directly to one another need a host on that Base Net.
  for (const net of document.nets) {
    if (net.terminals.filter((t) => markers.has(t.instanceId)).length > 1)
      hosts.set(net.id, [net.id]);
  }
  return hosts;
}
