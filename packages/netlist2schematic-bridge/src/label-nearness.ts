import {
  deriveElectricalTopologyProjection,
  endpointKey,
  intersectSegments,
  netEndpoints,
  projectPointToSegment,
  resolveAnnotationName,
  resolveAnnotationPresentation,
  resolveDocumentRoutingGeometry,
  resolveDocumentStyleProfile,
  resolveEndpointConnection,
  type ResolvedNetLabelBinding,
} from "@icm/derived";
import {
  foldNetName,
  routeEnd,
  type Annotation,
  type Point,
  type Rect,
  type SchematicDocument,
} from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";

// Eight default grid pitches. Refining the routing grid does not shrink text
// or the distance at which it can visibly name a conductor.
const LABEL_NEAR_CONDUCTOR = 80;

// Two supply labels within four default grid pitches of each other read as
// labels for the same cap, provided their electrical name and conductor match.
export const NEAR_CAP_LABEL = 40;

export function matchingNamingLabel(
  doc: SchematicDocument,
  id: string,
  netId: string,
  name: string,
) {
  const label = doc.annotations.find((a) => a.id === id);
  if (
    label?.netId === netId &&
    (label.kind === "net-label" || label.kind === "power-label") &&
    foldNetName(resolveAnnotationName(doc, label)) === foldNetName(name)
  )
    return label;
}

function pointNearBox(point: Point, box: Rect) {
  return (
    Math.hypot(
      Math.max(0, box.x - point.x, point.x - box.x - box.width),
      Math.max(0, box.y - point.y, point.y - box.y - box.height),
    ) <= LABEL_NEAR_CONDUCTOR
  );
}

function segmentNearBox(from: Point, to: Point, box: Rect) {
  if (pointNearBox(from, box) || pointNearBox(to, box)) return true;
  const corners = [
    { x: box.x, y: box.y },
    { x: box.x + box.width, y: box.y },
    { x: box.x + box.width, y: box.y + box.height },
    { x: box.x, y: box.y + box.height },
  ];
  return corners.some(
    (corner, i) =>
      intersectSegments(from, to, corner, corners[(i + 1) % corners.length]!) ||
      (projectPointToSegment(corner, from, to)?.distanceSquared ?? Infinity) <=
        LABEL_NEAR_CONDUCTOR ** 2,
  );
}

export function namingLabelGeometry(
  doc: SchematicDocument,
  resolver: SymbolResolver,
) {
  return {
    topology: deriveElectricalTopologyProjection(doc, resolver),
    routing: resolveDocumentRoutingGeometry(doc, resolver),
  };
}

export function labelNearBoundConductor(
  doc: SchematicDocument,
  resolver: SymbolResolver,
  label: Annotation,
  binding: ResolvedNetLabelBinding,
  { topology, routing }: ReturnType<typeof namingLabelGeometry>,
) {
  if (label.visible === false) return false;
  const components = topology.endpointToPhysicalComponent;
  const component = components.get(endpointKey(binding.endpoint));
  if (component === undefined) return false;
  const { inkBounds } = resolveAnnotationPresentation(
    doc,
    resolver,
    label,
    resolveDocumentStyleProfile(doc.presentation),
    routing,
  );
  for (const route of doc.routes) {
    if (
      components.get(endpointKey(route.start)) !== component ||
      components.get(endpointKey(routeEnd(route))) !== component
    )
      continue;
    if (
      routing.routes
        .get(route.id)
        ?.segments.some(({ from, to }) => segmentNearBox(from, to, inkBounds))
    )
      return true;
  }
  const net = doc.nets.find((n) => n.id === binding.netId)!;
  return netEndpoints(doc, net).some((endpoint) => {
    if (components.get(endpointKey(endpoint)) !== component) return false;
    const pin = resolveEndpointConnection(doc, resolver, endpoint);
    return pin && pointNearBox(pin.contactPoint, inkBounds);
  });
}
