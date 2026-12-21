import {
  createLabelClearanceContext,
  deriveElectricalTopologyProjection,
  endpointKey,
} from "@icm/derived";
import {
  MAX_SCHEMATIC_EDITS_PER_TRANSACTION,
  documentObjectIds,
  type SchematicEdit,
} from "@icm/edit-engine";
import {
  freezeSnapshot,
  routeEnd,
  routeEndpoints,
  type DerivedRect,
  type Point,
  type SchematicDocument,
} from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { anchorsFollow } from "../channel-compaction.js";
import {
  draftingTranslation,
  withDraftingTranslation,
} from "../drafting-search.js";
import { checkedDrawing, functionalEnergy } from "../drawing-guards.js";
import { preservePortSeats } from "../drawing-ports.js";
import { draftingBounds } from "../geometry.js";
import { plannedGeometry } from "../planning-reuse.js";
import { compareIds } from "../recognize.js";
import { preview, replayEdits } from "../transaction.js";
import type { AutoLayoutResult } from "../types.js";
import {
  deriveEffectiveRails,
  deriveLogicalNetRolesV2,
} from "./energy-device-roles.js";
import {
  countHorizontalBreachesV2,
  includeRailY,
  routingPortExteriorsV2,
  signalLimitsV2,
  type SignalEnvelopeV2,
} from "./energy-envelope.js";
import { compareEnergyV2 } from "./energy.js";
import { buildRouteEditsForNet, makeFreshId } from "./label-and-emit.js";
import { buildPoseOption } from "./motif-poses.js";
import {
  routeNetOnGraph,
  straightenNetPolylines,
  type SteinerTreeOrderV2,
} from "./pathfinder-router.js";
import { crossCoupledZonesV2 } from "./router-crossings.js";
import {
  addNetToCongestion,
  buildRoutingGrid,
  buildStaticEdgeTable,
  removeNetFromCongestion,
  routingEnvelopeV2,
  simplifyPolyline,
  type CongestionMap,
  type ObstacleModel,
} from "./router-grid.js";
import { hasRouteConflictV2 } from "./router-local-polish.js";
import type { RoutingPin } from "./router-pin-exits.js";
import { routeOuterRailTrunk } from "./router-rails.js";
import { comparable } from "./topology-graph.js";
import type { CompiledCircuitIR } from "./types.js";

interface SettledTree {
  treeId: string;
  baseNetId: string;
  logicalNetId: string;
  compId: string;
  isRail: boolean;
  isolatedBaseNetId: string | undefined;
  terminals: (RoutingPin & { instanceId: string; pinName: string })[];
  routeIds: string[];
  junctionIds: string[];
  polylines: Point[][];
  reroutable: boolean;
}

interface TreeCostMetrics {
  envelopeBreaches: number;
  crossings: number;
  railCrossings: number;
  crowdedCrossings: number;
  fourWayJunctions: number;
  bends: number;
  sidewaysDepartures: number;
  wireLength: number;
  cost: number;
}

function countTreeFourWayJunctions(
  polylines: readonly (readonly Point[])[],
  terminals: readonly RoutingPin[],
): number {
  const segs: { from: Point; to: Point }[] = [];
  for (const poly of polylines) {
    for (let i = 1; i < poly.length; i++) {
      const a = poly[i - 1];
      const b = poly[i];
      if (a && b && (a.x !== b.x || a.y !== b.y)) {
        segs.push({ from: a, to: b });
      }
    }
  }
  if (segs.length < 2) return 0;

  const terminalKeys = new Set<string>();
  for (const t of terminals) {
    terminalKeys.add(`${t.contact.x},${t.contact.y}`);
    terminalKeys.add(`${t.landing.x},${t.landing.y}`);
  }

  const candPts = new Map<string, Point>();
  const horizSegs: { y: number; lo: number; hi: number }[] = [];
  const vertSegs: { x: number; lo: number; hi: number }[] = [];
  for (const { from, to } of segs) {
    candPts.set(`${from.x},${from.y}`, from);
    candPts.set(`${to.x},${to.y}`, to);
    if (from.y === to.y) {
      horizSegs.push({
        y: from.y,
        lo: Math.min(from.x, to.x),
        hi: Math.max(from.x, to.x),
      });
    } else if (from.x === to.x) {
      vertSegs.push({
        x: from.x,
        lo: Math.min(from.y, to.y),
        hi: Math.max(from.y, to.y),
      });
    }
  }
  for (const h of horizSegs) {
    for (const v of vertSegs) {
      if (v.x >= h.lo && v.x <= h.hi && h.y >= v.lo && h.y <= v.hi) {
        candPts.set(`${v.x},${h.y}`, { x: v.x, y: h.y });
      }
    }
  }

  let count = 0;
  for (const [key, pt] of candPts) {
    if (terminalKeys.has(key)) continue;
    let mask = 0;
    for (const h of horizSegs) {
      if (h.y !== pt.y || pt.x < h.lo || pt.x > h.hi) continue;
      if (h.lo < pt.x) mask |= 1;
      if (h.hi > pt.x) mask |= 2;
    }
    for (const v of vertSegs) {
      if (v.x !== pt.x || pt.y < v.lo || pt.y > v.hi) continue;
      if (v.lo < pt.y) mask |= 4;
      if (v.hi > pt.y) mask |= 8;
    }
    if (mask === 15) count++;
  }
  return count;
}

