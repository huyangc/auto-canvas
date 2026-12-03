import {
  buildDocumentDerivedContext,
  createLabelClearanceContext,
  buildEndpointObjectLookup,
  isVisibleEndpoint,
  resolveEndpointConnection,
  visibleInstanceBounds,
} from "@icm/derived";
import { routeEndpoints } from "@icm/model";
import type {
  Annotation,
  DerivedRect,
  Point,
  SchematicDocument,
} from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import {
  boxesIntersect,
  cellPinOffset,
  placement,
  transformPoint,
  withPlacements,
} from "./geometry.js";
import { classifyNets } from "./net-roles.js";
import { protectedObjects } from "./global-route-order.js";
import { devicePins, isMarker } from "./placement-connectivity.js";
import { planningMemo } from "./planning-reuse.js";
import { visibleCentres } from "./readability-netlist.js";
import type { Placement } from "./types.js";

function singleHostPorts(doc: SchematicDocument, res: SymbolResolver) {
  return planningMemo(doc, res, "single-host-cell-ports", () => {
    const index = buildEndpointObjectLookup(doc),
      rails = classifyNets(doc, res).rails,
      fixed = protectedObjects(doc, true);
    // Read the actual contact and outward vector at the symbol origin,
    // including variant-relocated pins and parameterized terminal shapes.
    const localIndex = {
      ...index,
      instancesById: new Map(
        doc.instances.map((i) => [i.id, { ...i, placement: placement(0, 0) }]),
      ),
    };
    const nets = new Map(doc.nets.map((n) => [n.id, n]));
    return (doc.netlist?.terminals ?? []).flatMap((t) => {
      if (
        t.signal ||
        t.interfaceInstanceIds.length !== 1 ||
        rails.has(t.netId) ||
        index.logicalNetResolution.byBaseNetId.get(t.netId)?.baseNetIds
          .length !== 1
      )
        return [];
      const id = t.interfaceInstanceIds[0]!,
        port = index.instancesById.get(id),
        net = nets.get(t.netId);
      if (
        !port ||
        !["port", "port-filled"].includes(port.symbolId) ||
        fixed.has(id) ||
        net?.terminals.length !== 2 ||
        net.terminals.some((p) => p.memberId)
      )
        return [];
      const pins = devicePins(port, res),
        marker = net.terminals.find((p) => p.instanceId === id),
        terminal = net.terminals.find((p) => p.instanceId !== id);
      if (
        !marker ||
        !terminal ||
        pins.length !== 1 ||
        pins[0]!.name !== marker.pinName
      )
        return [];
      const host = index.instancesById.get(terminal.instanceId);
      const portEndpoint = { kind: "terminal" as const, ...marker },
        hostEndpoint = { kind: "terminal" as const, ...terminal };
      if (
        !host ||
        isMarker(host) ||
        !isVisibleEndpoint(doc, res, portEndpoint, index) ||
        !isVisibleEndpoint(doc, res, hostEndpoint, index)
      )
        return [];
      const portContact = resolveEndpointConnection(
        doc,
        res,
        portEndpoint,
        localIndex,
      );
      const hostContact = resolveEndpointConnection(
        doc,
        res,
        hostEndpoint,
        localIndex,
      );
      if (!portContact?.outward || !hostContact?.outward) return [];
      return [
        {
          id,
          portPin: marker.pinName,
          portOffset: portContact.contactPoint,
          portExit: portContact.outward,
          host: host.id,
          hostPin: terminal.pinName,
          hostOffset: hostContact.contactPoint,
          hostExit: hostContact.outward,
          net: t.netId,
          role: t.direction,
        },
      ];
    });
  });
}

function hostLanes(
  doc: SchematicDocument,
  res: SymbolResolver,
  poses: ReadonlyMap<string, Placement>,
  hosts: ReadonlySet<string>,
) {
  const leads = singleHostPorts(doc, res)
    .flatMap((lead) => {
      if (!hosts.has(lead.host)) return [];
      const p = poses.get(lead.host),
        marker = poses.get(lead.id);
      if (!p || !marker) return [];
      const tip = transformPoint(lead.hostOffset, p.position, p);
      const heading = transformPoint(lead.hostExit, { x: 0, y: 0 }, p);
      const axis = heading.x ? ("x" as const) : ("y" as const);
      const along = axis === "x" ? ("y" as const) : ("x" as const);
      return [{ ...lead, tip, axis, along, heading, marker }];
    })
    .sort(
      (a, b) =>
        a.axis.localeCompare(b.axis) ||
        a.tip[a.along] - b.tip[b.along] ||
        a.tip[a.axis] - b.tip[b.axis] ||
        a.id.localeCompare(b.id),
    );
  return leads.flatMap((left, i) => {
    const right = leads[i + 1],
      { axis, along } = left;
    return right &&
      left.host !== right.host &&
      left.role === right.role &&
      axis === right.axis &&
      left.tip[along] === right.tip[along] &&
      left.heading[axis] === 1 &&
      right.heading[axis] === -1
      ? [[left, right] as const]
      : [];
  });
}

