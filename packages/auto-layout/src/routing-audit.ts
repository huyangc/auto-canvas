import { isPortSymbol, isNamedPort } from "./multi-port-nets.js";
import { planningMemo, plannedGeometry } from "./planning-reuse.js";
import {
  deriveElectricalTopologyProjection,
  endpointKey,
  isVisibleEndpoint,
  pointOnSegment,
  resolveEndpointConnection,
  resolveEndpointPoint,
  type ResolvedRouteGeometry,
  resolveCommittedDocumentLogicalNets,
  samePoint,
  visibleInstanceBounds,
} from "@icm/derived";
import { routeEndpoints, type Point, type SchematicDocument } from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { boxesIntersect, draftingBounds } from "./geometry.js";
import { isPowerMarker, railMarkerClaim } from "./rail-marker-identity.js";
import { isMosBulk } from "./net-roles.js";
import type { AutoLayoutDiagnostic } from "./types.js";

/** Enumerate the same non-bulk symbol pins for both connectivity measures. */
function connectionPins(document: SchematicDocument, resolver: SymbolResolver) {
  return planningMemo(document, resolver, "connectionPins", () =>
    computeConnectionPins(document, resolver),
  );
}

function computeConnectionPins(
  document: SchematicDocument,
  resolver: SymbolResolver,
) {
  const topology = deriveElectricalTopologyProjection(document, resolver);
  return document.instances.flatMap((instance) =>
    (
      resolver.resolve(instance.symbolId, instance.symbolVariantId)?.definition
        .pins ?? []
    )
      .filter(
        (pin) =>
          !isMosBulk(instance.symbolId, pin.name) &&
          isVisibleEndpoint(document, resolver, {
            kind: "terminal",
            instanceId: instance.id,
            pinName: pin.name,
          }),
      )
      .map((pin) => {
        const ref = { instanceId: instance.id, pinName: pin.name };
        const key = endpointKey({ kind: "terminal", ...ref });
        return {
          ...ref,
          netId: topology.endpointToBaseNet.get(key),
          component: topology.endpointToPhysicalComponent.get(key) ?? key,
        };
      }),
  );
}

/** R86: each Base Net's physical components, after T071's marker-name merge.
 * `missingConnections` and R14a's message both derive from this one map, so a
 * count and the names it is paired with can never disagree. */
function netComponents(
  document: SchematicDocument,
  resolver: SymbolResolver,
): Map<string, Set<string>> {
  const components = new Map<string, Set<string>>();
  const pins = connectionPins(document, resolver);
  for (const pin of pins) {
    if (!pin.netId) continue;
    const group = components.get(pin.netId) ?? new Set<string>();
    group.add(pin.component);
    components.set(pin.netId, group);
  }
  // Complete physical trees cannot benefit from marker-name resolution.
  // Likewise, one marked component cannot bridge to an unmarked component.
  const candidates = new Map<string, typeof pins>();
  const markers = new Set(
    document.instances
      .filter((i) => isPowerMarker(i.symbolId))
      .map((i) => i.id),
  );
  for (const pin of pins) {
    if (
      !pin.netId ||
      (components.get(pin.netId)?.size ?? 0) < 2 ||
      !markers.has(pin.instanceId)
    )
      continue;
    const group = candidates.get(pin.netId) ?? [];
    group.push(pin);
    candidates.set(pin.netId, group);
  }
  // T071: named marker components are complete local rail trees. Unmarked
  // components still need drawn joins; floatingPins remains purely physical.
  const powerComponents = new Map<string, Map<string, string>>();
  for (const [netId, markers] of candidates) {
    if (new Set(markers.map((p) => p.component)).size < 2) continue;
    const claim = railMarkerClaim(document, netId);
    if (!claim) continue;
    const marked = new Map<string, string>();
    for (const pin of markers) {
      const instance = document.instances.find((i) => i.id === pin.instanceId)!;
      marked.set(pin.component, `${netId}:${instance.symbolId}:${claim.name}`);
    }
    powerComponents.set(netId, marked);
    components.set(
      netId,
      new Set(
        [...components.get(netId)!].map(
          (component) => marked.get(component) ?? component,
        ),
      ),
    );
  }
  const ports = new Set(
    document.instances.filter((i) => isPortSymbol(i.symbolId)).map((i) => i.id),
  );
  const markedByNet = new Map<string, Set<string>>();
  let names: Map<string, string | undefined> | undefined;
  for (const pin of pins) {
    const net = pin.netId;
    if (
      !net ||
      (components.get(net)?.size ?? 0) < 2 ||
      !ports.has(pin.instanceId)
    )
      continue;
    names ??= new Map(
      [...resolveCommittedDocumentLogicalNets(document).byBaseNetId].map(
        ([id, n]) => [id, n.name],
      ),
    );
    if (!isNamedPort(document, pin.instanceId, net, names)) continue;
    const marked = markedByNet.get(net) ?? new Set<string>();
    marked.add(powerComponents.get(net)?.get(pin.component) ?? pin.component);
    markedByNet.set(net, marked);
  }
  for (const [net, marked] of markedByNet) {
    if (marked.size < 2) continue;
    const group = components.get(net)!;
    for (const component of marked) group.delete(component);
    group.add(`${net}:named-port`);
  }
  return components;
}

