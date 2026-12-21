import { planningMemo } from "../planning-reuse.js";
import {
  deriveElectricalTopologyProjection,
  endpointKey,
  resolveCommittedDocumentLogicalNets,
  visibleInstanceBounds,
} from "@icm/derived";
import {
  instanceUsesDrawnPhase,
  resolveDocumentImplicitNetlistSignatures,
} from "./energy-phase.js";
import {
  isFrozenSnapshot,
  foldNetName,
  projectScalarCellInterface,
  reflectOrientation,
  scalarCellTerminals,
  type CircuitProject,
  type Instance,
  type Point,
  type SchematicDocument,
} from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { pinExit, pinPoints, transformPoint } from "../geometry.js";
import type { NetRoles } from "../net-roles.js";
import {
  deviceNets,
  devicePins,
  isSignalBlock,
} from "../placement-connectivity.js";

import {
  compareIds,
  recognizeStructures,
  recognizeSubstructures,
} from "../recognize.js";
import { stackPairs, type Stack } from "../stack-snap.js";
import {
  augmentSymmetryAxisV2,
  canonicalizeSymmetryPairsV2,
} from "./symmetry-chirality.js";
import { symmetryTopology } from "../symmetry.js";
import type { Placement } from "../types.js";
import {
  channelPinsV2,
  isMarkerV2,
  nonPolarPassiveV2,
  polarityV2,
  toRecognizerProxyDoc,
  toRecognizerProxyInstances,
} from "./energy-device-roles.js";

import {
  countSignalDirectionV2,
  signalFlowGraphV2,
} from "./energy-signal-flow.js";
import { isDcStackDeviceV2 } from "./energy-conventions.js";
import { netPinOwnersV2, passiveNetLinksV2 } from "./energy-net-conventions.js";

import {
  drivesControlV2,
  hasHorizontalSymmetryAxisV2,
  hasTranslatedCascadePoseV2,
  localSymmetryAxesV2,
  namedPinsReflectV2,
  sharesSeriesChannelV2,
  symmetryAxisOffsetsV2,
  type SymmetryStageV2,
} from "./energy-symmetry.js";

export { deriveRailAwareChannels } from "./energy-device-roles.js";

