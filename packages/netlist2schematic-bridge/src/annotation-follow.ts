import { freezePinGroups, reanchorLabels } from "@icm/auto-layout";
import {
  createLabelClearanceContext,
  deriveElectricalTopologyProjection,
  endpointKey,
  isVisibleEndpoint,
  nearestRouteSegment,
  projectPointToRouteSegment,
  resolveAnnotationName,
  resolveDocumentRoutingGeometry,
  resolveEndpointPoint,
  resolveRouteAttachment,
  resolveVisualAnchor,
  type ResolvedDocumentRoutingGeometry,
} from "@icm/derived";
import type { SchematicEdit } from "@icm/edit-engine";
import {
  foldNetName,
  type Annotation,
  type Point,
  type SchematicDocument,
  type VisualAnchor,
} from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import type { FollowChange } from "./drawing-follow.js";
import { frameDisplacement } from "./drafting-follow.js";
import { NEAR_CAP_LABEL } from "./label-nearness.js";
import { savedNetIds } from "./follow-net.js";
import { translate } from "./native-geometry.js";
import type { NativePlan } from "./native-plan.js";
import { stableId } from "./python-json.js";

type RouteAnchor = Extract<VisualAnchor, { kind: "route" }>;
type AttachedAnchor = Exclude<VisualAnchor, { kind: "free" }>;
const rounded = (p: Point): Point => ({
  x: Math.round(p.x),
  y: Math.round(p.y),
});
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const upsert = (annotation: Annotation): SchematicEdit => ({
  kind: "upsert_schematic_annotation",
  annotation,
});

// Normalization at the end of the atomic edit can join and reverse Route
// legs. Address the selected conductor point on the wires the edits draw.
function writtenAnchor(
  anchor: RouteAnchor,
  final: ResolvedDocumentRoutingGeometry,
  drawn: ResolvedDocumentRoutingGeometry,
  originalNetId: string,
) {
  const route = final.routes.get(anchor.routeId);
  const leg = route?.segments.find((s) => s.address.legId === anchor.legId);
  const point = route && resolveRouteAttachment(route, anchor)?.conductorPoint;
  if (!leg || !point) return;
  const dx = leg.to.x - leg.from.x,
    dy = leg.to.y - leg.from.y;
  for (const candidate of drawn.routes.values()) {
    if (candidate.netId !== originalNetId) continue;
    for (const s of candidate.segments) {
      if ((s.to.x - s.from.x) * dy !== (s.to.y - s.from.y) * dx) continue;
      const hit = projectPointToRouteSegment(point, s);
      if (hit && hit.distanceSquared < 1e-8)
        return {
          ...anchor,
          routeId: s.address.routeId,
          legId: s.address.legId,
          t: hit.t,
        };
    }
  }
}

function drawnGeometry(
  seated: SchematicDocument,
  resolver: SymbolResolver,
  edits: SchematicEdit[],
) {
  const routes = new Map<string, SchematicDocument["routes"][number]>();
  const junctions = new Map(seated.junctions.map((j) => [j.id, j]));
  for (const e of edits) {
    if (e.kind === "set_route_path") routes.set(e.route.id, e.route);
    else if (e.kind === "remove_route_geometry") routes.delete(e.routeId);
    else if (e.kind === "add_junction" && !junctions.has(e.junctionId)) {
      junctions.set(e.junctionId, {
        id: e.junctionId,
        netId: e.netId,
        position: e.position,
      });
    }
  }
  return resolveDocumentRoutingGeometry(
    {
      ...seated,
      routes: [...routes.values()],
      junctions: [...junctions.values()],
    },
    resolver,
  );
}

function* nearSeat(anchor: AttachedAnchor): Generator<typeof anchor> {
  yield anchor;
  // Label type is independent of the routing grid. Move only its ink, along
  // the same leg or around the same pin, while retaining the authored look.
  if (anchor.kind === "object") {
    for (const gap of [8, 16, 24]) {
      for (const [dx, dy] of [
        [gap, 0],
        [0, -gap],
        [0, gap],
        [-gap, 0],
        [gap, -gap],
        [gap, gap],
      ] as const)
        yield {
          ...anchor,
          localOffset: {
            x: anchor.localOffset.x + dx,
            y: anchor.localOffset.y + dy,
          },
          fallbackPosition: {
            x: anchor.fallbackPosition.x + dx,
            y: anchor.fallbackPosition.y + dy,
          },
        };
    }
  } else {
    for (const t of [anchor.t, 0.5, 0.25, 0.75]) {
      for (const side of [1, -1])
        for (const offset of [0, -8, 8, -16, 16, -24, 24]) {
          yield {
            ...anchor,
            t,
            normalOffset: side * anchor.normalOffset + offset,
          };
        }
    }
  }
}

