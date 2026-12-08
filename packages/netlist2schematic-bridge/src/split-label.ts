import {
  deriveElectricalTopologyProjection,
  endpointKey,
  isMosBulkTerminal,
  isVisibleEndpoint,
  resolveAnnotationName,
  resolveEndpointConnection,
  resolveNetLabelBinding,
} from "@icm/derived";
import {
  instanceBuiltInSubcircuit,
  resolveReviewedExternalBinding,
} from "@icm/devices";
import {
  circuitComponentTerminals,
  foldNetName,
  type CircuitProject,
  type Net,
  type Instance,
  type Point,
  type SchematicDocument,
} from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import type { SchematicEdit } from "@icm/edit-engine";
import type { Profile } from "./profile.js";

function hasHiddenBinding(
  project: CircuitProject,
  doc: SchematicDocument,
  instance: Instance,
  pinName: string,
  netId: string,
) {
  if (
    isMosBulkTerminal(doc, {
      kind: "terminal",
      instanceId: instance.id,
      pinName,
    })
  )
    return instance.mosBulkBinding?.netId === netId;
  const binding = instance.netlist?.binding;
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

export function hasOnlyBoundHiddenTerminals(
  project: CircuitProject,
  doc: SchematicDocument,
  resolver: SymbolResolver,
  net: Net,
): boolean {
  return (
    net.terminals.length > 0 &&
    net.terminals.every((t) => {
      if (isVisibleEndpoint(doc, resolver, { kind: "terminal", ...t }))
        return false;
      const instance = doc.instances.find((i) => i.id === t.instanceId);
      return (
        !!instance &&
        hasHiddenBinding(project, doc, instance, t.pinName, net.id)
      );
    })
  );
}

export type SplitLabelHost = {
  objectId: string;
  pinName?: string;
  origin: Point;
  tip: Point;
};

export function visibleNamingLabelBinding(
  doc: SchematicDocument,
  resolver: SymbolResolver,
  id: string,
  netId: string,
  name: string,
) {
  const label = doc.annotations.find((a) => a.id === id);
  if (
    !label ||
    label.visible === false ||
    label.netId !== netId ||
    foldNetName(resolveAnnotationName(doc, label)) !== foldNetName(name)
  )
    return;
  return resolveNetLabelBinding(doc, resolver, label);
}

export function markerHasNamingOwner(
  doc: SchematicDocument,
  resolver: SymbolResolver,
  netId: string,
  name: string,
  marker: Net["terminals"][number],
  plannedDocument: () => SchematicDocument | undefined,
  claims = doc.connectivityEvidence,
) {
  // Either scope names this conductor. A label's binding can move when
  // the transaction replaces routes and partitions the source Base Net.
  return claims.some((claim) => {
    if (
      claim.kind !== "name-claim" ||
      claim.netId !== netId ||
      foldNetName(claim.name) !== foldNetName(name)
    )
      return false;
    const owner = claim.owner;
    if (owner.kind === "power-marker" && owner.objectId === marker.instanceId)
      return true;
    if (owner.kind !== "power-marker" && owner.kind !== "net-label")
      return false;
    const labelId =
      owner.kind === "net-label" ? owner.annotationId : owner.objectId;
    if (!doc.annotations.some((a) => a.id === labelId)) return false;
    const planned = plannedDocument();
    const savedClaim = planned?.connectivityEvidence.find(
      (e) => e.id === claim.id,
    );
    if (!planned || savedClaim?.kind !== "name-claim") return false;
    const binding = visibleNamingLabelBinding(
      planned,
      resolver,
      labelId,
      savedClaim.netId,
      name,
    );
    if (!binding) return false;
    const { endpointToPhysicalComponent } = deriveElectricalTopologyProjection(
      planned,
      resolver,
    );
    const component = endpointToPhysicalComponent.get(
      endpointKey(binding.endpoint),
    );
    return (
      component !== undefined &&
      component ===
        endpointToPhysicalComponent.get(
          endpointKey({ kind: "terminal", ...marker }),
        )
    );
  });
}

// Called only for pieces without a staged device contact. The source routes
// and junctions are removed, so only the replacement stubs can carry a label.
export function splitLabelFallback(
  project: CircuitProject,
  doc: SchematicDocument,
  profile: Profile,
  resolver: SymbolResolver,
  netId: string,
  name: string,
  edits: SchematicEdit[],
  placed: ReadonlyMap<string, NonNullable<Instance["placement"]>>,
  plannedDocument: () => SchematicDocument | undefined,
): SplitLabelHost | undefined {
  let host: SplitLabelHost | undefined;
  for (const marker of [...profile.markers, ...profile.ports]) {
    if (marker.net_id !== netId) continue;
    const id = marker.instance_id;
    const instance = doc.instances.find((i) => i.id === id);
    const placement = placed.get(id) ?? instance?.placement;
    if (!instance || !placement) continue;
    if (
      markerHasNamingOwner(
        doc,
        resolver,
        netId,
        name,
        { instanceId: id, pinName: marker.pin },
        plannedDocument,
      )
    )
      return;
    const point = resolveEndpointConnection(
      { ...doc, instances: [{ ...instance, placement }] },
      resolver,
      { kind: "terminal", instanceId: id, pinName: marker.pin },
    );
    if (point)
      host ??= {
        objectId: id,
        pinName: marker.pin,
        origin: placement.position,
        tip: point.contactPoint,
      };
  }
  if (host) return host;
  for (const edit of edits)
    if (edit.kind === "add_junction" && edit.netId === netId)
      return {
        objectId: edit.junctionId,
        origin: edit.position,
        tip: edit.position,
      };
  const net = doc.nets.find((n) => n.id === netId);
  if (net && hasOnlyBoundHiddenTerminals(project, doc, resolver, net)) return;
  throw new Error("No visible device contact for split net label: " + netId);
}
