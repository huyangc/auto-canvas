import { plannedContacts } from "../planning-reuse.js";
import {
  deriveElectricalTopologyProjection,
  diagnoseLabelClearance,
  endpointKey,
  isSchematicAnnotationVisible,
  resolveEndpointConnection,
  resolveCommittedDocumentLogicalNets,
  resolveVisualAnchor,
  visibleInstanceBounds,
} from "@icm/derived";
import {
  transformPoint,
  type Annotation,
  type CircuitProject,
  type DerivedRect,
  type Point,
  type RouteEndpoint,
  type SchematicDocument,
  type SymbolPrimitive,
} from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { pinPoints } from "../geometry.js";
import type { NetRoles } from "../net-roles.js";
import { devicePins } from "../placement-connectivity.js";
import { channelPinsV2, isMarkerV2 } from "./energy-device-roles.js";
import {
  routeEndpointNodeId,
  type RouteGeometryPair,
} from "./energy-routing.js";
import { existsSimplePathThrough } from "./energy-feedback-path.js";
import { buildMergedNetWires } from "./energy-wire-merge.js";
import type { detectHorizontalMirrorSymmetryV2 } from "./energy-symmetry.js";
import { isSignalPortV2, passiveNetLinksV2 } from "./energy-net-conventions.js";
import type { ObstacleModel } from "./router-grid.js";
import type { CompiledCircuitIR } from "./types.js";

type RailRole = "supply" | "ground";
type Span = { minY: number; maxY: number };

export interface SignalEnvelopeV2 {
  ceiling: number;
  floor: number;
}

export function signalEnvelopeV2(
  rails: SignalEnvelopeV2,
  core: Span,
  grid: number,
): SignalEnvelopeV2 {
  return {
    ceiling: rails.ceiling <= core.minY + 2 * grid ? rails.ceiling : Infinity,
    floor: rails.floor >= core.maxY - 2 * grid ? rails.floor : -Infinity,
  };
}

export function includeRailY(
  rails: SignalEnvelopeV2,
  role: RailRole | undefined,
  minY: number,
  maxY = minY,
): void {
  if (role === "supply") rails.ceiling = Math.min(rails.ceiling, minY);
  if (role === "ground") rails.floor = Math.max(rails.floor, maxY);
}

export function signalLimitsV2(
  envelope: SignalEnvelopeV2,
  own: Span,
): SignalEnvelopeV2 {
  return {
    ceiling: Number.isFinite(envelope.ceiling)
      ? Math.min(envelope.ceiling, own.minY)
      : -Infinity,
    floor: Number.isFinite(envelope.floor)
      ? Math.max(envelope.floor, own.maxY)
      : Infinity,
  };
}

type Segment = { from: Point; to: Point };

export interface PortExteriorV2 {
  contact: Point;
  axis: "x" | "y";
  direction: number;
  logicalNet: string;
}

function portExteriorV2(
  contact: Point,
  outward: Point,
  logicalNet: string,
): PortExteriorV2 {
  const axis = Math.abs(outward.x) > Math.abs(outward.y) ? "x" : "y";
  return { contact, axis, direction: -Math.sign(outward[axis]), logicalNet };
}

/** Farthest exterior reach of the portion of a segment inside the strip. */
export function portExteriorDepthV2(
  { contact, axis, direction }: PortExteriorV2,
  { from, to }: Segment,
  halfWidth: number,
): number {
  const across = axis === "x" ? "y" : "x";
  const offset = from[across] - contact[across];
  const delta = to[across] - from[across];
  const start = (from[axis] - contact[axis]) * direction;
  const end = (to[axis] - contact[axis]) * direction;
  if (delta === 0)
    return Math.abs(offset) <= halfWidth ? Math.max(start, end) : 0;
  const a = (-halfWidth - offset) / delta;
  const b = (halfWidth - offset) / delta;
  const lo = Math.max(0, Math.min(a, b));
  const hi = Math.min(1, Math.max(a, b));
  if (lo > hi) return 0;
  return start + (end - start) * (end > start ? hi : lo);
}

