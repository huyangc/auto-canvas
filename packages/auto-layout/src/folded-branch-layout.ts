import { buildEndpointObjectLookup } from "@icm/derived";
import type { Instance, SchematicDocument } from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { pinPoints, transformPoint } from "./geometry.js";
import {
  classifyNets,
  familyCompatible,
  mosPolarity,
  type NetRoles,
} from "./net-roles.js";
import { isMarker } from "./placement-connectivity.js";
import { compareIds } from "./recognize.js";
import { stackHolds, stackPairs, type Stack } from "./stack-snap.js";
import { resolvedSymmetry } from "./symmetry.js";
import type { Placement } from "./types.js";

/** A folded output has two facing, complementary drains. The input pair
 * lands on the opposite cascodes' sources, one distinct drain per branch. */
interface Fold {
  moving: Instance;
  anchored: Instance;
  load: Instance;
  input: Instance;
  dx: number;
}

function foldedLegs(
  devices: Instance[],
  stacks: Stack[],
  seats: Map<string, Placement>,
  roles: NetRoles,
) {
  const byId = new Map(devices.map((i) => [i.id, i]));
  const result: Fold[] = [];
  for (const stack of stacks) {
    if (stack.a.pin.name !== "D" || stack.b.pin.name !== "D") continue;
    for (const [a, b] of [
      [stack.a, stack.b],
      [stack.b, stack.a],
    ] as const) {
      const moving = byId.get(a.id)!,
        anchored = byId.get(b.id)!;
      const kind = mosPolarity(moving.symbolId);
      if (
        !kind ||
        !mosPolarity(anchored.symbolId) ||
        mosPolarity(anchored.symbolId) === kind
      )
        continue;
      const ma = seats.get(a.id)!,
        mb = seats.get(b.id)!;
      const dx =
        transformPoint(b.pin.at, mb.position, mb).x -
        transformPoint(a.pin.at, ma.position, ma).x;
      if (!dx) continue;
      const aligned = new Map(seats).set(a.id, {
        ...ma,
        position: { x: ma.position.x + dx, y: ma.position.y },
      });
      if (!stackHolds(stack, aligned)) continue;
      const source = roles.pinNet(b.id, "S");
      if (!source) continue;
      const inputs = devices.filter(
        (i) =>
          mosPolarity(i.symbolId) === kind &&
          roles.pinNet(i.id, "D") === source,
      );
      if (inputs.length !== 1) continue;
      const loadStack = stacks.find(
        (s) =>
          [s.a, s.b].some((end) => end.id === a.id && end.pin.name === "S") &&
          stackHolds(s, seats),
      );
      if (!loadStack) continue;
      const end = loadStack.a.id === a.id ? loadStack.b : loadStack.a;
      const load = byId.get(end.id)!;
      if (end.pin.name === "D" && mosPolarity(load.symbolId) === kind)
        result.push({ moving, anchored, load, input: inputs[0]!, dx });
    }
  }
  return result;
}

/** Exact marker seats preserve the relative approach of a formal input to
 * its gate. A shared marker follows the nearest pin on its own logical net
 * only when every equally close terminal translates the same way. */
function moveMarkers(
  document: SchematicDocument,
  resolver: SymbolResolver,
  roles: NetRoles,
  shifts: Map<string, number>,
) {
  const { logicalNetResolution } = buildEndpointObjectLookup(document);
  const logical = (base: string | undefined) =>
    base && (logicalNetResolution.byBaseNetId.get(base)?.id ?? base);
  const markers = new Set(document.instances.filter(isMarker).map((i) => i.id));
  const pins = pinPoints(document, resolver).map((p) => ({
    ...p,
    net: logical(roles.pinNet(p.instanceId, p.pinName)),
  }));
  const hosts = pins.filter((p) => !markers.has(p.instanceId));
  for (const p of pins.filter((p) => markers.has(p.instanceId) && p.net)) {
    const matching = hosts
      .filter((h) => h.net === p.net)
      .map((h) => ({
        dist: Math.abs(h.point.x - p.point.x) + Math.abs(h.point.y - p.point.y),
        dx: shifts.get(h.instanceId) ?? 0,
      }));
    const min = Math.min(...matching.map((h) => h.dist));
    const nearest = new Set(
      matching.filter((h) => h.dist === min).map((h) => h.dx),
    );
    if (nearest.size > 1) return false;
    if (nearest.size === 1) shifts.set(p.instanceId, [...nearest][0]!);
  }
  return true;
}

/** Exchange the two complete upper columns with the input pair and its
 * shared-source bias. Either polarity may be the row occupying the lanes.
 * Ambiguous or overlapping motifs never multiply the routing budget. */
