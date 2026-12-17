import { plannedContacts } from "../planning-reuse.js";
import {
  endpointKey,
  intersectSegments,
  objectStyleProfile,
  projectPointToSegment,
  resolveDocumentRoutingGeometry,
  resolveDocumentStyleProfile,
  resolveEndpointConnection,
  resolvePrimitiveStrokeWidth,
  type EndpointConnection,
  type VisualDiagnostic,
} from "@icm/derived";
import {
  transformPoint,
  type Point,
  type SchematicDocument,
  type SymbolPrimitive,
} from "@icm/model";
import {
  resolveAdaptiveSignalFlowBlockLayout,
  resolveInstanceSymbol,
  type SymbolResolver,
  type AdaptiveSignalFlowBlockLayout,
} from "@icm/symbols";
import { flattenSvgPathV2, PATH_TOLERANCE } from "./energy-svg-path.js";

type Segment = { from: Point; to: Point };

type Ink =
  | { kind: "stroke"; paths: readonly (readonly Point[])[]; radius: number }
  | { kind: "fill"; polygon: readonly Point[] }
  | { kind: "circle"; center: Point; inner: number; outer: number };

const pathCache = new WeakMap<
  Extract<SymbolPrimitive, { kind: "path" }>,
  Point[][]
>();

function primitiveInk(
  primitive: SymbolPrimitive,
  transform: (point: Point) => Point,
  radius: number,
): Ink[] {
  switch (primitive.kind) {
    case "line":
      return [
        {
          kind: "stroke",
          paths: [[transform(primitive.from), transform(primitive.to)]],
          radius,
        },
      ];
    case "polyline":
      return [
        { kind: "stroke", paths: [primitive.points.map(transform)], radius },
      ];
    case "polygon": {
      const polygon = primitive.points.map(transform);
      const ink: Ink[] = [];
      if (primitive.fill === "foreground") ink.push({ kind: "fill", polygon });
      if (primitive.stroke !== "none")
        ink.push({
          kind: "stroke",
          paths: [[...polygon, polygon[0]!]],
          radius,
        });
      return ink;
    }
    case "circle": {
      const filled = primitive.fill === "foreground";
      if (!filled && primitive.stroke === "none") return [];
      return [
        {
          kind: "circle",
          center: transform(primitive.center),
          inner: filled ? 0 : Math.max(0, primitive.radius - radius),
          outer: primitive.radius + (primitive.stroke === "none" ? 0 : radius),
        },
      ];
    }
    case "path": {
      let paths = pathCache.get(primitive);
      if (!paths) {
        paths = flattenSvgPathV2(primitive.data);
        pathCache.set(primitive, paths);
      }
      return [
        {
          kind: "stroke",
          paths: paths.map((path) => path.map(transform)),
          radius: radius + PATH_TOLERANCE,
        },
      ];
    }
  }
}

function pointSegmentDistanceSquared(point: Point, from: Point, to: Point) {
  return (
    projectPointToSegment(point, from, to)?.distanceSquared ??
    (point.x - from.x) ** 2 + (point.y - from.y) ** 2
  );
}

function strokeHit(from: Point, to: Point, a: Point, b: Point, radius: number) {
  if (
    Math.min(from.x, to.x) > Math.max(a.x, b.x) + radius ||
    Math.max(from.x, to.x) < Math.min(a.x, b.x) - radius ||
    Math.min(from.y, to.y) > Math.max(a.y, b.y) + radius ||
    Math.max(from.y, to.y) < Math.min(a.y, b.y) - radius
  )
    return false;
  return (
    intersectSegments(from, to, a, b) !== null ||
    Math.min(
      pointSegmentDistanceSquared(from, a, b),
      pointSegmentDistanceSquared(to, a, b),
      pointSegmentDistanceSquared(a, from, to),
      pointSegmentDistanceSquared(b, from, to),
    ) <=
      radius ** 2
  );
}

function inkHit({ from, to }: Segment, ink: Ink): boolean {
  switch (ink.kind) {
    case "circle":
      return (
        pointSegmentDistanceSquared(ink.center, from, to) <= ink.outer ** 2 &&
        Math.max(
          (from.x - ink.center.x) ** 2 + (from.y - ink.center.y) ** 2,
          (to.x - ink.center.x) ** 2 + (to.y - ink.center.y) ** 2,
        ) >=
          ink.inner ** 2
      );
    case "stroke":
      return ink.paths.some((path) =>
        path
          .slice(1)
          .some((point, i) => strokeHit(from, to, path[i]!, point, ink.radius)),
      );
    case "fill": {
      let inside = false;
      for (const [i, a] of ink.polygon.entries()) {
        const b = ink.polygon[(i + 1) % ink.polygon.length]!;
        if (intersectSegments(from, to, a, b)) return true;
        if (
          a.y > from.y !== b.y > from.y &&
          from.x < a.x + ((from.y - a.y) * (b.x - a.x)) / (b.y - a.y)
        )
          inside = !inside;
      }
      return inside;
    }
  }
}

function ownExit(pin: EndpointConnection, toward: Point): boolean {
  if (!pin.outward) return false;
  const dx = toward.x - pin.contactPoint.x;
  const dy = toward.y - pin.contactPoint.y;
  // A sideways departure can still leave the terminal without crossing the body.
  return dx * pin.outward.x + dy * pin.outward.y >= 0;
}

function overlaps(a: Segment, b: Segment) {
  if (intersectSegments(a.from, a.to, b.from, b.to)?.kind !== "overlap")
    return false;
  const axis =
    Math.abs(a.to.x - a.from.x) > Math.abs(a.to.y - a.from.y) ? "x" : "y";
  return (
    Math.min(
      Math.max(a.from[axis], a.to[axis]),
      Math.max(b.from[axis], b.to[axis]),
    ) -
      Math.max(
        Math.min(a.from[axis], a.to[axis]),
        Math.min(b.from[axis], b.to[axis]),
      ) >
    1e-6
  );
}

