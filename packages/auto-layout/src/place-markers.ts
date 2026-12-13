import {
  decoupledSignalPortClusters,
  isPortSymbol,
} from "./multi-port-nets.js";
import { portDirection } from "./port-convention.js";
import {
  markerBlocksJoin,
  straightJoins,
  symbolBlocksJoin,
} from "./straight-joins.js";
import { contactGeometryProblem, contactPolicy } from "./contact-placement.js";
import { freezePinGroups } from "./route.js";
import { visibleInstanceBounds, visibleSymbolInkBounds } from "@icm/derived";
import { deviceDescriptor } from "@icm/devices";
import type { Instance, SchematicDocument } from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import {
  channelPins,
  classifyNets,
  isMos,
  type NetRoles,
} from "./net-roles.js";
import { compareIds } from "./recognize.js";
import {
  cellPinOffset,
  CELL_PIN_SPACING,
  enclosingBox,
  geometryProblem,
  markerOffset,
  pinPoints,
  pinExit,
  placement,
  transformPoint,
  withPlacements,
} from "./geometry.js";
import { devicePins, isMarker } from "./placement-connectivity.js";
import { drivingOutput } from "./directed-blocks.js";
import {
  emptyChoices,
  emptyOverrides,
  type CellSide,
  type LayoutChoices,
  type LayoutOverrides,
} from "./layout-choices.js";
import {
  assignRailHosts,
  samePin,
  touchingPins,
  type RailHost,
  type TerminalRef,
} from "./pin-contacts.js";
import type { Placement } from "./types.js";

type PinPoint = ReturnType<typeof pinPoints>[number];

/**
 * R164: `classifyNets` cannot know the caller's fixed ids; a fixed block keeps
 * its pose, so it hosts no port and filters no seat.
 */
function withoutFixedBlocks(
  roles: NetRoles,
  fixed: ReadonlySet<string>,
): NetRoles {
  return roles.rightFacing &&
    [...fixed].some((id) => roles.rightFacing!.has(id))
    ? {
        ...roles,
        rightFacing: new Set(
          [...roles.rightFacing].filter((id) => !fixed.has(id)),
        ),
      }
    : roles;
}

/** R6a, pose-independent: a channel host pin is a MOS source or drain, or
 * either pin of a two-pin device. */
export function channelHostPin(
  instance: Instance,
  pinName: string,
  resolver: SymbolResolver,
): boolean {
  return isMos(instance.symbolId)
    ? ["D", "S"].includes(pinName)
    : devicePins(instance, resolver).length === 2;
}

/** R6a/T127, pose-independent: a device without a channel host (neither MOS
 * nor two-pin, nor a marker) offers one extra host pin; which one, and
 * whether any, depends on its pose (`extraRailHosts`). */
export function offersExtraHost(
  instance: Instance,
  resolver: SymbolResolver,
): boolean {
  return (
    !isMos(instance.symbolId) &&
    devicePins(instance, resolver).length !== 2 &&
    deviceDescriptor(instance.symbolId)?.deviceClass !== "net-marker"
  );
}

export function powerHosts(
  pins: PinPoint[],
  devices: Instance[],
  resolver: SymbolResolver,
  ground: boolean,
): PinPoint[] {
  return devices
    .flatMap((i) => {
      const candidates = pins.filter(
        (p) => p.instanceId === i.id && channelHostPin(i, p.pinName, resolver),
      );
      candidates.sort(
        (a, b) =>
          (ground ? b.point.y - a.point.y : a.point.y - b.point.y) ||
          a.point.x - b.point.x ||
          compareIds(a.pinName, b.pinName),
      );
      return candidates.slice(0, 1);
    })
    .sort(
      (a, b) => compareIds(a.instanceId, b.instanceId) || a.point.x - b.point.x,
    );
}

/** R6a/T127: the side of a pin's exit relative to its rail marker. */
function railExit(
  instance: Instance,
  pinName: string,
  resolver: SymbolResolver,
  ground: boolean,
): "toward" | "sideways" | "away" | undefined {
  const resolved = resolver.resolve(
    instance.symbolId,
    instance.symbolVariantId,
  );
  const pin = resolved?.definition.pins.find((p) => p.name === pinName);
  if (
    !pin ||
    !instance.placement ||
    resolved?.variant?.hiddenPinNames.includes(pinName)
  )
    return undefined;
  const exit = pinExit(pin, instance.placement);
  const rail = ground ? 1 : -1;
  return exit.y === rail ? "toward" : exit.y === -rail ? "away" : "sideways";
}

/** R6a/T127: a non-MOS device without a two-pin host offers one visible
 * rail pin whose exit faces the rail or leaves sideways. MOS gates on a rail
 * are appended last as fallback extra hosts only when no channel or non-MOS
 * extra host is available (avoiding parking gate-only rail markers at (0, 0)). */