function staggerFourWayPolylines(
  polylines: readonly (readonly Point[])[],
  terminals: readonly RoutingPin[],
  grid: number,
): Point[][] | undefined {
  if (countTreeFourWayJunctions(polylines, terminals) === 0) return undefined;
  const terminalKeys = new Set<string>();
  for (const t of terminals) {
    terminalKeys.add(`${t.contact.x},${t.contact.y}`);
    terminalKeys.add(`${t.landing.x},${t.landing.y}`);
  }
  const horizSpans: { y: number; lo: number; hi: number }[] = [];
  const vertSpans: { x: number; lo: number; hi: number }[] = [];
  for (const poly of polylines) {
    for (let i = 1; i < poly.length; i++) {
      const a = poly[i - 1];
      const b = poly[i];
      if (!a || !b) continue;
      if (a.y === b.y && a.x !== b.x) {
        horizSpans.push({
          y: a.y,
          lo: Math.min(a.x, b.x),
          hi: Math.max(a.x, b.x),
        });
      } else if (a.x === b.x && a.y !== b.y) {
        vertSpans.push({
          x: a.x,
          lo: Math.min(a.y, b.y),
          hi: Math.max(a.y, b.y),
        });
      }
    }
  }

  const onHorizSpine = (x: number, y: number) =>
    horizSpans.some((h) => h.y === y && x >= h.lo && x <= h.hi);
  const onVertSpine = (x: number, y: number) =>
    vertSpans.some((v) => v.x === x && y >= v.lo && y <= v.hi);

  const cloned = polylines.map((poly) => poly.map((p) => ({ x: p.x, y: p.y })));
  let changed = false;

  let splitPoint: Point | undefined;

  for (const poly of cloned) {
    if (poly.length < 3) continue;
    // Check start end `poly[0] -> poly[1] -> poly[2]` or tail end `poly[n-1] -> poly[n-2] -> poly[n-3]`
    for (const atStart of [true, false]) {
      const p0 = atStart ? poly[0] : poly[poly.length - 1];
      const p1 = atStart ? poly[1] : poly[poly.length - 2];
      const p2 = atStart ? poly[2] : poly[poly.length - 3];
      if (!p0 || !p1 || !p2) continue;
      const k0 = `${p0.x},${p0.y}`;
      if (terminalKeys.has(k0)) continue;
      const hasFourDirs =
        horizSpans.some((h) => h.y === p0.y && h.lo < p0.x && p0.x <= h.hi) &&
        horizSpans.some((h) => h.y === p0.y && h.lo <= p0.x && p0.x < h.hi) &&
        vertSpans.some((v) => v.x === p0.x && v.lo < p0.y && p0.y <= v.hi) &&
        vertSpans.some((v) => v.x === p0.x && v.lo <= p0.y && p0.y < v.hi);
      if (!hasFourDirs) continue;

      if (p0.x === p1.x && p1.y === p2.y && p2.x !== p0.x) {
        const dir = Math.sign(p2.x - p0.x);
        for (const step of [dir * grid, -dir * grid, 2 * dir * grid]) {
          const nx = p0.x + step;
          if (onHorizSpine(nx, p0.y) && !terminalKeys.has(`${nx},${p0.y}`)) {
            const targetY = p0.y;
            p0.x = nx;
            p1.x = nx;
            splitPoint = { x: nx, y: targetY };
            changed = true;
            break;
          }
        }
        if (changed) break;
      } else if (p0.y === p1.y && p1.x === p2.x && p2.y !== p0.y) {
        const dir = Math.sign(p2.y - p0.y);
        for (const step of [dir * grid, -dir * grid, 2 * dir * grid]) {
          const ny = p0.y + step;
          if (onVertSpine(p0.x, ny) && !terminalKeys.has(`${p0.x},${ny}`)) {
            const targetX = p0.x;
            p0.y = ny;
            p1.y = ny;
            splitPoint = { x: targetX, y: ny };
            changed = true;
            break;
          }
        }
        if (changed) break;
      }
    }
    if (changed) break;
  }

  if (!changed) return undefined;
  const simplified = cloned
    .map((poly) => simplifyPolyline(poly))
    .filter((p) => p.length >= 2);
  if (!splitPoint) return simplified;
  const out: Point[][] = [];
  for (const poly of simplified) {
    let didSplit = false;
    for (let i = 1; i < poly.length; i++) {
      const a = poly[i - 1];
      const b = poly[i];
      if (!a || !b) continue;
      const onHorizInterior =
        a.y === b.y &&
        a.y === splitPoint.y &&
        Math.min(a.x, b.x) < splitPoint.x &&
        splitPoint.x < Math.max(a.x, b.x);
      const onVertInterior =
        a.x === b.x &&
        a.x === splitPoint.x &&
        Math.min(a.y, b.y) < splitPoint.y &&
        splitPoint.y < Math.max(a.y, b.y);
      if (onHorizInterior || onVertInterior) {
        const firstHalf = poly.slice(0, i);
        firstHalf.push({ x: splitPoint.x, y: splitPoint.y });
        const secondHalf = [
          { x: splitPoint.x, y: splitPoint.y },
          ...poly.slice(i),
        ];
        out.push(firstHalf, secondHalf);
        didSplit = true;
        break;
      }
    }
    if (!didSplit) out.push(poly);
  }
  return out;
}

function nonRegressingFunctional(
  a: ReturnType<typeof functionalEnergy>["details"],
  b: ReturnType<typeof functionalEnergy>["details"],
): boolean {
  return (
    b.crowdedCrossings <= a.crowdedCrossings &&
    b.displacedBridges <= a.displacedBridges &&
    b.splitDividers <= a.splitDividers &&
    b.splitOutputColumns <= a.splitOutputColumns &&
    b.seriesSeparation <= a.seriesSeparation + 1e-9 &&
    b.parallelSeparation <= a.parallelSeparation + 1e-9 &&
    b.misalignedDrives <= a.misalignedDrives &&
    b.reverseControls <= a.reverseControls &&
    b.misalignedLoads <= a.misalignedLoads &&
    b.tailOffset <= a.tailOffset + 1e-9 &&
    b.wireStruckLabels <= a.wireStruckLabels &&
    b.wireSeparatedLabels <= a.wireSeparatedLabels &&
    b.elevatedGroundMarkers <= a.elevatedGroundMarkers &&
    b.buriedRailSources <= a.buriedRailSources &&
    b.tightGrazedPorts <= a.tightGrazedPorts &&
    b.fourWayJunctions <= a.fourWayJunctions &&
    b.crowdedJunctions <= a.crowdedJunctions &&
    b.offCenterPassives <= a.offCenterPassives &&
    b.standaloneRightGates <= a.standaloneRightGates &&
    b.tightSymbolWires <= a.tightSymbolWires
  );
}

function normalizeRouteToGrid(
  centerline: readonly Point[],
  startPin: RoutingPin | undefined,
  endPin: RoutingPin | undefined,
): Point[] | undefined {
  if (centerline.length < 2) return undefined;
  const pts = centerline.map((p) => ({ x: p.x, y: p.y }));
  if (
    startPin &&
    (startPin.contact.x !== startPin.landing.x ||
      startPin.contact.y !== startPin.landing.y)
  ) {
    const second = pts[1];
    if (
      second &&
      second.x === startPin.landing.x &&
      second.y === startPin.landing.y
    ) {
      pts.shift();
    } else {
      pts[0] = { x: startPin.landing.x, y: startPin.landing.y };
    }
  }
  if (
    endPin &&
    (endPin.contact.x !== endPin.landing.x ||
      endPin.contact.y !== endPin.landing.y)
  ) {
    const prev = pts[pts.length - 2];
    if (prev && prev.x === endPin.landing.x && prev.y === endPin.landing.y) {
      pts.pop();
    } else {
      pts[pts.length - 1] = { x: endPin.landing.x, y: endPin.landing.y };
    }
  }
  const simplified = simplifyPolyline(pts);
  if (simplified.length < 2) return undefined;
  for (let i = 1; i < simplified.length; i++) {
    const a = simplified[i - 1];
    const b = simplified[i];
    if (!a || !b) return undefined;
    if (a.x !== b.x && a.y !== b.y) return undefined;
    if (!Number.isInteger(a.x) || !Number.isInteger(a.y)) return undefined;
    if (!Number.isInteger(b.x) || !Number.isInteger(b.y)) return undefined;
  }
  return simplified;
}