function tipSeat(
  lead: ReturnType<typeof hostLanes>[number][number],
  grid: number,
  distance = grid,
) {
  const { marker, portOffset, portExit, tip, heading, axis } = lead;
  const rot = ([marker.rotation, 0, 90, 180, 270] as const).find(
    (rotation) =>
      transformPoint(portExit, { x: 0, y: 0 }, { ...marker, rotation })[
        axis
      ] === -heading[axis],
  );
  if (rot === undefined) return;
  const p = { ...marker, rotation: rot };
  const offset = transformPoint(portOffset, { x: 0, y: 0 }, p);
  p.position = {
    x: tip.x + heading.x * distance - offset.x,
    y: tip.y + heading.y * distance - offset.y,
  };
  if (p.position.x % grid || p.position.y % grid) return;
  return p;
}

const lineBox = (a: Point, b: Point) => ({
  x: Math.min(a.x, b.x),
  y: Math.min(a.y, b.y),
  width: Math.abs(a.x - b.x),
  height: Math.abs(a.y - b.y),
});

/** Reserve two disjoint terminal leads before the router sees the device
 * seats. Each port belongs next to its own host at the end of an open lane. */
export function planFacingCellPorts(
  doc: SchematicDocument,
  res: SymbolResolver,
  deviceSeats: ReadonlyMap<string, Placement>,
  hosts: ReadonlySet<string>,
) {
  if (hosts.size < 2 || (doc.netlist?.terminals.length ?? 0) < 2) return;
  const grid = doc.presentation.grid;
  const poses = new Map(deviceSeats),
    ports = new Map<string, Placement>();
  const chosen: ReturnType<typeof singleHostPorts> = [];
  const reach = Math.max(grid, Math.round(cellPinOffset(doc) / grid) * grid);
  for (const pair of hostLanes(doc, res, poses, hosts)) {
    const [left, right] = pair;
    const { axis } = left;
    if (right.tip[axis] - left.tip[axis] <= 2 * grid) continue;
    const nominal = pair.map((l) => tipSeat(l, grid, reach));
    if (!nominal[0] || !nominal[1]) continue;
    // The preferred host offsets can reverse the two tips or leave too
    // little space between their port symbols. This is measured solely on
    // proposed device geometry, before a wire or candidate port is drawn.
    const isolated = {
      ...doc,
      instances: doc.instances.filter(
        (i) => i.id === left.id || i.id === right.id,
      ),
    };
    const nominalBounds = visibleInstanceBounds(
      withPlacements(
        isolated,
        new Map([
          [left.id, nominal[0]],
          [right.id, nominal[1]],
        ]),
      ),
      res,
    );
    const first = nominalBounds.find((p) => p.id === left.id)?.bounds,
      second = nominalBounds.find((p) => p.id === right.id)?.bounds;
    if (
      !first ||
      !second ||
      first[axis] + (axis === "x" ? first.width : first.height) + grid <=
        second[axis]
    )
      continue;
    const a = tipSeat(left, grid),
      b = tipSeat(right, grid);
    if (!a || !b) continue;
    const proposed = new Map(poses).set(left.id, a).set(right.id, b);
    const bounds = visibleInstanceBounds(withPlacements(doc, proposed), res);
    const clear = pair.every((l) => {
      const body = bounds.find((v) => v.id === l.id)?.bounds;
      if (!body) return false;
      const p = proposed.get(l.id)!;
      const wire = lineBox(l.tip, transformPoint(l.portOffset, p.position, p));
      return !bounds.some(
        (v) =>
          v.id !== l.id &&
          (boxesIntersect(body, v.bounds) ||
            (v.id !== l.host && boxesIntersect(wire, v.bounds))),
      );
    });
    if (clear) {
      poses.set(left.id, a).set(right.id, b);
      ports.set(left.id, a).set(right.id, b);
      chosen.push(left, right);
    }
  }
  if (!ports.size) return;
  const owners = new Set(ports.keys());
  return {
    placements: poses,
    ports,
    accepts(after: SchematicDocument) {
      const ctx = buildDocumentDerivedContext(after, res);
      for (const lead of chosen) {
        const routes = ctx.routesByNetId.get(lead.net),
          route = routes?.[0];
        if (!route || routes?.length !== 1 || route.members) return false;
        const ends = routeEndpoints(route);
        if (
          !ends.some(
            (e) =>
              e.kind === "terminal" &&
              e.instanceId === lead.id &&
              e.pinName === lead.portPin,
          ) ||
          !ends.some(
            (e) =>
              e.kind === "terminal" &&
              e.instanceId === lead.host &&
              e.pinName === lead.hostPin,
          )
        )
          return false;
        const points = ctx.routingGeometry.routes.get(route.id)?.centerline;
        if (
          points?.length !== 2 ||
          (points[0]!.x !== points[1]!.x && points[0]!.y !== points[1]!.y) ||
          Math.abs(points[0]!.x - points[1]!.x) +
            Math.abs(points[0]!.y - points[1]!.y) !==
            grid
        )
          return false;
      }
      if (!after.annotations.length) return true;
      const labels = createLabelClearanceContext(after, res);
      const allowed = cellPortLabelSeats(after, res, owners)!;
      return labels.visible.every((a) =>
        allowed(a, labels.measure(a).inkBounds),
      );
    },
  };
}