/** R86: connections still needed to join each Base Net's physical components. */
export function missingConnections(
  document: SchematicDocument,
  resolver: SymbolResolver,
): number {
  return [...netComponents(document, resolver).values()].reduce(
    (sum, group) => sum + Math.max(0, group.size - 1),
    0,
  );
}

/** R14a: the split Nets, with the connection count each contributes, so a
 * refusal message can name them and still state a number that matches. */
export function unconnectedNets(
  document: SchematicDocument,
  resolver: SymbolResolver,
): { netId: string; count: number }[] {
  return [...netComponents(document, resolver)]
    .flatMap(([netId, group]) => {
      const count = Math.max(0, group.size - 1);
      return count ? [{ netId, count }] : [];
    })
    .sort((a, b) => (a.netId < b.netId ? -1 : a.netId > b.netId ? 1 : 0));
}

/** R43: logical membership alone does not draw a connection to another pin. */
export function floatingPins(
  document: SchematicDocument,
  resolver: SymbolResolver,
) {
  const pins = connectionPins(document, resolver);
  const physical = new Map<string, number>();
  const logical = new Map<string, number>();
  for (const pin of pins) {
    physical.set(pin.component, (physical.get(pin.component) ?? 0) + 1);
    if (pin.netId) logical.set(pin.netId, (logical.get(pin.netId) ?? 0) + 1);
  }
  return pins
    .filter(
      (pin) =>
        pin.netId &&
        logical.get(pin.netId)! > 1 &&
        physical.get(pin.component) === 1,
    )
    .map(({ instanceId, pinName, netId }) => ({
      instanceId,
      pinName,
      netId: netId!,
    }));
}

function cross(a: Point, b: Point, c: Point): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}
const contactTolerance = { epsilon: 1e-6 };

type AuditRoute = {
  route: SchematicDocument["routes"][number];
  geometry: ResolvedRouteGeometry;
};