export function signalPortExteriorsV2(
  document: SchematicDocument,
  resolver: SymbolResolver,
  effectiveRails: ReadonlyMap<string, RailRole>,
  routePairs: readonly RouteGeometryPair[],
  _project?: Pick<CircuitProject, "componentDefinitions">,
) {
  const ports = document.instances.filter(
    (inst) => inst.placement && isSignalPortV2(inst),
  );
  if (!ports.length || !routePairs.length) return [];

  const projection = deriveElectricalTopologyProjection(document, resolver);
  const logicalOf = (base: string) =>
    projection.logicalNetByBaseNet.get(base) ?? base;
  const terminalCounts = new Map<string, number>();
  for (const { id, terminals } of document.nets) {
    const net = logicalOf(id);
    terminalCounts.set(net, (terminalCounts.get(net) ?? 0) + terminals.length);
  }
  const wired = new Set([...projection.routeIncidence.values()].flat());
  const halfWidth = 1.5 * document.presentation.grid;
  return ports.flatMap(({ id }) => {
    const endpoint = {
      kind: "terminal",
      instanceId: id,
      pinName: "P",
    } as const;
    const key = endpointKey(endpoint);
    const base = projection.endpointToBaseNet.get(key);
    if (!base) return [];
    const logicalNet = logicalOf(base);
    if (
      effectiveRails.has(base) ||
      effectiveRails.has(logicalNet) ||
      ((terminalCounts.get(logicalNet) ?? 0) < 2 && !wired.has(key))
    )
      return [];
    const pin = resolveEndpointConnection(document, resolver, endpoint);
    if (!pin?.outward) return [];
    const exterior = portExteriorV2(pin.contactPoint, pin.outward, logicalNet);
    let depth = 1;
    let obstructed = false;
    for (const route of routePairs) {
      for (const segment of route.segments) {
        const reach = portExteriorDepthV2(exterior, segment, halfWidth);
        // Only foreign signals enclose the pin, but any visible wire
        // behind it interferes with an otherwise open approach.
        if (reach > 1) obstructed = true;
        if (route.logicalNet !== logicalNet) depth = Math.max(depth, reach);
      }
    }
    return [{ id, base, ...exterior, depth, enclosed: depth > 1, obstructed }];
  });
}

export function enclosedSignalPortsV2(
  ...args: Parameters<typeof signalPortExteriorsV2>
) {
  return signalPortExteriorsV2(...args).filter((port) => port.enclosed);
}

export function routingPortExteriorsV2(
  ir: CompiledCircuitIR,
  pins: ObstacleModel["pins"],
): PortExteriorV2[] {
  const terminalCounts = new Map<string, number>();
  for (const { logicalNetId, terminals } of ir.nets.values()) {
    terminalCounts.set(
      logicalNetId,
      (terminalCounts.get(logicalNetId) ?? 0) + terminals.length,
    );
  }
  return pins.flatMap(({ instanceId, pinName, netId, contact, outward }) => {
    if (ir.instances.get(instanceId)?.kind !== "port" || pinName !== "P")
      return [];
    const net = netId === undefined ? undefined : ir.nets.get(netId);
    if (
      !net ||
      net.isRail ||
      ir.effectiveRails.has(net.logicalNetId) ||
      (terminalCounts.get(net.logicalNetId) ?? 0) < 2
    )
      return [];
    return [portExteriorV2(contact, outward, net.logicalNetId)];
  });
}

export function countHorizontalBreachesV2(
  segments: readonly Segment[],
  limits: SignalEnvelopeV2,
  grid: number,
): number {
  let north = 0;
  let south = 0;
  for (const { from, to } of segments) {
    if (from.y !== to.y) continue;
    const length = Math.abs(from.x - to.x);
    if (from.y < limits.ceiling - 1) north += length;
    if (from.y > limits.floor + 1) south += length;
  }
  return Number(north >= 2 * grid) + Number(south >= 2 * grid);
}