function buildSettledObstacleModel(
  ir: CompiledCircuitIR,
  doc: SchematicDocument,
  resolver: SymbolResolver,
  basePinNet: (instanceId: string, pinName: string) => string | undefined,
  logicalByBase: ReadonlyMap<string, string>,
):
  | {
      obstacles: ObstacleModel;
      pinByTermKey: Map<
        string,
        RoutingPin & { instanceId: string; pinName: string }
      >;
    }
  | undefined {
  const grid = doc.presentation.grid;
  const bodies: ObstacleModel["bodies"] = [];
  const pins: ObstacleModel["pins"] = [];
  const pinByTermKey = new Map<
    string,
    RoutingPin & { instanceId: string; pinName: string }
  >();
  const cleanedById = new Map(ir.cleaned.instances.map((i) => [i.id, i]));

  for (const inst of doc.instances) {
    if (!inst.placement) return undefined;
    const compiledInst = ir.instances.get(inst.id);
    const cleanedInst = cleanedById.get(inst.id);
    const exactCompiledPose =
      compiledInst &&
      cleanedInst &&
      compiledInst.symbolId === inst.symbolId &&
      cleanedInst.symbolVariantId === inst.symbolVariantId
        ? compiledInst.poses.find(
            (x) =>
              x.rotation === inst.placement?.rotation &&
              x.mirror === inst.placement?.mirror,
          )
        : undefined;
    const pose =
      exactCompiledPose ??
      buildPoseOption(
        inst,
        {
          rotation: inst.placement.rotation,
          mirror: inst.placement.mirror,
        },
        resolver,
        grid,
      );
    if (!pose) return undefined;
    const tx = inst.placement.position.x;
    const ty = inst.placement.position.y;
    bodies.push({
      instanceId: inst.id,
      ink: {
        x: pose.inkBounds.x + tx,
        y: pose.inkBounds.y + ty,
        width: pose.inkBounds.width,
        height: pose.inkBounds.height,
      },
      hit: {
        x: pose.hitBounds.x + tx,
        y: pose.hitBounds.y + ty,
        width: pose.hitBounds.width,
        height: pose.hitBounds.height,
      },
      strokes: pose.strokes.map(([p0, p1]) => [
        { x: p0.x + tx, y: p0.y + ty },
        { x: p1.x + tx, y: p1.y + ty },
      ]),
    });

    for (const [pinName, off] of pose.pinOffsets) {
      if (!off.visible) continue;
      const netId = basePinNet(inst.id, pinName);
      const entry = {
        instanceId: inst.id,
        pinName,
        netId,
        contact: { x: off.contact.x + tx, y: off.contact.y + ty },
        landing: { x: off.landing.x + tx, y: off.landing.y + ty },
        outward: off.outward,
      };
      pins.push(entry);
      pinByTermKey.set(`${inst.id}\u0000${pinName}`, entry);
    }
  }

  const portExteriors = routingPortExteriorsV2(ir, pins);

  const labelBoxes: DerivedRect[] = [];
  try {
    const ctx = createLabelClearanceContext(doc, resolver);
    for (const annotation of ctx.visible) {
      const b = ctx.measure(annotation).bounds;
      labelBoxes.push({ x: b.x, y: b.y, width: b.width, height: b.height });
    }
  } catch {
    // Ignore label box measurement errors on synthetic documents without style fonts.
  }

  const draftingBoxes = doc.drafting?.objects.length
    ? draftingBounds(doc, resolver).map((b) => b.bounds)
    : [];

  return {
    obstacles: {
      bodies,
      pins,
      labelBoxes,
      draftingBoxes,
      foreignPortExteriors: (baseNetId) => {
        const targetLogical = logicalByBase.get(baseNetId) ?? baseNetId;
        return portExteriors.filter(
          ({ logicalNet }) => logicalNet !== targetLogical,
        );
      },
    },
    pinByTermKey,
  };
}