function visiblePinContacts(
  document: SchematicDocument,
  resolver: SymbolResolver,
  routes: AuditRoute[],
  stop?: () => boolean,
) {
  const problems = new Map<string, string[]>();
  if (!routes.length) return problems;
  // Ids may hold any character, so the key length-prefixes the instance id;
  // no pair of (instance, pin) can then share a key.
  const pinKey = (instanceId: string, pinName: string) =>
    `${instanceId.length}:${instanceId}${pinName}`;
  // Route endpoints already have their exact artwork contact points.
  const points = new Map<string, Point>();
  for (const { geometry } of routes) {
    if (stop?.()) return;
    const { from, to } = geometry.endpointConnections;
    for (const connection of [from, to])
      if (connection.endpoint.kind === "terminal")
        points.set(
          pinKey(connection.endpoint.instanceId, connection.endpoint.pinName),
          connection.contactPoint,
        );
  }
  // One visible aggregate pin serves every member's Base Net.
  const baseNets = new Map<string, Set<string>>();
  for (const net of document.nets) {
    if (stop?.()) return;
    for (const { instanceId, pinName } of net.terminals) {
      if (stop?.()) return;
      const key = pinKey(instanceId, pinName);
      const ids = baseNets.get(key);
      if (ids) ids.add(net.id);
      else baseNets.set(key, new Set([net.id]));
    }
  }
  if (stop?.()) return;
  const noConnects = new Set(
    document.noConnects
      .filter(({ endpoint }) => !endpoint.memberId)
      .map(({ endpoint }) => pinKey(endpoint.instanceId, endpoint.pinName)),
  );
  // A lazily resolved pin point would scan every instance; large drawings have
  // far more pins than clocked Route endpoints.
  const lookup = {
    instancesById: new Map(document.instances.map((i) => [i.id, i])),
    junctionsById: new Map(document.junctions.map((j) => [j.id, j])),
  };
  type AuditPin = {
    endpoint: {
      readonly kind: "terminal";
      readonly instanceId: string;
      readonly pinName: string;
    };
    point: Point;
    netIds: Set<string> | undefined;
    order: number;
  };
  const pins: AuditPin[] = [];
  for (const instance of document.instances) {
    if (stop?.()) return;
    if (!instance.placement) continue;
    const symbol = resolver.resolve(
      instance.symbolId,
      instance.symbolVariantId,
    );
    for (const pin of symbol?.definition.pins ?? []) {
      if (stop?.()) return;
      const endpoint = {
        kind: "terminal",
        instanceId: instance.id,
        pinName: pin.name,
      } as const;
      const key = pinKey(instance.id, pin.name);
      if (noConnects.has(key)) continue;
      const point =
        points.get(key) ??
        resolveEndpointPoint(document, resolver, endpoint, lookup);
      if (point)
        pins.push({
          endpoint,
          point,
          netIds: baseNets.get(key),
          order: pins.length,
        });
    }
  }
  // Equal coordinates are contiguous. Axis-aligned wires visit just their
  // column or row, including the tolerance at fractional artwork contacts.
  if (stop?.()) return;
  const byX = pins.sort((a, b) => a.point.x - b.point.x);
  const byY = [...pins].sort((a, b) => a.point.y - b.point.y);
  // Visibility is a property of the pin, so one check per pin is enough even
  // when several Routes touch it; the indexed lookup keeps it cheap.
  const visible = new Map<string, boolean>();
  const isVisible = (endpoint: AuditPin["endpoint"]) => {
    const key = pinKey(endpoint.instanceId, endpoint.pinName);
    let value = visible.get(key);
    if (value === undefined) {
      value = isVisibleEndpoint(document, resolver, endpoint, lookup);
      visible.set(key, value);
    }
    return value;
  };
  for (const { route, geometry } of routes) {
    if (stop?.()) return;
    const touched = new Set<(typeof pins)[number]>();
    for (const { from, to } of geometry.segments) {
      if (stop?.()) return;
      const dx = Math.abs(to.x - from.x),
        dy = Math.abs(to.y - from.y);
      if (!dx && !dy) continue;
      const axis = dx < dy ? "x" : "y";
      const across = axis === "x" ? "y" : "x";
      const sorted = axis === "x" ? byX : byY;
      // pointOnSegment applies epsilon to the cross and dot products.
      const pad = (2 * contactTolerance.epsilon) / Math.max(dx, dy);
      const low = Math.min(from[axis], to[axis]) - pad;
      const high = Math.max(from[axis], to[axis]) + pad;
      const start = Math.min(from[across], to[across]) - pad;
      const end = Math.max(from[across], to[across]) + pad;
      let left = 0,
        right = sorted.length;
      while (left < right) {
        const mid = (left + right) >>> 1;
        if (sorted[mid]!.point[axis] < low) left = mid + 1;
        else right = mid;
      }
      for (let i = left; i < sorted.length; i++) {
        const pin = sorted[i]!;
        if (pin.point[axis] > high) break;
        if (pin.point[across] < start || pin.point[across] > end) continue;
        if (
          route.members
            ? route.members.some((m) => pin.netIds?.has(m.netId))
            : pin.netIds?.has(route.netId)
        )
          continue;
        if (pointOnSegment(pin.point, from, to, contactTolerance))
          touched.add(pin);
      }
    }
    if (!touched.size) continue;
    const messages: string[] = [];
    for (const { endpoint } of [...touched].sort((a, b) => a.order - b.order)) {
      if (stop?.()) return;
      if (isVisible(endpoint))
        messages.push(
          `Route ${route.id} touches pin ${endpoint.instanceId}.${endpoint.pinName} of another Net`,
        );
    }
    if (messages.length) problems.set(route.id, messages);
  }
  return problems;
}

/** Enclose every segment and its closed-contact tolerance. */
function routeBounds(geometry: ResolvedRouteGeometry) {
  const first = geometry.centerline[0]!;
  let left = first.x,
    right = first.x,
    top = first.y,
    bottom = first.y;
  let pad = 0;
  for (const { from, to } of geometry.segments) {
    left = Math.min(left, to.x);
    right = Math.max(right, to.x);
    top = Math.min(top, to.y);
    bottom = Math.max(bottom, to.y);
    const span = Math.max(Math.abs(to.x - from.x), Math.abs(to.y - from.y));
    if (span) pad = Math.max(pad, (2 * contactTolerance.epsilon) / span);
  }
  // Preserve each extreme directly: reconstructing the far edge from a
  // fractional origin and a long width can round it inside the last endpoint.
  return {
    left: left - pad,
    top: top - pad,
    right: right + pad,
    bottom: bottom + pad,
  };
}

