import { resolveCommittedDocumentLogicalNets } from "@icm/derived";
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
  const used = new Set(
    cell.instances.flatMap((i) => i.nodes.map((node) => node.netName)),
  );
  // The exporter names logical conductors after recovering legacy marker
  // claims. Its IR net IDs are the representatives of those same groups.
  const { byId } = resolveCommittedDocumentLogicalNets(
    withNetlistPowerMarkerClaims(document, project),
  );
  const byBaseNetId = new Map<
    string,
    { baseNetIds: readonly string[]; usedByDevice: boolean }
  >();
  for (const { id, name } of cell.nets) {
    const group = byId.get(id);
    if (!group) continue; // Netlist-generated nodes have no native conductor.
    const net = { baseNetIds: group.baseNetIds, usedByDevice: used.has(name) };
    for (const baseId of group.baseNetIds) byBaseNetId.set(baseId, net);
  }
  return byBaseNetId;
}
