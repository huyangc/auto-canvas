import {
  createLabelClearanceContext,
  type visibleInstanceBounds,
} from "@icm/derived";
import type {
  CircuitProject,
  Instance,
  Point,
  Rect,
  SchematicDocument,
} from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import type { NetRoles } from "../net-roles.js";
import { enclosedSignalPortsV2 } from "./energy-envelope.js";
import { deviceClassV2 } from "./energy-net-conventions.js";
import type { detectHorizontalMirrorSymmetryV2 } from "./energy-symmetry.js";
import {
  buildMergedNetWires,
  buildSubdividedWireGraph,
  type RouteGeometryPair,
} from "./energy-wire-merge.js";

export interface VisualReadabilityDefectsV2 {
  wireStruckLabels: number;
  wireSeparatedLabels: number;
  elevatedGroundMarkers: number;
  buriedRailSources: number;
  tightGrazedPorts: number;
  fourWayJunctions: number;
}

export interface VisualReadabilityAssessmentV2 {
  defects: VisualReadabilityDefectsV2;
  extraCost: number;
}

const rectCentre = (r: Rect): Point => ({
  x: r.x + r.width / 2,
  y: r.y + r.height / 2,
});

function pointToSegmentDistance(pt: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-12) return Math.hypot(pt.x - a.x, pt.y - a.y);
  const t = Math.max(
    0,
    Math.min(1, ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / lenSq),
  );
  return Math.hypot(pt.x - (a.x + t * dx), pt.y - (a.y + t * dy));
}

/**
 * Finished-drawing visual aesthetics and readability evaluation (`stage === "drawing"`),
 * capturing rendered label-wire collisions/separations, DC potential stratification of
 * elevated ground markers and interior rail sources, tight port-grazing wires,
 * subdivision-invariant 4-way cross-junctions, and extreme ribbon aspect-ratio distortion.
 */