function collinearOverlap(a: Point, b: Point, c: Point, d: Point): boolean {
  if (Math.abs(cross(a, b, c)) > 1e-6 || Math.abs(cross(a, b, d)) > 1e-6)
    return false;
  const axis = Math.abs(a.x - b.x) > Math.abs(a.y - b.y) ? "x" : "y";
  return (
    Math.min(Math.max(a[axis], b[axis]), Math.max(c[axis], d[axis])) -
      Math.max(Math.min(a[axis], b[axis]), Math.min(c[axis], d[axis])) >
    1e-6
  );
}

/** Resolve physical endpoint identity consistently for routing audits
 * and same-net track proposals. Keep anchor lookups local to one snapshot. */
export function createTouchCheck(
  document: SchematicDocument,
  resolver: SymbolResolver,
) {
  // Length-prefixed keys; ids may hold any character.
  const pinIdentity = (terminal: { instanceId: string; pinName: string }) =>
    `${terminal.instanceId.length}:${terminal.instanceId}${terminal.pinName}`;
  // A Junction anchored to a pin stands for that pin in the touch exemption —
  // but only while the resolver draws it at the pin. A stored anchor left at
  // another position is just that Junction's own endpoint. Resolution is
  // deferred to the first touch that names the Junction, and then memoized, so
  // an audit whose Routes never meet an anchored end pays nothing.
  const junctionsById = new Map(document.junctions.map((j) => [j.id, j]));
  const pinnedAt = new Map<string, string | undefined>();
  let instanceLookup:
    | {
        instancesById: Map<string, SchematicDocument["instances"][number]>;
        junctionsById: Map<string, SchematicDocument["junctions"][number]>;
      }
    | undefined;
  const junctionPin = (junctionId: string) => {
    if (!pinnedAt.has(junctionId)) {
      const anchor = junctionsById.get(junctionId)?.contactAnchor;
      let identity: string | undefined;
      if (anchor) {
        // An instance index keeps each resolution cheap; the resolver would
        // otherwise scan every instance, once per anchor.
        instanceLookup ??= {
          instancesById: new Map(document.instances.map((i) => [i.id, i])),
          junctionsById,
        };
        const resolved = resolveEndpointConnection(
          document,
          resolver,
          {
            kind: "terminal",
            instanceId: anchor.instanceId,
            pinName: anchor.pinName,
            ...(anchor.memberId ? { memberId: anchor.memberId } : {}),
          },
          instanceLookup,
        );
        const junction = junctionsById.get(junctionId)!;
        if (resolved && samePoint(junction.position, resolved.gridLanding))
          identity = pinIdentity(anchor);
      }
      pinnedAt.set(junctionId, identity);
    }
    return pinnedAt.get(junctionId);
  };
  return (point: Point, a: ResolvedRouteGeometry, b: ResolvedRouteGeometry) =>
    unsafeTouch(point, a, b, pinIdentity, junctionPin);
}

/** Both Routes explicitly ending at one endpoint are joined there: the same
 * Junction, one physical pin serving several member Nets, or a Junction
 * anchored to that pin. Coincident geometry alone (two Junctions at one
 * point) is not a connection. */
function unsafeTouch(
  point: Point,
  a: ResolvedRouteGeometry,
  b: ResolvedRouteGeometry,
  pinIdentity: (terminal: { instanceId: string; pinName: string }) => string,
  pinnedAt: (junctionId: string) => string | undefined,
): boolean {
  // A Junction anchored to a pin stands for that pin; an unanchored one is
  // only itself.
  const identity = (
    endpoint: ResolvedRouteGeometry["endpointConnections"]["from"]["endpoint"],
  ) =>
    endpoint.kind === "terminal"
      ? pinIdentity(endpoint)
      : pinnedAt(endpoint.junctionId);
  const shared = (
    left: ResolvedRouteGeometry["endpointConnections"]["from"]["endpoint"],
    right: ResolvedRouteGeometry["endpointConnections"]["from"]["endpoint"],
  ) => {
    if (
      left.kind === "junction" &&
      right.kind === "junction" &&
      left.junctionId === right.junctionId
    )
      return true;
    // Different Junctions can still both anchor the same physical pin.
    const leftPin = identity(left),
      rightPin = identity(right);
    return leftPin !== undefined && leftPin === rightPin;
  };
  for (const ends of [
    [a.endpointConnections.from, a.endpointConnections.to],
    [a.endpointConnections.to, a.endpointConnections.from],
  ] as const)
    for (const other of [b.endpointConnections.from, b.endpointConnections.to])
      if (
        samePoint(point, ends[0].contactPoint) &&
        samePoint(point, other.contactPoint) &&
        shared(ends[0].endpoint, other.endpoint)
      )
        return false;
  return true;
}