export function extraRailHosts(
  pins: PinPoint[],
  devices: Instance[],
  resolver: SymbolResolver,
  ground: boolean,
): PinPoint[] {
  const rank = { toward: 0, sideways: 1 } as const;
  const nonMos = devices
    .filter((i) => offersExtraHost(i, resolver))
    .flatMap((i) => {
      const candidates = pins.flatMap((p) => {
        if (p.instanceId !== i.id) return [];
        const exit = railExit(i, p.pinName, resolver, ground);
        return exit === "toward" || exit === "sideways"
          ? [{ p, rank: rank[exit] }]
          : [];
      });
      candidates.sort(
        (a, b) =>
          a.rank - b.rank ||
          (ground ? b.p.point.y - a.p.point.y : a.p.point.y - b.p.point.y) ||
          a.p.point.x - b.p.point.x ||
          compareIds(a.p.pinName, b.p.pinName),
      );
      return candidates.slice(0, 1).map((c) => c.p);
    })
    .sort(
      (a, b) => compareIds(a.instanceId, b.instanceId) || a.point.x - b.point.x,
    );
  if (nonMos.length || powerHosts(pins, devices, resolver, ground).length)
    return nonMos;
  return devices
    .filter((i) => isMos(i.symbolId))
    .flatMap((i) =>
      pins.filter((p) => {
        if (p.instanceId !== i.id || p.pinName !== "G") return false;
        const exit = railExit(i, p.pinName, resolver, ground);
        return exit === "toward" || exit === "sideways";
      }),
    )
    .sort(
      (a, b) => compareIds(a.instanceId, b.instanceId) || a.point.x - b.point.x,
    );
}

/** R6a/T127: marker pin offsets from an extra host, nearest first: one
 * straight lead for a pin facing the rail, one bend for a sideways pin. */
function extraHostSeats(
  document: SchematicDocument,
  instance: Instance,
  pinName: string,
  resolver: SymbolResolver,
  ground: boolean,
): Array<{ x: number; y: number }> {
  const offset = markerOffset(document);
  const rail = ground ? 1 : -1;
  const side = railExit(instance, pinName, resolver, ground);
  if (side === "toward")
    return [
      { x: 0, y: rail * offset },
      { x: 0, y: rail * 2 * offset },
    ];
  if (side !== "sideways") return [];
  const pin = devicePins(instance, resolver).find((p) => p.name === pinName)!;
  const out = pinExit(pin, instance.placement!).x;
  const legs = [
    [1, 1],
    [2, 1],
    [1, 2],
    [2, 2],
  ] as const;
  return legs.map(([along, down]) => ({
    x: out * along * offset,
    y: rail * down * offset,
  }));
}

/** R12/T127: an extra host holds only while its marker sits at one of its
 * seats' shapes: straight below/above a rail-facing pin, or one bend out of
 * a sideways pin, each leg at most two marker offsets long. */
export function extraHostSeated(
  document: SchematicDocument,
  resolver: SymbolResolver,
  marker: PinPoint,
  host: PinPoint,
  ground: boolean,
): boolean {
  const instance = document.instances.find((i) => i.id === host.instanceId);
  if (!instance) return false;
  const side = railExit(instance, host.pinName, resolver, ground);
  const limit = 2 * markerOffset(document);
  const dx = marker.point.x - host.point.x;
  const down = (marker.point.y - host.point.y) * (ground ? 1 : -1);
  if (down <= 0 || down > limit) return false;
  if (side === "toward") return dx === 0;
  if (side !== "sideways") return false;
  const pin = devicePins(instance, resolver).find(
    (p) => p.name === host.pinName,
  )!;
  const along = dx * pinExit(pin, instance.placement!).x;
  return along > 0 && along <= limit;
}

