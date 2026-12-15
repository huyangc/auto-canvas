import { visibleInstanceBounds } from "@icm/derived";
import { visibleCentres } from "./readability-netlist.js";
import { portRoles } from "./port-convention.js";
import {
  deviceAxis,
  mirrorComponents,
  portMirrorGeometry,
} from "./netlist-port-symmetry.js";
import { equalJsonValue, type SchematicDocument } from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { portSeatReader } from "./place-markers.js";
import { channelPins, classifyNets } from "./net-roles.js";
import { planningMemo } from "./planning-reuse.js";

export type PortCheck = (
  before: SchematicDocument,
  after: SchematicDocument,
) => boolean;

// A channel cut can invalidate a port seat even when the port itself
// does not move. Rebuild R146 choices from the new host geometry, without
// the incumbent. Do not make an existing nonstandard seat a new error.
export function preservePortSeats(
  resolver: SymbolResolver,
  stopped: () => boolean,
): PortCheck {
  function missing(doc: SchematicDocument) {
    return planningMemo(doc, resolver, "unreproduciblePorts", () => {
      const ids = new Set<string>();
      const ports = doc.instances.filter(
        (i) => i.symbolId === "port" || i.symbolId === "port-filled",
      );
      if (!ports.length) return ids;
      const roles = classifyNets(doc, resolver);
      const generated = portSeatReader(doc, resolver, roles);
      for (const port of ports) {
        if (stopped()) return;
        const net = roles.pinNet(port.id, "P");
        const at = port.placement;
        if (!net || !at || roles.rails.has(net)) continue;
        if (generated(port.id, at)) continue;
        // A different facing at the same point can move the pin. Also
        // retain a reproducible point for an already nonstandard pose.
        ids.add("pose:" + port.id);
        if (!generated(port.id, at.position)) ids.add("point:" + port.id);
      }
      return ids;
    });
  }
  return (before, after) => {
    if (stopped()) return false;
    if (equalJsonValue(before.instances, after.instances)) return true;
    const invalid = missing(after);
    if (!invalid || stopped()) return false;
    if (!invalid.size) return true;
    const prior = missing(before);
    return !!prior && !stopped() && [...invalid].every((id) => prior.has(id));
  };
}

// Branches can remain on one row and still lose the axis that runs
// through their outputs. Check each pair using the same reflection as
// R170. A common shift or a balanced shortening is still possible.
type Reflections = ReturnType<typeof mirrorComponents>;
function reflectedShape(
  doc: SchematicDocument,
  resolver: SymbolResolver,
  groups: Reflections,
) {
  const centres = visibleCentres(visibleInstanceBounds(doc, resolver));
  for (const i of doc.instances)
    if (i.placement && !centres.has(i.id))
      centres.set(i.id, i.placement.position);
  const devices = groups.map(({ devices, axisDevices }) => {
    const axis = deviceAxis(centres, devices);
    const { across, along, twice } = axis;
    const offsets: number[] = [];
    for (const [a, b] of devices) {
      const p = centres.get(a),
        q = centres.get(b);
      if (!p || !q) return;
      offsets.push(
        Math.abs(p[across] + q[across] - twice),
        Math.abs(p[along] - q[along]),
      );
    }
    for (const id of axisDevices) {
      const p = centres.get(id);
      if (!p) return;
      offsets.push(Math.abs(2 * p[across] - twice));
    }
    return { across, offsets };
  });
  return { devices, ports: portMirrorGeometry(doc, resolver, groups) };
}

export function preservesDrawingReflections(
  before: SchematicDocument,
  after: SchematicDocument,
  resolver: SymbolResolver,
  stopped?: () => boolean,
) {
  if (
    before.instances.some((i) => !i.placement) ||
    after.instances.some((i) => !i.placement)
  )
    return false;
  const initial = planningMemo(before, resolver, "drawingReflections", () => {
    if (before.instances.filter((i) => channelPins(i.symbolId)).length < 2)
      return;
    const { ports } = portRoles(before, resolver);
    const groups = mirrorComponents(before, resolver, ports);
    if (!groups.length) return;
    return { groups, ...reflectedShape(before, resolver, groups) };
  });
  if (stopped?.()) return false;
  if (!initial) return true;
  const next = reflectedShape(after, resolver, initial.groups);
  // Both measurements are in the original component and pair order.
  // Fractional symbol bounds can accumulate roundoff after translation.
  const held = (a: number, b: number) => b <= a + 1e-6;
  return (
    initial.devices.every((a, i) => {
      const b = next.devices[i];
      return (
        a &&
        b &&
        a.across === b.across &&
        a.offsets.every((v, j) => held(v, b.offsets[j] ?? Infinity))
      );
    }) &&
    initial.ports.every((a, i) => {
      const b = next.ports[i];
      return (
        b &&
        held(a.centring, b.centring) &&
        held(a.alignment, b.alignment) &&
        b.arms <= a.arms &&
        b.facing <= a.facing
      );
    })
  );
}