/** Open-rectangle intersection: touching a bound at a pin is allowed. */
function entersBox(
  a: Point,
  b: Point,
  box: { x: number; y: number; width: number; height: number },
  inset = 1 + 1e-3,
): boolean {
  let low = 0,
    high = 1;
  for (const axis of ["x", "y"] as const) {
    // visibleInstanceBounds includes one unit of pointer padding.
    const min = box[axis] + inset;
    const max = box[axis] + (axis === "x" ? box.width : box.height) - inset;
    const delta = b[axis] - a[axis];
    if (Math.abs(delta) < 1e-6) {
      if (a[axis] <= min || a[axis] >= max) return false;
    } else {
      const t1 = (min - a[axis]) / delta,
        t2 = (max - a[axis]) / delta;
      low = Math.max(low, Math.min(t1, t2));
      high = Math.min(high, Math.max(t1, t2));
    }
  }
  return high > low;
}

/** An end of one segment on the other within the contact tolerance. A near
 * touch from rotated-pin rounding must not be classified as a crossing. */
function tolerantTouch(a: Point, b: Point, c: Point, d: Point): boolean {
  return (
    pointOnSegment(a, c, d, contactTolerance) ||
    pointOnSegment(b, c, d, contactTolerance) ||
    pointOnSegment(c, a, b, contactTolerance) ||
    pointOnSegment(d, a, b, contactTolerance)
  );
}

/** Tolerance-padded bounding boxes: distant segments cannot touch, so they pay
 * nothing beyond this test in the audit's hot pair loop. `pointOnSegment`
 * compares a cross and a dot product against `epsilon`, so the reachable
 * distance grows as a segment shortens; the padding follows the same rule
 * `routeBounds` uses, or a short segment could lose a contact the exact test
 * would accept. */
function segmentsNear(
  p: { from: Point; to: Point },
  q: { from: Point; to: Point },
): boolean {
  const span = (s: { from: Point; to: Point }) =>
    Math.max(Math.abs(s.to.x - s.from.x), Math.abs(s.to.y - s.from.y));
  const shortest = Math.min(span(p), span(q));
  const pad = shortest
    ? (2 * contactTolerance.epsilon) / shortest
    : 2 * contactTolerance.epsilon;
  return (
    Math.min(p.from.x, p.to.x) - pad <= Math.max(q.from.x, q.to.x) &&
    Math.max(p.from.x, p.to.x) + pad >= Math.min(q.from.x, q.to.x) &&
    Math.min(p.from.y, p.to.y) - pad <= Math.max(q.from.y, q.to.y) &&
    Math.max(p.from.y, p.to.y) + pad >= Math.min(q.from.y, q.to.y)
  );
}

/** Strict intersection excludes touching endpoints and collinear runs. */
export function crossesInterior(
  a: Point,
  b: Point,
  c: Point,
  d: Point,
): boolean {
  return (
    cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0
  );
}

/** A proper crossing excludes endpoint touches, using the audit's point precision. */
function properCrossing(
  a: Point,
  b: Point,
  c: Point,
  d: Point,
): string | undefined {
  if (!crossesInterior(a, b, c, d)) return undefined;
  const dx = b.x - a.x,
    dy = b.y - a.y;
  const ex = d.x - c.x,
    ey = d.y - c.y;
  const t = ((c.x - a.x) * ey - (c.y - a.y) * ex) / (dx * ey - dy * ex);
  return `${(a.x + t * dx).toFixed(3)},${(a.y + t * dy).toFixed(3)}`;
}

/** R95: attribute each distinct proper crossing to both participating Base Nets. */
export function crossingsByNet(
  document: SchematicDocument,
  resolver: SymbolResolver,
): Map<string, number> {
  const routes = document.routes.flatMap((route) => {
    const geometry = plannedGeometry(document, resolver, route);
    return geometry ? [{ route, geometry }] : [];
  });
  const points = new Map<string, Set<string>>();
  for (let i = 0; i < routes.length; i++) {
    const a = routes[i]!;
    for (const b of routes.slice(i + 1)) {
      if (a.route.netId === b.route.netId) continue;
      for (const p of a.geometry.segments)
        for (const q of b.geometry.segments) {
          // The exact straddle test is cheap and rejects distant pairs; only a
          // pair that would otherwise count as a crossing pays for the
          // tolerance veto, which keeps `crossingsByNet` in step with the audit.
          const point = properCrossing(p.from, p.to, q.from, q.to);
          if (!point || tolerantTouch(p.from, p.to, q.from, q.to)) continue;
          for (const id of [a.route.netId, b.route.netId]) {
            const net = points.get(id) ?? new Set<string>();
            net.add(point);
            points.set(id, net);
          }
        }
    }
  }
  return new Map([...points].map(([id, crossings]) => [id, crossings.size]));
}