function placePowerMarkers(
  document: SchematicDocument,
  markers: Instance[],
  devices: Instance[],
  pins: PinPoint[],
  resolver: SymbolResolver,
  roles: NetRoles,
  targets: Map<string, Placement>,
  fixed: ReadonlySet<string>,
  problem: (
    document: SchematicDocument,
    resolver: SymbolResolver,
  ) => string | undefined = geometryProblem,
) {
  const grid = document.presentation.grid;
  const contacts = touchingPins(document, resolver);
  const posed = devices.map((i) => ({
    ...i,
    placement: targets.get(i.id) ?? i.placement,
  }));
  const assignments = new Map<string, RailHost | undefined>();
  for (const symbol of ["ground", "vdd-port"]) {
    const nets = new Set(
      markers
        .filter((i) => i.symbolId === symbol)
        .map((i) => roles.pinNet(i.id, symbol === "ground" ? "0" : "P")),
    );
    for (const net of nets) {
      const members = markers.filter(
        (i) =>
          i.symbolId === symbol &&
          roles.pinNet(i.id, symbol === "ground" ? "0" : "P") === net,
      );
      const connected = pins.filter(
        (p) =>
          net !== undefined && roles.pinNet(p.instanceId, p.pinName) === net,
      );
      const ground = symbol === "ground";
      const hosts = assignRailHosts(
        members.map((i): TerminalRef => ({
          instanceId: i.id,
          pinName: ground ? "0" : "P",
        })),
        powerHosts(connected, devices, resolver, ground),
        extraRailHosts(connected, posed, resolver, ground),
        connected,
        contacts,
      );
      members.forEach((i, index) => assignments.set(i.id, hosts[index]));
    }
  }
  const used = new Map<string, number>();
  const fixedMarkers = document.instances.filter(
    (m) => isMarker(m) && fixed.has(m.id) && Boolean(m.placement),
  );
  const placed: Instance[] = [];
  const free = (i: Instance) =>
    !problem(
      withPlacements(
        {
          ...document,
          instances: [
            ...devices,
            ...fixedMarkers.filter((m) => m.id !== i.id),
            ...placed,
            i,
          ],
        },
        targets,
      ),
      resolver,
    );
  for (const i of markers) {
    if (fixed.has(i.id) && i.placement) {
      targets.set(i.id, structuredClone(i.placement));
      const pair = assignments.get(i.id);
      if (!pair?.extra) {
        const assigned = pair?.host;
        const key = assigned
          ? `${assigned.instanceId}:${assigned.pinName}`
          : i.symbolId;
        used.set(key, (used.get(key) ?? 0) + 1);
      }
      continue;
    }
    const ground = i.symbolId === "ground";
    const local = devicePins(i, resolver)[0]?.at ?? { x: 0, y: 0 };
    const pair = assignments.get(i.id);
    if (pair?.extra) {
      // T127: an extra host keeps its marker only on a free seat; otherwise
      // the marker shares the last channel host as R6a, or without one is
      // parked as an unhosted one and R43 joins it.
      const host = pair.host;
      const instance = posed.find((d) => d.id === host.instanceId)!;
      const seat = extraHostSeats(
        document,
        instance,
        host.pinName,
        resolver,
        ground,
      ).find((offset) => {
        targets.set(
          i.id,
          placement(
            host.point.x + offset.x - local.x,
            host.point.y + offset.y - local.y,
          ),
        );
        return free(i);
      });
      if (seat) {
        placed.push(i);
        continue;
      }
    }
    const assigned = pair?.extra ? pair.fallback : pair?.host;
    const key = assigned
      ? `${assigned.instanceId}:${assigned.pinName}`
      : i.symbolId;
    const index = used.get(key) ?? 0;
    used.set(key, index + 1);
    const host = assigned?.point ?? { x: 0, y: 0 };
    const defaultSeat = placement(
      host.x - local.x + index * grid,
      host.y +
        (ground ? markerOffset(document) : -markerOffset(document)) -
        local.y,
    );
    targets.set(i.id, defaultSeat);
    if (assigned && index === 0) {
      const hostInstance = posed.find((d) => d.id === assigned.instanceId);
      const seat =
        hostInstance &&
        railExit(hostInstance, assigned.pinName, resolver, ground) ===
          "sideways" &&
        !free(i) &&
        extraHostSeats(
          document,
          hostInstance,
          assigned.pinName,
          resolver,
          ground,
        ).find((offset) => {
          targets.set(
            i.id,
            placement(host.x + offset.x - local.x, host.y + offset.y - local.y),
          );
          return free(i);
        });
      if (!seat) targets.set(i.id, defaultSeat);
    }
    if (index > 0 || !assigned)
      for (let attempt = 0; attempt < 200; attempt++) {
        if (free(i)) break;
        targets.get(i.id)!.position.x += grid;
      }
    placed.push(i);
  }
}

/** All placement passes use the same net membership and pairing as routing. */
function localPortHosts(
  document: SchematicDocument,
  resolver: SymbolResolver,
  roles: NetRoles,
  pins: PinPoint[],
) {
  const hosts = new Map<string, PinPoint[]>();
  const seen = new Set<string>();
  const duplicate = new Set<string>();
  for (const i of document.instances) {
    if (!isPortSymbol(i.symbolId)) continue;
    const net = roles.pinNet(i.id, "P");
    if (!net) continue;
    if (seen.has(net)) duplicate.add(net);
    seen.add(net);
  }
  if (!duplicate.size) return hosts;
  for (const group of freezePinGroups(document, resolver)) {
    if (!duplicate.has(group.netId)) continue;
    const clusters = decoupledSignalPortClusters(
      document,
      group.netId,
      group.pins,
      roles,
      group.contacts,
      pins,
      group.portAssociations,
      { allowRails: true },
    );
    for (const cluster of clusters ?? []) {
      const points = cluster.hosts.flatMap((h) =>
        pins.filter((p) => samePin(p, h)),
      );
      if (points.length === cluster.hosts.length)
        hosts.set(cluster.port.instanceId, points);
    }
  }
  return hosts;
}

function localPortDistances(document: SchematicDocument, decoupled: boolean) {
  const offset = cellPinOffset(document);
  const grid = document.presentation.grid;
  const snap = (n: number) => Math.round(n / grid) * grid;
  if (!decoupled) {
    if (offset <= 40) return [offset];
    return [...new Set([offset, snap(offset / 2), grid * 2])].filter(
      (distance) => distance >= grid * 2,
    );
  }
  return [...new Set([snap(offset / 2), offset, snap(offset * 1.5)])].filter(
    (distance) => distance >= grid * 2,
  );
}

/** The full pin-to-pin stub must clear the visible bounds of intervening instances. */
function clearPortStub(
  bounds: ReturnType<typeof visibleInstanceBounds>,
  host: PinPoint,
  net: string,
  seat: Placement,
  portPin: ReturnType<typeof devicePins>[number] | undefined,
  horizontal: boolean,
) {
  const end = portPin
    ? transformPoint(portPin.at, seat.position, seat)
    : seat.position;
  const axis = horizontal ? "x" : "y";
  const segment = {
    net,
    axis,
    across: horizontal ? "y" : "x",
    line: horizontal ? host.point.y : host.point.x,
    low: Math.min(host.point[axis], end[axis]),
    high: Math.max(host.point[axis], end[axis]),
  } as const;
  return !bounds.some(
    (b) => b.id !== host.instanceId && symbolBlocksJoin(b.bounds, segment),
  );
}

