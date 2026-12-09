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
  scalarConnectivityEvidence,
  type CircuitProject,
  type Net,
  type Instance,
  type Point,
  type RouteEndpoint,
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
  endpoint: RouteEndpoint;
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

export function markerNameClaim(
  doc: SchematicDocument,
  netId: string,
  name: string,
  instanceId: string,
) {
  return doc.connectivityEvidence.find(
    (claim) =>
      claim.kind === "name-claim" &&
      claim.netId === netId &&
      foldNetName(claim.name) === foldNetName(name) &&
      claim.owner.kind === "power-marker" &&
      claim.owner.objectId === instanceId,
  );
}

export function conductorHasNamingLabel(
  doc: SchematicDocument,
  resolver: SymbolResolver,
  netId: string,
  target: { name: string; scope: "local" | "global" },
  endpoint: RouteEndpoint,
  plannedDocument: () => SchematicDocument | undefined,
  claims: SchematicDocument["connectivityEvidence"],
  // Require the label to hang on a route or object of the planned drawing.
  // A free or detached label binds to the nearest wire however far away.
  attached = false,
) {
  const name = foldNetName(target.name);
  return claims.some((claim) => {
    if (
      claim.kind !== "name-claim" ||
      claim.netId !== netId ||
      foldNetName(claim.name) !== name
    )
      return false;
    const owner = claim.owner;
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
    if (attached) {
      const anchor = planned.annotations.find((a) => a.id === labelId)!.anchor;
      const onDrawing =
        anchor.kind === "route"
          ? planned.routes.some((r) => r.id === anchor.routeId)
          : anchor.kind === "object" &&
            (planned.instances.some((i) => i.id === anchor.objectId) ||
              planned.junctions.some((j) => j.id === anchor.objectId));
      if (!onDrawing) return false;
    }
    const { endpointToPhysicalComponent, logicalNetByBaseNet } =
      deriveElectricalTopologyProjection(planned, resolver);
    const component = endpointToPhysicalComponent.get(
      endpointKey(binding.endpoint),
    );
    if (
      component === undefined ||
      component !== endpointToPhysicalComponent.get(endpointKey(endpoint))
    )
      return false;
    if (savedClaim.scope === target.scope) return true;
    // An opposite-scope label can be the visible owner only if its saved
    // group already carries the target scope through another claim. A formal
    // supply Pin joins the conductors but does not make the group global.
    const group = logicalNetByBaseNet.get(binding.netId);
    return (
      group !== undefined &&
      scalarConnectivityEvidence(planned).some(
        (e) =>
          e.kind === "name-claim" &&
          e.scope === target.scope &&
          foldNetName(e.name) === name &&
          logicalNetByBaseNet.get(e.netId) === group,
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
): SplitLabelHost | undefined {
  let host: SplitLabelHost | undefined;
  for (const marker of [...profile.markers, ...profile.ports]) {
    if (marker.net_id !== netId) continue;
    const id = marker.instance_id;
    const instance = doc.instances.find((i) => i.id === id);
    const placement = placed.get(id) ?? instance?.placement;
    if (!instance || !placement) continue;
    if (markerNameClaim(doc, netId, name, id)) return;
    const endpoint = {
      kind: "terminal",
      instanceId: id,
      pinName: marker.pin,
    } as const;
    const point = resolveEndpointConnection(
      { ...doc, instances: [{ ...instance, placement }] },
      resolver,
      endpoint,
    );
    if (point)
      host ??= {
        endpoint,
        origin: placement.position,
        tip: point.contactPoint,
      };
  }
  if (host) return host;
  for (const edit of edits)
    if (edit.kind === "add_junction" && edit.netId === netId)
      return {
        endpoint: { kind: "junction", junctionId: edit.junctionId },
        origin: edit.position,
        tip: edit.position,
      };
  const net = doc.nets.find((n) => n.id === netId);
  if (net && hasOnlyBoundHiddenTerminals(project, doc, resolver, net)) return;
  throw new Error("No visible device contact for split net label: " + netId);
}