export function countSignalEnvelopeBreachesV2(
  document: SchematicDocument,
  resolver: SymbolResolver,
  effectiveRails: ReadonlyMap<string, RailRole>,
  routePairs: readonly RouteGeometryPair[],
  project?: Pick<CircuitProject, "componentDefinitions">,
  feedbackNets: ReadonlySet<string> = new Set(),
): number {
  const projection = deriveElectricalTopologyProjection(document, resolver);
  const logicalOf = (base: string) =>
    projection.logicalNetByBaseNet.get(base) ?? base;
  const logicalRails = new Map(
    [...effectiveRails].map(([net, role]) => [logicalOf(net), role]),
  );
  const instances = new Map(document.instances.map((i) => [i.id, i]));
  const markerRole = (id: string) => {
    const symbol = instances.get(id)?.symbolId;
    return symbol === "ground"
      ? "ground"
      : symbol === "vdd-port"
        ? "supply"
        : undefined;
  };
  const core = { minY: Infinity, maxY: -Infinity };
  const rails = { ceiling: Infinity, floor: -Infinity };
  for (const { id, bounds: box } of visibleInstanceBounds(document, resolver)) {
    const inst = instances.get(id);
    if (!inst?.placement) continue;
    includeRailY(rails, markerRole(inst.id), box.y, box.y + box.height);
    if (!isMarkerV2(inst, resolver, project)) {
      core.minY = Math.min(core.minY, box.y);
      core.maxY = Math.max(core.maxY, box.y + box.height);
    }
  }

  const railColumns = new Map<string, Set<number>>();
  const terminalSpans = new Map<string, Span>();
  for (const { instanceId, pinName, point } of pinPoints(document, resolver)) {
    includeRailY(rails, markerRole(instanceId), point.y);
    const base = projection.endpointToBaseNet.get(
      endpointKey({ kind: "terminal", instanceId, pinName }),
    );
    if (!base) continue;
    const logical = logicalOf(base);
    const rail = logicalRails.get(logical);
    if (rail && !isMarkerV2(instances.get(instanceId)!, resolver, project)) {
      const xs = railColumns.get(base) ?? new Set<number>();
      xs.add(point.x);
      railColumns.set(base, xs);
    }
    if (rail) continue;
    const span = terminalSpans.get(logical) ?? {
      minY: Infinity,
      maxY: -Infinity,
    };
    span.minY = Math.min(span.minY, point.y);
    span.maxY = Math.max(span.maxY, point.y);
    terminalSpans.set(logical, span);
  }

  const signalSegments = new Map<string, Segment[]>();
  for (const { logicalNet, segments } of routePairs) {
    const rail = logicalRails.get(logicalNet);
    if (rail) {
      for (const { from, to } of segments) {
        includeRailY(
          rails,
          rail,
          Math.min(from.y, to.y),
          Math.max(from.y, to.y),
        );
      }
    } else {
      const list = signalSegments.get(logicalNet) ?? [];
      for (const segment of segments) list.push(segment);
      signalSegments.set(logicalNet, list);
    }
  }

  const grid = document.presentation.grid;
  const envelope = signalEnvelopeV2(rails, core, grid);
  const localRails = (role: RailRole) => {
    if (![...instances.keys()].some((id) => markerRole(id) === role))
      return false;
    const routes = routePairs.filter(
      ({ logicalNet }) => logicalRails.get(logicalNet) === role,
    );
    return ![...buildMergedNetWires(routes, "base")].some(([base, wires]) =>
      wires.horiz.some(
        ({ lo, hi }) =>
          hi - lo >= 4 * grid &&
          [...(railColumns.get(base) ?? [])].filter(
            (x) => x >= lo - grid && x <= hi + grid,
          ).length >= 2,
      ),
    );
  };
  const localGround = localRails("ground");
  const localSupply = localRails("supply");
  const couplingNets = new Set<string>();
  type Terminal = Extract<RouteEndpoint, { kind: "terminal" }>;
  const directReturns = new Map<
    string,
    { base: string; from: Terminal; to: Terminal }[]
  >();
  if (localGround) {
    const terminal = (instanceId: string, pinName: string): Terminal => ({
      kind: "terminal",
      instanceId,
      pinName,
    });
    const baseNet = (end: Terminal) =>
      projection.endpointToBaseNet.get(endpointKey(end));
    const pinNet = (instanceId: string, pinName: string) => {
      const base = baseNet(terminal(instanceId, pinName));
      return base ? logicalOf(base) : undefined;
    };
    const links = passiveNetLinksV2(document.instances, resolver, { pinNet });
    for (const instance of document.instances) {
      const ch = channelPinsV2(instance, resolver, project);
      const pins = devicePins(instance, resolver);
      const rolePins = (role: "input" | "output") =>
        pins.filter((pin) => pin.role.includes(role)).map(({ name }) => name);
      const inputs = ch ? [ch.gate] : rolePins("input");
      const outputs = ch ? [ch.drain] : rolePins("output");
      for (const input of inputs) {
        const to = terminal(instance.id, input);
        const base = baseNet(to);
        if (!base) continue;
        for (const output of outputs) {
          const from = terminal(instance.id, output);
          if (baseNet(from) !== base) continue;
          const net = logicalOf(base);
          const returns = directReturns.get(net) ?? [];
          returns.push({ base, from, to });
          directReturns.set(net, returns);
        }
      }
      if (!ch) continue;
      const gate = pinNet(instance.id, ch.gate);
      if (!gate) continue;
      for (const pin of [ch.drain, ch.source]) {
        const net = pinNet(instance.id, pin);
        if (net && !logicalRails.has(net) && links.get(gate)?.has(net)) {
          couplingNets.add(net);
          couplingNets.add(gate);
        }
      }
    }
  }
  let contactEvidence: ReturnType<typeof plannedContacts> | undefined;
  const wrapsDirectReturn = (
    net: string,
    segments: readonly Segment[],
    floor: number,
  ) => {
    const returns = directReturns.get(net);
    if (!returns) return false;
    const { byEndpointKey } = (contactEvidence ??= plannedContacts(
      document,
      resolver,
    ));
    return returns.some(({ base, from, to }) => {
      const routes = routePairs.filter(({ netId }) => netId === base);
      const start = routeEndpointNodeId(byEndpointKey, base, from);
      const end = routeEndpointNodeId(byEndpointKey, base, to);
      return segments
        .filter(
          ({ from, to }) =>
            from.y > floor + 1 && from.y === to.y && from.x !== to.x,
        )
        .every(({ from, to }) =>
          existsSimplePathThrough(
            routes,
            start,
            { x: (from.x + to.x) / 2, y: from.y },
            end,
          ),
        );
    });
  };
  let breaches = 0;
  let northFeedback = 0;
  let southFeedback = 0;
  let southBreaches = 0;
  let southPassiveFeedback = false;
  for (const [net, segments] of signalSegments) {
    const own = terminalSpans.get(net) ?? { minY: Infinity, maxY: -Infinity };
    if (!terminalSpans.has(net)) {
      for (const { from, to } of segments) {
        own.minY = Math.min(own.minY, from.y, to.y);
        own.maxY = Math.max(own.maxY, from.y, to.y);
      }
    }
    const limits = signalLimitsV2(envelope, own);
    const north = countHorizontalBreachesV2(
      segments,
      { ...limits, floor: Infinity },
      grid,
    );
    const south = countHorizontalBreachesV2(
      segments,
      { ...limits, ceiling: -Infinity },
      grid,
    );
    breaches += north + south;
    if (north && localSupply && feedbackNets.has(net)) northFeedback++;
    if (south && localGround) {
      southBreaches++;
      if (
        directReturns.has(net)
          ? wrapsDirectReturn(net, segments, limits.floor)
          : feedbackNets.has(net)
      )
        southFeedback++;
      else if (couplingNets.has(net)) southPassiveFeedback = true;
    }
  }
  return (
    breaches -
    (northFeedback <= 2 ? northFeedback : 0) -
    (southFeedback <= 2 ? southFeedback : 0) -
    Number(southBreaches === 1 && southPassiveFeedback)
  );
}