function placeCellPins(
  document: SchematicDocument,
  deviceDocument: SchematicDocument,
  pins: PinPoint[],
  resolver: SymbolResolver,
  roles: NetRoles,
  targets: Map<string, Placement>,
  overrides: LayoutOverrides,
  choices: LayoutChoices,
  edgeOnly: ReadonlySet<string> = new Set(),
  frozen: ReadonlySet<string> = new Set(),
  localHosts = localPortHosts(document, resolver, roles, pins),
  problem: (
    document: SchematicDocument,
    resolver: SymbolResolver,
  ) => string | undefined = geometryProblem,
) {
  const grid = document.presentation.grid;
  const placed = new Set(frozen);
  const snap = (n: number) => Math.round(n / grid) * grid;
  const box = enclosingBox(deviceDocument, resolver);
  const exitAt = (host: PinPoint) => {
    const instance = deviceDocument.instances.find(
      (i) => i.id === host.instanceId,
    )!;
    const pin = devicePins(instance, resolver).find(
      (p) => p.name === host.pinName,
    )!;
    return pinExit(pin, targets.get(instance.id)!);
  };
  const entries = document.instances
    .filter((i) => ["port", "port-filled"].includes(i.symbolId))
    .map((i) => {
      const net = roles.pinNet(i.id, "P");
      const role = roles.byNet.get(net ?? "") ?? "internal";
      let side =
        role === "supply"
          ? "top"
          : role === "ground"
            ? "bottom"
            : role === "output"
              ? "right"
              : "left";
      const assigned = localHosts.get(i.id);
      const connected =
        assigned ??
        pins.filter(
          (p) =>
            net !== undefined && roles.pinNet(p.instanceId, p.pinName) === net,
        );
      const priority = (p: PinPoint) => {
        if (p.pinName === (role === "output" ? "D" : "G")) return 0;
        const instance = deviceDocument.instances.find(
          (j) => j.id === p.instanceId,
        )!;
        const pin = devicePins(instance, resolver).find(
          (pin) => pin.name === p.pinName,
        )!;
        return pin.role.includes(role === "output" ? "output" : "input")
          ? 1
          : 2;
      };
      if (!assigned)
        connected.sort(
          (a, b) =>
            priority(a) - priority(b) ||
            compareIds(a.instanceId, b.instanceId) ||
            compareIds(a.pinName, b.pinName),
        );
      // R164: a free directed block's output pin hosts the ports of its Net,
      // which seat on its right whatever the side choice.
      const driver = roles.rails.has(net ?? "")
        ? undefined
        : drivingOutput(
            deviceDocument,
            resolver,
            roles,
            net,
            roles.rightFacing ?? new Set(),
          );
      const driven = driver
        ? connected.findIndex(
            (p) =>
              p.instanceId === driver.instance.id &&
              p.pinName === driver.pin.name,
          )
        : -1;
      if (!assigned && driven > 0)
        connected.unshift(...connected.splice(driven, 1));
      const host = connected[0]?.point ?? {
        x: box.x + box.width / 2,
        y: box.y + box.height / 2,
      };
      if (driven === 0 || (!assigned && driven > 0)) side = "right";
      else if (side === "left" || side === "right") {
        const centre = box.x + box.width / 2;
        side =
          host.x < centre
            ? "left"
            : host.x > centre
              ? "right"
              : role === "output"
                ? "right"
                : "left";
        side = overrides.sides.get(i.id) ?? side;
        choices.sides.set(i.id, side as CellSide);
      }
      const vertical = side === "left" || side === "right";
      return {
        i,
        side,
        vertical,
        net,
        decoupled: assigned !== undefined,
        count: connected.length,
        connected,
        singleHost:
          (assigned || !roles.rails.has(net ?? "")) && connected.length === 1
            ? connected[0]
            : undefined,
        coordinate: snap(vertical ? host.y : host.x),
      };
    });
  // R71/R93: reserve local seats in id order; blocked seats use R19/R20.
  for (const entry of [...entries].sort((a, b) => compareIds(a.i.id, b.i.id))) {
    if (edgeOnly.has(entry.i.id) || frozen.has(entry.i.id)) continue;
    const seats: Placement[] = [];
    const host = entry.singleHost;
    if (host) {
      const exit = exitAt(host);
      for (const distance of localPortDistances(document, entry.decoupled))
        seats.push(
          placement(
            snap(host.point.x + exit.x * distance),
            snap(host.point.y + exit.y * distance),
            exit.x > 0 ? "horizontal" : "none",
            exit.y < 0 ? 90 : exit.y > 0 ? 270 : 0,
          ),
        );
    } else if (
      !roles.rails.has(entry.net ?? "") &&
      entry.connected.length === 2
    ) {
      const [left, right] = [...entry.connected].sort(
        (a, b) => a.point.x - b.point.x,
      ) as [PinPoint, PinPoint];
      const gates = [left, right].every((p) => {
        const instance = deviceDocument.instances.find(
          (i) => i.id === p.instanceId,
        )!;
        return channelPins(instance.symbolId)?.gate === p.pinName;
      });
      const a = exitAt(left),
        b = exitAt(right);
      if (
        gates &&
        left.point.y === right.point.y &&
        left.point.x < right.point.x &&
        a.x > 0 &&
        b.x < 0 &&
        a.y === 0 &&
        b.y === 0
      ) {
        const x = snap((left.point.x + right.point.x) / 2),
          offset = snap(cellPinOffset(document) / 2);
        seats.push(
          placement(x, snap(left.point.y - offset), "none", 90),
          placement(x, snap(left.point.y + offset), "none", 270),
        );
      }
    }
    const occupied = document.instances.filter(
      (i) =>
        i.id === entry.i.id ||
        !isMarker(i) ||
        i.symbolId === "ground" ||
        i.symbolId === "vdd-port" ||
        placed.has(i.id),
    );
    const guardStub = host && (entry.decoupled || cellPinOffset(document) > 40);
    const bounds =
      guardStub && seats.length
        ? visibleInstanceBounds(
            withPlacements(
              {
                ...document,
                instances: occupied.filter((i) => i.id !== entry.i.id),
              },
              targets,
            ),
            resolver,
          )
        : [];
    for (const p of seats) {
      if (
        guardStub &&
        !clearPortStub(
          bounds,
          host,
          entry.net!,
          p,
          devicePins(entry.i, resolver)[0],
          !!exitAt(host).x,
        )
      )
        continue;
      targets.set(entry.i.id, p);
      if (
        !problem(
          withPlacements({ ...document, instances: occupied }, targets),
          resolver,
        )
      ) {
        placed.add(entry.i.id);
        choices.sides.delete(entry.i.id);
        break;
      }
      targets.delete(entry.i.id);
    }
  }
  for (const side of ["left", "right", "top", "bottom"]) {
    const members = entries.filter(
      (e) => e.side === side && !placed.has(e.i.id),
    );
    // Move the more flexible Net, keeping less connected hosts level.
    const settled: typeof entries = [];
    for (const entry of members.sort(
      (a, b) => a.count - b.count || compareIds(a.i.id, b.i.id),
    )) {
      const conflict = settled.find(
        (other) =>
          Math.abs(other.coordinate - entry.coordinate) < CELL_PIN_SPACING,
      );
      const direction =
        conflict && entry.coordinate < conflict.coordinate ? -1 : 1;
      for (
        let attempt = 0;
        attempt < 200 &&
        settled.some(
          (other) =>
            Math.abs(other.coordinate - entry.coordinate) < CELL_PIN_SPACING,
        );
        attempt++
      )
        entry.coordinate += direction * grid;
      settled.push(entry);
    }
    for (const entry of members.sort(
      (a, b) => a.coordinate - b.coordinate || compareIds(a.i.id, b.i.id),
    )) {
      const railPins = members
        .filter((other) => other.net === entry.net)
        .sort((a, b) => compareIds(a.i.id, b.i.id));
      const rank = railPins.indexOf(entry);
      const along = entry.vertical
        ? entry.coordinate
        : snap(
            box.x -
              cellPinOffset(document) -
              (railPins.length - 1 - rank) * CELL_PIN_SPACING,
          );
      // R62: duplicate rail Cell Pins must not sit on the same trunk level.
      // The first pin in routing order stays nearest the devices; later pins
      // step outward so their artwork cannot block that pin's horizontal trunk.
      const outward = entry.vertical ? 0 : rank * CELL_PIN_SPACING;
      const x = entry.vertical
        ? snap(
            side === "right"
              ? box.x + box.width + cellPinOffset(document)
              : box.x - cellPinOffset(document),
          )
        : along;
      const y = entry.vertical
        ? along
        : snap(
            side === "top"
              ? box.y - cellPinOffset(document) - outward
              : box.y + box.height + cellPinOffset(document) + outward,
          );
      targets.set(
        entry.i.id,
        placement(
          x,
          y,
          side === "right" ? "horizontal" : "none",
          side === "top" ? 90 : side === "bottom" ? 270 : 0,
        ),
      );
      // Grid nudges preserve the side ordering and the minimum label spacing.
      for (let attempt = 0; attempt < 200; attempt++) {
        const prior = document.instances.filter(
          (i) =>
            i.id === entry.i.id ||
            !isMarker(i) ||
            i.symbolId === "ground" ||
            i.symbolId === "vdd-port" ||
            placed.has(i.id),
        );
        if (
          !prior.some(
            (other) =>
              other.id !== entry.i.id &&
              problem(
                withPlacements(
                  { ...document, instances: [other, entry.i] },
                  targets,
                ),
                resolver,
              ),
          )
        )
          break;
        const p = targets.get(entry.i.id)!;
        if (entry.vertical) p.position.y += grid;
        else p.position.x += grid;
      }
      placed.add(entry.i.id);
    }
  }
}

