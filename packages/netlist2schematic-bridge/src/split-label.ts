import {
  isMosBulkTerminal,
  isVisibleEndpoint,
  resolveAnnotationName,
  resolveEndpointConnection,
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

// Called only for pieces without a staged device contact. The source routes
// and junctions are removed, so only the replacement stubs can carry a label.
export function splitLabelFallback(
  project: CircuitProject,
  doc: SchematicDocument,
  profile: Profile,
  resolver: SymbolResolver,
  netId: string,
  name: string,
  scope: string,
  edits: SchematicEdit[],
  placed: ReadonlyMap<string, NonNullable<Instance["placement"]>>,
): SplitLabelHost | undefined {
  let host: SplitLabelHost | undefined;
  for (const marker of [...profile.markers, ...profile.ports]) {
    if (marker.net_id !== netId) continue;
    const id = marker.instance_id;
    const instance = doc.instances.find((i) => i.id === id);
    const placement = placed.get(id) ?? instance?.placement;
    if (!instance || !placement) continue;
    if (
      doc.connectivityEvidence.some((claim) => {
        if (
          claim.kind !== "name-claim" ||
          claim.netId !== netId ||
          claim.scope !== scope ||
          foldNetName(claim.name) !== foldNetName(name)
        )
          return false;
        const owner = claim.owner;
        if (owner.kind === "power-marker") return owner.objectId === id;
        if (owner.kind !== "net-label") return false;
        const label = doc.annotations.find((a) => a.id === owner.annotationId);
        // An object anchor follows this marker through placement. Old
        // route and junction anchors are detached during layout.
        return (
          !!label &&
          (label.kind === "net-label" || label.kind === "power-label") &&
          label.visible !== false &&
          label.netId === netId &&
          label.anchor.kind === "object" &&
          label.anchor.objectId === id &&
          foldNetName(resolveAnnotationName(doc, label)) === foldNetName(name)
        );
      })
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
