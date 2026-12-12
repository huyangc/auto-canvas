import { boxesIntersect } from "@icm/auto-layout";
import {
  createLabelClearanceContext,
  deriveDocumentContactEvidence,
  endpointKey,
  resolveEndpointConnection,
  resolveRouteGeometry,
  visibleInstanceBounds,
} from "@icm/derived";
import {
  isPowerMarkerSymbol,
  routeEndpoints,
  type Instance,
  type Point,
  type Rect,
  type SchematicDocument,
} from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import {
  meetings,
  on,
  pairs,
  same,
  translate,
  type Terminal,
} from "./native-geometry.js";

// At a confirmed contact the tip may meet a device and its wire. The bars of
// the marker still need clearance from both. Cut only the pin's declared stem
// from that end of its bounds, in its placed orientation.
function directContact(
  doc: SchematicDocument,
  resolver: SymbolResolver,
  instance: Instance,
  marker: Terminal,
  netId: string,
  bounds: Rect,
) {
  const contact = deriveDocumentContactEvidence(
    doc,
    resolver,
  ).byEndpointKey.get(endpointKey(marker));
  if (contact?.netId !== netId) return;
  const direction = resolveEndpointConnection(doc, resolver, marker)?.outward;
  const lead = resolver
    .resolve(instance.symbolId, instance.symbolVariantId)
    ?.definition.pins.find((p) => p.name === marker.pinName)
    ?.presentation.leadLength;
  if (!direction || lead === undefined) return;
  const devices = new Set<string>();
  for (const endpoint of contact.endpoints) {
    if (endpoint.kind !== "terminal") continue;
    const owner = doc.instances.find((i) => i.id === endpoint.instanceId);
    if (
      !owner ||
      isPowerMarkerSymbol(owner.symbolId) ||
      owner.symbolId === "vdd"
    )
      continue;
    const outward = resolveEndpointConnection(doc, resolver, endpoint)?.outward;
    // Two stems pointing into the same body overlap beyond the shared tip.
    if (outward && !same(outward, direction)) devices.add(owner.id);
  }
  if (!devices.size) return;
  const stemEnd = translate(contact.point, direction, -lead);
  const x = direction.x < 0 ? stemEnd.x : bounds.x;
  const y = direction.y < 0 ? stemEnd.y : bounds.y;
  const right = direction.x > 0 ? stemEnd.x : bounds.x + bounds.width;
  const bottom = direction.y > 0 ? stemEnd.y : bounds.y + bounds.height;
  return {
    devices,
    tip: contact.point,
    stemEnd,
    body: { x, y, width: right - x, height: bottom - y },
  };
}

export function markerClearance(
  doc: SchematicDocument,
  resolver: SymbolResolver,
  instance: Instance,
  marker: Terminal,
  netId: string,
) {
  const boxes = visibleInstanceBounds(doc, resolver);
  const obstacles = boxes.filter((b) => b.id !== instance.id);
  const labels = createLabelClearanceContext(doc, resolver);
  const wires = doc.routes.flatMap((r) => {
    const attached = routeEndpoints(r).some(
      (e) => endpointKey(e) === endpointKey(marker),
    );
    return pairs(resolveRouteGeometry(doc, resolver, r)?.centerline ?? []).map(
      ([a, b]) => ({
        a,
        b,
        attached,
        netId: r.netId,
        bounds: {
          x: Math.min(a.x, b.x),
          y: Math.min(a.y, b.y),
          width: Math.abs(a.x - b.x),
          height: Math.abs(a.y - b.y),
        },
      }),
    );
  });
  // Atomic replay replaces temporary follow wires when their marker moves.
  const fixedWires = wires.filter((w) => !w.attached);
  function clear(bounds: Rect, contact?: ReturnType<typeof directContact>) {
    if (
      obstacles.some((b) =>
        boxesIntersect(
          b.bounds,
          contact?.devices.has(b.id) ? contact.body : bounds,
        ),
      )
    )
      return false;
    if (labels.overlapsAt(bounds, instance.id).length) return false;
    return !(contact ? wires : fixedWires).some((w) => {
      if (!boxesIntersect(bounds, w.bounds)) return false;
      if (!contact || w.netId !== netId || !on(contact.tip, w.a, w.b))
        return true;
      return (
        boxesIntersect(contact.body, w.bounds) ||
        meetings(w.a, w.b, contact.tip, contact.stemEnd).some(
          (p) => !same(p, contact.tip),
        )
      );
    });
  }
  return {
    alreadySeated() {
      const bounds = boxes.find((b) => b.id === instance.id)?.bounds;
      if (!bounds) return false;
      const contact = directContact(
        doc,
        resolver,
        instance,
        marker,
        netId,
        bounds,
      );
      return !!contact && clear(bounds, contact);
    },
    allowsLead(bounds: Rect, start: Point, bends: Point[], end: Point) {
      if (!clear(bounds)) return false;
      const path = pairs([start, ...bends, end]);
      return !fixedWires.some((w) =>
        path.some(([c, d]) =>
          meetings(w.a, w.b, c, d).some(
            (p) => w.netId !== netId || !same(p, start),
          ),
        ),
      );
    },
  };
}