export function uprightLabelRotationV2(
  annotation: Annotation,
): 0 | 90 | undefined {
  if (
    annotation.kind !== "net-label" &&
    annotation.kind !== "instance-label" &&
    annotation.kind !== "power-label"
  )
    return undefined;
  const rotation = ((annotation.rotation % 360) + 360) % 360;
  return rotation === 180 ? 0 : rotation === 270 ? 90 : undefined;
}

export function countUpsideDownLabelsV2(
  document: SchematicDocument,
  resolver: SymbolResolver,
  mirror: ReturnType<typeof detectHorizontalMirrorSymmetryV2>,
): number {
  const rotated = document.annotations.filter(
    (a) => uprightLabelRotationV2(a) === 0,
  );
  if (!rotated.length) return 0;
  const logical = resolveCommittedDocumentLogicalNets(document);
  return rotated.filter((annotation) => {
    if (
      !isSchematicAnnotationVisible(
        document,
        annotation,
        logical,
        undefined,
        resolver,
      )
    )
      return false;
    const owner =
      annotation.anchor.kind === "object"
        ? annotation.anchor.objectId
        : undefined;
    if (owner && mirror.lowerIds.has(owner)) return false;
    if (annotation.kind !== "power-label" || !mirror.axes.size) return true;
    const { position } = resolveVisualAnchor(
      document,
      resolver,
      annotation.anchor,
    );
    return ![...mirror.axes].some(
      (axis) =>
        position.y > axis &&
        document.annotations.some((top) => {
          if (
            top === annotation ||
            top.kind !== "power-label" ||
            !isSchematicAnnotationVisible(
              document,
              top,
              logical,
              undefined,
              resolver,
            )
          )
            return false;
          const p = resolveVisualAnchor(
            document,
            resolver,
            top.anchor,
          ).position;
          return (
            p.y < axis &&
            Math.abs(p.x - position.x) <= 20 &&
            Math.abs((p.y + position.y) / 2 - axis) <= 30
          );
        }),
    );
  }).length;
}