function extractSettledTrees(
  doc: SchematicDocument,
  resolver: SymbolResolver,
  pinByTermKey: ReadonlyMap<
    string,
    RoutingPin & { instanceId: string; pinName: string }
  >,
  effectiveRails: ReadonlyMap<string, "supply" | "ground">,
): { trees: SettledTree[]; allWirePoints: Point[] } {
  const proj = deriveElectricalTopologyProjection(doc, resolver);
  const annotatedObjects = new Set(
    doc.annotations.flatMap((a) =>
      a.anchor.kind === "object" ? [a.anchor.objectId] : [],
    ),
  );
  const junctionDegree = new Map<string, number>();
  for (const r of doc.routes) {
    for (const ep of routeEndpoints(r)) {
      if (ep.kind === "junction") {
        junctionDegree.set(
          ep.junctionId,
          (junctionDegree.get(ep.junctionId) ?? 0) + 1,
        );
      }
    }
  }

  const byKey = new Map<string, SettledTree>();
  const treesPerBaseNet = new Map<string, number>();
  const ensureTree = (baseNetId: string, compId: string): SettledTree => {
    const treeKey = `${baseNetId}\u0000${compId}`;
    const existing = byKey.get(treeKey);
    if (existing) return existing;
    const logicalNetId = proj.logicalNetByBaseNet.get(baseNetId) ?? baseNetId;
    const isRail =
      effectiveRails.has(logicalNetId) || effectiveRails.has(baseNetId);
    const idx = treesPerBaseNet.get(baseNetId) ?? 0;
    treesPerBaseNet.set(baseNetId, idx + 1);
    const created: SettledTree = {
      treeId: idx === 0 ? baseNetId : `${baseNetId}::tree:${idx}`,
      baseNetId,
      logicalNetId,
      compId,
      isRail,
      isolatedBaseNetId: undefined,
      terminals: [],
      routeIds: [],
      junctionIds: [],
      polylines: [],
      reroutable: true,
    };
    byKey.set(treeKey, created);
    return created;
  };

  const seenTermPerTree = new Map<string, Set<string>>();
  const addTerminalToTree = (
    tree: SettledTree,
    instanceId: string,
    pinName: string,
  ): boolean => {
    const tk = `${instanceId}\u0000${pinName}`;
    const pin = pinByTermKey.get(tk);
    if (!pin) return false;
    let set = seenTermPerTree.get(tree.treeId);
    if (!set) {
      set = new Set<string>();
      seenTermPerTree.set(tree.treeId, set);
    }
    if (!set.has(tk)) {
      set.add(tk);
      tree.terminals.push(pin);
    }
    return true;
  };

  const allWirePoints: Point[] = [];
  for (const route of doc.routes) {
    const endEp = routeEnd(route);
    const compId =
      proj.endpointToPhysicalComponent.get(endpointKey(route.start)) ??
      proj.endpointToPhysicalComponent.get(endpointKey(endEp)) ??
      route.id;
    const tree = ensureTree(route.netId, compId);
    tree.routeIds.push(route.id);
    if (
      annotatedObjects.has(route.id) ||
      route.legs.some((leg) => leg.mode === "locked")
    ) {
      tree.reroutable = false;
    }
    let startPin: RoutingPin | undefined;
    let endPin: RoutingPin | undefined;
    if (route.start.kind === "terminal") {
      startPin = pinByTermKey.get(
        `${route.start.instanceId}\u0000${route.start.pinName}`,
      );
      if (
        !addTerminalToTree(tree, route.start.instanceId, route.start.pinName)
      ) {
        tree.reroutable = false;
      }
    }
    if (endEp.kind === "terminal") {
      endPin = pinByTermKey.get(`${endEp.instanceId}\u0000${endEp.pinName}`);
      if (!addTerminalToTree(tree, endEp.instanceId, endEp.pinName)) {
        tree.reroutable = false;
      }
    }
    const geom = plannedGeometry(doc, resolver, route);
    const normalized = geom
      ? normalizeRouteToGrid(geom.centerline, startPin, endPin)
      : undefined;
    if (!normalized) {
      tree.reroutable = false;
      if (geom) {
        for (const p of geom.centerline) {
          if (Number.isInteger(p.x) && Number.isInteger(p.y)) {
            allWirePoints.push({ x: p.x, y: p.y });
          }
        }
      }
      continue;
    }
    tree.polylines.push(normalized);
    for (const pt of normalized) allWirePoints.push(pt);
  }

  for (const junction of doc.junctions) {
    const compId = proj.endpointToPhysicalComponent.get(
      endpointKey({ kind: "junction", junctionId: junction.id }),
    );
    if (!compId) continue;
    const tree = byKey.get(`${junction.netId}\u0000${compId}`);
    if (!tree) continue;
    tree.junctionIds.push(junction.id);
    if (
      junction.contactAnchor !== undefined ||
      annotatedObjects.has(junction.id) ||
      (junctionDegree.get(junction.id) ?? 0) < 2
    ) {
      tree.reroutable = false;
    }
  }

  for (const net of doc.nets) {
    for (const term of net.terminals) {
      const compId = proj.endpointToPhysicalComponent.get(
        endpointKey({
          kind: "terminal",
          instanceId: term.instanceId,
          pinName: term.pinName,
        }),
      );
      if (!compId) continue;
      const tree = byKey.get(`${net.id}\u0000${compId}`);
      if (!tree) continue;
      if (!addTerminalToTree(tree, term.instanceId, term.pinName)) {
        tree.reroutable = false;
      }
    }
  }

  const trees = [...byKey.values()];
  for (const tree of trees) {
    if ((treesPerBaseNet.get(tree.baseNetId) ?? 0) > 1) {
      tree.isolatedBaseNetId = tree.baseNetId;
    }
    if (
      tree.routeIds.length === 0 ||
      tree.terminals.length < 2 ||
      tree.terminals.length > 24 ||
      tree.polylines.length === 0
    ) {
      tree.reroutable = false;
    }
  }
  return { trees, allWirePoints };
}

function measureTreeInCongestion(
  tree: SettledTree,
  polylines: Point[][],
  congestion: CongestionMap,
  grid: number,
  limits: SignalEnvelopeV2 | undefined,
  exemptPairs: ReadonlySet<string>,
): TreeCostMetrics {
  const fp = congestion.footprints.get(tree.treeId);
  const crosses = new Set<number>();
  const railCrosses = new Set<number>();
  const crowdedCrosses = new Set<number>();
  const ownDotVerts = new Set<number>(fp?.dotNear ?? []);

  if (fp) {
    for (const [vertices, otherMap] of [
      [fp.horiz, congestion.vertPass],
      [fp.vert, congestion.horizPass],
    ] as const) {
      for (const vk of vertices) {
        const owners = otherMap.get(vk);
        if (!owners) continue;
        for (const otherId of owners) {
          if (otherId === tree.treeId) continue;
          const pairKey =
            tree.treeId < otherId
              ? `${tree.treeId}\u0000${otherId}`
              : `${otherId}\u0000${tree.treeId}`;
          if (exemptPairs.has(pairKey)) continue;
          crosses.add(vk);
          if (tree.isRail || congestion.railNets.has(otherId)) {
            railCrosses.add(vk);
          }
          if (
            ownDotVerts.has(vk) ||
            Boolean(congestion.dotNear?.get(vk)?.has(otherId))
          ) {
            crowdedCrosses.add(vk);
          }
        }
      }
    }
  }

  let bends = 0;
  let sidewaysDepartures = 0;
  let wireLength = 0;
  const segs: { from: Point; to: Point }[] = [];
  for (const path of polylines) {
    if (path.length < 2) continue;
    bends += path.length - 2;
    const first = path[0];
    const second = path[1];
    const last = path[path.length - 1];
    const beforeLast = path[path.length - 2];
    for (const [end, next] of [
      [first, second],
      [last, beforeLast],
    ] as const) {
      if (!end || !next) continue;
      const term = tree.terminals.find(
        ({ landing }) => landing.x === end.x && landing.y === end.y,
      );
      if (term) {
        const dx = Math.sign(next.x - end.x);
        const dy = Math.sign(next.y - end.y);
        if (dx !== term.outward.x || dy !== term.outward.y) {
          const tipTurn =
            (term.contact.x === term.landing.x &&
              term.contact.y === term.landing.y &&
              dx * term.outward.x + dy * term.outward.y === 0) ??
            false;
          if (tipTurn) bends++;
          else sidewaysDepartures++;
        }
      }
    }
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1];
      const b = path[i];
      if (!a || !b) continue;
      wireLength += Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
      segs.push({ from: a, to: b });
    }
  }

  const envelopeBreaches =
    limits && !tree.isRail ? countHorizontalBreachesV2(segs, limits, grid) : 0;
  const crossings = crosses.size;
  const railCrossings = railCrosses.size;
  const crowdedCrossings = crowdedCrosses.size;
  const fourWayJunctions = countTreeFourWayJunctions(polylines, tree.terminals);
  const cost =
    envelopeBreaches * 720 +
    (crossings - railCrossings) * 840 +
    railCrossings * 1_440 +
    crowdedCrossings * 300 +
    fourWayJunctions * 240 +
    bends * 300 +
    sidewaysDepartures * 340 +
    (wireLength / Math.max(1, grid)) * 2.5;

  return {
    envelopeBreaches,
    crossings,
    railCrossings,
    crowdedCrossings,
    fourWayJunctions,
    bends,
    sidewaysDepartures,
    wireLength,
    cost,
  };
}

