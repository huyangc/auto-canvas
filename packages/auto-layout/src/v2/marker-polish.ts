import type { PlacementCandidateV2 } from "./types.js";
import {
  createLabelClearanceContext,
  resolveDocumentRoutingGeometry,
  visibleInstanceBounds,
} from "@icm/derived";
import {
  MAX_SCHEMATIC_EDITS_PER_TRANSACTION,
  type SchematicEdit,
} from "@icm/edit-engine";
import {
  routeEndpoints,
  type Instance,
  type Point,
  type SchematicDocument,
} from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { classifyNets } from "../net-roles.js";
import { devicePins } from "../placement-connectivity.js";
import { auditWithPairs } from "../routing-audit.js";
import { preview } from "../transaction.js";
import { deriveEffectiveRails, isMarkerV2 } from "./energy-device-roles.js";
import { checkTrialGate0V2 } from "./energy.js";
import { comparable } from "./topology-graph.js";
import {
  markerAnchorPositionV2,
  type MarkerAnchorV2,
} from "./marker-anchors.js";

const samePoint = (a: Point, b: Point) => a.x === b.x && a.y === b.y;

function clearanceConflicts(
  document: SchematicDocument,
  resolver: SymbolResolver,
  stop?: () => boolean,
) {
  const ctx = createLabelClearanceContext(document, resolver);
  const conflicts = new Set<string>();
  for (const annotation of ctx.visible) {
    if (stop?.()) return;
    const box = ctx.measure(annotation).inkBounds;
    if (stop?.()) return;
    const hits = ctx.struckAt(box, annotation.id);
    if (stop?.()) return;
    for (const id of hits) conflicts.add(JSON.stringify([annotation.id, id]));
  }
  return conflicts;
}

function railDatumMoves(
  document: SchematicDocument,
  resolver: SymbolResolver,
  probes: ReadonlySet<string>,
  stop?: () => boolean,
) {
  const roles = classifyNets(document, resolver);
  if (stop?.()) return [];
  const rails = deriveEffectiveRails(document, resolver, roles);
  if (stop?.()) return [];
  const markers = new Set(
    document.instances
      .filter((i) => isMarkerV2(i, resolver))
      .map(({ id }) => id),
  );
  if (stop?.()) return [];
  const boxes = visibleInstanceBounds(document, resolver);
  if (stop?.()) return [];
  const core = boxes.filter(({ id }) => !markers.has(id));
  const exposed = document.instances.flatMap((instance) => {
    if (
      !instance.placement ||
      !markers.has(instance.id) ||
      probes.has(instance.id)
    )
      return [];
    const pins = devicePins(instance, resolver);
    const pin = pins.length === 1 ? pins[0] : undefined;
    const net = pin && roles.pinNet(instance.id, pin.name);
    const rail = net && rails.get(net);
    const direction = rail === "ground" ? 1 : rail === "supply" ? -1 : 0;
    const bounds = boxes.find(({ id }) => id === instance.id)?.bounds;
    if (!direction || !bounds) return [];
    const { y } = instance.placement.position;
    const blocked = core.some(
      ({ bounds: body }) =>
        body.x < bounds.x + bounds.width &&
        bounds.x < body.x + body.width &&
        (direction > 0 ? body.y + body.height > y : body.y < y),
    );
    return blocked ? [] : [{ instance, direction, y }];
  });
  const grid = document.presentation.grid;
  return ([1, -1] as const).flatMap((direction) => {
    const seats = exposed.filter((seat) => seat.direction === direction);
    if (seats.length < 2) return [];
    const extreme = Math.max(...seats.map(({ y }) => direction * y));
    const datum = direction * Math.ceil(extreme / grid) * grid;
    return seats.flatMap(({ instance, y }) =>
      y === datum ? [] : [{ instance, y: datum }],
    );
  });
}