function adaptivePrimitives(
  {
    body: { x, y, width, height },
    pinSpan,
    shape,
  }: AdaptiveSignalFlowBlockLayout,
  center: Point,
): SymbolPrimitive[] {
  const right = x + width;
  const bottom = y + height;
  const taper = shape === "right-tapered-trapezoid" ? height / 4 : 0;
  return [
    {
      kind: "line",
      from: { x: center.x - pinSpan, y: center.y },
      to: { x, y: center.y },
    },
    {
      kind: "polyline",
      points: [
        { x, y },
        { x: right, y: y + taper },
        { x: right, y: bottom - taper },
        { x, y: bottom },
        { x, y },
      ],
      style: { strokeRole: "emphasis" },
    },
    {
      kind: "line",
      from: { x: right, y: center.y },
      to: { x: center.x + pinSpan, y: center.y },
    },
  ];
}

/** Gate 0 uses painted symbol geometry and physical Base Net route ownership. */
export function measureWireIntegrityV2(
  document: SchematicDocument,
  resolver: SymbolResolver,
  visual: readonly VisualDiagnostic[],
  stop?: () => boolean,
) {
  const candidates = visual.filter(
    ({ code }) => code === "VISUAL_WIRE_THROUGH_SYMBOL",
  );
  const candidateIds = new Set(candidates.map(({ objectIds }) => objectIds[1]));
  const profile = resolveDocumentStyleProfile(document.presentation);
  const symbols = document.instances.flatMap((instance) => {
    if (!candidateIds.has(instance.id)) return [];
    const placement = instance.placement;
    const resolved = resolveInstanceSymbol(resolver, instance);
    if (!placement || !resolved) return [];
    const style = objectStyleProfile(profile, instance);
    const adaptive = resolveAdaptiveSignalFlowBlockLayout(
      resolved.definition,
      instance.signalFlowParameters,
    );
    const center = resolved.definition.formulaPresentation?.center;
    const hidden = new Set(resolved.variant?.hiddenPrimitiveParts);
    const primitives =
      adaptive && center
        ? adaptivePrimitives(adaptive, center)
        : [
            ...resolved.definition.primitives,
            ...(resolved.variant?.additionalPrimitives ?? []),
          ];
    const ink = primitives.flatMap((primitive) => {
      if (primitive.part && hidden.has(primitive.part)) return [];
      const transform = (point: Point) => {
        if (
          primitive.kind !== "line" ||
          !primitive.part?.startsWith("upright-")
        )
          return transformPoint(point, placement.position, placement);
        const center = {
          x: (primitive.from.x + primitive.to.x) / 2,
          y: (primitive.from.y + primitive.to.y) / 2,
        };
        const placed = transformPoint(center, placement.position, placement);
        return {
          x: placed.x + point.x - center.x,
          y: placed.y + point.y - center.y,
        };
      };
      return primitiveInk(
        primitive,
        transform,
        (resolvePrimitiveStrokeWidth(
          style,
          primitive.style?.strokeRole,
          primitive.style?.strokeWidth,
        ) ?? style.strokes.symbol) / 2,
      );
    });
    return [{ id: instance.id, ink }];
  });
  if (stop?.()) return;
  const routing = resolveDocumentRoutingGeometry(document, resolver);
  if (stop?.()) return;
  const contacts = plannedContacts(document, resolver, routing);
  if (stop?.()) return;
  const terminals = (pin: EndpointConnection) => {
    const endpoints = contacts.byEndpointKey.get(endpointKey(pin.endpoint))
      ?.endpoints ?? [pin.endpoint];
    return endpoints.flatMap((endpoint) => {
      if (endpoint.kind !== "terminal") return [];
      const connection =
        endpoint === pin.endpoint
          ? pin
          : resolveEndpointConnection(document, resolver, endpoint);
      return connection ? [{ id: endpoint.instanceId, connection }] : [];
    });
  };
  const inkById = new Map(symbols.map(({ id, ink }) => [id, ink]));
  const wireThroughSymbol = candidates.filter(
    ({ objectIds: [routeId, instanceId], parameters }) => {
      const route = routeId && routing.routes.get(routeId);
      const index = parameters?.segmentIndex;
      if (!route || !instanceId || typeof index !== "number") return false;
      const segment = route.segments[index];
      if (!segment) return false;
      if (
        index === 0 &&
        terminals(route.endpointConnections.from).some(
          ({ id, connection }) =>
            id === instanceId && ownExit(connection, segment.to),
        )
      )
        return false;
      if (
        index === route.segments.length - 1 &&
        terminals(route.endpointConnections.to).some(
          ({ id, connection }) =>
            id === instanceId && ownExit(connection, segment.from),
        )
      )
        return false;
      return inkById.get(instanceId)?.some((mark) => inkHit(segment, mark));
    },
  ).length;

  if (stop?.()) return;
  const routes = [...routing.routes.values()];
  let foreignRouteOverlaps = 0;
  for (const [index, route] of routes.entries()) {
    if (stop?.()) return;
    for (let i = index + 1; i < routes.length; i++) {
      if (stop?.()) return;
      const other = routes[i]!;
      if (route.netId === other.netId) continue;
      for (const segment of route.segments) {
        for (const candidate of other.segments) {
          if (stop?.()) return;
          if (overlaps(segment, candidate)) foreignRouteOverlaps++;
        }
      }
    }
  }
  if (stop?.()) return;
  return {
    wireThroughSymbol,
    unsafeProblems: wireThroughSymbol + foreignRouteOverlaps,
  };
}