function expandRect(box: DerivedRect, pad: number): DerivedRect {
  return {
    x: box.x - pad,
    y: box.y - pad,
    width: box.width + 2 * pad,
    height: box.height + 2 * pad,
  };
}

/** Liang–Barsky clipping against the four box edges, including tangencies. */
function segmentHitsRect(from: Point, to: Point, box: DerivedRect): boolean {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  let enter = 0;
  let exit = 1;
  for (const [slope, offset] of [
    [-dx, from.x - box.x],
    [dx, box.x + box.width - from.x],
    [-dy, from.y - box.y],
    [dy, box.y + box.height - from.y],
  ] as const) {
    if (slope === 0) {
      if (offset < 0) return false;
    } else if (slope < 0) {
      enter = Math.max(enter, offset / slope);
    } else {
      exit = Math.min(exit, offset / slope);
    }
    if (enter > exit) return false;
  }
  return true;
}

function pointInPolygon(point: Point, vertices: readonly Point[]): boolean {
  let inside = false;
  for (const [i, a] of vertices.entries()) {
    const b = vertices[(i + 1) % vertices.length]!;
    if (
      a.y > point.y !== b.y > point.y &&
      point.x < a.x + ((point.y - a.y) * (b.x - a.x)) / (b.y - a.y)
    ) {
      inside = !inside;
    }
  }
  return inside;
}

