import {
  routeEnd,
  type Point,
  type Rect,
  type RouteBranch,
  type RouteEndpoint,
  type SchematicDocument,
} from "@icm/model";
import { resolveInstanceSymbol, type SymbolResolver } from "@icm/symbols";
import type {
  EndpointJoin,
  ResolvedDocumentRoutingGeometry,
} from "./resolved-route-geometry.js";
import {
  resolveDocumentStyleProfile,
  objectStyleProfile,
  sameDocumentStyle,
  type SchematicStyleProfile,
} from "./style-profile.js";
import type { resolveDocumentLogicalNets } from "./logical-net.js";
import { deriveMosBulkRouteFamily } from "./mos-bulk.js";
import { buildBoundsSpatialIndex, type SpatialEntry } from "./spatial-index.js";
import { strokePath, type SightlineTest } from "./wire-stroke.js";
import type { wireHopRuns } from "./wire-hops.js";

/** Aggregate ink stays an appearance choice on top of the kept Wire style. */
export function busStrokeProfile(
  profile: SchematicStyleProfile,
  memberCount: number,
): SchematicStyleProfile {
  return memberCount > 1
    ? {
        ...profile,
        strokes: { ...profile.strokes, wire: profile.strokes.wire * 1.5 },
      }
    : profile;
}

function aggregateMemberIds(
  document: SchematicDocument,
  resolver: SymbolResolver,
  endpoint: RouteEndpoint,
): readonly string[] | undefined {
  if (endpoint.kind === "junction")
    return document.junctions
      .find((junction) => junction.id === endpoint.junctionId)
      ?.members?.map((member) => member.id);
  const local =
    endpoint.pinName === "P"
      ? document.netlist?.terminals.find((terminal) =>
          terminal.interfaceInstanceIds.includes(endpoint.instanceId),
        )?.signal?.members
      : undefined;
  if (local) return local.map((member) => member.id);
  const instance = document.instances.find(
    (item) => item.id === endpoint.instanceId,
  );
  return instance
    ? resolveInstanceSymbol(resolver, instance)
        ?.definition.pins.find((pin) => pin.name === endpoint.pinName)
        ?.signalMembers?.map((member) => member.id)
    : undefined;
}

/** A small slash identifies a member takeoff without implying a bus-wide dot. */
export function busTapMarks(
  document: SchematicDocument,
  resolver: SymbolResolver,
  route: RouteBranch,
  centerline: readonly Point[],
): Array<{
  memberIds: readonly string[];
  from: Point;
  to: Point;
}> {
  if (centerline.length < 2) return [];
  return [route.start, routeEnd(route)].flatMap((endpoint, index) => {
    let memberIds: readonly string[];
    if (endpoint.memberId) memberIds = [endpoint.memberId];
    else if (route.members) {
      memberIds = route.members.map((member) =>
        index === 0 ? member.startMemberId : member.endMemberId,
      );
      const aggregate = aggregateMemberIds(document, resolver, endpoint);
      if (
        !aggregate ||
        (memberIds.length === aggregate.length &&
          memberIds.every((id, i) => id === aggregate[i]))
      )
        return [];
    } else return [];
    const points = index === 0 ? centerline : [...centerline].reverse();
    const origin = points[0];
    if (!origin) return [];
    const next = points.find(
      (point) => point.x !== origin.x || point.y !== origin.y,
    );
    if (!next) return [];
    const length = Math.hypot(next.x - origin.x, next.y - origin.y);
    const dx = (next.x - origin.x) / length;
    const dy = (next.y - origin.y) / length;
    const distance = Math.min(6, length / 2);
    const half = Math.min(3, length / 4);
    const center = { x: origin.x + dx * distance, y: origin.y + dy * distance };
    return [
      {
        memberIds,
        from: {
          x: center.x - (dx - dy) * half,
          y: center.y - (dy + dx) * half,
        },
        to: { x: center.x + (dx - dy) * half, y: center.y + (dy + dx) * half },
      },
    ];
  });
}

export function conductorDash(
  route: RouteBranch,
  bulk: boolean,
): readonly [number, number] | undefined {
  if (bulk) return [3, 3];
  if (route.styleOverride?.lineStyle === "dashed") return [6, 4];
  if (route.styleOverride?.lineStyle === "dotted") return [2, 3];
}

/** A short miter at a terminal or a retained two-arm junction belongs
 * to the conductor ink, with a new dash phase at each SVG subpath. */
export function wireMiter(join: EndpointJoin, profile: SchematicStyleProfile) {
  const length = 0.75 * Math.max(profile.strokes.wire, profile.strokes.symbol);
  const first =
    join.kind === "junction-miter"
      ? join.directions[0]
      : { x: -join.pinOutward.x, y: -join.pinOutward.y };
  const second =
    join.kind === "junction-miter" ? join.directions[1] : join.routeDirection;
  const far = (u: Point) => ({
    x: join.at.x + length * u.x,
    y: join.at.y + length * u.y,
  });
  return [far(first), join.at, far(second)];
}

