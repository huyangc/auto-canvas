import {
  buildEndpointObjectLookup,
  resolveEndpointConnection,
  visibleInstanceBounds,
} from "@icm/derived";
import type { SchematicDocument } from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { boxesIntersect } from "./geometry.js";
import { planningMemo } from "./planning-reuse.js";
import { isMarker } from "./placement-connectivity.js";
import { compareIds } from "./recognize.js";
import { classifyNets } from "./net-roles.js";
import { resolvedSymmetry } from "./symmetry.js";
import { conductingPins } from "./dc-connectivity.js";
import { stackedInputPair } from "./stacked-input-pair.js";
import { stackPairs } from "./stack-snap.js";
import type { Placement, SymmetryComponent } from "./types.js";

interface ColumnPin {
  id: string;
  x: number;
  y: number;
  direction: number;
}

function columnTopology(document: SchematicDocument, resolver: SymbolResolver) {
  return planningMemo(document, resolver, "grouped-column-topology", () => {
    const roles = classifyNets(document, resolver);
    return {
      roles,
      stages: resolvedSymmetry(document, resolver, roles).components,
    };
  });
}

/** A separate placement may change row spacing or a pair’s width. Keep each
 * stage's member orientations, pair handedness and all relative mirror axes.
 * With fixed orientations, pin-centre and placement-origin displacements agree. */
export function preservesColumnAxes(
  before: SchematicDocument,
  after: SchematicDocument,
  resolver: SymbolResolver,
) {
  const first = new Map(before.instances.map((i) => [i.id, i.placement]));
  const second = new Map(after.instances.map((i) => [i.id, i.placement]));
  const { stages } = columnTopology(before, resolver);
  return axesPreserved(first, second, stages);
}

function axesPreserved(
  first: ReadonlyMap<string, Placement | null>,
  second: ReadonlyMap<string, Placement | null>,
  stages: SymmetryComponent[],
) {
  for (const { pairs, axis } of stages) {
    const shifts = new Set<number>();
    for (const id of [...pairs.flat(), ...axis]) {
      const a = first.get(id),
        b = second.get(id);
      if (!a || !b || a.rotation !== b.rotation || a.mirror !== b.mirror)
        return false;
    }
    for (const [a, b] of pairs) {
      const pa = first.get(a)!.position,
        pb = first.get(b)!.position;
      const qa = second.get(a)!.position,
        qb = second.get(b)!.position;
      if (
        pa.y - pb.y !== qa.y - qb.y ||
        Math.sign(pa.x - pb.x) !== Math.sign(qa.x - qb.x)
      )
        return false;
      shifts.add((qa.x - pa.x + qb.x - pb.x) / 2);
    }
    for (const id of axis)
      shifts.add(second.get(id)!.position.x - first.get(id)!.position.x);
    if (shifts.size > 1) return false;
  }
  return true;
}

/** Offer one alignment on the finished drawing. Prefer a matched input stage.
 * Otherwise slide a local group, keeping recognized pairs and existing
 * unobstructed conducting columns together. */
