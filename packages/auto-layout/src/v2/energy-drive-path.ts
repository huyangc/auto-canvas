import { areCollinear } from "@icm/derived";
import type { Point } from "@icm/model";
import { plannedContacts } from "../planning-reuse.js";
import { pointOnSegment } from "./energy-feedback-path.js";
import {
  BIAS_CONTROL_PORT_NAME,
  electricalNamesV2,
  isSignalPortV2,
} from "./energy-net-conventions.js";
import type {
  ContactModel,
  Drive,
  SignalGroups,
} from "./energy-contact-groups.js";
import {
  routeEndpointNodeId,
  type RouteGeometryPair,
  type SignalCrossingV2,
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

type Terminal = Pick<Contact, "id" | "name" | "tree">;

function driveNode(model: ContactModel) {
  const contacts = plannedContacts(model.document, model.resolver);
  return (pin: Terminal) =>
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
}

// Crossing a tapped passive branch does not interrupt the control
// path. Inspect just the unique conductor run to each receiver.
export function controlCrossings(
  model: ContactModel,
  { drives, treeAt, switchInputs, switched, controlDrivers }: SignalGroups,
  lines: readonly RouteGeometryPair[],
  hits: readonly SignalCrossingV2[],
) {
  if (!hits.length) return 0;
  const ports = new Map<string, Terminal[]>();
  const ambiguousPorts = new Set<string>();
  const names = electricalNamesV2(
    model.document,
    model.resolver,
    model.logical,
  );
  const terminals = new Map(
    (model.document.netlist?.terminals ?? []).flatMap((t) =>
      t.interfaceInstanceIds.map((id) => [id, t.direction] as const),
    ),
  );

  const externallyDriven = new Set<string>();
  for (const [id, direction] of terminals) {
    if (direction !== "input" && direction !== "inout") continue;
    const net = model.logical.pinNet(id, "P");
    if (net) externallyDriven.add(net);
  }
  for (const device of model.document.instances) {
    if (!device.placement || !isSignalPortV2(device)) continue;
    const tree = treeAt(device.id, "P");
    const net = model.logical.pinNet(device.id, "P");
    if (!tree || !net) continue;
    const direction = terminals.get(device.id);
    if (direction === "inout") ambiguousPorts.add(tree);
    if (direction && direction !== "passive") {
      if (direction !== "input") continue;
    } else {
      // A generic SPICE port may feed control pins with passive roles.
      // Infer an inlet only when the whole signal lacks a driver.
      // Receivers are checked on the physical tree below.
      if (
        model.logical.byNet.get(net) === "output" ||
        names.netMatches(net, BIAS_CONTROL_PORT_NAME) ||
        controlDrivers.has(net) ||
        externallyDriven.has(net)
      )
        continue;
    }
    const group = ports.get(tree) ?? [];
    group.push({ id: device.id, name: "P", tree });
    ports.set(tree, group);
  }
  const seen = new Set<number>();
  const node = driveNode(model);
  for (const tree of new Set([...drives.keys(), ...switchInputs.keys()])) {
    const drive = drives.get(tree);
    if (drive?.unknownDriver || ambiguousPorts.has(tree) || switched.has(tree))
      continue;
    const inputs = [
      ...(drive?.inputs ?? []),
      ...(drive?.passGates ?? []),
      ...(switchInputs.get(tree) ?? []),
    ];
    if (!inputs.length) continue;
    const sources = [
      ...(drive?.outputs ?? []),
      ...(drive?.channels ?? []),
      ...(drive?.sourceEnds ?? []),
      ...(ports.get(tree) ?? []),
    ];
    const [from] = sources;
    if (!from || sources.length !== 1) continue;
    const net = model.logical.pinNet(from.id, from.name);
    if (!net) continue;
    const related = hits.filter(
      (hit) => hit.nets.includes(net) && !seen.has(hit.id),
    );
    if (!related.length) continue;
    const path = lines.filter((line) => line.netId === tree);
    for (const target of inputs) {
      const run = branch(path, node(from), node(target));
      if (!run) continue;
      for (const hit of related) {
        // A fractional intersection loses precision when the page offset
        // is added. Test it in the classifier's local frame instead.
        const local = (p: Point) => ({
          x: p.x - hit.anchorX,
          y: p.y - hit.anchorY,
        });
        if (
          run.some((p, i) => {
            const previous = run[i - 1];
            return (
              previous && pointOnSegment(hit.localPt, local(previous), local(p))
            );
          })
        )
          seen.add(hit.id);
      }
    }
  }
  return seen.size;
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
  const node = driveNode(model);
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
