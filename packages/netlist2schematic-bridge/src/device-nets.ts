import { mosBulkKind, resolveCommittedDocumentLogicalNets } from "@icm/derived";
import { callsIdealOpampBody, instanceBuiltInSubcircuit } from "@icm/devices";
import type { CircuitProject, SchematicDocument } from "@icm/model";
import {
  analyzeDesignNetlistForAuthoring,
  withNetlistPowerMarkerClaims,
} from "@icm/netlist";

/** Exported conductors indexed by native Base Net for the selected Cell. */
export function exportedDeviceNets(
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
  // A MOS body or native op-amp supply can be assigned by the exporter
  // without a terminal on the drawing. Exempt only that use of the net.
  const instances = new Map(document.instances.map((i) => [i.id, i]));
  const memberships = new Set(
    document.nets.flatMap((n) =>
      n.terminals.map((t) => JSON.stringify([t.instanceId, t.pinName])),
    ),
  );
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
      const body = pin === "B" && source && mosBulkKind(source);
      if (
        (supply || body) &&
        !memberships.has(JSON.stringify([device.id, pin]))
      )
        continue;
      required.add(node.netName);
    }
  }
  // The exporter names logical conductors after recovering legacy marker
  // claims. Its IR net IDs are the representatives of those same groups.
  const { byId } = resolveCommittedDocumentLogicalNets(
    withNetlistPowerMarkerClaims(document, project),
  );
  const byBaseNetId = new Map<
    string,
    { baseNetIds: readonly string[]; requiresContact: boolean }
  >();
  for (const { id, name } of cell.nets) {
    const group = byId.get(id);
    if (!group) continue; // Netlist-generated nodes have no native conductor.
    const net = {
      baseNetIds: group.baseNetIds,
      requiresContact: required.has(name),
    };
    for (const baseId of group.baseNetIds) byBaseNetId.set(baseId, net);
  }
  return byBaseNetId;
}