export function computeForwardFlowV2(
  document: SchematicDocument,
  devices: Instance[],
  resolver: SymbolResolver,
  roles: NetRoles,
  effectiveRails: ReadonlyMap<string, "supply" | "ground">,
  components: ReturnType<typeof symmetryTopology>["components"],
  symCompOf: ReadonlyMap<string, number>,
  centres: ReadonlyMap<string, Point>,
  stacks: readonly Stack[],
  project?: Pick<CircuitProject, "componentDefinitions">,
  stage: SymmetryStageV2 = "drawing",
) {
  const byId = new Map(devices.map((i) => [i.id, i]));
  const proxy = toRecognizerProxyDoc(document, resolver, project);
  const graph = signalFlowGraphV2(
    document,
    devices,
    resolver,
    roles,
    effectiveRails,
    project,
  );
  // Preserve the electrical representative as a guide while routing.
  // Only a finished drawing can identify the actual reflected fingers
  // by row and orientation. Recheck it even if a proposal was exempt.
  // Both stages need composite motifs for the inter-stage flow test.
  const { structures } = recognizeSubstructures(proxy.doc, roles);
  const branches = new Map<string, readonly string[]>();
  for (const sub of stage === "drawing" ? structures : []) {
    if (sub.kind !== "cross-coupled-pair" && sub.kind !== "differential-pair")
      continue;
    for (const { role, instanceIds } of sub.members) {
      const [first, second] = instanceIds;
      if (
        !first ||
        !second ||
        (sub.kind === "differential-pair" && role !== "input")
      )
        continue;
      branches.set(first, instanceIds);
    }
  }
  const mirrored = new Set<string>();
  const representatives = new Map<string, string>();
  for (const { pairs } of components) {
    for (const [a, b] of pairs) {
      // The ordinary pair already has a designated partner. Expanding
      // a bank must not pair fingers in two different rows.
      const bank = branches.has(a) || branches.has(b);
      let choice: number[] | undefined;
      for (const left of branches.get(a) ?? [a]) {
        const first = byId.get(left);
        if (!first) continue;
        for (const right of branches.get(b) ?? [b]) {
          const second = byId.get(right);
          if (!second) continue;
          const reflected = isSymmetryPairOrientationMirrored(
            first,
            second,
            resolver,
            project,
          );
          if (bank) {
            const p = centres.get(left),
              q = centres.get(right);
            if (!p || !q) continue;
            // Symmetry recognition uses a single electrical representative.
            // Score a physical pair by row, orientation and separation.
            // Resolve ties in page coordinates, independent of the names
            // or which electrical branch the recognizer visited first.
            const rank = [
              Math.abs(p.y - q.y),
              Number(!reflected),
              Math.abs(p.x - q.x),
              Math.min(p.y, q.y),
              Math.min(p.x, q.x),
              p.x < q.x ? p.y : q.y,
            ];
            const diff = choice
              ? rank.findIndex((v, i) => v !== choice?.[i])
              : -1;
            if (!choice || (diff >= 0 && rank[diff]! < choice[diff]!)) {
              choice = rank;
              representatives.set(a, left);
              representatives.set(b, right);
            }
            if (p.x === q.x || p.y !== q.y) continue;
          }
          if (reflected) {
            mirrored.add(left);
            mirrored.add(right);
          }
        }
      }
    }
  }
  const blocks = devices.filter((instance) =>
    isSignalBlock(instance, resolver),
  );
  const outputs = (instance: Instance) =>
    devicePins(instance, resolver)
      .filter((pin) => pin.role.includes("output"))
      .flatMap((pin) => roles.pinNet(instance.id, pin.name) ?? []);
  for (const [index, a] of blocks.entries()) {
    const aOutputs = outputs(a);
    if (!aOutputs.length) continue;
    for (const b of blocks.slice(index + 1)) {
      if (
        a.symbolId !== b.symbolId ||
        Math.abs(centres.get(a.id)!.y - centres.get(b.id)!.y) > 20 ||
        !namedPinsReflectV2(a, b, resolver, "left-right")
      )
        continue;
      const bOutputs = outputs(b);
      if (bOutputs.length && aOutputs.every((net) => !bOutputs.includes(net))) {
        mirrored.add(a.id);
        mirrored.add(b.id);
      }
    }
  }
  const sigDir = countSignalDirectionV2(
    document,
    devices,
    resolver,
    roles,
    centres,
    graph.sccOf,
    mirrored,
    components,
  );

  const motifSets: Set<string>[] = [];
  for (const group of recognizeStructures(
    { ...proxy.doc, layoutGroups: [] },
    roles,
  )) {
    motifSets.push(
      new Set([
        ...group.members,
        ...(group.extraMemberIds ?? []),
        ...(group.tailInstanceId ? [group.tailInstanceId] : []),
      ]),
    );
  }
  for (const sub of structures) {
    motifSets.push(new Set(sub.members.flatMap((m) => m.instanceIds)));
  }
  const shareMotif = (a: string, b: string) =>
    (symCompOf.has(a) && symCompOf.get(a) === symCompOf.get(b)) ||
    motifSets.some((set) => set.has(a) && set.has(b));
  const stackMates = new Map<string, Set<string>>();
  for (const { a, b } of stacks) {
    for (const [from, to] of [
      [a.id, b.id],
      [b.id, a.id],
    ] as const) {
      const mates = stackMates.get(from) ?? new Set<string>();
      mates.add(to);
      stackMates.set(from, mates);
    }
  }

  const columnWidth = 2 * document.presentation.grid;
  const sameColumn = (a: string, b: string) =>
    Math.abs(centres.get(a)!.x - centres.get(b)!.x) <= columnWidth;
  const regulatedStackEdges = new Map<string, Map<string, Set<string>>>();
  for (const { from, to, net } of graph.topologyEdges) {
    if (!graph.sccOf.has(from) || graph.sccOf.get(from) !== graph.sccOf.get(to))
      continue;
    const block = byId.get(to);
    const transistor = byId.get(from);
    if (!block || !transistor || !isSignalBlock(block, resolver)) continue;
    const channel = channelPinsV2(transistor, resolver, project);
    if (!channel || roles.pinNet(from, channel.source) !== net) continue;
    const regulated = graph.topologyEdges.some(
      (edge) =>
        edge.from === to &&
        edge.to === from &&
        roles.pinNet(from, channel.gate) === edge.net,
    );
    if (!regulated) continue;
    for (const stack of stacks) {
      if (stack.net !== net) continue;
      const mate =
        stack.a.id === from
          ? stack.b
          : stack.b.id === from
            ? stack.a
            : undefined;
      if (!mate || !mate.transistor || !sameColumn(from, mate.id)) continue;
      const sensors =
        regulatedStackEdges.get(net) ?? new Map<string, Set<string>>();
      const column = sensors.get(to) ?? new Set<string>();
      column.add(mate.id);
      sensors.set(to, column);
      regulatedStackEdges.set(net, sensors);
    }
  }

  let flowViolations = sigDir.violations;
  let flowOpportunities = sigDir.opportunities;
  for (const { aId, bId, sign, ranked, net } of graph.pairs) {
    const sensors = regulatedStackEdges.get(net);
    if (
      !ranked ||
      sameColumn(aId, bId) ||
      sensors?.get(aId)?.has(bId) ||
      sensors?.get(bId)?.has(aId) ||
      shareMotif(aId, bId) ||
      stackMates.get(aId)?.has(bId) ||
      mirrored.has(aId) ||
      mirrored.has(bId)
    )
      continue;
    flowOpportunities++;
    if ((centres.get(bId)!.x - centres.get(aId)!.x) * sign < 0)
      flowViolations++;
  }
  return {
    representatives,
    feedbackNets: graph.feedbackNets,
    violations: flowViolations,
    opportunities: flowOpportunities,
    weightScaled: flowViolations / Math.max(1, flowOpportunities),
  };
}