function generatedCapLabels(
  source: SchematicDocument,
  seated: SchematicDocument,
  resolver: SymbolResolver,
  plan: Pick<NativePlan, "powerMarkers">,
  topology: ReturnType<typeof deriveElectricalTopologyProjection>,
) {
  return plan.powerMarkers.flatMap((marker) => {
    if (marker.style !== "positive-cap" && marker.style !== "negative-cap")
      return [];
    const id = stableId("label", [marker.instanceId, "net-label"]);
    if (source.annotations.some((a) => a.id === id)) return [];
    const label = seated.annotations.find((a) => a.id === id);
    if (
      label?.anchor.kind !== "object" ||
      label.anchor.objectId !== marker.instanceId
    )
      return [];
    const endpoint = {
      kind: "terminal",
      instanceId: marker.instanceId,
      pinName: marker.pinName,
    } as const;
    return [
      {
        id,
        anchor: label.anchor,
        netId: marker.netId,
        position: resolveVisualAnchor(seated, resolver, label.anchor).position,
        name: foldNetName(resolveAnnotationName(seated, label)),
        component: topology.endpointToPhysicalComponent.get(
          endpointKey(endpoint),
        ),
      },
    ];
  });
}

function ownerShift(
  source: SchematicDocument,
  seated: SchematicDocument,
  resolver: SymbolResolver,
  netId: string | undefined,
  oldPoint: Point,
) {
  const sourcePins = source.nets.find((n) => n.id === netId)?.terminals ?? [];
  const nearestOwner = sourcePins
    .flatMap((pin) => {
      const endpoint = { kind: "terminal", ...pin } as const;
      const was = resolveEndpointPoint(source, resolver, endpoint);
      const now = resolveEndpointPoint(seated, resolver, endpoint);
      return was && now && isVisibleEndpoint(source, resolver, endpoint)
        ? [{ was, now }]
        : [];
    })
    .sort((a, b) => distance(a.was, oldPoint) - distance(b.was, oldPoint))[0];
  return nearestOwner && translate(nearestOwner.now, nearestOwner.was, -1);
}

function nearestPin(
  seated: SchematicDocument,
  resolver: SymbolResolver,
  ids: Set<string>,
  displaced: Point,
) {
  return seated.nets
    .filter((n) => ids.has(n.id))
    .flatMap((n) =>
      n.terminals.flatMap((p) => {
        const endpoint = { kind: "terminal", ...p } as const;
        const point = resolveEndpointPoint(seated, resolver, endpoint);
        const placement = seated.instances.find(
          (i) => i.id === p.instanceId,
        )?.placement;
        return point &&
          placement &&
          isVisibleEndpoint(seated, resolver, endpoint)
          ? [{ endpoint, point, placement }]
          : [];
      }),
    )
    .sort(
      (a, b) => distance(a.point, displaced) - distance(b.point, displaced),
    )[0];
}