/** R146: retain the ordinary edge fallback while considering every host. */
export function portSeatCandidates(
  document: SchematicDocument,
  resolver: SymbolResolver,
  portId: string,
  allowBlocked = false,
  includeCurrent = true,
  fixed: ReadonlySet<string> = new Set(),
): Placement[] {
  const roles = withoutFixedBlocks(classifyNets(document, resolver), fixed);
  return seatsForPort(
    { document, resolver, roles },
    portId,
    allowBlocked,
    includeCurrent,
  );
}

// Batch the host, join and contact geometry for one finished snapshot.
// The candidate list, occupancy and changed port remain query-local.
function portSeatGeometry(
  document: SchematicDocument,
  resolver: SymbolResolver,
  roles: NetRoles,
) {
  const devices = {
    ...document,
    instances: document.instances.filter((i) => !isMarker(i)),
  };
  const pins = pinPoints(devices, resolver);
  const joins =
    document.instances.length <= 40 ? straightJoins(document, resolver) : [];
  const localHosts = localPortHosts(document, resolver, roles, pins);
  const contacts = contactPolicy(document, freezePinGroups(document, resolver));
  return {
    devices,
    pins,
    joins,
    localHosts,
    contacts,
    bounds: visibleInstanceBounds(document, resolver),
  };
}