// The R150 exemption depends on the caller. Share only unfiltered
// contacts within one plan, and keep IDs separate from diagnostic text.
const draftingKey = "draftingContacts";
type DraftingContact = {
  objectId: string;
  instanceId?: string;
  message: string;
};

function draftingContacts(
  ink: ReturnType<typeof draftingBounds>,
  boxes: ReturnType<typeof visibleInstanceBounds>,
  routes: readonly AuditRoute[],
  stop?: () => boolean,
) {
  const hits: DraftingContact[] = [];
  for (const { id, bounds } of ink) {
    if (stop?.()) return;
    for (const box of boxes) {
      if (stop?.()) return;
      if (boxesIntersect(box.bounds, bounds))
        hits.push({
          objectId: id,
          instanceId: box.id,
          message: `Instance ${box.id} intersects drafting ${id}`,
        });
    }
    for (const { route, geometry } of routes) {
      if (stop?.()) return;
      if (geometry.segments.some((s) => entersBox(s.from, s.to, bounds, 0)))
        hits.push({
          objectId: id,
          message: `Route ${route.id} intersects drafting ${id}`,
        });
    }
  }
  return stop?.() ? undefined : hits;
}

function draftingMessages(
  hits: readonly DraftingContact[],
  owners?: ReadonlyMap<string, string>,
  stop?: () => boolean,
) {
  const problems: string[] = [];
  for (const { objectId, instanceId, message } of hits) {
    if (stop?.()) return;
    if (instanceId === undefined || instanceId !== owners?.get(objectId))
      problems.push(message);
  }
  return problems;
}

/** Read R10 contacts without checking electrical connectivity or route pairs. */
export function auditDrafting(
  document: SchematicDocument,
  resolver: SymbolResolver,
  owners?: ReadonlyMap<string, string>,
  stop?: () => boolean,
) {
  if (stop?.()) return;
  if (!document.drafting?.objects.length) return [];
  const hits = planningMemo(
    document,
    resolver,
    draftingKey,
    () => {
      const ink = draftingBounds(document, resolver);
      if (stop?.()) return;
      const boxes = visibleInstanceBounds(document, resolver);
      const routes: AuditRoute[] = [];
      for (const route of document.routes) {
        if (stop?.()) return;
        const geometry = plannedGeometry(document, resolver, route);
        if (geometry) routes.push({ route, geometry });
      }
      if (stop?.()) return;
      return draftingContacts(ink, boxes, routes, stop);
    },
    (value) => value !== undefined,
  );
  if (!hits || stop?.()) return;
  const messages = draftingMessages(hits, owners, stop);
  if (!stop?.()) return messages;
}

/** Replace only the R10 warnings describing drafting ink on this replay. */
export function draftingDiagnostics(
  diagnostics: AutoLayoutDiagnostic[],
  problems: readonly string[],
) {
  const code = "AUTO_LAYOUT_DRAFTING_OVERLAP";
  if (!problems.length && !diagnostics.some((d) => d.code === code))
    return diagnostics;
  const next = diagnostics.filter((d) => d.code !== code);
  for (const message of problems)
    next.push({ severity: "warning", code, rule: "R10", message });
  return next;
}

/** Committed-result audit shared by corpus tests and the review artifact. */
export function auditRouting(
  document: SchematicDocument,
  resolver: SymbolResolver,
  preservedDraftingOwners: ReadonlyMap<string, string> = new Map(),
) {
  // The public audit is persisted in native validation reports. Keep the
  // planner-only pair count out of that format.
  const full = auditWithPairs(document, resolver, preservedDraftingOwners);
  if (!full) throw new Error("Untimed routing audit was interrupted");
  const { crossingPairs: _pairs, ...audit } = full;
  return audit;
}

/** Internal trial audit. A stopped read cannot satisfy a guard or enter
 * either cache. Only unfiltered contacts are shared across R150 owners. */
export function auditWithPairs(
  document: SchematicDocument,
  resolver: SymbolResolver,
  preservedDraftingOwners: ReadonlyMap<string, string> = new Map(),
  stop?: () => boolean,
) {
  if (stop?.()) return;
  const compute = () =>
    computeAuditRouting(document, resolver, preservedDraftingOwners, stop);
  const result = preservedDraftingOwners.size
    ? compute()
    : planningMemo(
        document,
        resolver,
        "auditRouting",
        compute,
        (value) => value !== undefined,
      );
  if (result && !stop?.()) return result;
}