/**
 * Conducting column stacks excluding effective rails and horizontal same-polarity
 * differential/mirror pin-sharing (D-D / S-S).
 */
export function v2StackPairs(
  devices: readonly Instance[],
  resolver: SymbolResolver,
  roles: NetRoles,
  effectiveRails: ReadonlyMap<string, "supply" | "ground">,
  components: ReturnType<typeof symmetryTopology>["components"],
  passSwitchIds: ReadonlySet<string>,
  project?: Pick<CircuitProject, "componentDefinitions">,
  candidates?: readonly Stack[],
): Stack[] {
  const byId = new Map(devices.map((d) => [d.id, d]));
  const owners = netPinOwnersV2(devices, resolver, roles);
  const dcIds = new Set(
    devices
      .filter((i) =>
        isDcStackDeviceV2(i, resolver, roles, owners, passSwitchIds, project),
      )
      .map(({ id }) => id),
  );
  const halfByDevice = new Map<string, { component: number; side: -1 | 1 }>();
  components.forEach(({ pairs, axis }, component) => {
    const { halfSideByDevice } = canonicalizeSymmetryPairsV2(
      pairs,
      axis,
      devices,
      resolver,
      roles,
      effectiveRails,
      project,
    );
    for (const [id, side] of halfSideByDevice) {
      halfByDevice.set(id, { component, side });
    }
  });
  if (!candidates) {
    const proxy = toRecognizerProxyInstances(devices, resolver, project);
    candidates = stackPairs(proxy.instances, proxy.resolver, roles);
  }
  return candidates.filter((st) => {
    if (
      effectiveRails.has(st.net) ||
      !dcIds.has(st.a.id) ||
      !dcIds.has(st.b.id)
    )
      return false;
    const a = halfByDevice.get(st.a.id);
    const b = halfByDevice.get(st.b.id);
    if (a && b && a.component === b.component && a.side !== b.side)
      return false;
    if (st.a.transistor && st.b.transistor) {
      const ia = byId.get(st.a.id);
      const ib = byId.get(st.b.id);
      if (
        ia &&
        ib &&
        polarityV2(ia, resolver, project) === polarityV2(ib, resolver, project)
      ) {
        const ca = channelPinsV2(ia, resolver, project);
        const cb = channelPinsV2(ib, resolver, project);
        if (ca && cb) {
          const aIsDrain = st.a.pin.name === ca.drain;
          const bIsDrain = st.b.pin.name === cb.drain;
          if (aIsDrain === bIsDrain) return false;
        }
      }
    }
    return true;
  });
}

/**
 * Stack alignment supporting zero-gap pin-to-pin direct contact using authoritative
 * `pinExit` transforms while blocking co-located overlapping bodies.
 */
export function v2StackHolds(
  stack: Stack,
  placements: ReadonlyMap<string, Placement>,
): boolean {
  const first = placements.get(stack.a.id);
  const second = placements.get(stack.b.id);
  if (!first || !second) return false;
  if (
    first.position.x === second.position.x &&
    first.position.y === second.position.y
  ) {
    return false;
  }
  const pa = transformPoint(stack.a.pin.at, first.position, first);
  const pb = transformPoint(stack.b.pin.at, second.position, second);
  const exitA = pinExit(stack.a.pin, first);
  const exitB = pinExit(stack.b.pin, second);

  if (exitA.x === 0 && exitB.x === 0 && exitA.y === -exitB.y && pa.x === pb.x) {
    const gap = (pb.y - pa.y) * exitA.y;
    const bodySpan = (second.position.y - first.position.y) * exitA.y;
    return gap >= 0 && bodySpan > 0;
  }
  if (exitA.y === 0 && exitB.y === 0 && exitA.x === -exitB.x && pa.y === pb.y) {
    const gap = (pb.x - pa.x) * exitA.x;
    const bodySpan = (second.position.x - first.position.x) * exitA.x;
    return gap >= 0 && bodySpan > 0;
  }
  return false;
}