type PortQuery = {
  document: SchematicDocument;
  resolver: SymbolResolver;
  roles: NetRoles;
  geometry?: ReturnType<typeof portSeatGeometry>;
};

export function portSeatReader(
  document: SchematicDocument,
  resolver: SymbolResolver,
  roles = classifyNets(document, resolver),
) {
  const query: PortQuery = { document, resolver, roles };
  return (portId: string, at: Placement["position"] | Placement) =>
    seatsForPort(query, portId, false, false, at).length > 0;
}

function seatsForPort(
  query: PortQuery,
  portId: string,
  allowBlocked: boolean,
  includeCurrent: boolean,
  at?: Placement["position"] | Placement,
): Placement[] {
  const { document, resolver, roles } = query;
  const net = roles.pinNet(portId, "P");
  const port = document.instances.find((i) => i.id === portId);
  if (!port?.placement || !net || roles.rails.has(net)) return [];
  const {
    devices,
    pins,
    joins,
    localHosts,
    contacts,
    bounds: allBounds,
  } = (query.geometry ??= portSeatGeometry(document, resolver, roles));
  const seats = includeCurrent ? [port.placement] : [];
  const grid = document.presentation.grid;
  const snap = (n: number) => Math.round(n / grid) * grid;
  const assigned = localHosts.get(portId);
  const hosts =
    assigned ??
    pins
      .filter((p) => roles.pinNet(p.instanceId, p.pinName) === net)
      .sort(
        (a, b) =>
          compareIds(a.instanceId, b.instanceId) ||
          compareIds(a.pinName, b.pinName),
      );
  const bounds = allBounds.filter((b) => b.id !== portId);
  const portPin = devicePins(port, resolver)[0];
  for (const host of hosts) {
    const instance = devices.instances.find((i) => i.id === host.instanceId)!;
    const pin = devicePins(instance, resolver).find(
      (p) => p.name === host.pinName,
    )!;
    const exit = pinExit(pin, instance.placement!);
    for (const distance of [
      cellPinOffset(document) / 2,
      cellPinOffset(document),
      cellPinOffset(document) * 2,
      cellPinOffset(document) * 3,
    ]) {
      const seat = placement(
        snap(host.point.x + exit.x * distance),
        snap(host.point.y + exit.y * distance),
        exit.x > 0 ? "horizontal" : "none",
        exit.y < 0 ? 90 : exit.y > 0 ? 270 : 0,
      );
      if (
        (!assigned && (hosts.length !== 1 || distance <= 40)) ||
        clearPortStub(bounds, host, net, seat, portPin, !!exit.x)
      )
        seats.push(seat);
    }
  }
  if (hosts.length > 1) {
    const median = (values: number[]) => {
      const sorted = values.sort((a, b) => a - b);
      return (
        (sorted[Math.floor((sorted.length - 1) / 2)]! +
          sorted[Math.floor(sorted.length / 2)]!) /
        2
      );
    };
    const centers = [
      {
        x: median(hosts.map((h) => h.point.x)),
        y: median(hosts.map((h) => h.point.y)),
      },
    ];
    for (let a = 0; a < hosts.length; a++)
      for (const b of hosts.slice(a + 1))
        centers.push({
          x: (hosts[a]!.point.x + b.point.x) / 2,
          y: (hosts[a]!.point.y + b.point.y) / 2,
        });
    for (const center of centers)
      for (const [dx, dy, mirror, rotation] of [
        [-40, 0, "none", 0],
        [40, 0, "horizontal", 0],
        [0, -40, "none", 90],
        [0, 40, "none", 270],
      ] as const)
        seats.push(
          placement(snap(center.x + dx), snap(center.y + dy), mirror, rotation),
        );
  }
  // R164: a port of a free directed block's output Net stays on its right.
  const driver = drivingOutput(
    devices,
    resolver,
    roles,
    net,
    roles.rightFacing ?? new Set(),
  );
  const driverBox =
    driver &&
    (!assigned ||
      assigned.some(
        (p) =>
          p.instanceId === driver.instance.id && p.pinName === driver.pin.name,
      )) &&
    visibleInstanceBounds(
      { ...devices, instances: [driver.instance] },
      resolver,
    )[0]?.bounds;
  const seen = new Set<string>();
  const pose = at && "position" in at ? at : undefined;
  const point = at && "position" in at ? at.position : at;
  const usable = (seat: Placement) => {
    if (point && (point.x !== seat.position.x || point.y !== seat.position.y))
      return false;
    if (
      pose &&
      (seat.rotation !== pose.rotation || seat.mirror !== pose.mirror)
    )
      return false;
    const key = JSON.stringify(seat);
    if (seen.has(key)) return false;
    seen.add(key);
    if (
      driverBox &&
      portPin &&
      transformPoint(portPin.at, seat.position, seat).x <=
        driverBox.x + driverBox.width / 2
    )
      return false;
    const candidate = withPlacements(document, new Map([[portId, seat]]));
    return (
      (allowBlocked || !markerBlocksJoin(candidate, resolver, portId, joins)) &&
      !contactGeometryProblem(candidate, resolver, contacts)
    );
  };

  // A membership query can finish on a local seat. Run the same
  // driver, straight-join and contact checks as the full enumeration.
  // Otherwise continue to the edges in the original order.
  if (at) {
    const local = seats.find(usable);
    if (local) return [local];
    seats.length = 0;
  }
  const targets = new Map<string, Placement>();
  for (const i of document.instances)
    if (i.placement) targets.set(i.id, i.placement);
  for (const side of ["left", "right"] as const) {
    placeCellPins(
      document,
      devices,
      pins,
      resolver,
      roles,
      targets,
      { ...emptyOverrides(), sides: new Map([[portId, side]]) },
      emptyChoices(),
      new Set([portId]),
      new Set(
        document.instances.filter((i) => i.id !== portId).map((i) => i.id),
      ),
      localHosts,
    );
    const edge = targets.get(portId);
    if (edge) seats.push(edge);
  }
  // R19/R71 seeds stay on their existing pin exits. R146 may additionally
  // route one conventional horizontal seat beyond the outermost host, within
  // its cap. It depends only on host geometry, so reseating can reproduce it.
  const direction =
    document.instances.length <= 40
      ? portDirection(document, roles, net)
      : undefined;
  if (direction && hosts.length) {
    const right = direction === "output";
    const host = [...hosts].sort((a, b) =>
      right ? b.point.x - a.point.x : a.point.x - b.point.x,
    )[0]!;
    const seat = placement(
      snap(host.point.x + (right ? 1 : -1) * cellPinOffset(document)),
      snap(host.point.y),
      right ? "horizontal" : "none",
    );
    if (
      (!assigned && cellPinOffset(document) <= 40) ||
      clearPortStub(bounds, host, net, seat, portPin, true)
    )
      seats.push(seat);
  }
  return seats.filter(usable);
}