function computeAuditRouting(
  document: SchematicDocument,
  resolver: SymbolResolver,
  preservedDraftingOwners: ReadonlyMap<string, string>,
  stop?: () => boolean,
) {
  const routes: (AuditRoute & { bounds: ReturnType<typeof routeBounds> })[] =
    [];
  for (const route of document.routes) {
    if (stop?.()) return;
    const geometry = plannedGeometry(document, resolver, route);
    if (stop?.()) return;
    if (geometry)
      routes.push({ route, geometry, bounds: routeBounds(geometry) });
  }
  if (stop?.()) return;
  const unsafeProblems: string[] = [];
  const boxes = visibleInstanceBounds(document, resolver);
  if (stop?.()) return;
  const hits = document.drafting?.objects.length
    ? planningMemo(
        document,
        resolver,
        draftingKey,
        () =>
          draftingContacts(
            draftingBounds(document, resolver),
            boxes,
            routes,
            stop,
          ),
        (value) => value !== undefined,
      )
    : [];
  if (!hits || stop?.()) return;
  const draftingProblems = draftingMessages(
    hits,
    preservedDraftingOwners,
    stop,
  );
  if (!draftingProblems || stop?.()) return;
  const pinContacts = visiblePinContacts(document, resolver, routes, stop);
  if (!pinContacts || stop?.()) return;
  for (const { route, geometry, bounds } of routes) {
    if (stop?.()) return;
    const contacts = pinContacts.get(route.id);
    if (contacts) unsafeProblems.push(...contacts);
    const ends = routeEndpoints(route);
    for (const box of boxes) {
      if (stop?.()) return;
      if (
        bounds.right < box.bounds.x ||
        bounds.bottom < box.bounds.y ||
        bounds.left > box.bounds.x + box.bounds.width ||
        bounds.top > box.bounds.y + box.bounds.height
      )
        continue;
      for (const segment of geometry.segments) {
        if (stop?.()) return;
        if (!entersBox(segment.from, segment.to, box.bounds)) continue;
        // Some symbol envelopes extend beyond their pins (notably coils).
        // Permit only a straight outward escape from this part's own pin.
        const escape = ends.some((end, index) => {
          if (end.kind !== "terminal" || end.instanceId !== box.id)
            return false;
          const connection =
            index === 0
              ? geometry.endpointConnections.from
              : geometry.endpointConnections.to;
          if (!connection.outward) return false;
          const pin = connection.contactPoint;
          const other =
            Math.hypot(segment.from.x - pin.x, segment.from.y - pin.y) < 1e-3
              ? segment.to
              : Math.hypot(segment.to.x - pin.x, segment.to.y - pin.y) < 1e-3
                ? segment.from
                : undefined;
          if (!other) return false;
          const dx = other.x - pin.x,
            dy = other.y - pin.y;
          return (
            Math.abs(dx * connection.outward.y - dy * connection.outward.x) <
              1e-3 && dx * connection.outward.x + dy * connection.outward.y > 0
          );
        });
        if (!escape)
          unsafeProblems.push(`Route ${route.id} crosses Instance ${box.id}`);
      }
    }
  }

  const crossings = new Set<string>();
  let crossingPairs = 0;
  // A Route's Base Nets interned to one small integer, built once. Set keys
  // cover scalar wires and bus-versus-scalar contacts; ordered keys cover two
  // buses, whose member mappings are ordered even when the same Nets appear.
  const interned = new Map<string, number>();
  const intern = (identity: string) => {
    let token = interned.get(identity);
    if (token === undefined) {
      token = interned.size;
      interned.set(identity, token);
    }
    return token;
  };
  const encoded = (net: string) => `${net.length}:${net}`;
  const memoNets = new Map<AuditRoute["route"], number>();
  const netToken = (route: AuditRoute["route"]) => {
    let token = memoNets.get(route);
    if (token !== undefined) return token;
    const nets = [
      ...new Set([route.netId, ...(route.members?.map((m) => m.netId) ?? [])]),
    ]
      .sort()
      .map(encoded);
    token = intern(`set|${nets.length}|${nets.join("")}`);
    memoNets.set(route, token);
    return token;
  };
  const memoOrdered = new Map<AuditRoute["route"], number>();
  const orderedToken = (route: AuditRoute["route"]) => {
    let token = memoOrdered.get(route);
    if (token !== undefined) return token;
    const nets = [route.netId, ...route.members!.map((m) => m.netId)].map(
      encoded,
    );
    token = intern(`ord|${nets.length}|${nets.join("")}`);
    memoOrdered.set(route, token);
    return token;
  };
  // Two Routes are compared unless they join the same way there. Scalar pairs
  // compare by Net id (allocates nothing); a bus against a scalar wire compares
  // Net sets, so a single-Net bus matches that wire; two buses compare their
  // ordered lanes, because [A, B] and [B, A] are different joins.
  const sameNets = (a: AuditRoute["route"], b: AuditRoute["route"]) => {
    const busA = !!a.members?.length,
      busB = !!b.members?.length;
    if (!busA && !busB) return a.netId === b.netId;
    if (busA && busB) return orderedToken(a) === orderedToken(b);
    return netToken(a) === netToken(b);
  };
  if (stop?.()) return;
  const touchesWithoutJoin = createTouchCheck(document, resolver);
  for (let i = 0; i < routes.length; i++) {
    if (stop?.()) return;
    const a = routes[i]!;
    for (const b of routes.slice(i + 1)) {
      if (stop?.()) return;
      if (
        a.bounds.right < b.bounds.left ||
        b.bounds.right < a.bounds.left ||
        a.bounds.bottom < b.bounds.top ||
        b.bounds.bottom < a.bounds.top
      )
        continue;
      // `crossingsByNet`, the rerouter's candidate list, compares
      // representative Net ids; keep the same rule for crossings or the two
      // disagree about which Nets have something to reroute.
      const countsCrossing = a.route.netId !== b.route.netId;
      const comparesContacts = !sameNets(a.route, b.route);
      if (!countsCrossing && !comparesContacts) continue;
      type Segment = ResolvedRouteGeometry["segments"][number];
      let overlaps: [Segment, Segment][] | undefined;
      let touchPoints: Set<Point> | undefined;
      for (const p of a.geometry.segments)
        for (const q of b.geometry.segments) {
          if (stop?.()) return;
          // Padded bounds first: segments that miss cannot overlap, cross or
          // touch, and long Routes with overlapping envelopes pay nothing more
          // for their distant pairs.
          if (!segmentsNear(p, q)) continue;
          // Overlap uses the lane-aware comparison: buses that share a
          // representative Net but carry different lanes still may not lie on
          // top of each other. Crossing counts above keep the representative
          // Net ids, as `crossingsByNet` does.
          const overlap =
            comparesContacts && collinearOverlap(p.from, p.to, q.from, q.to);
          if (overlap) {
            (overlaps ??= []).push([p, q]);
            unsafeProblems.push(
              `Routes ${a.route.id}/${b.route.id} of different Nets overlap`,
            );
          }
          // A contact within the tolerance wins over a crossing: rounding near
          // a 45-degree pin must not hide a different-Net touch.
          const on = [
            pointOnSegment(p.from, q.from, q.to, contactTolerance),
            pointOnSegment(p.to, q.from, q.to, contactTolerance),
            pointOnSegment(q.from, p.from, p.to, contactTolerance),
            pointOnSegment(q.to, p.from, p.to, contactTolerance),
          ];
          const touching = on.some(Boolean);
          const point = countsCrossing
            ? properCrossing(p.from, p.to, q.from, q.to)
            : undefined;
          if (point && !(comparesContacts && touching)) {
            crossings.add(point);
            crossingPairs++;
          } else if (comparesContacts && touching && !overlap) {
            const endpoints = [p.from, p.to, q.from, q.to];
            for (let k = 0; k < endpoints.length; k++) {
              const endpoint = endpoints[k]!;
              if (on[k] && touchesWithoutJoin(endpoint, a.geometry, b.geometry))
                (touchPoints ??= new Set()).add(endpoint);
            }
          }
        }
      // An adjoining leg also meets the shared span at its boundary. Wait
      // until every overlap is known so segment order cannot double-count it.
      if (!touchPoints) continue;
      for (const point of touchPoints) {
        if (stop?.()) return;
        let covered = false;
        for (const [p, q] of overlaps ?? []) {
          if (stop?.()) return;
          if (
            pointOnSegment(point, p.from, p.to, contactTolerance) &&
            pointOnSegment(point, q.from, q.to, contactTolerance)
          ) {
            covered = true;
            break;
          }
        }
        if (covered) continue;
        unsafeProblems.push(
          `Routes ${a.route.id}/${b.route.id} of different Nets touch`,
        );
        break;
      }
    }
  }
  if (stop?.()) return;
  const report = {
    draftingProblems,
    unsafeProblems,
    problems: [...draftingProblems, ...unsafeProblems],
    crossings: crossings.size,
    crossingPairs,
    bends: routes.reduce(
      (sum, { geometry }) =>
        sum +
        geometry.centerline
          .slice(2)
          .filter(
            (p, i) =>
              Math.abs(
                cross(geometry.centerline[i]!, geometry.centerline[i + 1]!, p),
              ) > 1e-6,
          ).length,
      0,
    ),
    wireLength: routes.reduce(
      (sum, { geometry }) =>
        sum +
        geometry.segments.reduce(
          (n, s) => n + Math.hypot(s.to.x - s.from.x, s.to.y - s.from.y),
          0,
        ),
      0,
    ),
  };
  if (!stop?.()) return report;
}