/** A visible cell-port caption must read with the symbol it names. Score
 * its full ink rectangle rather than the text anchor of a start/end label. */
export function cellPortLabelSeats(
  doc: SchematicDocument,
  res: SymbolResolver,
  paired?: ReadonlySet<string>,
) {
  if (!paired?.size) return;
  const centers = visibleCentres(visibleInstanceBounds(doc, res));
  const terminals = doc.netlist?.terminals ?? [];
  const peers = terminals
    .flatMap((t) => t.interfaceInstanceIds)
    .filter((id) => centers.has(id));
  // Planned single-host terminals have exactly one interface symbol. A name
  // stays bound to that symbol even when its visual anchor is free or a wire.
  const boundPorts = new Map(
    terminals.flatMap((t) => {
      const id = t.interfaceInstanceIds[0];
      return id && paired.has(id) && t.interfaceInstanceIds.length === 1
        ? [[t.id, id] as const]
        : [];
    }),
  );
  return (a: Annotation, ink: DerivedRect) => {
    const id =
      a.binding?.kind === "cell-terminal-name"
        ? boundPorts.get(a.binding.terminalId)
        : a.anchor.kind === "object"
          ? a.anchor.objectId
          : undefined;
    if (!id || !paired.has(id)) return true;
    const owner = centers.get(id);
    if (!owner) return false;
    return peers.every((other) => {
      if (other === id) return true;
      const peer = centers.get(other)!;
      const x = peer.x > owner.x ? ink.x + ink.width : ink.x,
        y = peer.y > owner.y ? ink.y + ink.height : ink.y;
      return (
        Math.hypot(x - owner.x, y - owner.y) <
        Math.hypot(x - peer.x, y - peer.y)
      );
    });
  };
}

/** Compare the visible ink on both finished sheets. A port moved beside an
 * existing caption can also take visual ownership away from its neighbor. */
export function preservesCellPortCaptions(
  before: SchematicDocument,
  after: SchematicDocument,
  res: SymbolResolver,
  planned: ReadonlySet<string>,
) {
  if (!before.annotations.length && !after.annotations.length) return true;
  const labels = createLabelClearanceContext(after, res);
  const moved = cellPortLabelSeats(after, res, planned);
  if (
    moved &&
    labels.visible.some((a) => !moved(a, labels.measure(a).inkBounds))
  )
    return false;
  const ids = new Set(
    before.netlist?.terminals.flatMap((t) => t.interfaceInstanceIds),
  );
  const oldSeats = cellPortLabelSeats(before, res, ids),
    newSeats = cellPortLabelSeats(after, res, ids);
  const old = createLabelClearanceContext(before, res);
  const visible = new Map(labels.visible.map((a) => [a.id, a]));
  return old.visible.every((a) => {
    const next = visible.get(a.id);
    return (
      next &&
      (!oldSeats ||
        !newSeats ||
        !oldSeats(a, old.measure(a).inkBounds) ||
        newSeats(next, labels.measure(next).inkBounds))
    );
  });
}