export function placeMarkers(
  document: SchematicDocument,
  resolver: SymbolResolver,
  roles: NetRoles,
  targets: Map<string, Placement>,
  overrides: LayoutOverrides,
  choices: LayoutChoices,
  fixed: ReadonlySet<string> = new Set(),
  problem: (
    document: SchematicDocument,
    resolver: SymbolResolver,
  ) => string | undefined = geometryProblem,
): void {
  const devices = document.instances
    .filter((i) => !isMarker(i))
    .sort((a, b) => compareIds(a.id, b.id));
  const deviceDocument = withPlacements(
    { ...document, instances: devices },
    targets,
  );
  const pins = pinPoints(deviceDocument, resolver);
  // Fixed markers keep their seats, so power-marker, R71, and R20 seat checks
  // must treat them as occupied before any marker seat is chosen.
  for (const i of document.instances)
    if (fixed.has(i.id) && i.placement && isMarker(i))
      targets.set(i.id, structuredClone(i.placement));
  const power = document.instances
    .filter((i) => ["ground", "vdd-port"].includes(i.symbolId))
    .sort((a, b) => compareIds(a.id, b.id));
  placePowerMarkers(
    document,
    power,
    devices,
    pins,
    resolver,
    roles,
    targets,
    fixed,
    problem,
  );
  const fixedPorts = new Set(
    document.instances
      .filter(
        (i) =>
          fixed.has(i.id) &&
          i.placement &&
          ["port", "port-filled"].includes(i.symbolId),
      )
      .map((i) => i.id),
  );
  placeCellPins(
    document,
    deviceDocument,
    pins,
    resolver,
    roles,
    targets,
    overrides,
    choices,
    new Set(),
    fixedPorts,
    undefined,
    problem,
  );
}