function primitiveHitsRect(
  primitive: SymbolPrimitive,
  toDocument: (point: Point) => Point,
  box: DerivedRect,
): boolean {
  switch (primitive.kind) {
    case "line":
      return segmentHitsRect(
        toDocument(primitive.from),
        toDocument(primitive.to),
        box,
      );
    case "polyline":
    case "polygon": {
      const points = primitive.points.map(toDocument);
      const closed = primitive.kind === "polygon";
      return (
        points.some((point, i) => {
          const next = points[i + 1] ?? (closed ? points[0] : undefined);
          return next !== undefined && segmentHitsRect(point, next, box);
        }) ||
        (closed &&
          pointInPolygon(
            {
              x: box.x + box.width / 2,
              y: box.y + box.height / 2,
            },
            points,
          ))
      );
    }
    case "circle": {
      const { x, y } = toDocument(primitive.center);
      const dx = Math.max(0, box.x - x, x - box.x - box.width);
      const dy = Math.max(0, box.y - y, y - box.y - box.height);
      return Math.hypot(dx, dy) <= primitive.radius;
    }
    case "path": {
      const bounds = primitive.bounds;
      if (!bounds) return true;
      const a = toDocument({ x: bounds.x, y: bounds.y });
      const b = toDocument({
        x: bounds.x + bounds.width,
        y: bounds.y + bounds.height,
      });
      return (
        Math.max(a.x, b.x) >= box.x &&
        Math.min(a.x, b.x) <= box.x + box.width &&
        Math.max(a.y, b.y) >= box.y &&
        Math.min(a.y, b.y) <= box.y + box.height
      );
    }
  }
}

export function countTrueLabelClearanceV2(
  document: SchematicDocument,
  resolver: SymbolResolver,
): number {
  const instById = new Map(document.instances.map((inst) => [inst.id, inst]));
  const diagnostics = diagnoseLabelClearance(document, resolver).filter(
    (diagnostic) => diagnostic.code === "VISUAL_LABEL_CLEARANCE",
  );
  return diagnostics.filter(({ bounds, objectIds: [, ...conflictIds] }) => {
    if (!bounds || !conflictIds.length) return true;
    const padBox = expandRect(bounds, 1);
    return conflictIds.some((id) => {
      const inst = instById.get(id);
      if (!inst) return true;
      const placement = inst.placement;
      if (!placement) return true;
      const resolved = resolver.resolve(inst.symbolId, inst.symbolVariantId);
      if (!resolved) return true;
      const hidden = new Set(resolved.variant?.hiddenPrimitiveParts);
      const primitives = [
        ...resolved.definition.primitives,
        ...(resolved.variant?.additionalPrimitives ?? []),
      ].filter((primitive) => !primitive.part || !hidden.has(primitive.part));
      return (
        !primitives.length ||
        primitives.some((primitive) =>
          primitiveHitsRect(
            primitive,
            (point) => transformPoint(point, placement.position, placement),
            padBox,
          ),
        )
      );
    });
  }).length;
}

export function countInteriorMarkersV2(
  document: SchematicDocument,
  roles: NetRoles,
  core: ReturnType<typeof visibleInstanceBounds>,
  mirror: ReturnType<typeof detectHorizontalMirrorSymmetryV2>,
) {
  const minX = Math.min(...core.map(({ bounds }) => bounds.x));
  const maxX = Math.max(...core.map(({ bounds }) => bounds.x + bounds.width));
  const minY = Math.min(...core.map(({ bounds }) => bounds.y));
  const maxY = Math.max(...core.map(({ bounds }) => bounds.y + bounds.height));
  const grid = document.presentation.grid;
  const stackedSupply = document.instances.some(
    ({ id, symbolId }) => symbolId === "vdd-port" && mirror.lowerIds.has(id),
  );
  let buriedSupplyMarkers = 0;
  const interiorPortIds = new Set<string>();
  for (const instance of document.instances) {
    if (!instance.placement) continue;
    const { x, y } = instance.placement.position;
    if (
      instance.symbolId === "vdd-port" &&
      !stackedSupply &&
      y > minY + 2 * grid &&
      core.some(
        ({ bounds }) =>
          bounds.y + bounds.height < y &&
          bounds.x - grid <= x &&
          x <= bounds.x + bounds.width + grid,
      )
    )
      buriedSupplyMarkers++;
    if (
      !isSignalPortV2(instance) ||
      x <= minX ||
      x >= maxX ||
      y <= minY ||
      y >= maxY
    )
      continue;
    const net = roles.pinNet(instance.id, "P");
    const role = net && roles.byNet.get(net);
    if (role === "input" || role === "output") interiorPortIds.add(instance.id);
  }
  return { buriedSupplyMarkers, interiorPortIds };
}
