import {
  resolveDocumentRoutingGeometry,
  resolveVisualAnchor,
} from "@icm/derived";
import type { Point, SchematicDocument } from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { classifyNets } from "../net-roles.js";
import { devicePins } from "../placement-connectivity.js";
import { compareIds } from "../recognize.js";
import { isMarkerV2 } from "./energy-device-roles.js";

type Anchor = { id: string; kind: "annotation" | "drafting-text" | "instance" };
export type MarkerAnchorV2 = {
  markerId: string;
  anchor: Anchor;
  offset: Point;
};

function anchorPoints(document: SchematicDocument, resolver: SymbolResolver) {
  const routing = resolveDocumentRoutingGeometry(document, resolver);
  return {
    annotation: new Map(
      document.annotations.map((annotation) => [
        annotation.id,
        resolveVisualAnchor(document, resolver, annotation.anchor, routing)
          .position,
      ]),
    ),
    "drafting-text": new Map(
      (document.drafting?.objects ?? []).flatMap((object) =>
        object.kind === "text"
          ? [
              [
                object.id,
                resolveVisualAnchor(document, resolver, object.anchor, routing)
                  .position,
              ] as const,
            ]
          : [],
      ),
    ),
    instance: new Map(
      document.instances.flatMap((instance) =>
        instance.placement
          ? [[instance.id, instance.placement.position] as const]
          : [],
      ),
    ),
  };
}

/** A probe is isolated on its physical/base net even when it renders a ground symbol. */
export function captureMarkerAnchorsV2(
  source: SchematicDocument,
  resolver: SymbolResolver,
): MarkerAnchorV2[] {
  const roles = classifyNets(source, resolver);
  const devices = source.instances.filter(
    (instance) => !isMarkerV2(instance, resolver),
  );
  const ids = new Set(devices.map(({ id }) => id));
  const markerIds = new Set(
    source.instances.flatMap(({ id }) => (ids.has(id) ? [] : [id])),
  );
  const netsOf = (instance: SchematicDocument["instances"][number]) =>
    devicePins(instance, resolver).map(({ name }) =>
      roles.pinNet(instance.id, name),
    );
  const occupiedNets = new Set(
    devices.flatMap(netsOf).filter((net) => net !== undefined),
  );
  const points = anchorPoints(source, resolver);
  const candidates: Anchor[] = [
    ...source.annotations.flatMap(({ id, anchor, visible }): Anchor[] =>
      visible === false ||
      (anchor.kind === "object" && markerIds.has(anchor.objectId))
        ? []
        : [{ id, kind: "annotation" }],
    ),
    ...(source.drafting?.objects ?? []).flatMap(
      ({ id, kind, anchor }): Anchor[] =>
        kind === "text" &&
        (anchor.kind !== "object" || !markerIds.has(anchor.objectId))
          ? [{ id, kind: "drafting-text" }]
          : [],
    ),
    ...devices.map(({ id }): Anchor => ({ id, kind: "instance" })),
  ];
  return source.instances.flatMap((marker) => {
    const position = marker.placement?.position;
    if (
      !position ||
      ids.has(marker.id) ||
      netsOf(marker).some((net) => net !== undefined && occupiedNets.has(net))
    )
      return [];
    const seats = candidates.flatMap((anchor) => {
      const point = points[anchor.kind].get(anchor.id);
      if (!point) return [];
      const offset = { x: position.x - point.x, y: position.y - point.y };
      return [{ markerId: marker.id, anchor, offset }];
    });
    const distance = ({ offset }: MarkerAnchorV2) =>
      Math.hypot(offset.x, offset.y);
    seats.sort(
      (a, b) =>
        distance(a) - distance(b) || compareIds(a.anchor.id, b.anchor.id),
    );
    return seats.slice(0, 1);
  });
}

export function markerAnchorPositionV2(
  document: SchematicDocument,
  resolver: SymbolResolver,
  { anchor, offset }: MarkerAnchorV2,
): Point | undefined {
  const point = anchorPoints(document, resolver)[anchor.kind].get(anchor.id);
  if (!point) return;
  const grid = document.presentation.grid;
  return {
    x: Math.round((point.x + offset.x) / grid) * grid,
    y: Math.round((point.y + offset.y) / grid) * grid,
  };
}