export function isSymmetryPairOrientationMirrored(
  a: Instance,
  b: Instance,
  resolver: SymbolResolver,
  project?: Pick<CircuitProject, "componentDefinitions">,
): boolean {
  if (!a.placement || !b.placement) return false;
  const reflected = reflectOrientation(a.placement, "left-right");
  if (
    reflected.rotation === b.placement.rotation &&
    reflected.mirror === b.placement.mirror
  ) {
    return true;
  }
  if (namedPinsReflectV2(a, b, resolver, "left-right")) return true;
  const pinsA = devicePins(a, resolver);
  const pinsB = devicePins(b, resolver);
  if (
    pinsA.length !== 2 ||
    pinsB.length !== 2 ||
    !nonPolarPassiveV2(a, pinsA.length, resolver, project) ||
    !nonPolarPassiveV2(b, pinsB.length, resolver, project)
  ) {
    return false;
  }
  const offA = pinsA.map((p) => {
    const pt = transformPoint(p.at, { x: 0, y: 0 }, a.placement!);
    return { x: -pt.x, y: pt.y };
  });
  const offB = pinsB.map((p) =>
    transformPoint(p.at, { x: 0, y: 0 }, b.placement!),
  );
  const match = (u: Point, v: Point) =>
    Math.abs(u.x - v.x) <= 1e-3 && Math.abs(u.y - v.y) <= 1e-3;
  return (
    (match(offA[0]!, offB[0]!) && match(offA[1]!, offB[1]!)) ||
    (match(offA[0]!, offB[1]!) && match(offA[1]!, offB[0]!))
  );
}

/**
 * Bilateral symmetry violations evaluating each symmetric pair independently
 * (position mirror, horizontal level, and geometric orientation mirror) plus
 * off-axis transistor tail devices.
 */
export function countSymmetryViolationsV2(
  document: SchematicDocument,
  resolver: SymbolResolver,
  roles: NetRoles,
  effectiveRails: ReadonlyMap<string, "supply" | "ground">,
  channels: ReadonlyMap<string, readonly string[]>,
  stacks: readonly Stack[],
  passSwitchIds: ReadonlySet<string>,
  stage: SymmetryStageV2,
  representatives: ReadonlyMap<string, string>,
  project?: Pick<CircuitProject, "componentDefinitions">,
): number {
  const proxy = toRecognizerProxyDoc(document, resolver, project);
  const symTop = symmetryTopology(proxy.doc, proxy.resolver, roles).components;
  const byId = new Map(document.instances.map((i) => [i.id, i]));
  const points = pinPoints(document, resolver);
  const centres = new Map(
    document.instances.map((i) => {
      const own = points
        .filter((p) => p.instanceId === i.id)
        .map((p) => p.point);
      return [
        i.id,
        own.length
          ? {
              x: own.reduce((s, p) => s + p.x, 0) / own.length,
              y: own.reduce((s, p) => s + p.y, 0) / own.length,
            }
          : (i.placement?.position ?? { x: 0, y: 0 }),
      ];
    }),
  );

  const passiveLinks = passiveNetLinksV2(document.instances, resolver, roles);
  let violations = 0;
  for (const c of symTop) {
    const candidates =
      stage === "drawing" && representatives.size
        ? c.pairs.map(([a, b]): [string, string] => [
            representatives.get(a) ?? a,
            representatives.get(b) ?? b,
          ])
        : c.pairs;
    const pairs = candidates.filter(([left, right]) => {
      const a = byId.get(left);
      const b = byId.get(right);
      if (!a || !b) return true;
      const forward = drivesControlV2(
        a,
        b,
        resolver,
        roles,
        project,
        effectiveRails,
        passiveLinks,
      );
      const reverse = drivesControlV2(
        b,
        a,
        resolver,
        roles,
        project,
        effectiveRails,
        passiveLinks,
      );
      if (forward || reverse)
        return forward && reverse && !hasTranslatedCascadePoseV2(a, b);
      return (
        c.pairs.length !== 1 ||
        c.axis.length > 0 ||
        (passSwitchIds.has(a.id) === passSwitchIds.has(b.id) &&
          !sharesSeriesChannelV2(
            a,
            b,
            resolver,
            roles,
            effectiveRails,
            project,
          ))
      );
    });
    if (!pairs.length || hasHorizontalSymmetryAxisV2(pairs, byId, resolver))
      continue;
    const { axes, tailAxis } = localSymmetryAxesV2(
      pairs,
      centres,
      channels,
      roles,
      effectiveRails,
      stacks,
      stage,
    );
    for (const [index, [aId, bId]] of pairs.entries()) {
      const a = byId.get(aId);
      const b = byId.get(bId);
      const pa = centres.get(aId);
      const pb = centres.get(bId);
      if (!a || !b || !pa || !pb) {
        violations++;
        continue;
      }
      const mirrored = Math.abs(pa.x + pb.x - 2 * axes[index]!) <= 40;
      const level = Math.abs(pa.y - pb.y) <= 20;
      const orient = isSymmetryPairOrientationMirrored(a, b, resolver, project);
      if (!mirrored || !level || !orient) violations++;
    }

    const axisMembers = augmentSymmetryAxisV2(
      pairs,
      c.axis,
      document.instances,
      resolver,
      roles,
      effectiveRails,
      project,
    );
    const axisContacts = axisMembers.flatMap((id) => {
      const instance = byId.get(id);
      const pin =
        channels.get(id)?.[0] ??
        (instance && channelPinsV2(instance, resolver, project)?.drain);
      const contact = points.find(
        (p) => p.instanceId === id && p.pinName === pin,
      )?.point;
      return contact ? [contact] : [];
    });
    violations += symmetryAxisOffsetsV2(axisContacts, tailAxis, axes).filter(
      (offset) => offset > 60,
    ).length;
  }
  return violations;
}