function mutualCrossingDiscount(
  a: SettledTree,
  b: SettledTree,
  congestion: CongestionMap,
  exemptPairs: ReadonlySet<string>,
): number {
  const pairKey =
    a.treeId < b.treeId
      ? `${a.treeId}\u0000${b.treeId}`
      : `${b.treeId}\u0000${a.treeId}`;
  if (exemptPairs.has(pairKey)) return 0;
  const fpA = congestion.footprints.get(a.treeId);
  if (!fpA) return 0;
  const dotA = new Set<number>(fpA.dotNear ?? []);
  const hits = new Set<number>();
  for (const vk of fpA.horiz) {
    if (congestion.vertPass.get(vk)?.has(b.treeId)) hits.add(vk);
  }
  for (const vk of fpA.vert) {
    if (congestion.horizPass.get(vk)?.has(b.treeId)) hits.add(vk);
  }
  let discount = 0;
  const baseCross = a.isRail || b.isRail ? 1_440 : 840;
  for (const vk of hits) {
    discount += baseCross;
    if (dotA.has(vk) || Boolean(congestion.dotNear?.get(vk)?.has(b.treeId))) {
      discount += 300;
    }
  }
  return discount;
}

function candidateTreeOrders(tree: SettledTree): SteinerTreeOrderV2[] {
  if (tree.terminals.length < 3) return ["centroid"];
  const orders: SteinerTreeOrderV2[] = ["centroid", "spine"];
  const usedRoots = new Set<number>();
  const pushRoot = (idx: number) => {
    if (!usedRoots.has(idx) && idx >= 0 && idx < tree.terminals.length) {
      usedRoots.add(idx);
      orders.push({ rootIndex: idx });
    }
  };
  let minXIdx = 0;
  let maxXIdx = 0;
  for (let i = 1; i < tree.terminals.length; i++) {
    const cur = tree.terminals[i];
    const minT = tree.terminals[minXIdx];
    const maxT = tree.terminals[maxXIdx];
    if (
      cur &&
      minT &&
      (cur.landing.x < minT.landing.x ||
        (cur.landing.x === minT.landing.x && cur.landing.y < minT.landing.y))
    ) {
      minXIdx = i;
    }
    if (
      cur &&
      maxT &&
      (cur.landing.x > maxT.landing.x ||
        (cur.landing.x === maxT.landing.x && cur.landing.y > maxT.landing.y))
    ) {
      maxXIdx = i;
    }
  }
  pushRoot(0);
  pushRoot(minXIdx);
  pushRoot(maxXIdx);
  for (let i = 1; i < tree.terminals.length && usedRoots.size < 6; i++) {
    pushRoot(i);
  }
  return orders;
}

/**
 * Post-topology settled-document multi-root Steiner tree optimizer and pairwise 2-tree
 * crossing rip-up polisher. Keeps every device, port, and rail marker fixed while
 * re-synthesizing Steiner junctions and swapping mutually blocked corridors under
 * strict Gate 0 and 10-metric functionalEnergy non-regression.
 */
