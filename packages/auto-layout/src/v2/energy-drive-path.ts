import { areCollinear } from "@icm/derived";
import type { Point } from "@icm/model";
import { plannedContacts } from "../planning-reuse.js";
import type { ContactModel, Drive } from "./energy-contact-groups.js";
import {
  routeEndpointNodeId,
  type RouteGeometryPair,
} from "./energy-routing.js";

type Contact = Drive["inputs"][number];
export type DriveLink = { from: Contact; to: Contact };

// Collapse split runs without hiding a change of direction.
function append(line: Point[], p: Point) {
  const last = line.at(-1);
  if (last && last.x === p.x && last.y === p.y) return;
  const prev = line.at(-2);
  if (prev && last && areCollinear(prev, last, p)) line.pop();
  line.push(p);
}

// Follow endpoint incidence. A geometric crossing is not a junction,
// and a side branch at a tap is not part of the drive to the receiver.
function branch(
  tree: readonly RouteGeometryPair[],
  start: string,
  end: string,
) {
  const incident = new Map<string, RouteGeometryPair[]>();
  for (const edge of tree) {
    for (const id of [edge.startNodeId, edge.endNodeId]) {
      const list = incident.get(id) ?? [];
      list.push(edge);
      incident.set(id, list);
    }
  }
  const via = new Map<string, RouteGeometryPair>();
  const reached = new Set([start]);
  for (const id of reached) {
    for (const edge of incident.get(id) ?? []) {
      if (edge === via.get(id)) continue;
      const next = edge.startNodeId === id ? edge.endNodeId : edge.startNodeId;
      // A loop has no unique path. Do not pick one by route order.
      if (reached.has(next)) return;
      reached.add(next);
      via.set(next, edge);
    }
  }
  const line: Point[] = [];
  for (let id = end; id !== start;) {
    const edge = via.get(id);
    if (!edge || edge.points.length < 2) return;
    const forward = edge.startNodeId === id;
    const { points } = edge;
    for (const point of forward ? points : points.toReversed())
      append(line, point);
    id = forward ? edge.endNodeId : edge.startNodeId;
  }
  return line;
}

// Placement-only inputs have no route evidence. On emitted drawings
// compare the two actual paths, independent of how lines were split.
export function reflectedDrivePaths(
  model: ContactModel,
  routes: readonly RouteGeometryPair[],
  a: DriveLink,
  b: DriveLink,
  across: "x" | "y",
) {
  const first = routes.filter((r) => r.netId === a.from.tree);
  const second = routes.filter((r) => r.netId === b.from.tree);
  if (!first.length && !second.length) return true;
  if (!first.length || !second.length) return false;
  const contacts = plannedContacts(model.document, model.resolver);
  const node = (pin: Contact) =>
    // Endpoint keys belong to the original Base Net, even when its
    // geometry has been split by physical component.
    routeEndpointNodeId(
      contacts.byEndpointKey,
      model.base.pinNet(pin.id, pin.name) ?? pin.tree,
      {
        kind: "terminal",
        instanceId: pin.id,
        pinName: pin.name,
      },
    );
  const left = branch(first, node(a.from), node(a.to));
  const right = branch(second, node(b.from), node(b.to));
  if (!left?.length || !right || left.length !== right.length) return false;
  const along = across === "x" ? "y" : "x";
  const sum = a.from.point[across] + b.from.point[across];
  return left.every((p, i) => {
    const q = right[i];
    return q && p[along] === q[along] && p[across] + q[across] === sum;
  });
}
