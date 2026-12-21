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
import { devicePins } from "../placement-connectivity.js";
import { recognizeStructures } from "../recognize.js";
import { channelPinsV2, toRecognizerProxyDoc } from "./energy-device-roles.js";
import { enclosedSignalPortsV2 } from "./energy-envelope.js";
import { deviceClassV2 } from "./energy-net-conventions.js";
import { pinFlowRole } from "./energy-signal-flow.js";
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
  crowdedJunctions: number;
  offCenterPassives: number;
  standaloneRightGates: number;
  tightSymbolWires: number;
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

function nonRailDeviceComponents(
  devices: readonly Instance[],
  resolver: SymbolResolver,
  logicalRoles: NetRoles,
  effectiveRails: ReadonlyMap<string, "supply" | "ground">,
): Instance[][] {
  const byId = new Map(devices.map((d) => [d.id, d]));
  const netToDevices = new Map<string, string[]>();
  for (const dev of devices) {
    for (const pin of devicePins(dev, resolver)) {
      const net = logicalRoles.pinNet(dev.id, pin.name);
      if (!net || effectiveRails.has(net)) continue;
      const list = netToDevices.get(net) ?? [];
      if (!list.includes(dev.id)) list.push(dev.id);
      netToDevices.set(net, list);
    }
  }
  const adj = new Map<string, Set<string>>();
  for (const dev of devices) adj.set(dev.id, new Set());
  for (const members of netToDevices.values()) {
    for (let i = 0; i < members.length; i++) {
      const u = members[i];
      if (!u) continue;
      for (let j = i + 1; j < members.length; j++) {
        const v = members[j];
        if (!v) continue;
        adj.get(u)?.add(v);
        adj.get(v)?.add(u);
      }
    }
  }
  const seen = new Set<string>();
  const comps: Instance[][] = [];
  for (const dev of devices) {
    if (seen.has(dev.id)) continue;
    seen.add(dev.id);
    const queue = [dev.id];
    const comp: Instance[] = [];
    while (queue.length > 0) {
      const cur = queue.shift();
      if (!cur) continue;
      const inst = byId.get(cur);
      if (inst) comp.push(inst);
      for (const nxt of adj.get(cur) ?? []) {
        if (!seen.has(nxt)) {
          seen.add(nxt);
          queue.push(nxt);
        }
      }
    }
    if (comp.length > 0) comps.push(comp);
  }
  return comps;
}