export function groupedBranchColumns(
  document: SchematicDocument,
  resolver: SymbolResolver,
): Map<string, Placement> | undefined {
  const { roles, stages } = columnTopology(document, resolver);
  if (!stages.length) return;
  const devices = document.instances
    .filter((i) => !isMarker(i))
    .sort((a, b) => compareIds(a.id, b.id));
  const poses = new Map(
    devices.flatMap((i) => (i.placement ? [[i.id, i.placement] as const] : [])),
  );
  if (poses.size !== devices.length) return;
  const local = { ...document, instances: devices };
  const matched = stackedInputPair(
    local,
    resolver,
    roles,
    stages,
    poses,
    (next) => axesPreserved(poses, next, stages),
  );
  if (matched) return matched;

  const unique = new Map(
    stackPairs(devices, resolver, roles)
      .filter((s) => s.transistors === 2)
      .map((s) => [s.net, new Set([s.a.id, s.b.id])]),
  );
  if (!unique.size) return;
  const groups = new Map(devices.map((i) => [i.id, new Set([i.id])]));
  function join(a: string, b: string) {
    const first = groups.get(a)!,
      second = groups.get(b)!;
    if (first === second) return;
    for (const id of second) {
      first.add(id);
      groups.set(id, first);
    }
  }
  // A horizontal slide moves both members of each pair equally. The common
  // midpoint displacement therefore requires the entire stage to slide,
  // including its axis devices. Generate only these feasible group moves.
  for (const stage of stages) {
    const members = [...stage.pairs.flat(), ...stage.axis];
    for (const id of members.slice(1)) join(members[0]!, id);
  }
  const bounds = visibleInstanceBounds(local, resolver);
  const lookup = buildEndpointObjectLookup(local);
  const byNet = new Map<string, ColumnPin[]>();
  const links: { a: string; b: string; dx: number }[] = [];
  for (const device of devices)
    for (const { name } of conductingPins(device, resolver)) {
      const net = roles.pinNet(device.id, name);
      if (!net || roles.rails.has(net)) continue;
      const contact = resolveEndpointConnection(
        local,
        resolver,
        { kind: "terminal", instanceId: device.id, pinName: name },
        lookup,
      );
      if (!contact?.outward || contact.outward.x || !contact.outward.y)
        continue;
      const pin = {
        id: device.id,
        ...contact.contactPoint,
        direction: contact.outward.y,
      };
      const peers = byNet.get(net) ?? [];
      for (const peer of peers) {
        if (
          peer.id === pin.id ||
          peer.direction !== -pin.direction ||
          (peer.y - pin.y) * pin.direction <= 0
        )
          continue;
        const dx = peer.x - pin.x;
        if (dx) {
          const ends = unique.get(net);
          if (
            ends?.has(pin.id) &&
            ends.has(peer.id) &&
            !(dx % document.presentation.grid)
          )
            links.push({ a: pin.id, b: peer.id, dx });
          continue;
        }
        // A contact behind another device on the same column cannot be read
        // as a direct connection, even if it belongs to the same tapped net.
        const blocked = bounds.some(
          ({ id, bounds: box }) =>
            id !== pin.id &&
            id !== peer.id &&
            box.x <= pin.x &&
            pin.x <= box.x + box.width &&
            box.y < Math.max(pin.y, peer.y) &&
            box.y + box.height > Math.min(pin.y, peer.y),
        );
        if (!blocked) join(pin.id, peer.id);
      }
      peers.push(pin);
      byNet.set(net, peers);
    }

  let best:
    | { group: Set<string>; shift: number; gain: number; cost: number }
    | undefined;
  for (const { a, b, dx } of links) {
    for (const [id, shift] of [
      [a, dx],
      [b, -dx],
    ] as const) {
      const group = groups.get(id)!;
      if (group.has(a) && group.has(b)) continue;
      const gain = links.filter((link) => {
        if (group.has(link.a)) return !group.has(link.b) && link.dx === shift;
        return group.has(link.b) && link.dx === -shift;
      }).length;
      const cost = group.size * Math.abs(shift);
      if (
        best &&
        (gain < best.gain || (gain === best.gain && cost >= best.cost))
      )
        continue;
      const collision = bounds.some(
        (moved) =>
          group.has(moved.id) &&
          bounds.some(
            (other) =>
              !group.has(other.id) &&
              boxesIntersect(
                { ...moved.bounds, x: moved.bounds.x + shift },
                other.bounds,
              ),
          ),
      );
      if (!collision) best = { group, shift, gain, cost };
    }
  }
  if (!best) return;
  const result = new Map(poses);
  for (const id of best.group) {
    const old = poses.get(id)!;
    result.set(id, {
      ...old,
      position: { x: old.position.x + best.shift, y: old.position.y },
    });
  }
  return result;
}