export function assessVisualReadabilityV2(params: {
  document: SchematicDocument;
  resolver: SymbolResolver;
  devices: readonly Instance[];
  boxes: ReturnType<typeof visibleInstanceBounds>;
  contacts: readonly { instanceId: string; pinName: string; point: Point }[];
  logicalRoles: NetRoles;
  effectiveRails: ReadonlyMap<string, "supply" | "ground">;
  horizontalMirror: ReturnType<typeof detectHorizontalMirrorSymmetryV2>;
  routePairs: readonly RouteGeometryPair[];
  interiorSignalPorts: number;
  aspectRatio: number;
  scale: number;
  project?: Pick<CircuitProject, "componentDefinitions"> | undefined;
}): VisualReadabilityAssessmentV2 {
  const {
    document,
    resolver,
    devices,
    boxes,
    contacts,
    logicalRoles,
    effectiveRails,
    horizontalMirror,
    routePairs,
    interiorSignalPorts,
    aspectRatio,
    scale,
    project,
  } = params;

  const grid = Math.max(1, document.presentation.grid);
  const hasRoutes = routePairs.length > 0;

  let wireStruckLabels = 0;
  let wireSeparatedLabels = 0;
  let elevatedGroundMarkers = 0;
  let buriedRailSources = 0;
  let tightGrazedPorts = 0;
  let fourWayJunctions = 0;

  if (hasRoutes) {
    const bodies = new Map(boxes.map((b) => [b.id, b.bounds]));
    if (document.annotations.length > 0) {
      const ctx = createLabelClearanceContext(document, resolver);
      for (const annotation of ctx.visible) {
        const box = ctx.measure(annotation).inkBounds;
        const ownRouteId =
          annotation.anchor.kind === "route"
            ? annotation.anchor.routeId
            : undefined;
        if (
          ctx.drawnWiresAt(box).length > 0 ||
          ctx.wireInkAt(box).some((id) => id !== ownRouteId)
        ) {
          wireStruckLabels++;
        }
        if (
          annotation.kind === "instance-label" &&
          annotation.anchor.kind === "object"
        ) {
          const body = bodies.get(annotation.anchor.objectId);
          if (
            body &&
            ctx.drawnCrossings(rectCentre(box), rectCentre(body)).length > 0
          ) {
            wireSeparatedLabels++;
          }
        }
      }
    }

    if (!horizontalMirror.axes.size && devices.length > 0) {
      const nonSourceCore = devices.filter(
        (inst) => deviceClassV2(inst, resolver, project) !== "voltage-source",
      );
      const coreInstances = nonSourceCore.length > 0 ? nonSourceCore : devices;
      const coreBoxes = coreInstances.flatMap((inst) => {
        const b = bodies.get(inst.id);
        return b ? [b] : [];
      });
      if (coreBoxes.length > 0) {
        const minCoreX = Math.min(...coreBoxes.map((b) => b.x));
        const maxCoreX = Math.max(...coreBoxes.map((b) => b.x + b.width));
        const maxCoreY = Math.max(...coreBoxes.map((b) => b.y + b.height));

        for (const inst of document.instances) {
          const placement = inst.placement;
          if (!placement) continue;
          const { x, y } = placement.position;
          if (inst.symbolId === "ground" && y < maxCoreY - 2 * grid) {
            const hasCoreBelow = coreBoxes.some(
              (bounds) =>
                bounds.y > y &&
                bounds.x - 4 * grid <= x &&
                x <= bounds.x + bounds.width + 4 * grid,
            );
            if (hasCoreBelow) {
              elevatedGroundMarkers++;
            }
          }
          if (deviceClassV2(inst, resolver, project) === "voltage-source") {
            const posNet = logicalRoles.pinNet(inst.id, "+");
            const negNet = logicalRoles.pinNet(inst.id, "-");
            const isRailSource =
              (posNet !== undefined && effectiveRails.has(posNet)) ||
              (negNet !== undefined && effectiveRails.has(negNet));
            if (
              isRailSource &&
              coreBoxes.length >= 4 &&
              x > minCoreX + 2 * grid &&
              x < maxCoreX - 2 * grid
            ) {
              buriedRailSources++;
            }
          }
        }
      }
    }

    const enclosed = enclosedSignalPortsV2(
      document,
      resolver,
      effectiveRails,
      routePairs,
      project,
    );
    for (const port of enclosed) {
      let minDist = Infinity;
      for (const rp of routePairs) {
        if (rp.logicalNet === port.logicalNet) continue;
        for (const seg of rp.segments) {
          minDist = Math.min(
            minDist,
            pointToSegmentDistance(port.contact, seg.from, seg.to),
          );
        }
      }
      if (minDist <= 2.5 * grid) {
        tightGrazedPorts++;
      }
    }

    const mergedByLogical = buildMergedNetWires(routePairs, "logical");
    for (const wires of mergedByLogical.values()) {
      for (const node of buildSubdividedWireGraph(wires)) {
        if (
          node.nbrs.length >= 4 &&
          !contacts.some(
            (tp) =>
              Math.hypot(
                tp.point.x - node.point.x,
                tp.point.y - node.point.y,
              ) <= 1e-6,
          )
        ) {
          fourWayJunctions++;
        }
      }
    }
  }

  const routedInteriorPorts = hasRoutes ? interiorSignalPorts : 0;
  let ribbonCost = 0;
  if (devices.length >= 6) {
    if (aspectRatio > 3.0) {
      ribbonCost =
        480 * Math.sqrt(scale) * Math.log(Math.min(6.0, aspectRatio) / 3.0);
    } else if (aspectRatio < 0.5) {
      ribbonCost =
        480 * Math.sqrt(scale) * Math.log(0.5 / Math.max(0.2, aspectRatio));
    }
  }

  const extraCost =
    (wireStruckLabels * 900 +
      wireSeparatedLabels * 360 +
      elevatedGroundMarkers * 450 +
      buriedRailSources * 450 +
      routedInteriorPorts * 240 +
      tightGrazedPorts * 450 +
      fourWayJunctions * 240 +
      ribbonCost) /
    scale;

  return {
    defects: {
      wireStruckLabels,
      wireSeparatedLabels,
      elevatedGroundMarkers,
      buriedRailSources,
      tightGrazedPorts,
      fourWayJunctions,
    },
    extraCost,
  };
}