function verticalDrop(
  document: SchematicDocument,
  resolver: SymbolResolver,
  marker: Instance,
  y: number,
  stop?: () => boolean,
) {
  const routes = document.routes.filter((route) =>
    routeEndpoints(route).some(
      (endpoint) =>
        endpoint.kind === "terminal" && endpoint.instanceId === marker.id,
    ),
  );
  // A leaf drop has one movable end. Branch junctions and incidental joins stay in place.
  if (routes.length !== 1 || !marker.placement) return;
  const route = routes[0];
  if (!route) return;
  const atStart =
    route.start.kind === "terminal" && route.start.instanceId === marker.id;
  const geometry = resolveDocumentRoutingGeometry(document, resolver);
  const points = geometry.routes.get(route.id)?.centerline;
  const end = atStart ? points?.[0] : points?.at(-1);
  const next = atStart ? points?.[1] : points?.at(-2);
  const dy = y - marker.placement.position.y;
  if (!end || !next || end.x !== next.x || (end.y - next.y) * dy <= 0) return;

  if (stop?.()) return;
  const before = auditWithPairs(document, resolver, undefined, stop);
  if (!before || stop?.()) return;
  // Prove the preview extended only this vertical leg.
  return (after: SchematicDocument) => {
    if (stop?.()) return false;
    const nextGeometry = resolveDocumentRoutingGeometry(after, resolver);
    if (stop?.()) return false;
    const trial = auditWithPairs(after, resolver, undefined, stop);
    return (
      trial !== undefined &&
      trial.crossings <= before.crossings &&
      !stop?.() &&
      geometry.routes.size === nextGeometry.routes.size &&
      [...geometry.routes].every(([id, before]) => {
        const updated = nextGeometry.routes.get(id)?.centerline;
        return (
          updated?.length === before.centerline.length &&
          before.centerline.every((point, index) => {
            const endpoint = atStart
              ? index === 0
              : index === updated.length - 1;
            const expected =
              id === route.id && endpoint
                ? { x: point.x, y: point.y + dy }
                : point;
            const actual = updated[index];
            return actual !== undefined && samePoint(expected, actual);
          })
        );
      })
    );
  };
}

export function polishMarkerPositionsV2(
  source: SchematicDocument,
  presentedSource: SchematicDocument,
  document: SchematicDocument,
  resolver: SymbolResolver,
  edits: readonly SchematicEdit[],
  probes: readonly MarkerAnchorV2[],
  fixed: ReadonlySet<string>,
  localRails: PlacementCandidateV2["localRailClusters"],
  stop?: () => boolean,
) {
  let current = document;
  const accepted: SchematicEdit[] = [];
  let conflicts: Set<string> | undefined;
  const move = (
    instance: Instance,
    position: Point,
    guard?: (next: SchematicDocument) => boolean,
  ) => {
    if (
      stop?.() ||
      fixed.has(instance.id) ||
      !instance.placement ||
      samePoint(instance.placement.position, position) ||
      edits.length + accepted.length >= MAX_SCHEMATIC_EDITS_PER_TRANSACTION
    )
      return;
    const edit: SchematicEdit = {
      kind: "move_instance",
      instanceId: instance.id,
      position,
    };
    const next = preview(source, resolver, [...edits, ...accepted, edit]);
    if (!next.ok || stop?.() || (stop && !comparable(next.document))) return;
    if (guard && (!guard(next.document) || stop?.())) return;
    if (
      !checkTrialGate0V2(presentedSource, next.document, resolver, stop)?.ok ||
      stop?.()
    )
      return;
    conflicts ??= clearanceConflicts(current, resolver, stop);
    if (!conflicts || stop?.()) return;
    const after = clearanceConflicts(next.document, resolver, stop);
    if (!after || stop?.()) return;
    for (const conflict of after) if (!conflicts.has(conflict)) return;
    accepted.push(edit);
    current = next.document;
    conflicts = after;
  };

  // A timed private trial can expire inside a move. Do not start another
  // replay or validation. The emitter discards the entire interrupted trial.
  if (stop?.()) return { edits: accepted, document: current };
  for (const { instance, y } of railDatumMoves(
    current,
    resolver,
    new Set([
      ...probes.map(({ markerId }) => markerId),
      // Each local marker owns a stub. A common datum would lengthen it.
      ...[...(localRails?.values() ?? [])]
        .flat(2)
        .map(({ instanceId }) => instanceId),
    ]),
    stop,
  )) {
    if (stop?.()) break;
    const guard = verticalDrop(current, resolver, instance, y, stop);
    if (guard && instance.placement)
      move(instance, { x: instance.placement.position.x, y }, guard);
  }
  for (const probe of probes) {
    if (stop?.()) break;
    const instance = current.instances.find(({ id }) => id === probe.markerId);
    const position = markerAnchorPositionV2(current, resolver, probe);
    if (instance && position) move(instance, position);
  }
  return { edits: accepted, document: current };
}
