import {
  buildEndpointObjectLookup,
  diagnoseLabelClearance,
  isVisibleEndpoint,
  resolveEndpointConnection,
  resolveRouteGeometry,
} from "@icm/derived";
import type { Point, SchematicDocument } from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { contactGeometryProblem, contactPolicy } from "./contact-placement.js";
import { pinExit, transformPoint, withPlacements } from "./geometry.js";
import { protectedObjects } from "./global-route-order.js";
import { classifyNets } from "./net-roles.js";
import { parallelWireClearance } from "./parallel-wire-clearance.js";
import { devicePins, isMarker } from "./placement-connectivity.js";
import { compareIds } from "./recognize.js";
import { portLeadReading } from "./port-lead-reading.js";
import { freezePinGroups } from "./route.js";
import { routedGuards } from "./routed-search-score.js";
import { auditRouting } from "./routing-audit.js";
import { lostNameClaim, terminalPartition } from "./transaction.js";
import type { AutoLayoutResult, Placement } from "./types.js";

type Host = { instanceId: string; pinName: string; tip: Point; outward: Point };
type Draft = { final: SchematicDocument; candidate: AutoLayoutResult };
type ContactPolicy = ReturnType<typeof contactPolicy>;
const routeBudget = (source: SchematicDocument) =>
  source.instances.length > 40 ? 2 : 8;
const projection = (p: Point, origin: Point, axis: Point) =>
  (p.x - origin.x) * axis.x + (p.y - origin.y) * axis.y;

/** Plan from declared terminals and proposed device poses, before routing.
 * An outward-facing host on the net's boundary offers a clear side. A port
 * can meet it directly, or meet a bus at another host's row on that side. */
export function* multiHostPortSeats(
  source: SchematicDocument,
  resolver: SymbolResolver,
  poses: ReadonlyMap<string, Placement>,
  stopped = () => false,
) {
  if (stopped()) return;
  let contacts: ContactPolicy | undefined;
  // Count raw sites, including blocked and duplicate ones, independently of
  // the much smaller budget for routing complete pages.
  let sitesLeft = 4 * routeBudget(source);
  const placed = withPlacements(source, poses);
  const index = buildEndpointObjectLookup(placed);
  const roles = classifyNets(source, resolver);
  const fixed = protectedObjects(source, true);
  const grid = source.presentation.grid;
  const nets = new Map(source.nets.map((net) => [net.id, net]));
  for (const t of source.netlist?.terminals ?? []) {
    if (stopped()) return;
    if (
      t.signal ||
      t.interfaceInstanceIds.length !== 1 ||
      roles.rails.has(t.netId)
    )
      continue;
    const id = t.interfaceInstanceIds[0]!;
    const port = index.instancesById.get(id);
    const net = nets.get(t.netId);
    if (
      !port?.placement ||
      fixed.has(id) ||
      !["port", "port-filled"].includes(port.symbolId) ||
      !net ||
      net.terminals.length < 3 ||
      net.terminals.some((p) => p.memberId) ||
      index.logicalNetResolution.byBaseNetId.get(net.id)?.baseNetIds.length !==
        1
    )
      continue;
    const pins = devicePins(port, resolver);
    const pin = pins[0];
    if (
      pins.length !== 1 ||
      !pin ||
      !net.terminals.some((p) => p.instanceId === id && p.pinName === pin.name)
    )
      continue;
    const marker = resolveEndpointConnection(
      placed,
      resolver,
      { kind: "terminal", instanceId: id, pinName: pin.name },
      index,
    );
    if (!marker?.outward) continue;
    const hosts: Host[] = [];
    const low = { x: Infinity, y: Infinity },
      high = { x: -Infinity, y: -Infinity };
    for (const p of net.terminals) {
      if (stopped()) return;
      if (p.instanceId === id) continue;
      const host = index.instancesById.get(p.instanceId);
      const endpoint = { kind: "terminal" as const, ...p };
      if (
        !host ||
        isMarker(host) ||
        !isVisibleEndpoint(placed, resolver, endpoint, index)
      )
        break;
      const connection = resolveEndpointConnection(
        placed,
        resolver,
        endpoint,
        index,
      );
      if (
        !connection?.outward ||
        projection(
          connection.contactPoint,
          marker.contactPoint,
          marker.outward,
        ) >= 0
      )
        break;
      const tip = connection.gridLanding;
      low.x = Math.min(low.x, tip.x);
      low.y = Math.min(low.y, tip.y);
      high.x = Math.max(high.x, tip.x);
      high.y = Math.max(high.y, tip.y);
      hosts.push({
        instanceId: p.instanceId,
        pinName: p.pinName,
        tip,
        outward: connection.outward,
      });
    }
    if (hosts.length !== net.terminals.length - 1) continue;
    const outer = hosts.filter(({ tip, outward }) => {
      const axis = outward.x ? "x" : "y";
      return (
        Math.abs(outward.x) + Math.abs(outward.y) === 1 &&
        tip[axis] === (outward[axis] > 0 ? high[axis] : low[axis])
      );
    });
    const distance = (h: Host) =>
      Math.abs(h.tip.x - marker.contactPoint.x) +
      Math.abs(h.tip.y - marker.contactPoint.y);
    const facesPort = (host: Host) =>
      Number(projection(marker.contactPoint, host.tip, host.outward) > 0);
    outer.sort(
      (a, b) =>
        facesPort(b) - facesPort(a) ||
        distance(a) - distance(b) ||
        compareIds(a.instanceId, b.instanceId) ||
        compareIds(a.pinName, b.pinName),
    );
    const seen = new Set<string>();
    for (const host of outer) {
      if (stopped() || !sitesLeft) return;
      const axis = host.outward;
      const pose = { ...port.placement };
      const rotation = ([pose.rotation, 0, 90, 180, 270] as const).find(
        (rotation) => {
          const direction = pinExit(pin, { ...pose, rotation });
          return direction.x === -axis.x && direction.y === -axis.y;
        },
      );
      if (rotation === undefined) continue;
      pose.rotation = rotation;
      const offset = transformPoint(pin.at, { x: 0, y: 0 }, pose);
      const across = axis.x ? "y" : "x";
      // Try two grid steps of lead space and a third step when a body
      // occupies the closer column. Use the existing host levels in both.
      for (const gap of [2, 3]) {
        const landing = {
          x: host.tip.x + axis.x * gap * grid,
          y: host.tip.y + axis.y * gap * grid,
        };
        const levels = new Set([
          host.tip[across],
          ...hosts.map((h) => h.tip[across]).sort((a, b) => a - b),
        ]);
        for (const level of levels) {
          if (stopped() || sitesLeft-- <= 0) return;
          landing[across] = level;
          const position = { x: landing.x - offset.x, y: landing.y - offset.y };
          const key = [rotation, position.x, position.y].join(",");
          if (position.x % grid || position.y % grid || seen.has(key)) continue;
          seen.add(key);
          const seats = new Map(poses).set(id, { ...pose, position });
          contacts ??= contactPolicy(
            source,
            freezePinGroups(source, resolver),
            true,
          );
          if (
            !contactGeometryProblem(
              withPlacements(source, seats),
              resolver,
              contacts,
            )
          )
            yield { id, net: net.id, seats, contacts };
        }
      }
    }
  }
}