/**
 * Finished-drawing visual aesthetics, readability, and circuit structural-clarity
 * evaluation (`stage === "drawing"`), calibrated against blind Gemini Neon visual
 * judgments across Aesthetics, Readability, and Structural Clarity.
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
  symCompOf?: ReadonlyMap<string, number> | undefined;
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
    symCompOf,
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
  let crowdedJunctions = 0;
  let offCenterPassives = 0;
  let standaloneRightGates = 0;
  let tightSymbolWires = 0;

  const contactByKey = new Map<string, Point>();
  for (const c of contacts) {
    contactByKey.set(`${c.instanceId}\u0000${c.pinName}`, c.point);
  }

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

    // 1. Per-non-rail-component DC stratification of ground markers and rail voltage sources
    if (!horizontalMirror.axes.size && devices.length > 0) {
      const comps = nonRailDeviceComponents(
        devices,
        resolver,
        logicalRoles,
        effectiveRails,
      );
      const compOfDevice = new Map<string, number>();
      const compCoreBounds: Rect[][] = [];
      comps.forEach((comp, idx) => {
        for (const d of comp) compOfDevice.set(d.id, idx);
        const nonSource = comp.filter(
          (inst) => deviceClassV2(inst, resolver, project) !== "voltage-source",
        );
        const core = nonSource.length > 0 ? nonSource : comp;
        compCoreBounds.push(
          core.flatMap((inst) => {
            const b = bodies.get(inst.id);
            return b ? [b] : [];
          }),
        );
      });

      // Map each ground marker to the connected component(s) sharing its physical Base Net
      const compsOnBaseNet = new Map<string, Set<number>>();
      for (const net of document.nets) {
        const set = new Set<number>();
        for (const t of net.terminals) {
          const cIdx = compOfDevice.get(t.instanceId);
          if (cIdx !== undefined) set.add(cIdx);
        }
        if (set.size > 0) compsOnBaseNet.set(net.id, set);
      }

      // Build physical route components on ground nets so independent local ground trees stay scoped to their host devices
      const groundTreeComps = new Map<string, Set<number>>();
      for (const inst of document.instances) {
        if (inst.symbolId !== "ground" || !inst.placement) continue;
        const gx = inst.placement.position.x;
        const gy = inst.placement.position.y;
        const hostComps = new Set<number>();
        for (const rp of routePairs) {
          const touchesMarker = rp.points.some(
            (pt) => Math.hypot(pt.x - gx, pt.y - gy) <= 2.5 * grid,
          );
          if (!touchesMarker) continue;
          for (const c of contacts) {
            const cIdx = compOfDevice.get(c.instanceId);
            if (cIdx === undefined) continue;
            if (
              rp.points.some(
                (pt) => Math.hypot(pt.x - c.point.x, pt.y - c.point.y) <= 1e-3,
              )
            ) {
              hostComps.add(cIdx);
            }
          }
        }
        if (hostComps.size === 0) {
          for (const net of document.nets) {
            if (net.terminals.some((t) => t.instanceId === inst.id)) {
              for (const cIdx of compsOnBaseNet.get(net.id) ?? []) {
                hostComps.add(cIdx);
              }
            }
          }
        }
        groundTreeComps.set(inst.id, hostComps);
      }

      const allCoreBoxes = compCoreBounds.flat();
      const globalMinCoreX =
        allCoreBoxes.length > 0 ? Math.min(...allCoreBoxes.map((b) => b.x)) : 0;
      const globalMaxCoreX =
        allCoreBoxes.length > 0
          ? Math.max(...allCoreBoxes.map((b) => b.x + b.width))
          : 0;

      for (const inst of document.instances) {
        const placement = inst.placement;
        if (!placement) continue;
        const { x, y } = placement.position;
        if (inst.symbolId === "ground") {
          const hostComps = groundTreeComps.get(inst.id);
          const relevantBoxes =
            hostComps && hostComps.size > 0
              ? [...hostComps].flatMap((idx) => compCoreBounds[idx] ?? [])
              : allCoreBoxes;
          if (relevantBoxes.length > 0) {
            const maxCoreY = Math.max(
              ...relevantBoxes.map((b) => b.y + b.height),
            );
            if (y < maxCoreY - 2 * grid) {
              const hasCoreBelow = relevantBoxes.some(
                (bounds) =>
                  bounds.y > y &&
                  bounds.x - 4 * grid <= x &&
                  x <= bounds.x + bounds.width + 4 * grid,
              );
              if (hasCoreBelow) elevatedGroundMarkers++;
            }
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
            allCoreBoxes.length >= 4 &&
            x > globalMinCoreX + 2 * grid &&
            x < globalMaxCoreX - 2 * grid
          ) {
            buriedRailSources++;
          }
        }
      }
    }

    // 2. Tight port-grazing wires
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

    // 3. Physical Base-Net 4-way '+' cross-junctions & <= 1.5*grid clumped double solder dots
    const mergedByBase = buildMergedNetWires(routePairs, "base");
    for (const wires of mergedByBase.values()) {
      const solderDots: Point[] = [];
      for (const node of buildSubdividedWireGraph(wires)) {
        if (node.nbrs.length < 3) continue;
        const atPin = contacts.some(
          (tp) =>
            Math.hypot(tp.point.x - node.point.x, tp.point.y - node.point.y) <=
            1e-6,
        );
        if (atPin) continue;
        if (node.nbrs.length >= 4) {
          fourWayJunctions++;
        }
        solderDots.push(node.point);
      }
      for (let i = 0; i < solderDots.length; i++) {
        const a = solderDots[i];
        if (!a) continue;
        for (let j = i + 1; j < solderDots.length; j++) {
          const b = solderDots[j];
          if (!b) continue;
          const dist = Math.hypot(a.x - b.x, a.y - b.y);
          if (dist > 1e-6 && dist <= 1.5 * grid + 1e-6) {
            crowdedJunctions++;
          }
        }
      }
    }

    // 4. Off-center horizontal feedback/compensation bridge passives & lopsided inline series passives
    const wireLenByLogicalNet = new Map<string, number>();
    for (const rp of routePairs) {
      let len = wireLenByLogicalNet.get(rp.logicalNet) ?? 0;
      for (const seg of rp.segments) {
        len += Math.hypot(seg.to.x - seg.from.x, seg.to.y - seg.from.y);
      }
      wireLenByLogicalNet.set(rp.logicalNet, len);
    }
    const termCountByLogicalNet = new Map<string, number>();
    const activeInputsByNet = new Map<string, { id: string; pt: Point }[]>();
    const activeOutputsByNet = new Map<string, { id: string; pt: Point }[]>();
    for (const dev of devices) {
      const ch = channelPinsV2(dev, resolver, project);
      for (const pin of devicePins(dev, resolver)) {
        const net = logicalRoles.pinNet(dev.id, pin.name);
        if (!net) continue;
        termCountByLogicalNet.set(
          net,
          (termCountByLogicalNet.get(net) ?? 0) + 1,
        );
        if (effectiveRails.has(net)) continue;
        const pt = contactByKey.get(`${dev.id}\u0000${pin.name}`);
        if (!pt) continue;
        const role = pinFlowRole(
          dev,
          net,
          logicalRoles,
          resolver,
          new Map(),
          project,
        );
        if (
          role.active &&
          role.receive &&
          (ch ? pin.name === ch.gate : pin.role.includes("input"))
        ) {
          const list = activeInputsByNet.get(net) ?? [];
          list.push({ id: dev.id, pt });
          activeInputsByNet.set(net, list);
        } else if (
          role.active &&
          role.drive &&
          (ch ? pin.name === ch.drain : pin.role.includes("output"))
        ) {
          const list = activeOutputsByNet.get(net) ?? [];
          list.push({ id: dev.id, pt });
          activeOutputsByNet.set(net, list);
        }
      }
    }

    for (const dev of devices) {
      const kind = deviceClassV2(dev, resolver, project);
      if (kind !== "resistor" && kind !== "capacitor" && kind !== "inductor") {
        continue;
      }
      const pins = devicePins(dev, resolver);
      if (pins.length !== 2) continue;
      const p0 = pins[0];
      const p1 = pins[1];
      if (!p0 || !p1) continue;
      const pt0 = contactByKey.get(`${dev.id}\u0000${p0.name}`);
      const pt1 = contactByKey.get(`${dev.id}\u0000${p1.name}`);
      if (!pt0 || !pt1) continue;
      if (Math.abs(pt0.y - pt1.y) > 1e-6 || Math.abs(pt0.x - pt1.x) < grid) {
        continue;
      }
      const n0 = logicalRoles.pinNet(dev.id, p0.name);
      const n1 = logicalRoles.pinNet(dev.id, p1.name);
      if (
        !n0 ||
        !n1 ||
        n0 === n1 ||
        effectiveRails.has(n0) ||
        effectiveRails.has(n1)
      ) {
        continue;
      }
      const midX = (pt0.x + pt1.x) / 2;

      // Check whether (n0, n1) bridges an active block's input and output
      let bridgedSpan: { inX: number; outX: number } | undefined;
      for (const [inNet, outNet] of [
        [n0, n1],
        [n1, n0],
      ] as const) {
        const ins = activeInputsByNet.get(inNet) ?? [];
        const outs = activeOutputsByNet.get(outNet) ?? [];
        for (const inp of ins) {
          const matchOut = outs.find((o) => o.id === inp.id);
          if (matchOut && Math.abs(matchOut.pt.x - inp.pt.x) >= 4 * grid) {
            bridgedSpan = { inX: inp.pt.x, outX: matchOut.pt.x };
            break;
          }
        }
        if (bridgedSpan) break;
      }
      if (bridgedSpan) {
        const center = (bridgedSpan.inX + bridgedSpan.outX) / 2;
        const width = Math.abs(bridgedSpan.outX - bridgedSpan.inX);
        if (Math.abs(midX - center) > Math.max(2 * grid, 0.28 * width)) {
          offCenterPassives++;
          continue;
        }
      } else if (
        (termCountByLogicalNet.get(n0) ?? 0) === 2 &&
        (termCountByLogicalNet.get(n1) ?? 0) === 2
      ) {
        const w0 = wireLenByLogicalNet.get(n0) ?? 0;
        const w1 = wireLenByLogicalNet.get(n1) ?? 0;
        if (
          w0 + w1 >= 8 * grid &&
          Math.max(w0, w1) >= 4 * Math.min(w0, w1) + 5 * grid
        ) {
          offCenterPassives++;
        }
      }
    }

    // 5. Standalone backwards right-facing control gates/bases on non-symmetric vertical-channel transistors
    const proxy = toRecognizerProxyDoc(document, resolver, project);
    const structures = recognizeStructures(
      { ...proxy.doc, layoutGroups: [] },
      logicalRoles,
    );
    const pairedIds = new Set<string>();
    for (const s of structures) {
      if (s.members.length >= 2) {
        for (const id of s.members) pairedIds.add(id);
        for (const id of s.extraMemberIds ?? []) pairedIds.add(id);
        if (s.tailInstanceId) pairedIds.add(s.tailInstanceId);
      }
    }
    if (symCompOf) {
      const counts = new Map<number, number>();
      for (const cIdx of symCompOf.values()) {
        counts.set(cIdx, (counts.get(cIdx) ?? 0) + 1);
      }
      for (const [id, cIdx] of symCompOf) {
        if ((counts.get(cIdx) ?? 0) >= 2) pairedIds.add(id);
      }
    }
    for (const dev of devices) {
      if (pairedIds.has(dev.id)) continue;
      const ch = channelPinsV2(dev, resolver, project);
      if (!ch) continue;
      const dPt = contactByKey.get(`${dev.id}\u0000${ch.drain}`);
      const sPt = contactByKey.get(`${dev.id}\u0000${ch.source}`);
      const gPt = contactByKey.get(`${dev.id}\u0000${ch.gate}`);
      if (!dPt || !sPt || !gPt || Math.abs(dPt.x - sPt.x) > 1e-6) continue;
      const chanX = dPt.x;
      if (gPt.x <= chanX + 1e-6) continue;
      const gateNet = logicalRoles.pinNet(dev.id, ch.gate);
      if (!gateNet || effectiveRails.has(gateNet)) continue;
      const peerXs: number[] = [];
      for (const c of contacts) {
        if (c.instanceId === dev.id) continue;
        if (logicalRoles.pinNet(c.instanceId, c.pinName) === gateNet) {
          peerXs.push(c.point.x);
        }
      }
      if (peerXs.length === 0 || !peerXs.every((px) => px > chanX + 1e-6)) {
        standaloneRightGates++;
      }
    }

    // 6. Tight foreign-symbol body wire hugging (`0 < gap < 0.45 * grid` along `>= grid` parallel span)
    const devLogicalNets = new Map<string, Set<string>>();
    for (const dev of devices) {
      const set = new Set<string>();
      for (const pin of devicePins(dev, resolver)) {
        const net = logicalRoles.pinNet(dev.id, pin.name);
        if (net) set.add(net);
      }
      devLogicalNets.set(dev.id, set);
    }
    const foreignTightLimit = 0.32 * grid;
    const ownWrapTightLimit = 0.45 * grid;
    for (const dev of devices) {
      const box = bodies.get(dev.id);
      if (!box) continue;
      const kind = deviceClassV2(dev, resolver, project);
      const isTwoPinPassive =
        kind === "resistor" || kind === "capacitor" || kind === "inductor";
      const ownNets = devLogicalNets.get(dev.id);
      let hugged = false;
      for (const rp of routePairs) {
        const isOwnNet = Boolean(ownNets?.has(rp.logicalNet));
        if (isOwnNet && isTwoPinPassive) continue;
        const minOverlap = isOwnNet ? 1.5 * grid : grid;
        const tightLimit = isOwnNet ? ownWrapTightLimit : foreignTightLimit;
        for (const seg of rp.segments) {
          const { from, to } = seg;
          if (Math.abs(from.y - to.y) <= 1e-6) {
            const y = from.y;
            const lo = Math.min(from.x, to.x);
            const hi = Math.max(from.x, to.x);
            const overlap =
              Math.min(hi, box.x + box.width) - Math.max(lo, box.x);
            const vertGap =
              y <= box.y
                ? box.y - y
                : y >= box.y + box.height
                  ? y - (box.y + box.height)
                  : -1;
            if (
              overlap >= minOverlap &&
              vertGap > 1e-6 &&
              vertGap < tightLimit
            ) {
              hugged = true;
              break;
            }
          } else if (Math.abs(from.x - to.x) <= 1e-6) {
            const x = from.x;
            const lo = Math.min(from.y, to.y);
            const hi = Math.max(from.y, to.y);
            const overlap =
              Math.min(hi, box.y + box.height) - Math.max(lo, box.y);
            const horizGap =
              x <= box.x
                ? box.x - x
                : x >= box.x + box.width
                  ? x - (box.x + box.width)
                  : -1;
            if (
              overlap >= minOverlap &&
              horizGap > 1e-6 &&
              horizGap < tightLimit
            ) {
              hugged = true;
              break;
            }
          }
        }
        if (hugged) break;
      }
      if (hugged) tightSymbolWires++;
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
      routedInteriorPorts * 420 +
      tightGrazedPorts * 450 +
      fourWayJunctions * 240 +
      crowdedJunctions * 180 +
      offCenterPassives * 360 +
      standaloneRightGates * 180 +
      tightSymbolWires * 450 +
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
      crowdedJunctions,
      offCenterPassives,
      standaloneRightGates,
      tightSymbolWires,
    },
    extraCost,
  };
}
