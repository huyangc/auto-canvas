import { boxesIntersect } from "@icm/auto-layout";
import {
  createLabelClearanceContext,
  deriveDocumentContactEvidence,
  endpointKey,
  resolveEndpointConnection,
  resolveRouteGeometry,
  visibleInstanceBounds,
  type EndpointConnection,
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

function segmentBounds(a: Point, b: Point): Rect {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(a.x - b.x),
    height: Math.abs(a.y - b.y),
  };
}

// Clip the visible centerline to the open rectangle. Despite orthogonal
// routing landings, a symbol's visible pin tip may lie off the landing.
function entersBox(a: Point, b: Point, box: Rect, inset = 0) {
  let first = 0,
    last = 1;
  for (const axis of ["x", "y"] as const) {
    const min = box[axis] + inset;
    const max = box[axis] + (axis === "x" ? box.width : box.height) - inset;
    if (min >= max) return false;
    const delta = b[axis] - a[axis];
    if (!delta) {
      if (a[axis] <= min || a[axis] >= max) return false;
    } else {
      const lo = (min - a[axis]) / delta,
        hi = (max - a[axis]) / delta;
      first = Math.max(first, Math.min(lo, hi));
      last = Math.min(last, Math.max(lo, hi));
    }
  }
  return first < last;
}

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
  onInkConflict?: () => void,
) {
  const boxes = visibleInstanceBounds(doc, resolver);
  const obstacles = boxes.filter((b) => b.id !== instance.id);
  const labels = onInkConflict && createLabelClearanceContext(doc, resolver);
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
        bounds: segmentBounds(a, b),
      }),
    );
  });
  // Atomic replay replaces temporary follow wires when their marker moves.
  const fixedWires = wires.filter((w) => !w.attached);
  function inkConflict(bounds: Rect, segment?: [Point, Point]) {
    const blocked = labels
      ?.overlapsAt(bounds, instance.id)
      .some(
        (id) =>
          !segment ||
          !bounds.width ||
          !bounds.height ||
          entersBox(...segment, labels.labelBounds(id)!),
      );
    if (blocked) onInkConflict?.();
    return blocked;
  }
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
    if (inkConflict(bounds)) return false;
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
    allowsLead(
      bounds: Rect,
      anchor: EndpointConnection,
      bends: Point[],
      end: Point,
    ) {
      if (!clear(bounds)) return false;
      const start = anchor.contactPoint;
      const path = pairs([start, ...bends, end]);
      // Match auditRouting's open body bounds, excluding pointer padding.
      const inset = 1 + 1e-3;
      for (const [index, [a, b]] of path.entries()) {
        const line = segmentBounds(a, b);
        if (inkConflict(line, [a, b])) return false;
        const dx = b.x - a.x,
          dy = b.y - a.y;
        const d = anchor.outward;
        const escapeOwner =
          index === 0 &&
          anchor.endpoint.kind === "terminal" &&
          d &&
          Math.abs(dx * d.y - dy * d.x) < 1e-3 &&
          dx * d.x + dy * d.y > 0
            ? anchor.endpoint.instanceId
            : undefined;
        if (
          obstacles.some(
            (box) =>
              box.id !== escapeOwner && entersBox(a, b, box.bounds, inset),
          )
        )
          return false;
        // The final approach uses the marker's own pin escape.
        if (index < path.length - 1 && entersBox(a, b, bounds, inset))
          return false;
      }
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