// Keep all unrelated drawn paths, independent of generated route IDs, path
// order and which endpoint the router used to start a path.
function otherPaths(
  doc: SchematicDocument,
  resolver: SymbolResolver,
  net: string,
) {
  const index = buildEndpointObjectLookup(doc);
  return doc.routes
    .filter((r) => r.netId !== net)
    .map((r) => {
      const line =
        resolveRouteGeometry(doc, resolver, r, undefined, index)?.centerline ??
        [];
      const forward = line.map((p) => [p.x, p.y].join(","));
      const a = forward.join(" "),
        b = forward.reverse().join(" ");
      return [r.netId, a < b ? a : b].join("|");
    })
    .sort()
    .join("\n");
}

export function placeMultiHostPort(
  source: SchematicDocument,
  resolver: SymbolResolver,
  initial: Draft,
  stopped: () => boolean,
  route: (
    seats: Map<string, Placement>,
    id: string,
    contacts: ContactPolicy,
  ) => Draft | undefined,
) {
  const poses = new Map(
    initial.final.instances.flatMap((i) =>
      i.placement ? [[i.id, i.placement] as const] : [],
    ),
  );
  let routesLeft = routeBudget(source);
  let best = initial;
  for (const { id, net, seats, contacts } of multiHostPortSeats(
    source,
    resolver,
    poses,
    () => routesLeft === 0 || stopped(),
  )) {
    if (stopped()) break;
    routesLeft--;
    const trial = route(seats, id, contacts);
    if (!trial || stopped()) continue;
    const before = auditRouting(best.final, resolver),
      after = auditRouting(trial.final, resolver);
    if (
      after.bends > before.bends ||
      (after.bends === before.bends && after.wireLength >= before.wireLength)
    )
      continue;
    const lead = portLeadReading(trial.final, resolver, net, id);
    if (!lead?.facing || lead.bends !== 0) continue;
    const baseline = auditRouting(initial.final, resolver);
    // At equal sheet bends a shorter drawing must also improve this port’s
    // path to its first real branch, including any degree-two subdivisions.
    if (after.bends === baseline.bends) {
      const previous = portLeadReading(initial.final, resolver, net, id);
      if (!previous || previous.bends === 0 || lead.length > previous.length)
        continue;
    }
    if (
      after.unsafeProblems.length ||
      after.crossings > baseline.crossings ||
      after.wireLength > baseline.wireLength ||
      trial.final.instances.some((i) => {
        const pose = seats.get(i.id),
          actual = i.placement;
        return (
          !actual ||
          !pose ||
          actual.position.x !== pose.position.x ||
          actual.position.y !== pose.position.y ||
          actual.rotation !== pose.rotation ||
          actual.mirror !== pose.mirror
        );
      }) ||
      otherPaths(trial.final, resolver, net) !==
        otherPaths(initial.final, resolver, net) ||
      lostNameClaim(initial.final, trial.final) ||
      terminalPartition(trial.final, resolver) !==
        terminalPartition(initial.final, resolver)
    )
      continue;
    const oldClearance = parallelWireClearance(initial.final, resolver),
      newClearance = parallelWireClearance(trial.final, resolver);
    const limits = routedGuards(initial.final, resolver);
    if (
      (oldClearance.minimumGapGrid === null ||
        newClearance.minimumGapGrid === null ||
        newClearance.minimumGapGrid >= oldClearance.minimumGapGrid) &&
      newClearance.closeOverlapGrid <= oldClearance.closeOverlapGrid &&
      newClearance.shortfallGrid2 <= oldClearance.shortfallGrid2 &&
      diagnoseLabelClearance(trial.final, resolver).length <=
        diagnoseLabelClearance(initial.final, resolver).length &&
      Object.entries(routedGuards(trial.final, resolver)).every(
        ([code, count]) => count <= (limits[code] ?? 0),
      )
    )
      best = trial;
  }
  return best.candidate;
}