/**
 * Motif box intrusion excluding nested concentric symmetry members sharing the
 * same bilateral symmetry component (e.g. folded cascode inner pair + axis bias).
 */
export function countMotifIntrusionsV2(
  document: SchematicDocument,
  roles: NetRoles,
  boxes: ReturnType<typeof visibleInstanceBounds>,
  byId: ReadonlyMap<string, Instance>,
  symCompOf: ReadonlyMap<string, number>,
  resolver: SymbolResolver,
  effectiveRails: ReadonlyMap<string, "supply" | "ground">,
  project?: Pick<CircuitProject, "componentDefinitions">,
): number {
  let motifIntrusions = 0;
  const boxById = new Map(boxes.map((b) => [b.id, b.bounds]));
  const recognizerDoc = {
    ...toRecognizerProxyDoc(document, resolver, project).doc,
    layoutGroups: [],
  };
  const netsById = new Map(
    document.instances.map((instance) => [
      instance.id,
      deviceNets(instance, resolver, roles).filter(
        (net) => !effectiveRails.has(net),
      ),
    ]),
  );
  const margin = 2 * document.presentation.grid;
  for (const group of recognizeStructures(recognizerDoc, roles)) {
    const members = new Set([
      ...group.members,
      ...(group.extraMemberIds ?? []),
      ...(group.tailInstanceId ? [group.tailInstanceId] : []),
    ]);
    const own = [...members].flatMap((id) => boxById.get(id) ?? []);
    if (own.length < 2) continue;
    const motifNets = new Set(
      [...members].flatMap((id) => netsById.get(id) ?? []),
    );
    const memberComps = new Set(
      [...members].flatMap((id) =>
        symCompOf.has(id) ? [symCompOf.get(id)!] : [],
      ),
    );
    const sharedSymComp =
      memberComps.size === 1 ? [...memberComps][0]! : undefined;

    const extent = (rects: typeof own) => ({
      minX: Math.min(...rects.map((b) => b.x)),
      minY: Math.min(...rects.map((b) => b.y)),
      maxX: Math.max(...rects.map((b) => b.x + b.width)),
      maxY: Math.max(...rects.map((b) => b.y + b.height)),
    });
    const bounds = extent(own);
    // Allow one additional body span and normal clearance within the motif.
    const compactSpan = (axis: "width" | "height") =>
      own.reduce((sum, box) => sum + box[axis], 0) +
      Math.max(...own.map((box) => box[axis])) +
      margin;
    const compact =
      bounds.maxX - bounds.minX <= compactSpan("width") &&
      bounds.maxY - bounds.minY <= compactSpan("height");
    const [left, right] = group.members;
    const a = byId.get(left);
    const b = byId.get(right);
    const pairCore =
      group.kind === "differential-pair" ||
      (group.kind === "matched-pair" &&
        a &&
        b &&
        drivesControlV2(a, b, resolver, roles, project, effectiveRails) &&
        drivesControlV2(b, a, resolver, roles, project, effectiveRails));
    const pairBoxes = group.members.flatMap((id) => boxById.get(id) ?? []);
    if (!compact && (!pairCore || pairBoxes.length !== 2)) continue;
    const { minX, minY, maxX, maxY } = compact ? bounds : extent(pairBoxes);
    for (const other of boxes) {
      if (members.has(other.id)) continue;
      const inst = byId.get(other.id);
      if (!inst) continue;
      if (isMarkerV2(inst, resolver, project)) continue;
      if (netsById.get(other.id)?.some((net) => motifNets.has(net))) continue;
      if (
        sharedSymComp !== undefined &&
        symCompOf.get(other.id) === sharedSymComp
      ) {
        continue;
      }
      const b = other.bounds;
      const vertOverlap = Math.min(maxY, b.y + b.height) - Math.max(minY, b.y);
      const minHeight = Math.min(maxY - minY, b.height);
      const inside = compact
        ? b.x >= minX &&
          b.y >= minY &&
          b.x + b.width <= maxX &&
          b.y + b.height <= maxY
        : b.x > minX &&
          b.x + b.width < maxX &&
          minHeight > 0 &&
          vertOverlap >= 0.5 * minHeight;
      if (inside) {
        motifIntrusions++;
      }
    }
  }
  return motifIntrusions;
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => (v === undefined ? "null" : canonicalJson(v))).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort(compareIds);
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(",")}}`;
}

/**
 * Verifies that candidate layout edits preserve every source instance's electrical
 * definition, netlist metadata, bulk binding, cell interface terminals, and noConnects.
 */
export function electricalDefinitionsEqual(
  source: SchematicDocument,
  after: SchematicDocument,
  resolver: SymbolResolver,
  project?: Pick<CircuitProject, "componentDefinitions">,
  stop?: () => boolean,
): boolean {
  const projBefore = deriveElectricalTopologyProjection(source, resolver);
  if (stop?.()) return false;
  const projAfter = deriveElectricalTopologyProjection(after, resolver);
  if (stop?.()) return false;
  const sourceIds = new Set(source.instances.map((i) => i.id));
  const afterById = new Map(after.instances.map((i) => [i.id, i]));
  const srcNetIds = new Set(source.nets.map((n) => n.id));
  const afterNetIds = new Set(after.nets.map((n) => n.id));

  // Each comparison has two independent projections. Index pins once
  // per projection, lazily for cells with no referenced logical nets.
  type Projection = ReturnType<typeof deriveElectricalTopologyProjection>;
  const terminals = new Map<Projection, Map<string, string[]>>();
  function indexTerminals(proj: Projection, doc: SchematicDocument) {
    const byNet = new Map<string, string[]>();
    for (const inst of doc.instances) {
      if (!sourceIds.has(inst.id)) continue;
      const pins =
        resolver.resolve(inst.symbolId, inst.symbolVariantId)?.definition
          .pins ?? [];
      for (const pin of pins) {
        const key = endpointKey({
          kind: "terminal",
          instanceId: inst.id,
          pinName: pin.name,
        });
        const base = proj.endpointToBaseNet.get(key);
        if (!base) continue;
        const logical = proj.logicalNetByBaseNet.get(base) ?? base;
        const group = byNet.get(logical);
        if (group) group.push(key);
        else byNet.set(logical, [key]);
      }
    }
    for (const group of byNet.values()) group.sort(compareIds);
    terminals.set(proj, byNet);
    return byNet;
  }

  const logicalNetIdentityForBaseNet = (
    proj: Projection,
    doc: SchematicDocument,
    baseNetId: string,
  ) => {
    const logical = proj.logicalNetByBaseNet.get(baseNetId) ?? baseNetId;
    const byNet = terminals.get(proj) ?? indexTerminals(proj, doc);
    const sortedTerms = byNet.get(logical) ?? [];
    const claims = new Set<string>();
    for (const claim of proj.nameClaimsByOwner.values()) {
      const claimLogical =
        proj.logicalNetByBaseNet.get(claim.netId) ?? claim.netId;
      if (claimLogical === logical) {
        claims.add(
          `${foldNetName(claim.name)}|${claim.scope}|${claim.powerDomain ?? ""}`,
        );
      }
    }
    const ports = new Set<string>();
    for (const port of scalarCellTerminals(doc.netlist)) {
      const portLogical =
        proj.logicalNetByBaseNet.get(port.netId) ?? port.netId;
      if (portLogical === logical) {
        ports.add(`${foldNetName(port.name)}|${port.direction}`);
      }
    }
    const sortedClaims = [...claims].sort(compareIds);
    const sortedPorts = [...ports].sort(compareIds);
    return {
      terms: sortedTerms,
      claims: sortedClaims,
      ports: sortedPorts,
      unanchoredBase:
        sortedTerms.length === 0 &&
        sortedClaims.length === 0 &&
        sortedPorts.length === 0
          ? baseNetId
          : undefined,
    };
  };

  const normInstNetlist = (
    doc: SchematicDocument,
    netIds: ReadonlySet<string>,
    proj: ReturnType<typeof deriveElectricalTopologyProjection>,
    nl: Instance["netlist"],
  ) => {
    if (!nl || nl.control?.kind !== "voltage") return nl;
    const mapCtrlNet = (nid: string | undefined) =>
      nid === undefined
        ? undefined
        : {
            inCell: netIds.has(nid),
            net: netIds.has(nid)
              ? logicalNetIdentityForBaseNet(proj, doc, nid)
              : nid,
          };
    return {
      ...nl,
      control: {
        kind: "voltage" as const,
        positiveNetId: mapCtrlNet(nl.control.positiveNetId),
        negativeNetId: mapCtrlNet(nl.control.negativeNetId),
      },
    };
  };

  // One trial is checked against both the previous drawing and the input.
  // Reuse a signature only within this plan and resolver. An added instance
  // changes which terminals the source-id filter includes, so its signature
  // must be recomputed for this comparison. Explicit projects have their
  // own hierarchy and export context outside the snapshot key.
  const signature = (doc: SchematicDocument, proj: Projection) => {
    const compute = () =>
      canonicalJson(
        resolveDocumentImplicitNetlistSignatures(
          doc,
          proj,
          logicalNetIdentityForBaseNet,
          resolver,
          project,
        ),
      );
    if (
      project ||
      !isFrozenSnapshot(doc) ||
      !doc.instances.every((i) => sourceIds.has(i.id))
    )
      return compute();
    return planningMemo(doc, resolver, "implicit-netlist-signature", compute);
  };
  // A complete source signature is reusable even if the following
  // comparison has to stop. Never start its counterpart after expiry.
  const same = (before: () => string, next: () => string) => {
    if (stop?.()) return false;
    const original = before();
    return !stop?.() && original === next();
  };
  if (
    !same(
      () => signature(source, projBefore),
      () => signature(after, projAfter),
    )
  )
    return false;

  for (const inst of source.instances) {
    if (stop?.()) return false;
    const kept = afterById.get(inst.id);
    if (!kept) return false;
    if (
      kept.symbolId !== inst.symbolId ||
      kept.symbolVariantId !== inst.symbolVariantId ||
      kept.reference !== inst.reference
    ) {
      return false;
    }
    const netlist = canonicalJson(
      normInstNetlist(source, srcNetIds, projBefore, inst.netlist),
    );
    if (
      stop?.() ||
      netlist !==
        canonicalJson(
          normInstNetlist(after, afterNetIds, projAfter, kept.netlist),
        )
    ) {
      return false;
    }
    if (
      canonicalJson(inst.importProvenance) !==
      canonicalJson(kept.importProvenance)
    ) {
      return false;
    }
    if (Boolean(inst.mosBulkBinding) !== Boolean(kept.mosBulkBinding)) {
      return false;
    }
    if (inst.mosBulkBinding && kept.mosBulkBinding) {
      if (inst.mosBulkBinding.origin !== kept.mosBulkBinding.origin) {
        return false;
      }
      if (stop?.()) return false;
      const bulk = canonicalJson(
        logicalNetIdentityForBaseNet(
          projBefore,
          source,
          inst.mosBulkBinding.netId,
        ),
      );
      if (
        stop?.() ||
        bulk !==
          canonicalJson(
            logicalNetIdentityForBaseNet(
              projAfter,
              after,
              kept.mosBulkBinding.netId,
            ),
          )
      ) {
        return false;
      }
    }
  }

  for (const added of after.instances) {
    if (stop?.()) return false;
    if (
      !sourceIds.has(added.id) &&
      (added.netlist !== undefined ||
        added.mosBulkBinding !== undefined ||
        instanceUsesDrawnPhase(added, resolver, project))
    ) {
      return false;
    }
  }

  if (stop?.() || Boolean(source.netlist) !== Boolean(after.netlist))
    return false;
  if (source.netlist && after.netlist) {
    if (source.netlist.name !== after.netlist.name) return false;
    if (
      canonicalJson(source.netlist.formalParameters) !==
      canonicalJson(after.netlist.formalParameters)
    ) {
      return false;
    }
    const normOrderedTerms = (
      doc: SchematicDocument,
      proj: ReturnType<typeof deriveElectricalTopologyProjection>,
    ) =>
      doc.netlist!.terminals.map((t) => ({
        id: t.id,
        name: t.name,
        direction: t.direction,
        interfaceInstanceIds: [...t.interfaceInstanceIds].sort(compareIds),
        logicalNet: logicalNetIdentityForBaseNet(proj, doc, t.netId),
        signal: t.signal
          ? {
              expression: t.signal.expression,
              members: t.signal.members.map((m) => ({
                id: m.id,
                name: m.name,
                logicalNet: logicalNetIdentityForBaseNet(proj, doc, m.netId),
              })),
            }
          : undefined,
      }));
    if (
      !same(
        () => canonicalJson(normOrderedTerms(source, projBefore)),
        () => canonicalJson(normOrderedTerms(after, projAfter)),
      )
    ) {
      return false;
    }
    const normScalarIface = (
      doc: SchematicDocument,
      proj: ReturnType<typeof deriveElectricalTopologyProjection>,
    ) => {
      const iface = projectScalarCellInterface(doc.netlist);
      return {
        ports: iface.ports.map((p) => ({
          key: p.key,
          name: p.name,
          direction: p.direction,
          logicalNets: [
            ...new Set(
              p.netIds.map((nid) =>
                canonicalJson(logicalNetIdentityForBaseNet(proj, doc, nid)),
              ),
            ),
          ].sort(compareIds),
        })),
      };
    };
    if (
      !same(
        () => canonicalJson(normScalarIface(source, projBefore)),
        () => canonicalJson(normScalarIface(after, projAfter)),
      )
    ) {
      return false;
    }
  }

  if (Boolean(source.mosBulkDefaults) !== Boolean(after.mosBulkDefaults)) {
    return false;
  }
  if (source.mosBulkDefaults && after.mosBulkDefaults) {
    for (const key of ["nmosNetId", "pmosNetId"] as const) {
      const a = source.mosBulkDefaults[key];
      const b = after.mosBulkDefaults[key];
      if (Boolean(a) !== Boolean(b)) return false;
      if (
        a &&
        b &&
        !same(
          () =>
            canonicalJson(logicalNetIdentityForBaseNet(projBefore, source, a)),
          () =>
            canonicalJson(logicalNetIdentityForBaseNet(projAfter, after, b)),
        )
      ) {
        return false;
      }
    }
  }

  if (Boolean(source.inductorCouplings) !== Boolean(after.inductorCouplings)) {
    return false;
  }
  if (source.inductorCouplings && after.inductorCouplings) {
    const normCouplings = (
      couplings: NonNullable<SchematicDocument["inductorCouplings"]>,
    ) =>
      couplings
        .map((c) => ({ id: c.id, name: c.name, members: c.members, k: c.k }))
        .sort((a, b) => compareIds(a.id, b.id));
    const beforeCouplings = source.inductorCouplings;
    const afterCouplings = after.inductorCouplings;
    if (
      !same(
        () => canonicalJson(normCouplings(beforeCouplings)),
        () => canonicalJson(normCouplings(afterCouplings)),
      )
    ) {
      return false;
    }
  }

  const noConnectSigs = (doc: SchematicDocument) =>
    doc.noConnects.map((nc) => endpointKey(nc.endpoint)).sort(compareIds);
  if (
    !same(
      () => canonicalJson(noConnectSigs(source)),
      () => canonicalJson(noConnectSigs(after)),
    )
  ) {
    return false;
  }

  if (stop?.()) return false;
  const nonMarkerSourceIds = new Set(
    source.instances
      .filter((i) => !isMarkerV2(i, resolver, project))
      .map((i) => i.id),
  );
  const logicalNetGroupSigs = (doc: SchematicDocument) =>
    resolveCommittedDocumentLogicalNets(doc)
      .groups.flatMap((g) => {
        const bset = new Set(g.baseNetIds);
        const terms: string[] = [];
        for (const net of doc.nets) {
          if (!bset.has(net.id)) continue;
          for (const t of net.terminals) {
            if (nonMarkerSourceIds.has(t.instanceId)) {
              terms.push(`${t.instanceId}:${t.pinName}:${t.memberId ?? ""}`);
            }
          }
        }
        terms.sort(compareIds);
        if (!terms.length && !g.name && !g.formalTerminalIds.length) return [];
        return [
          canonicalJson({
            terms,
            name: g.name ? foldNetName(g.name) : null,
            scope: g.scope ?? "local",
            powerDomain: g.powerDomain,
            conflicts: g.conflicts,
          }),
        ];
      })
      .sort(compareIds);
  return same(
    () => canonicalJson(logicalNetGroupSigs(source)),
    () => canonicalJson(logicalNetGroupSigs(after)),
  );
}