/** R72: reseat only reported, movable blockers, preserving every device exactly. */
export function nextMarkerPlacements(
  document: SchematicDocument,
  resolver: SymbolResolver,
  blockers: ReadonlySet<string>,
  fixed: ReadonlySet<string>,
): Map<string, Placement> | undefined {
  const targets = new Map(
    document.instances.map((i) => [i.id, structuredClone(i.placement!)]),
  );
  const roles = withoutFixedBlocks(classifyNets(document, resolver), fixed);
  const devices = document.instances.filter(
    (i) =>
      !isMarker(i) &&
      deviceDescriptor(i.symbolId)?.deviceClass !== "net-marker",
  );
  const deviceDocument = { ...document, instances: devices };
  const pins = pinPoints(deviceDocument, resolver);
  const ports = new Set(
    document.instances
      .filter(
        (i) =>
          blockers.has(i.id) &&
          !fixed.has(i.id) &&
          ["port", "port-filled"].includes(i.symbolId),
      )
      .map((i) => i.id),
  );
  const localHosts = localPortHosts(document, resolver, roles, pins);
  // Reuse R19/R20 and spacing against all stationary ports. R71 is disabled
  // only for blockers; the other local and edge seats stay exactly where they are.
  placeCellPins(
    document,
    deviceDocument,
    pins,
    resolver,
    roles,
    targets,
    { sides: new Map(), orientations: new Map() },
    { sides: new Map(), orientations: new Map() },
    ports,
    new Set(
      document.instances.filter((i) => !ports.has(i.id)).map((i) => i.id),
    ),
    localHosts,
  );
  const branchPins = pinPoints(document, resolver);
  // R43 rail rows are derived from geometry, never diagnostic coordinates.
  // A marker can clear every pin column and still touch a horizontal trunk;
  // advance past that span before asking the unchanged router to replan.
  const portsOnRail = new Set(
    document.instances
      .filter((i) => ["port", "port-filled"].includes(i.symbolId))
      .map((i) => i.id),
  );
  const rows = pins.map((p) => p.point.y);
  const centres = devices.map((i) => i.placement!.position.y);
  const rails = [...roles.rails].flatMap(([net, role]) => {
    const members = branchPins.filter(
      (p) =>
        roles.pinNet(p.instanceId, p.pinName) === net &&
        deviceDescriptor(
          document.instances.find((i) => i.id === p.instanceId)!.symbolId,
        )?.deviceClass !== "net-marker",
    );
    if (members.length < 2 || !rows.length) return [];
    const ground = role === "ground";
    const level = members[0]!.point.y;
    const outside = ground
      ? level > Math.max(...centres)
      : level < Math.min(...centres);
    const y =
      outside && members.every((p) => p.point.y === level)
        ? level
        : ground
          ? Math.max(...rows) + markerOffset(document) / 2
          : Math.min(...rows) - markerOffset(document) / 2;
    const levels = new Set([
      y,
      ...members
        .filter((p) => portsOnRail.has(p.instanceId))
        .map((p) => p.point.y),
    ]);
    const xs = members.map((p) => p.point.x);
    return [...levels].map((y) => ({
      y,
      left: Math.min(...xs),
      right: Math.max(...xs),
    }));
  });
  let moved = false;
  for (const i of [...document.instances].sort((a, b) =>
    compareIds(a.id, b.id),
  )) {
    if (!blockers.has(i.id) || fixed.has(i.id)) continue;
    const port = ports.has(i.id);
    if (!port && deviceDescriptor(i.symbolId)?.deviceClass !== "net-marker")
      continue;
    const old = i.placement!;
    const connected =
      localHosts.get(i.id) ??
      pins.filter(
        (p) =>
          roles.pinNet(p.instanceId, p.pinName) === roles.pinNet(i.id, "P"),
      );
    const host =
      connected.length === 1 &&
      (localHosts.has(i.id) || !roles.rails.has(roles.pinNet(i.id, "P") ?? ""))
        ? connected[0]
        : undefined;
    const hostInstance = host && devices.find((i) => i.id === host.instanceId);
    const hostPin =
      hostInstance &&
      devicePins(hostInstance, resolver).find((p) => p.name === host!.pinName);
    const exit = hostPin && pinExit(hostPin, hostInstance!.placement!);
    const snap = (n: number) =>
      Math.round(n / document.presentation.grid) * document.presentation.grid;
    const local =
      port &&
      host &&
      exit &&
      localPortDistances(document, localHosts.has(i.id)).some(
        (distance) =>
          old.position.x === snap(host.point.x + exit.x * distance) &&
          old.position.y === snap(host.point.y + exit.y * distance),
      );
    if (port && !local) targets.set(i.id, structuredClone(old));
    const target = targets.get(i.id)!;
    const axis =
      port && (target.rotation === 0 || target.rotation === 180) ? "y" : "x";
    // A local port first falls back to its R20 seat. An edge port and a power
    // marker advance to the next slot along the existing edge/rail, by id.
    const origin = target.position[axis];
    const step = port ? CELL_PIN_SPACING : document.presentation.grid;
    let free = false;
    for (let attempt = local ? 0 : 1; attempt < 400; attempt++) {
      // Nearest free slot in either direction; id order and positive ties are
      // stable. Moving across an entire trunk is unnecessary at its near end.
      const distance = Math.ceil(attempt / 2) * step;
      target.position[axis] = origin + (attempt % 2 ? distance : -distance);
      const candidate = withPlacements(document, targets);
      const resolved = resolver.resolve(i.symbolId, i.symbolVariantId);
      if (!resolved) break;
      const ink = visibleSymbolInkBounds(resolved, i.signalFlowParameters);
      const corners = [
        { x: ink.x, y: ink.y },
        { x: ink.x + ink.width, y: ink.y + ink.height },
      ].map((p) => transformPoint(p, target.position, target));
      const low = Math.min(...corners.map((p) => p[axis]));
      const high = Math.max(...corners.map((p) => p[axis]));
      // Avoid pin branch columns/rows without interpreting coordinates or Net
      // names in diagnostic prose. Existing routes remain subject to full replay.
      const branch = branchPins.some(
        (p) =>
          p.instanceId !== i.id &&
          p.point[axis] >= low &&
          p.point[axis] <= high,
      );
      const left = Math.min(...corners.map((p) => p.x)),
        right = Math.max(...corners.map((p) => p.x));
      const top = Math.min(...corners.map((p) => p.y)),
        bottom = Math.max(...corners.map((p) => p.y));
      const trunk = rails.some(
        (rail) =>
          top <= rail.y &&
          rail.y <= bottom &&
          left <= rail.right &&
          rail.left <= right,
      );
      if (!branch && !trunk && !geometryProblem(candidate, resolver)) {
        free = true;
        break;
      }
    }
    if (!free) return undefined;
    moved = true;
  }
  return moved ? targets : undefined;
}