export function annotationFollow(
  source: SchematicDocument,
  seated: SchematicDocument,
  resolver: SymbolResolver,
  plan: Pick<NativePlan, "edits" | "powerMarkers">,
): FollowChange[] {
  const current = new Map(seated.annotations.map((a) => [a.id, a]));
  const junctionNets = new Map(source.junctions.map((j) => [j.id, j.netId]));
  const freed = source.annotations.filter(
    (a) =>
      current.get(a.id)?.anchor.kind === "free" &&
      (a.anchor.kind === "route" ||
        (a.anchor.kind === "object" && junctionNets.has(a.anchor.objectId))),
  );
  if (!freed.length) return [];
  const sourceRouting = resolveDocumentRoutingGeometry(source, resolver);
  const routing = resolveDocumentRoutingGeometry(seated, resolver);
  const drawn = drawnGeometry(seated, resolver, plan.edits);
  const clearance = createLabelClearanceContext(seated, resolver);
  const topology = deriveElectricalTopologyProjection(seated, resolver);
  const frame = frameDisplacement(source, seated, resolver);
  const duplicates = generatedCapLabels(
    source,
    seated,
    resolver,
    plan,
    topology,
  );
  const labels = freed.filter(
    (a) => a.kind === "net-label" || a.kind === "power-label",
  );
  const preferredLabels = new Map(
    (labels.length
      ? reanchorLabels(
          seated,
          resolver,
          labels,
          freezePinGroups(source, resolver),
        )
      : []
    ).flatMap((e) =>
      e.kind === "upsert_schematic_annotation"
        ? [[e.annotation.id, e.annotation.anchor] as const]
        : [],
    ),
  );
  const changes: FollowChange[] = [];
  for (const original of freed) {
    const originalAnchor = original.anchor;
    if (originalAnchor.kind === "free") continue;
    const route =
      originalAnchor.kind === "route"
        ? sourceRouting.routes.get(originalAnchor.routeId)
        : undefined;
    const netId =
      original.netId ??
      (originalAnchor.kind === "object"
        ? junctionNets.get(originalAnchor.objectId)
        : route?.netId);
    const ids = netId ? savedNetIds(source, seated, netId) : new Set<string>();
    const before = resolveVisualAnchor(
      source,
      resolver,
      originalAnchor,
      sourceRouting,
    ).position;
    const conductor =
      route && originalAnchor.kind === "route"
        ? resolveRouteAttachment(route, originalAnchor)?.conductorPoint
        : undefined;
    const oldPoint = conductor ?? before;
    const shift =
      ownerShift(source, seated, resolver, netId, oldPoint) ?? frame;
    const displaced = rounded(translate(before, shift));
    const fallback = [
      upsert({ ...original, anchor: { kind: "free", position: displaced } }),
    ];
    const failure = (warning: string) =>
      changes.push({ ids: [original.id], edits: fallback, warning });
    if (!netId) {
      failure(
        "The annotation could not be attached because its original conductor was missing.",
      );
      continue;
    }

    let preferred: AttachedAnchor | undefined;
    let component: string | undefined;
    const chosen = preferredLabels.get(original.id);
    if (chosen?.kind === "route") {
      preferred = chosen;
      const start = seated.routes.find((r) => r.id === chosen.routeId)?.start;
      if (start)
        component = topology.endpointToPhysicalComponent.get(
          endpointKey(start),
        );
    } else if (chosen) {
      // A's pin fallback is free text at the nearest pin. Keep an object
      // anchor so the label follows that pin's instance on subsequent moves.
      const pin = nearestPin(seated, resolver, ids, displaced);
      if (pin) {
        const position = rounded(pin.point);
        preferred = {
          kind: "object",
          objectId: pin.endpoint.instanceId,
          localOffset: {
            x: position.x - pin.placement.position.x,
            y: position.y - pin.placement.position.y,
          },
          fallbackPosition: position,
        };
        component = topology.endpointToPhysicalComponent.get(
          endpointKey(pin.endpoint),
        );
      }
    } else if (original.kind === "route-marker") {
      const expected = { x: oldPoint.x + shift.x, y: oldPoint.y + shift.y };
      const best = [...routing.routes.values()]
        .filter((r) => ids.has(r.netId))
        .flatMap((r) => nearestRouteSegment(r, expected) ?? [])
        .sort((a, b) => a.distanceSquared - b.distanceSquared)[0];
      if (best) {
        preferred = {
          kind: "route",
          routeId: best.address.routeId,
          legId: best.address.legId,
          t: best.t,
          direction:
            originalAnchor.kind === "route"
              ? originalAnchor.direction
              : "forward",
          normalOffset:
            originalAnchor.kind === "route" ? originalAnchor.normalOffset : 0,
          orientation:
            originalAnchor.kind === "route"
              ? originalAnchor.orientation
              : "follow",
          fallbackPosition: rounded(best.point),
        };
      }
    }
    if (!preferred) {
      failure(
        "The annotation kept its displaced position because its conductor has no replacement anchor.",
      );
      continue;
    }
    const position = resolveVisualAnchor(
      seated,
      resolver,
      preferred,
      routing,
    ).position;
    const name = foldNetName(resolveAnnotationName(source, original));
    const matching =
      original.visible !== false && component !== undefined && chosen
        ? duplicates
            .filter(
              (candidate) =>
                candidate.netId === netId &&
                candidate.name === name &&
                candidate.component === component &&
                distance(position, candidate.position) <= NEAR_CAP_LABEL,
            )
            .sort(
              (a, b) =>
                distance(position, a.position) - distance(position, b.position),
            )[0]
        : undefined;
    if (preferred.kind === "object" && matching) preferred = matching.anchor;
    let accepted = false;
    for (const anchor of nearSeat(preferred)) {
      const candidate: Annotation = { ...original, anchor };
      const resolved = resolveVisualAnchor(seated, resolver, anchor, routing);
      if (!resolved.resolved) continue;
      const duplicate =
        matching &&
        distance(resolved.position, matching.position) <= NEAR_CAP_LABEL
          ? matching
          : undefined;
      // The renderer centres a current marker’s upright caption at the normal
      // offset. Only the arrowhead follows the segment's rotation.
      const ink =
        original.kind === "route-marker" &&
        original.markerKind === "current" &&
        anchor.kind === "route"
          ? {
              ...candidate,
              alignment: "middle" as const,
              rotation: 0 as const,
              anchor:
                anchor.orientation === "horizontal"
                  ? { ...anchor, normalOffset: 0 }
                  : anchor,
            }
          : candidate;
      if (
        original.visible !== false &&
        clearance.conflicts(ink).some((id) => id !== duplicate?.id)
      )
        continue;
      const address =
        anchor.kind === "route"
          ? writtenAnchor(anchor, routing, drawn, netId)
          : anchor;
      if (!address) continue;
      const edits = [
        upsert({
          ...original,
          anchor: { ...address, fallbackPosition: rounded(resolved.position) },
        }),
      ];
      if (duplicate) {
        edits.push({
          kind: "remove_schematic_annotation",
          annotationId: duplicate.id,
        });
        duplicates.splice(duplicates.indexOf(duplicate), 1);
      }
      clearance.accept(ink);
      changes.push({ ids: [original.id], edits, fallback });
      accepted = true;
      break;
    }
    if (!accepted)
      failure(
        "The annotation kept its displaced position because there was no clear seat on its conductor.",
      );
  }
  return changes;
}