/** At a retained junction a shared wire style survives the split. */
export function junctionStrokeProfile(
  profile: SchematicStyleProfile,
  junction: SchematicDocument["junctions"][number] | undefined,
  routes: readonly RouteBranch[],
) {
  const first = routes[0];
  const owner = junction?.documentStyle
    ? junction
    : first &&
        routes.every((r) =>
          sameDocumentStyle(first.documentStyle, r.documentStyle),
        )
      ? first
      : undefined;
  return busStrokeProfile(
    owner ? objectStyleProfile(profile, owner) : profile,
    junction?.members?.length ?? 0,
  );
}

type Patch = {
  ids: readonly string[];
  bounds: Rect;
  meets?: ((box: Rect) => boolean) | undefined;
  crosses?: SightlineTest | undefined;
};

/** Index the conductor paths, including miter bridges and bus taps.
 * Dots and arrows are separate marks. This is only for printed clearance.
 * Keep diagnostics and contacts on the original electrical geometry. */
export function createWireInkIndex(
  doc: SchematicDocument,
  resolver: SymbolResolver,
  routing: ResolvedDocumentRoutingGeometry,
  logical: ReturnType<typeof resolveDocumentLogicalNets>,
  hops: ReturnType<typeof wireHopRuns> | undefined,
) {
  const style = resolveDocumentStyleProfile(doc.presentation);
  const patches: SpatialEntry<Patch>[] = [];
  const paint =
    (ids: readonly string[], main = false) =>
    (
      bounds: Rect,
      meets?: (rect: Rect) => boolean,
      crosses?: SightlineTest,
    ) => {
      // Only the main path separates a caption from its owner. Decorative
      // taps and miter bridges still count for direct contact with ink.
      patches.push({
        bounds,
        value: { ids, bounds, meets, crosses: main ? crosses : undefined },
      });
    };
  const incident = new Map<string, RouteBranch[]>();
  for (const route of doc.routes) {
    const path = routing.routes.get(route.id);
    if (!path) continue;
    const profile = busStrokeProfile(
      objectStyleProfile(style, route),
      route.members?.length ?? 0,
    );
    const bulk = !!deriveMosBulkRouteFamily(doc, route);
    const dash = conductorDash(route, bulk);
    const rail =
      route.presentation === "power-rail" &&
      logical.byBaseNetId.get(route.netId)?.powerDomain === "vdd";
    const width = rail ? profile.strokes.powerRail : profile.strokes.wire;
    const add = paint([route.id]);
    strokePath(
      path.centerline,
      hops?.get(route.id),
      width,
      style.miterLimit,
      dash,
      paint([route.id], true),
    );
    for (const join of path.endpointJoins) {
      if (join.kind === "terminal-miter")
        strokePath(
          wireMiter(join, profile),
          undefined,
          profile.strokes.wire,
          style.miterLimit,
          dash,
          add,
        );
    }
    for (const tap of busTapMarks(doc, resolver, route, path.centerline)) {
      strokePath(
        [tap.from, tap.to],
        undefined,
        profile.strokes.wire,
        style.miterLimit,
        undefined,
        add,
      );
    }
    for (const e of [route.start, routeEnd(route)])
      if (e.kind === "junction") {
        const group = incident.get(e.junctionId) ?? [];
        group.push(route);
        incident.set(e.junctionId, group);
      }
  }
  const junctions = new Map(doc.junctions.map((j) => [j.id, j]));
  for (const join of routing.endpointJoins) {
    if (join.kind !== "junction-miter") continue;
    const group = incident.get(join.junctionId) ?? [];
    const profile = junctionStrokeProfile(
      style,
      junctions.get(join.junctionId),
      group,
    );
    strokePath(
      wireMiter(join, profile),
      undefined,
      profile.strokes.wire,
      style.miterLimit,
      undefined,
      paint(group.map((r) => r.id)),
    );
  }
  const index = buildBoundsSpatialIndex(patches, doc.presentation.grid * 8);
  const visit = (box: Rect, hit: (item: Patch) => void) => {
    if (box.width <= 0 || box.height <= 0) return;
    for (const item of index.queryBounds(box)) {
      const b = item.bounds;
      if (
        b.x < box.x + box.width &&
        b.y < box.y + box.height &&
        box.x < b.x + b.width &&
        box.y < b.y + b.height &&
        (!item.meets || item.meets(box))
      )
        hit(item);
    }
  };
  const at = (box: Rect) => {
    const ids = new Set<string>();
    visit(box, (item) => {
      for (const id of item.ids) ids.add(id);
    });
    return [...ids].sort();
  };
  // Keep the same hit test as at(), including hop sectors and dash
  // gaps. Only callers tracking the location of a contact need copies.
  const contactsAt = (box: Rect) => {
    const contacts: { id: string; bounds: Rect }[] = [];
    visit(box, (item) => {
      for (const id of item.ids)
        contacts.push({ id, bounds: { ...item.bounds } });
    });
    return contacts;
  };
  const crossings = (from: Point, to: Point) => {
    const span = {
      x: Math.min(from.x, to.x),
      y: Math.min(from.y, to.y),
      width: Math.abs(to.x - from.x),
      height: Math.abs(to.y - from.y),
    };
    const ids = new Set<string>();
    for (const item of index.queryBounds(span))
      if (item.crosses?.(from, to)) for (const id of item.ids) ids.add(id);
    return [...ids].sort();
  };
  return { at, contactsAt, crossings };
}