export function polishSettledSteinerRoutesV2(
  ir: CompiledCircuitIR,
  source: SchematicDocument,
  resolver: SymbolResolver,
  result: AutoLayoutResult,
  final: SchematicDocument,
  stopped: () => boolean,
  gateSource: SchematicDocument = source,
): { result: AutoLayoutResult; final: SchematicDocument } {
  if (
    stopped() ||
    !comparable(final) ||
    final.noConnects.length > 0 ||
    (final.inductorCouplings?.length ?? 0) > 0 ||
    final.routes.length === 0 ||
    result.diagnostics.some((d) => d.severity === "error")
  ) {
    return { result, final };
  }

  let currentDoc = final;
  let currentResult = result;
  let priorFunc = functionalEnergy(currentDoc, resolver);
  if (
    priorFunc.details.crossings === 0 &&
    priorFunc.details.crowdedCrossings === 0 &&
    priorFunc.details.fourWayJunctions === 0 &&
    priorFunc.details.visibleCorners < 1
  ) {
    return { result: currentResult, final: currentDoc };
  }

  const grid = currentDoc.presentation.grid;
  const checkPorts = preservePortSeats(resolver, stopped);

  const tryCommitReplacement = (
    replacedTrees: readonly { tree: SettledTree; polylines: Point[][] }[],
  ): boolean => {
    if (stopped() || replacedTrees.length === 0) return false;
    const reserved = new Set<string>([
      ...documentObjectIds(source),
      ...documentObjectIds(currentDoc),
    ]);
    const fresh = makeFreshId(source.id, reserved);
    const delta: SchematicEdit[] = [];
    for (const { tree } of replacedTrees) {
      for (const routeId of tree.routeIds) {
        delta.push({ kind: "remove_route_geometry", routeId });
      }
      for (const junctionId of tree.junctionIds) {
        delta.push({ kind: "remove_junction", junctionId });
      }
    }
    for (const { tree, polylines } of replacedTrees) {
      const addEdits = buildRouteEditsForNet(
        currentDoc,
        resolver,
        tree.baseNetId,
        tree.terminals.map(({ instanceId, pinName }) => ({
          instanceId,
          pinName,
        })),
        polylines,
        fresh,
      );
      if (addEdits.length === 0) return false;
      delta.push(...addEdits);
    }

    const combinedEdits = [...currentResult.edits, ...delta];
    if (combinedEdits.length > MAX_SCHEMATIC_EDITS_PER_TRANSACTION) {
      return false;
    }
    const local = preview(currentDoc, resolver, delta);
    if (!local.ok || stopped()) return false;

    const tx =
      currentResult.edits.length === 0 && source === currentDoc
        ? local
        : replayEdits(source, resolver, combinedEdits);
    if (!tx.ok || tx.document === currentDoc || stopped()) return false;

    const after = freezeSnapshot(tx.document);
    if (!comparable(after) || stopped()) return false;
    if (!checkPorts(currentDoc, after) || stopped()) return false;
    if (!anchorsFollow(currentDoc, after, resolver, stopped) || stopped()) {
      return false;
    }

    const candFunc = functionalEnergy(after, resolver);
    if (
      candFunc.total >= priorFunc.total - 1e-9 ||
      compareEnergyV2(candFunc, priorFunc) >= 0 ||
      !nonRegressingFunctional(priorFunc.details, candFunc.details)
    ) {
      return false;
    }

    const crossDrop = priorFunc.details.crossings - candFunc.details.crossings;
    const crowdedDrop =
      priorFunc.details.crowdedCrossings - candFunc.details.crowdedCrossings;
    const fourWayDrop =
      priorFunc.details.fourWayJunctions - candFunc.details.fourWayJunctions;
    const extraWire =
      crossDrop > 0
        ? 26 * grid * crossDrop
        : crowdedDrop > 0
          ? 4 * grid * crowdedDrop
          : fourWayDrop > 0
            ? 2 * grid * fourWayDrop
            : 0;
    const extraCorners = crossDrop > 0 ? 2 * crossDrop : 0;

    if (
      !checkedDrawing(
        currentDoc,
        after,
        gateSource,
        resolver,
        stopped,
        "v2-reroute",
        {
          regrouped: replacedTrees.length,
          extraWire,
          ...(extraCorners > 0 ? { extraCorners } : {}),
        },
      )
    ) {
      return false;
    }

    currentResult = withDraftingTranslation(
      { ...currentResult, edits: combinedEdits },
      draftingTranslation(currentResult),
    );
    currentDoc = after;
    priorFunc = candFunc;
    return true;
  };

  const runOnCurrentModel = (phase: "single" | "pairs"): boolean => {
    if (stopped()) return false;
    const { logicalRoles, baseRoles } = deriveLogicalNetRolesV2(
      currentDoc,
      resolver,
    );
    const effectiveRails = deriveEffectiveRails(
      currentDoc,
      resolver,
      logicalRoles,
    );
    const proj = deriveElectricalTopologyProjection(currentDoc, resolver);
    const builtObstacles = buildSettledObstacleModel(
      ir,
      currentDoc,
      resolver,
      (instId, pinName) => baseRoles.pinNet(instId, pinName),
      proj.logicalNetByBaseNet,
    );
    if (!builtObstacles || stopped()) return false;
    const { obstacles, pinByTermKey } = builtObstacles;
    const { trees, allWirePoints } = extractSettledTrees(
      currentDoc,
      resolver,
      pinByTermKey,
      effectiveRails,
    );
    const reroutableTrees = trees.filter((t) => t.reroutable);
    if (reroutableTrees.length === 0 || stopped()) return false;

    const gridGraph = buildRoutingGrid(ir, obstacles, 400, allWirePoints);
    const edgeTable = buildStaticEdgeTable(gridGraph, obstacles, grid);
    const railNets = new Set(
      trees.filter((t) => t.isRail).map((t) => t.treeId),
    );
    const localRailBases = new Map(
      trees.flatMap((t) =>
        t.isolatedBaseNetId ? [[t.treeId, t.isolatedBaseNetId] as const] : [],
      ),
    );
    const congestion: CongestionMap = {
      edges: new Array(edgeTable.totalEdges),
      history: new Float64Array(edgeTable.totalEdges).fill(1),
      horizPass: new Map(),
      vertPass: new Map(),
      nodeTouch: new Map(),
      footprints: new Map(),
      localRailBases,
      railCrossingCost: 96,
      railNets,
      crossHistory: new Map(),
      dotNear: new Map(),
      parallelNear: new Map(),
    };
    for (const tree of trees) {
      addNetToCongestion(
        tree.treeId,
        tree.polylines,
        gridGraph,
        congestion,
        grid,
      );
    }

    const baseEnvelope = routingEnvelopeV2(ir, obstacles);
    for (const tree of trees) {
      if (!tree.isRail) continue;
      const role =
        effectiveRails.get(tree.logicalNetId) ??
        effectiveRails.get(tree.baseNetId);
      for (const poly of tree.polylines) {
        for (const pt of poly) includeRailY(baseEnvelope, role, pt.y);
      }
    }
    const limitsFor = (tree: SettledTree): SignalEnvelopeV2 | undefined => {
      if (tree.isRail) return undefined;
      const ys = tree.terminals.map((t) => t.landing.y);
      return signalLimitsV2(baseEnvelope, {
        minY: Math.min(...ys),
        maxY: Math.max(...ys),
      });
    };

    const exemptPairs = new Set<string>();
    const zones = crossCoupledZonesV2(ir, obstacles);
    const uniqueTreeByBase = new Map<string, string>();
    for (const t of trees) {
      if (!t.isolatedBaseNetId) uniqueTreeByBase.set(t.baseNetId, t.treeId);
    }
    for (const [netA, list] of zones) {
      const idA = uniqueTreeByBase.get(netA);
      if (!idA) continue;
      for (const z of list) {
        const idB = uniqueTreeByBase.get(z.net);
        if (!idB) continue;
        exemptPairs.add(
          idA < idB ? `${idA}\u0000${idB}` : `${idB}\u0000${idA}`,
        );
      }
    }

    const routeBestForTree = (
      tree: SettledTree,
      avoidVertices?: ReadonlyMap<number, number>,
      tryOuterRail = false,
      allowPerimeter = false,
      beforeCrossings = 0,
    ):
      | {
          polylines: Point[][];
          metrics: TreeCostMetrics;
          crossingReduced?: { polylines: Point[][]; metrics: TreeCostMetrics };
        }
      | undefined => {
      const limits = limitsFor(tree);
      let bestCandidate:
        { polylines: Point[][]; metrics: TreeCostMetrics } | undefined;
      let bestCrossingReduced:
        { polylines: Point[][]; metrics: TreeCostMetrics } | undefined;
      const considerStraightened = (
        straightened: Point[][],
        inCorridor = true,
      ) => {
        if (straightened.length === 0 || stopped()) return;
        addNetToCongestion(
          tree.treeId,
          straightened,
          gridGraph,
          congestion,
          grid,
        );
        if (!hasRouteConflictV2(tree.treeId, congestion)) {
          const metrics = measureTreeInCongestion(
            tree,
            straightened,
            congestion,
            grid,
            limits,
            exemptPairs,
          );
          if (
            inCorridor &&
            (!bestCandidate || metrics.cost < bestCandidate.metrics.cost - 1e-6)
          ) {
            bestCandidate = { polylines: straightened, metrics };
          }
          if (
            beforeCrossings > 0 &&
            metrics.crossings < beforeCrossings &&
            (!bestCrossingReduced ||
              metrics.crossings < bestCrossingReduced.metrics.crossings ||
              (metrics.crossings === bestCrossingReduced.metrics.crossings &&
                metrics.cost < bestCrossingReduced.metrics.cost - 1e-6))
          ) {
            bestCrossingReduced = { polylines: straightened, metrics };
          }
        }
        removeNetFromCongestion(tree.treeId, congestion);
      };
      const evaluatePolys = (rawPolys: Point[][], inCorridor = true) => {
        if (rawPolys.length === 0 || stopped()) return;
        const straightened = straightenNetPolylines(
          tree.baseNetId,
          tree.terminals,
          rawPolys,
          gridGraph,
          edgeTable,
          obstacles,
          congestion,
          grid,
        );
        considerStraightened(straightened, inCorridor);
        const staggered = staggerFourWayPolylines(
          straightened,
          tree.terminals,
          grid,
        );
        if (staggered) considerStraightened(staggered, inCorridor);
      };

      const staggeredExisting = staggerFourWayPolylines(
        tree.polylines,
        tree.terminals,
        grid,
      );
      if (staggeredExisting) considerStraightened(staggeredExisting, true);

      const orders = avoidVertices
        ? tree.terminals.length >= 3
          ? (["centroid", "spine"] as const)
          : (["centroid"] as const)
        : candidateTreeOrders(tree);
      for (const treeOrder of orders) {
        if (stopped()) break;
        const routed = routeNetOnGraph(
          tree.treeId,
          tree.isRail,
          tree.terminals,
          gridGraph,
          edgeTable,
          obstacles,
          congestion,
          grid,
          1,
          true,
          10_000,
          limits,
          tree.isolatedBaseNetId,
          true,
          undefined,
          () => !stopped(),
          {
            treeOrder,
            avoidVertices,
            dotClearance: true,
            avoidFourWay: tree.terminals.length >= 4,
            stayInCorridor: true,
          },
        );
        if (!routed.failed && routed.polylines.length > 0) {
          evaluatePolys(routed.polylines, true);
        }
      }

      if (allowPerimeter && !tree.isRail && !stopped()) {
        const perimOrders =
          tree.terminals.length >= 3
            ? (["centroid", "spine"] as const)
            : (["centroid"] as const);
        for (const treeOrder of perimOrders) {
          if (stopped()) break;
          const routed = routeNetOnGraph(
            tree.treeId,
            tree.isRail,
            tree.terminals,
            gridGraph,
            edgeTable,
            obstacles,
            congestion,
            grid,
            1,
            true,
            12_000,
            limits,
            tree.isolatedBaseNetId,
            true,
            undefined,
            () => !stopped(),
            {
              treeOrder,
              avoidVertices,
              dotClearance: true,
              avoidFourWay: tree.terminals.length >= 4,
              stayInCorridor: false,
              perimeterBypass: true,
            },
          );
          if (!routed.failed && routed.polylines.length > 0) {
            evaluatePolys(routed.polylines, false);
          }
        }
      }

      if (
        tryOuterRail &&
        tree.isRail &&
        !tree.isolatedBaseNetId &&
        !stopped()
      ) {
        const compiledNet = ir.nets.get(tree.baseNetId);
        const outer = compiledNet
          ? routeOuterRailTrunk(
              ir,
              compiledNet,
              tree.terminals,
              gridGraph,
              edgeTable,
              obstacles,
              congestion,
              grid,
              1,
              true,
            )
          : null;
        if (outer && outer.length > 0) evaluatePolys(outer);
      }

      return bestCandidate
        ? {
            ...bestCandidate,
            ...(bestCrossingReduced
              ? { crossingReduced: bestCrossingReduced }
              : {}),
          }
        : bestCrossingReduced
          ? {
              ...bestCrossingReduced,
              crossingReduced: bestCrossingReduced,
            }
          : undefined;
    };

    if (phase === "single") {
      const candidates = reroutableTrees
        .map((tree) => {
          const metrics = measureTreeInCongestion(
            tree,
            tree.polylines,
            congestion,
            grid,
            limitsFor(tree),
            exemptPairs,
          );
          const actionable =
            metrics.crossings > 0 ||
            metrics.crowdedCrossings > 0 ||
            metrics.fourWayJunctions > 0 ||
            metrics.bends >= 1 ||
            metrics.sidewaysDepartures >= 1;
          const severity =
            metrics.railCrossings * 5 +
            metrics.crowdedCrossings * 4 +
            metrics.crossings * 3 +
            metrics.fourWayJunctions * 3 +
            metrics.bends;
          return { tree, metrics, actionable, severity };
        })
        .filter(
          (item) =>
            item.actionable &&
            !hasRouteConflictV2(item.tree.treeId, congestion),
        )
        .sort(
          (a, b) =>
            b.severity - a.severity || compareIds(a.tree.treeId, b.tree.treeId),
        )
        .slice(0, 14);

      for (const { tree, metrics: beforeMetrics } of candidates) {
        if (stopped()) return false;
        removeNetFromCongestion(tree.treeId, congestion);
        const bestCand = routeBestForTree(
          tree,
          undefined,
          beforeMetrics.railCrossings > 0,
          beforeMetrics.crossings > 0,
          beforeMetrics.crossings,
        );
        addNetToCongestion(
          tree.treeId,
          tree.polylines,
          gridGraph,
          congestion,
          grid,
        );
        if (
          bestCand &&
          bestCand.metrics.envelopeBreaches <= beforeMetrics.envelopeBreaches &&
          bestCand.metrics.cost < beforeMetrics.cost - 1e-6 &&
          tryCommitReplacement([{ tree, polylines: bestCand.polylines }])
        ) {
          return true;
        }
        if (
          bestCand?.crossingReduced &&
          bestCand.crossingReduced.metrics.envelopeBreaches <=
            beforeMetrics.envelopeBreaches &&
          tryCommitReplacement([
            { tree, polylines: bestCand.crossingReduced.polylines },
          ])
        ) {
          return true;
        }
      }
      return false;
    }

    // Phase B: Pairwise 2-tree crossing rip-up & swapped/repelled rerouting
    const treeById = new Map(reroutableTrees.map((t) => [t.treeId, t]));
    const pairVerts = new Map<
      string,
      { a: SettledTree; b: SettledTree; verts: Set<number>; crowded: number }
    >();
    for (const [vk, hOwners] of congestion.horizPass) {
      const vOwners = congestion.vertPass.get(vk);
      if (!vOwners || vOwners.size === 0) continue;
      for (const hId of hOwners) {
        const tH = treeById.get(hId);
        if (!tH) continue;
        for (const vId of vOwners) {
          if (hId === vId) continue;
          const tV = treeById.get(vId);
          if (!tV || tH.logicalNetId === tV.logicalNetId) continue;
          const [first, second] =
            compareIds(tH.treeId, tV.treeId) <= 0 ? [tH, tV] : [tV, tH];
          const pk = `${first.treeId}\u0000${second.treeId}`;
          if (exemptPairs.has(pk)) continue;
          let entry = pairVerts.get(pk);
          if (!entry) {
            entry = { a: first, b: second, verts: new Set(), crowded: 0 };
            pairVerts.set(pk, entry);
          }
          if (!entry.verts.has(vk)) {
            entry.verts.add(vk);
            const near = congestion.dotNear?.get(vk);
            if (near?.has(first.treeId) || near?.has(second.treeId)) {
              entry.crowded++;
            }
          }
        }
      }
    }

    const pairs = [...pairVerts.values()]
      .filter(
        ({ a, b }) =>
          !hasRouteConflictV2(a.treeId, congestion) &&
          !hasRouteConflictV2(b.treeId, congestion),
      )
      .sort((p, q) => {
        const score = (x: typeof p) =>
          x.crowded * 4 + (x.a.isRail || x.b.isRail ? 3 : 0) + x.verts.size * 2;
        return (
          score(q) - score(p) ||
          compareIds(p.a.treeId, q.a.treeId) ||
          compareIds(p.b.treeId, q.b.treeId)
        );
      })
      .slice(0, 10);

    const W = gridGraph.xs.length;
    const vKey = (ix: number, iy: number) => iy * W + ix;
    const buildAvoidMap = (
      crossVerts: ReadonlySet<number>,
      partner: SettledTree,
    ): Map<number, number> => {
      const avoid = new Map<number, number>();
      for (const vk of crossVerts) avoid.set(vk, 420 * grid);
      for (const term of partner.terminals) {
        const escX = term.landing.x + term.outward.x * grid;
        const escY = term.landing.y + term.outward.y * grid;
        const ix = gridGraph.xIdx.get(escX);
        const iy = gridGraph.yIdx.get(escY);
        if (ix !== undefined && iy !== undefined) {
          const vk = vKey(ix, iy);
          avoid.set(vk, Math.max(avoid.get(vk) ?? 0, 180 * grid));
        }
      }
      return avoid;
    };

    for (const { a, b, verts } of pairs) {
      if (stopped()) return false;
      const limA = limitsFor(a);
      const limB = limitsFor(b);
      const baseA = measureTreeInCongestion(
        a,
        a.polylines,
        congestion,
        grid,
        limA,
        exemptPairs,
      );
      const baseB = measureTreeInCongestion(
        b,
        b.polylines,
        congestion,
        grid,
        limB,
        exemptPairs,
      );
      const baselineCombined =
        baseA.cost +
        baseB.cost -
        mutualCrossingDiscount(a, b, congestion, exemptPairs);

      removeNetFromCongestion(a.treeId, congestion);
      removeNetFromCongestion(b.treeId, congestion);

      let bestJoint:
        | { polysA: Point[][]; polysB: Point[][]; combinedCost: number }
        | undefined;

      const schedules: {
        first: SettledTree;
        second: SettledTree;
        avoid?: ReadonlyMap<number, number>;
      }[] = [
        { first: b, second: a },
        { first: a, second: b },
        { first: a, second: b, avoid: buildAvoidMap(verts, b) },
        { first: b, second: a, avoid: buildAvoidMap(verts, a) },
      ];

      for (const { first, second, avoid } of schedules) {
        if (stopped()) break;
        const firstCand = routeBestForTree(first, avoid, false, true);
        if (!firstCand) continue;
        addNetToCongestion(
          first.treeId,
          firstCand.polylines,
          gridGraph,
          congestion,
          grid,
        );
        const secondCand = routeBestForTree(second, undefined, false, true);
        if (secondCand) {
          addNetToCongestion(
            second.treeId,
            secondCand.polylines,
            gridGraph,
            congestion,
            grid,
          );
          if (
            !hasRouteConflictV2(first.treeId, congestion) &&
            !hasRouteConflictV2(second.treeId, congestion)
          ) {
            const polysA =
              first === a ? firstCand.polylines : secondCand.polylines;
            const polysB =
              first === b ? firstCand.polylines : secondCand.polylines;
            const mA = measureTreeInCongestion(
              a,
              polysA,
              congestion,
              grid,
              limA,
              exemptPairs,
            );
            const mB = measureTreeInCongestion(
              b,
              polysB,
              congestion,
              grid,
              limB,
              exemptPairs,
            );
            const combinedCost =
              mA.cost +
              mB.cost -
              mutualCrossingDiscount(a, b, congestion, exemptPairs);
            if (
              mA.envelopeBreaches <= baseA.envelopeBreaches &&
              mB.envelopeBreaches <= baseB.envelopeBreaches &&
              combinedCost <
                (bestJoint?.combinedCost ?? baselineCombined) - 1e-6
            ) {
              bestJoint = { polysA, polysB, combinedCost };
            }
          }
          removeNetFromCongestion(second.treeId, congestion);
        }
        removeNetFromCongestion(first.treeId, congestion);
      }

      addNetToCongestion(a.treeId, a.polylines, gridGraph, congestion, grid);
      addNetToCongestion(b.treeId, b.polylines, gridGraph, congestion, grid);

      if (
        bestJoint &&
        tryCommitReplacement([
          { tree: a, polylines: bestJoint.polysA },
          { tree: b, polylines: bestJoint.polysB },
        ])
      ) {
        return true;
      }
    }
    return false;
  };

  for (let step = 0; step < 5 && !stopped(); step++) {
    if (!runOnCurrentModel("single")) break;
  }
  for (let step = 0; step < 4 && !stopped(); step++) {
    if (priorFunc.details.crossings === 0) break;
    if (!runOnCurrentModel("pairs")) break;
  }

  return { result: currentResult, final: currentDoc };
}