export function foldedBranchLayouts(
  document: SchematicDocument,
  resolver: SymbolResolver,
): Map<string, Placement>[] {
  const devices = document.instances
    .filter((i) => !isMarker(i))
    .sort((a, b) => compareIds(a.id, b.id));
  // The movable stacks, both inputs and their bias occupy seven same-polarity
  // devices. The two opposite cascodes must also be present.
  const pCount = devices.filter(
    (i) => mosPolarity(i.symbolId) === "pmos",
  ).length;
  const nCount = devices.filter(
    (i) => mosPolarity(i.symbolId) === "nmos",
  ).length;
  if (Math.min(pCount, nCount) < 2 || Math.max(pCount, nCount) < 7) return [];
  const seats = new Map(
    document.instances.flatMap((i) =>
      i.placement ? [[i.id, i.placement] as const] : [],
    ),
  );
  if (seats.size !== document.instances.length) return [];
  const classified = classifyNets(document, resolver);
  const logical = buildEndpointObjectLookup(document).logicalNetResolution;
  // Count conduction ends and shared controls only where the base net is the
  // whole electrical net. A separately named fragment can carry another drain.
  const roles: NetRoles = {
    ...classified,
    pinNet: (id, pin) => {
      const base = classified.pinNet(id, pin);
      return base && logical.byBaseNetId.get(base)?.baseNetIds.length === 1
        ? base
        : undefined;
    },
  };
  const legs = foldedLegs(
    devices,
    stackPairs(devices, resolver, roles),
    seats,
    roles,
  );
  const gate = (i: Instance) => roles.pinNet(i.id, "G");
  const sharedGate = (a: Instance, b: Instance) =>
    !!gate(a) && gate(a) === gate(b) && familyCompatible(a, b);
  for (const [index, a] of legs.entries())
    for (const b of legs.slice(index + 1)) {
      if (
        a.dx !== b.dx ||
        a.dx % document.presentation.grid ||
        !sharedGate(a.moving, b.moving) ||
        !sharedGate(a.anchored, b.anchored) ||
        !sharedGate(a.load, b.load)
      )
        continue;
      const source = roles.pinNet(a.input.id, "S");
      if (
        !source ||
        source !== roles.pinNet(b.input.id, "S") ||
        roles.rails.has(source) ||
        !gate(a.input) ||
        !gate(b.input) ||
        gate(a.input) === gate(b.input) ||
        !familyCompatible(a.input, b.input)
      )
        continue;
      const bias = devices.filter(
        (i) =>
          mosPolarity(i.symbolId) === mosPolarity(a.input.symbolId) &&
          roles.pinNet(i.id, "D") === source,
      );
      if (bias.length !== 1) continue;
      const pos = (i: Instance) => seats.get(i.id)!.position;
      if (
        pos(a.moving).y !== pos(b.moving).y ||
        pos(a.input).y !== pos(a.moving).y ||
        pos(b.input).y !== pos(a.input).y ||
        pos(a.anchored).y !== pos(b.anchored).y ||
        pos(a.load).y !== pos(b.load).y
      )
        continue;
      // Only exchange when the destination is actually occupied by the pair.
      const midpoint = (i: Instance, j: Instance) => (pos(i).x + pos(j).x) / 2;
      const inputShift =
        midpoint(a.moving, b.moving) - midpoint(a.input, b.input);
      if (inputShift !== -a.dx) continue;
      const shifts = new Map([
        [a.moving.id, a.dx],
        [b.moving.id, a.dx],
        [a.load.id, a.dx],
        [b.load.id, a.dx],
        [a.input.id, inputShift],
        [b.input.id, inputShift],
        [bias[0]!.id, inputShift],
      ]);
      if (shifts.size !== 7) continue;
      if (!moveMarkers(document, resolver, classified, shifts)) continue;
      return [
        new Map(
          [...seats].map(([id, pose]) => [
            id,
            {
              ...pose,
              position: {
                x: pose.position.x + (shifts.get(id) ?? 0),
                y: pose.position.y,
              },
            },
          ]),
        ),
      ];
    }
  return [];
}

export function preservesFoldedBranchContext(
  before: SchematicDocument,
  after: SchematicDocument,
  resolver: SymbolResolver,
  seats: ReadonlyMap<string, Placement>,
) {
  if (
    seats.size !== before.instances.length ||
    seats.size !== after.instances.length
  )
    return false;
  // Final translation can move the whole drawing. Relative device and port
  // positions and every orientation must survive the final facing pass.
  const dx = new Set<number>(),
    dy = new Set<number>();
  for (const i of after.instances) {
    const old = seats.get(i.id),
      next = i.placement;
    if (
      !old ||
      !next ||
      old.rotation !== next.rotation ||
      old.mirror !== next.mirror
    )
      return false;
    dx.add(next.position.x - old.position.x);
    dy.add(next.position.y - old.position.y);
  }
  if (dx.size !== 1 || dy.size !== 1) return false;
  const original = new Map(before.instances.map((i) => [i.id, i.placement]));
  const stages = resolvedSymmetry(
    before,
    resolver,
    classifyNets(before, resolver),
  ).components;
  return stages.every((s) =>
    s.pairs.every(([a, b]) => {
      const pa = original.get(a),
        pb = original.get(b),
        qa = seats.get(a),
        qb = seats.get(b);
      return (
        !!pa &&
        !!pb &&
        !!qa &&
        !!qb &&
        pa.position.x - pb.position.x === qa.position.x - qb.position.x &&
        pa.position.y - pb.position.y === qa.position.y - qb.position.y
      );
    }),
  );
}
