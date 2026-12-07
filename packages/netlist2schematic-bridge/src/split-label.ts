import { isMosBulkTerminal, resolveEndpointConnection } from "@icm/derived";
import {
  instanceBuiltInSubcircuit,
  resolveReviewedExternalBinding,
} from "@icm/devices";
import {
  circuitComponentTerminals,
  foldNetName,
  type Instance,
  type Point,
  type SchematicDocument,
} from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import type { SchematicEdit } from "@icm/edit-engine";
import type { Snapshot } from "./snapshot.js";
import type { Profile } from "./profile.js";

function hasHiddenBinding(
  snapshot: Snapshot,
  doc: SchematicDocument,
  instance: Instance,
  pinName: string,
  netId: string,
) {
  if (snapshot.symbols[instance.id]?.pins.some((pin) => pin.name === pinName))
    return false;
  if (
    isMosBulkTerminal(doc, {
      kind: "terminal",
      instanceId: instance.id,
      pinName,
    })
  )
    return instance.mosBulkBinding?.netId === netId;
  const binding = instance.netlist?.binding;
  const project = snapshot.project;
  if (binding?.kind !== "external-subcircuit")
    return (
      instanceBuiltInSubcircuit(project, instance)?.ports.some(
        (p) => p.supply === pinName,
      ) === true
    );
  const definition = project.externalSubcircuitDefinitions?.find(
    (d) => d.id === binding.definitionId,
  );
  if (!definition) return false;
  const component = project.componentDefinitions?.find(
    (d) => d.symbol.id === instance.symbolId,
  );
  const terminals = component?.circuitBinding
    ? circuitComponentTerminals(component, definition)
    : !definition.implementation &&
      resolveReviewedExternalBinding(
        definition.name,
        definition.terminals.map((t) => t.name),
        instance.symbolId,
      )?.terminals;
  return (
    !!terminals &&
    terminals.some((t) => t.pinName === pinName && t.interaction === "property")
  );
}

export type SplitLabelHost = {
  objectId: string;
  pinName?: string;
  origin: Point;
  tip: Point;
};

// Called only for pieces without a staged device contact. The source routes
// and junctions are removed, so only the replacement stubs can carry a label.
export function splitLabelFallback(
  snapshot: Snapshot,
  doc: SchematicDocument,
  profile: Profile,
  resolver: SymbolResolver,
  netId: string,
  name: string,
  scope: string,
  edits: SchematicEdit[],
  placed: ReadonlyMap<string, NonNullable<Instance["placement"]>>,
): SplitLabelHost | undefined {
  for (const marker of [...profile.markers, ...profile.ports]) {
    if (marker.net_id !== netId) continue;
    const id = marker.instance_id;
    const instance = doc.instances.find((i) => i.id === id);
    const placement = placed.get(id) ?? instance?.placement;
    if (!instance || !placement) continue;
    if (
      doc.connectivityEvidence.some(
        (e) =>
          e.kind === "name-claim" &&
          e.netId === netId &&
          e.owner.kind === "power-marker" &&
          e.owner.objectId === id &&
          e.scope === scope &&
          foldNetName(e.name) === foldNetName(name),
      )
    )
      return;
    const point = resolveEndpointConnection(
      { ...doc, instances: [{ ...instance, placement }] },
      resolver,
      { kind: "terminal", instanceId: id, pinName: marker.pin },
    );
    if (point)
      return {
        objectId: id,
        pinName: marker.pin,
        origin: placement.position,
        tip: point.contactPoint,
      };
  }
  for (const edit of edits)
    if (edit.kind === "add_junction" && edit.netId === netId)
      return {
        objectId: edit.junctionId,
        origin: edit.position,
        tip: edit.position,
      };
  const net = doc.nets.find((n) => n.id === netId);
  if (
    net?.terminals.length &&
    net.terminals.every((t) => {
      const instance = doc.instances.find((i) => i.id === t.instanceId);
      return (
        instance && hasHiddenBinding(snapshot, doc, instance, t.pinName, netId)
      );
    })
  )
    return;
  throw new Error("No visible device contact for split net label: " + netId);
}
