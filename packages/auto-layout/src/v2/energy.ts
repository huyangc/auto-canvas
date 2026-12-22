import { functionalDefects } from "./energy-functional.js";
import { assessVisualReadabilityV2 } from "./energy-visual-readability.js";
import { classifyPassSwitchesV2 } from "./energy-conventions.js";
import {
  buildProjectConnectivityIndex,
  deriveElectricalTopologyProjection,
  diagnoseLabelClearance,
  diagnoseVisualQuality,
  endpointKey,
  runErcChecks,
  visibleInstanceBounds,
} from "@icm/derived";
import {
  createEmptyProject,
  type CircuitProject,
  type Point,
  type SchematicDocument,
} from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { snapshotRead } from "../planning-reuse.js";
import { integerPoint, pinPoints } from "../geometry.js";
import { labelOwnership, type LabelOwnershipFlag } from "../label-ownership.js";
import { devicePins } from "../placement-connectivity.js";
import { readabilityCounts } from "../readability.js";
import {
  compareIds,
  recognizeStructures,
  recognizeSubstructures,
} from "../recognize.js";
import {
  auditRouting,
  floatingPins,
  missingConnections,
} from "../routing-audit.js";
import { symmetryTopology } from "../symmetry.js";
import { equivalentTerminals, lostNameClaim } from "../transaction.js";
import {
  channelPinsV2,
  conductingPinsV2,
  deriveEffectiveRails,
  deriveLogicalNetRolesV2,
  isMarkerV2,
  toRecognizerProxyDoc,
} from "./energy-device-roles.js";
import {
  signalPortExteriorsV2,
  countInteriorMarkersV2,
  countSignalEnvelopeBreachesV2,
  countUpsideDownLabelsV2,
  countTrueLabelClearanceV2,
} from "./energy-envelope.js";
import {
  computeForwardFlowV2,
  countMotifIntrusionsV2,
  countSymmetryViolationsV2,
  deriveRailAwareChannels,
  electricalDefinitionsEqual,
  isSymmetryPairOrientationMirrored,
  v2StackHolds,
  v2StackPairs,
} from "./energy-helpers.js";
import {
  classifyCrossingsV2,
  type SignalCrossingV2,
  countCollinearAbutmentsV2,
  countGeometricBendsV2,
  enclosingBoxWithRoutes,
  extractRouteGeometryPairs,
} from "./energy-routing.js";
import {
  addOpenLeadPointsV2,
  countPinDeparturesV2,
  normalizedWireDetourV2,
  outOfCorridorGridsV2,
} from "./energy-wire-cost.js";
import {
  countDifferentialPassiveAsymmetryV2,
  detectHorizontalMirrorSymmetryV2,
  type SymmetryStageV2,
} from "./energy-symmetry.js";
import { measureWireIntegrityV2 } from "./energy-symbol-ink.js";
import {
  brokenStackSlotsV2,
  stackSlotCandidatesV2,
} from "./energy-stack-slots.js";
import { countDcConventionsV2 } from "./energy-dc-conventions.js";
import { isDirectionalSignalPairOnNet } from "./energy-signal-flow.js";
import { signalDistancesV2 } from "./energy-device-roles.js";
import type {
  EnergyBreakdownV2,
  RoutingEnergyV2,
  Gate0Report,
  HumanComparisonMetricsV2,
} from "./types.js";

const CRITICAL_VISUAL_CODES = [
  "VISUAL_SYMBOL_OVERLAP",
  "VISUAL_WIRE_THROUGH_SYMBOL",
  "VISUAL_ROUTE_OVERLAP",
  "VISUAL_TERMINAL_ON_FOREIGN_ROUTE",
  "VISUAL_AMBIGUOUS_JUNCTION",
  "VISUAL_LABEL_OVERLAP",
  "VISUAL_UNPLACED_INSTANCE",
] as const;

function logicalPartitionsEqual(
  source: SchematicDocument,
  after: SchematicDocument,
  resolver: SymbolResolver,
  stop?: () => boolean,
): boolean {
  const projBefore = deriveElectricalTopologyProjection(source, resolver);
  if (stop?.()) return false;
  const projAfter = deriveElectricalTopologyProjection(after, resolver);
  if (stop?.()) return false;
  const keys = source.instances.flatMap((i) =>
    (
      resolver.resolve(i.symbolId, i.symbolVariantId)?.definition.pins ?? []
    ).map((pin) =>
      endpointKey({ kind: "terminal", instanceId: i.id, pinName: pin.name }),
    ),
  );
  const partition = (proj: typeof projBefore) => {
    const groups = new Map<string, string[]>();
    for (const key of keys) {
      const base = proj.endpointToBaseNet.get(key);
      const logical = base ? (proj.logicalNetByBaseNet.get(base) ?? base) : key;
      const list = groups.get(logical) ?? [];
      list.push(key);
      groups.set(logical, list);
    }
    return JSON.stringify([...groups.values()].map((g) => g.sort()).sort());
  };
  if (stop?.()) return false;
  const original = partition(projBefore);
  return !stop?.() && original === partition(projAfter);
}

function ercSignatures(
  document: SchematicDocument,
  resolver: SymbolResolver,
  stop?: () => boolean,
) {
  const project = {
    ...createEmptyProject("gate0", document.name || document.id, document.id),
    documents: [document],
  };
  if (stop?.()) return;
  const index = buildProjectConnectivityIndex(project, resolver);
  if (stop?.()) return;
  const junctionPos = new Map(
    document.junctions.map((j) => [j.id, j.position]),
  );
  const sigs = new Set<string>();
  const list: { code: string; sig: string }[] = [];
  if (stop?.()) return;
  for (const d of runErcChecks(project, index, resolver)) {
    if (stop?.()) return;
    const primaryKey = `${d.primary.kind}:${d.primary.objectId}`;
    const relatedKey = [...d.related]
      .map((r) => `${r.kind}:${r.objectId}`)
      .sort()
      .join("|");
    let geomSuffix = "";
    if (d.primary.kind === "junction") {
      const jp = junctionPos.get(d.primary.objectId);
      if (jp) geomSuffix = `@${Math.round(jp.x)},${Math.round(jp.y)}`;
    } else if (d.code === "ERC_OVERLAPPING_NETS") {
      geomSuffix = `@${String(d.parameters.fromX)},${String(d.parameters.fromY)}->${String(d.parameters.toX)},${String(d.parameters.toY)}`;
    }
    const sig = `${d.code}\u0000${primaryKey}\u0000${relatedKey}${geomSuffix}`;
    sigs.add(sig);
    list.push({ code: d.code, sig });
  }
  return { sigs, list };
}

/**
 * Gate 0 hard validity invariants: electrical equivalence (physical base-net
 * AND logical-net partitions), completeness, DRC-safe routing, placement
 * completeness, and zero newly introduced ERC/label-ownership defects.
 */
export function checkGate0Integrity(
  source: SchematicDocument,
  after: SchematicDocument,
  resolver: SymbolResolver,
  project?: Pick<CircuitProject, "componentDefinitions">,
): Gate0Report {
  // Public validation has no deadline and always produces a complete report.
  const report = checkTrialGate0V2(source, after, resolver, undefined, project);
  if (!report) throw new Error("Untimed Gate 0 validation was interrupted");
  return report;
}

/** A stopped scan has no verdict. Never count it as a failed electrical
 * comparison or accept a partially validated drawing. */
export function checkTrialGate0V2(
  source: SchematicDocument,
  after: SchematicDocument,
  resolver: SymbolResolver,
  stopped?: () => boolean,
  project?: Pick<CircuitProject, "componentDefinitions">,
): Gate0Report | undefined {
  // A comparison can notice a single stop pulse inside a paired read.
  // Keep it latched until this entire trial is discarded.
  let expired = false;
  const stop = stopped && (() => (expired ||= stopped()));
  if (stop?.()) return;
  const missing = missingConnections(after, resolver);
  if (stop?.()) return;
  const floating = floatingPins(after, resolver).length;
  if (stop?.()) return;
  const geometry = snapshotRead(after, resolver, "gate0-geometry", () => {
    const visual = diagnoseVisualQuality(after, resolver);
    if (stop?.()) return;
    const wires = measureWireIntegrityV2(after, resolver, visual, stop);
    return wires && { visual, wires };
  });
  if (!geometry || stop?.()) return;
  const { visual, wires } = geometry;
  const { wireThroughSymbol, unsafeProblems } = wires;
  const baseEquivalent = equivalentTerminals(source, after, resolver, stop);
  if (stop?.()) return;
  const logicalEquivalent = logicalPartitionsEqual(
    source,
    after,
    resolver,
    stop,
  );
  if (stop?.()) return;
  const terminalEquivalent = baseEquivalent && logicalEquivalent;
  const electricalDefEq = electricalDefinitionsEqual(
    source,
    after,
    resolver,
    project,
    stop,
  );
  if (stop?.()) return;
  const lostClaim = lostNameClaim(source, after);
  if (stop?.()) return;
  const criticalVisualViolations: Record<string, number> = {};
  for (const code of CRITICAL_VISUAL_CODES) {
    criticalVisualViolations[code] =
      code === "VISUAL_WIRE_THROUGH_SYMBOL"
        ? wireThroughSymbol
        : visual.filter((d) => d.code === code).length;
  }
  const unplaced = after.instances.filter((i) => !i.placement).length;
  const labelSig = (l: LabelOwnershipFlag) =>
    l.reason === "foreign-closer"
      ? `${l.annotationId}\u0000foreign-closer\u0000${l.foreignNetId ?? ""}`
      : `${l.annotationId}\u0000${l.reason}`;
  if (stop?.()) return;
  const prior = snapshotRead(source, resolver, "gate0-labels", () =>
    labelOwnership(source, resolver, stop),
  );
  if (!prior || stop?.()) return;
  const sourceLabels = new Set<string>();
  for (const label of prior) {
    if (stop?.()) return;
    sourceLabels.add(labelSig(label));
  }
  if (stop?.()) return;
  const trial = snapshotRead(after, resolver, "gate0-labels", () =>
    labelOwnership(after, resolver, stop),
  );
  if (!trial || stop?.()) return;
  let introducedLabelOwnership = 0;
  for (const label of trial) {
    if (stop?.()) return;
    if (!sourceLabels.has(labelSig(label))) introducedLabelOwnership++;
  }

  if (stop?.()) return;
  const sourceErc = snapshotRead(source, resolver, "gate0-erc", () =>
    ercSignatures(source, resolver, stop),
  );
  if (!sourceErc || stop?.()) return;
  const afterErc = snapshotRead(after, resolver, "gate0-erc", () =>
    ercSignatures(after, resolver, stop),
  );
  if (!afterErc || stop?.()) return;
  const introducedByCode = new Map<string, number>();
  let introducedErcCount = 0;
  for (const item of afterErc.list) {
    if (!sourceErc.sigs.has(item.sig)) {
      introducedByCode.set(
        item.code,
        (introducedByCode.get(item.code) ?? 0) + 1,
      );
      introducedErcCount++;
    }
  }
  const introducedErcReasons: string[] = [];
  for (const [code, count] of [...introducedByCode.entries()].sort(([a], [b]) =>
    compareIds(a, b),
  )) {
    introducedErcReasons.push(`ERC:${code}=${count}`);
  }

  const reasons: string[] = [];
  if (missing > 0) reasons.push(`missingConnections=${missing}`);
  if (floating > 0) reasons.push(`floatingPins=${floating}`);
  if (unplaced > 0) reasons.push(`unplacedInstances=${unplaced}`);
  if (unsafeProblems > 0) {
    reasons.push(`unsafeProblems=${unsafeProblems}`);
  }
  if (!baseEquivalent) reasons.push("terminalEquivalent=false");
  if (!logicalEquivalent) reasons.push("logicalTerminalEquivalent=false");
  if (!electricalDefEq) reasons.push("electricalDefinitionChanged=true");
  if (lostClaim) reasons.push(`lostNameClaim=${lostClaim}`);
  for (const code of CRITICAL_VISUAL_CODES) {
    const count = criticalVisualViolations[code] ?? 0;
    if (count > 0) reasons.push(`${code}=${count}`);
  }
  if (introducedLabelOwnership > 0) {
    reasons.push(`introducedLabelOwnership=${introducedLabelOwnership}`);
  }
  reasons.push(...introducedErcReasons);
  if (stop?.()) return;
  return {
    ok: reasons.length === 0,
    missingConnections: missing,
    floatingPins: floating,
    unplacedInstances: unplaced,
    unsafeProblems,
    terminalEquivalent,
    logicalTerminalEquivalent: logicalEquivalent,
    electricalDefinitionEquivalent: electricalDefEq,
    lostNameClaim: lostClaim,
    criticalVisualViolations,
    introducedLabelOwnership,
    introducedErcCount,
    reasons,
  };
}

/**
 * Non-saturating intensive per-device 4-tier layout energy over a routed SchematicDocument.
 * Strict tier precedence (`topo > struct > route > space`) is enforced lexicographically
 * via `compareEnergyV2`, with `total` providing the weighted additive summary.
 */
export function computeEnergyV2(
  document: SchematicDocument,
  resolver: SymbolResolver,
  project?: Pick<CircuitProject, "componentDefinitions">,
): EnergyBreakdownV2 {
  const { energy, scale, assess } = measureDrawing(
    document,
    resolver,
    "drawing",
    project,
  );
  const { alreadyStacked, visualCost, ...details } = assess();
  const intensiveDetour = (energy.details.normalizedDetour * 350) / scale;
  const planarArchRelief =
    energy.details.crossings === 0 &&
    energy.details.wireLength > 0 &&
    energy.details.outOfCorridorGrids <= 4 * scale &&
    intensiveDetour > 25
      ? (intensiveDetour - 25) * 0.65
      : 0;
  // Charge an interrupted signal branch or staggered parallel passive bank
  // above the 2-4 T-branch corners needed to align it onto a shared row.
  const extra =
    (details.crowdedCrossings * 300 +
      details.controlCrossings * 420 +
      details.displacedBridges * 840 +
      details.splitDividers * 480 +
      details.splitMirrorPairs * 720 +
      (details.splitOutputColumns - alreadyStacked) * 300 +
      details.seriesSeparation * 300 +
      details.parallelSeparation * 300 +
      details.misalignedDrives * 300 +
      details.reverseControls * 540 +
      details.misalignedLoads * 1_320 +
      details.tailOffset * 300) /
      scale +
    visualCost -
    planarArchRelief;
  const route = energy.route + extra;
  return {
    ...energy,
    route,
    total: energy.topo + energy.struct + route + energy.space,
    details: { ...energy.details, ...details },
  };
}

// An intermediate route can still acquire a new placement, local
// marker or return branch. Rank those trials on wiring and existing
// structural checks. Assess complete functional units at selection.
export function routingEnergyV2(
  document: SchematicDocument,
  resolver: SymbolResolver,
  project?: Pick<CircuitProject, "componentDefinitions">,
): RoutingEnergyV2 {
  return measureDrawing(document, resolver, "proposal", project).energy;
}

function measureDrawing(
  document: SchematicDocument,
  resolver: SymbolResolver,
  stage: SymmetryStageV2,
  project?: Pick<CircuitProject, "componentDefinitions">,
) {
  const crowded = stage === "drawing" ? new Set<number>() : undefined;
  const signalCrossings: SignalCrossingV2[] | undefined =
    stage === "drawing" ? [] : undefined;
  const { logicalRoles, baseRoles } = deriveLogicalNetRolesV2(
    document,
    resolver,
    project,
  );
  const effectiveRails = deriveEffectiveRails(document, resolver, logicalRoles);
  const proxy = toRecognizerProxyDoc(document, resolver, project);
  const grid = document.presentation.grid;
  const devices = document.instances.filter(
    (i) => !isMarkerV2(i, resolver, project) && i.placement,
  );
  const byId = new Map(document.instances.map((i) => [i.id, i]));
  const centres = new Map(devices.map((i) => [i.id, i.placement!.position]));
  // Resolve once. The established routing metrics use integer pins,
  // but the visible wire starts at the exact contact, before its landing.
  const contacts = pinPoints(document, resolver, "contact");
  const pins = contacts.map((p) =>
    Number.isInteger(p.point.x) && Number.isInteger(p.point.y)
      ? p
      : { ...p, point: integerPoint(p.point) },
  );
  const boxes = visibleInstanceBounds(document, resolver);
  const { ids: passSwitchIds } = classifyPassSwitchesV2(
    document,
    devices,
    resolver,
    logicalRoles,
    effectiveRails,
    project,
  );
  const channels = deriveRailAwareChannels(
    devices,
    resolver,
    logicalRoles,
    effectiveRails,
    passSwitchIds,
    project,
  );
  const audit = auditRouting(document, resolver);
  const routePairs = extractRouteGeometryPairs(document, resolver);

  // Tier 1 reserves precedence for physical and legibility invariants.
  const scale = Math.max(
    1,
    document.instances.filter((i) => !isMarkerV2(i, resolver, project)).length,
  );
  const crossingStats = classifyCrossingsV2(
    document,
    resolver,
    logicalRoles,
    effectiveRails,
    routePairs,
    project,
    crowded,
    signalCrossings,
  );
  const baseNetPinPoints = new Map<string, Point[]>();
  const baseNetPinOwners = new Map<string, string[]>();
  for (const p of pins) {
    const baseNet = baseRoles.pinNet(p.instanceId, p.pinName);
    if (!baseNet) continue;
    const points = baseNetPinPoints.get(baseNet) ?? [];
    points.push(p.point);
    baseNetPinPoints.set(baseNet, points);
    const owners = baseNetPinOwners.get(baseNet) ?? [];
    owners.push(p.instanceId);
    baseNetPinOwners.set(baseNet, owners);
  }
  addOpenLeadPointsV2(document, baseNetPinPoints, routePairs);

  const horizontalMirror = detectHorizontalMirrorSymmetryV2(
    document,
    resolver,
    logicalRoles,
    effectiveRails,
    project,
  );
  const symCompsForFlow = symmetryTopology(
    proxy.doc,
    proxy.resolver,
    logicalRoles,
  ).components;
  const symCompOf = new Map<string, number>();
  symCompsForFlow.forEach((comp, idx) => {
    for (const [l, r] of comp.pairs) {
      symCompOf.set(l, idx);
      symCompOf.set(r, idx);
    }
    for (const ax of comp.axis) symCompOf.set(ax, idx);
  });

  const stacks = v2StackPairs(
    devices,
    resolver,
    logicalRoles,
    effectiveRails,
    symCompsForFlow,
    passSwitchIds,
    project,
  );
  const flow = computeForwardFlowV2(
    document,
    devices,
    resolver,
    logicalRoles,
    effectiveRails,
    symCompsForFlow,
    symCompOf,
    centres,
    stacks,
    project,
    stage,
  );
  const { potentialInversions, transistorOrientationViolations } =
    countDcConventionsV2(
      document,
      resolver,
      logicalRoles,
      effectiveRails,
      channels,
      devices,
      pins,
      boxes,
      routePairs,
      horizontalMirror.lowerIds,
      flow.feedbackNets,
      project,
    );

  const symmetryViolations = countSymmetryViolationsV2(
    document,
    resolver,
    logicalRoles,
    effectiveRails,
    channels,
    stacks,
    passSwitchIds,
    stage,
    flow.representatives,
    project,
  );
  const envelopeBreaches = countSignalEnvelopeBreachesV2(
    document,
    resolver,
    effectiveRails,
    routePairs,
    project,
    flow.feedbackNets,
  );
  const upsideDownLabels = countUpsideDownLabelsV2(
    document,
    resolver,
    horizontalMirror,
  );
  const topo = (upsideDownLabels * 20_000_000) / scale;

  // Structural diagnostics contribute to the crossing-equivalent route cost.
  const placementMap = new Map(devices.map((d) => [d.id, d.placement!]));
  const deviceIds = new Set(
    document.instances
      .filter((i) => !isMarkerV2(i, resolver, project))
      .map(({ id }) => id),
  );
  const { ordinary, branches } = stackSlotCandidatesV2(
    proxy.doc.instances.filter(({ id }) => deviceIds.has(id)),
    proxy.resolver,
    logicalRoles,
    effectiveRails,
  );
  const missing = brokenStackSlotsV2(
    stacks,
    [...ordinary, ...branches],
    placementMap,
  );

  const brokenStacks = missing.length;
  let unalignedMirrorGates = 0;
  const { structures } = recognizeSubstructures(proxy.doc, logicalRoles);
  const twoLegMirrors: typeof structures = [];
  const heights = new Map(boxes.map(({ id, bounds }) => [id, bounds.height]));
  for (const s of structures) {
    if (s.kind !== "current-mirror") continue;
    const members = new Set(s.members.flatMap((m) => m.instanceIds));
    const contacts = [...members].flatMap((id) => {
      const inst = byId.get(id);
      if (!inst?.placement) return [];
      const gate = channelPinsV2(inst, resolver, project)?.gate;
      const contact = pins.find(
        (p) => p.instanceId === id && p.pinName === gate,
      );
      return contact
        ? [
            {
              gateY: contact.point.y,
              bodyY: inst.placement.position.y,
              height: heights.get(id) ?? 0,
            },
          ]
        : [];
    });
    const before = unalignedMirrorGates;
    contacts.sort((a, b) => a.bodyY - b.bodyY);
    for (let start = 0; start < contacts.length;) {
      const first = contacts[start]!;
      let end = start + 1;
      // Nearby bodies share a row; separated tiers have their own gate tracks.
      while (end < contacts.length) {
        const next = contacts[end]!;
        const band = Math.max(
          2 * grid,
          Math.min(first.height, next.height) / 2,
        );
        if (next.bodyY - first.bodyY > band) break;
        end++;
      }
      const gateYs = contacts
        .slice(start, end)
        .map(({ gateY }) => gateY)
        .sort((a, b) => a - b);
      let refY = gateYs[0]!;
      for (const y of gateYs) {
        if (Math.abs(y - refY) <= grid) continue;
        unalignedMirrorGates++;
        refY = y;
      }
      start = end;
    }
    // Preserve within-tier scoring. On finished drawings, check the
    // reference and its single output if neither was already charged.
    if (
      stage === "drawing" &&
      members.size === 2 &&
      s.members.length === 2 &&
      contacts.length === 2 &&
      unalignedMirrorGates === before
    )
      twoLegMirrors.push(s);
  }

  const motifIntrusions = countMotifIntrusionsV2(
    document,
    logicalRoles,
    boxes,
    byId,
    symCompOf,
    resolver,
    effectiveRails,
    project,
  );

  // Structural penalties (potential inversions, symmetry, stacks, motif intrusions)
  // and routing penalties are intentionally calibrated together inside `route`
  // rather than lexicographically separated, so severe wire tangles cannot win
  // over a minor structural concession (pinned by v2-energy-invariants.test.ts).
  // `struct` is retained as 0 on EnergyV2 for schema stability.
  const struct = 0;
  const { buriedSupplyMarkers, interiorPortIds } = countInteriorMarkersV2(
    document,
    logicalRoles,
    boxes.filter(({ id }) => centres.has(id)),
    horizontalMirror,
  );
  const diffPassiveAsymmetry = countDifferentialPassiveAsymmetryV2(
    devices,
    resolver,
    logicalRoles,
    grid,
    project,
  );

  const { sideways: sidewaysDepartures, tangential } = countPinDeparturesV2(
    document,
    resolver,
  );
  const geometricBends =
    countGeometricBendsV2(document, resolver, routePairs) + tangential;
  const visibleCorners = geometricBends + sidewaysDepartures;
  const normalizedDetour = normalizedWireDetourV2(
    routePairs,
    baseNetPinPoints,
    grid,
  );
  const totalWireLength = audit.wireLength;
  const normalizedWireSpan = totalWireLength / Math.max(1, grid);
  const outOfCorridorGrids = outOfCorridorGridsV2(
    routePairs,
    baseNetPinPoints,
    effectiveRails,
    grid,
    baseNetPinOwners,
    boxes.filter(({ id }) => centres.has(id)),
    flow.feedbackNets,
  );
  const trueLabelClearance = countTrueLabelClearanceV2(document, resolver);
  const labels = readabilityCounts(document, resolver);
  const labelOwnerDistance = diagnoseLabelClearance(document, resolver).filter(
    (d) => d.code === "VISUAL_LABEL_OWNER_DISTANCE",
  ).length;
  const collinearAbutments = countCollinearAbutmentsV2(
    document,
    resolver,
    boxes,
    routePairs,
    grid * 2.5,
    project,
    contacts,
  );
  const env = enclosingBoxWithRoutes(document, resolver, routePairs);
  const aspectRatio =
    env.width > 0 && env.height > 0 ? env.width / env.height : 1;
  let aspectPenalty = 0;
  if (env.width > 0 && env.height > 0) {
    if (aspectRatio < 0.65) {
      aspectPenalty = 300 * Math.log(0.65 / Math.max(0.2, aspectRatio));
    } else if (aspectRatio > 2.4) {
      aspectPenalty = 300 * Math.log(Math.min(8.0, aspectRatio) / 2.4);
    }
  }
  const portExteriors = signalPortExteriorsV2(
    document,
    resolver,
    effectiveRails,
    routePairs,
    project,
  );
  const enclosedSignalPorts = portExteriors.filter(
    (port) => port.depth > 1,
  ).length;
  const route =
    (crossingStats.signalCrossings * 840 +
      crossingStats.railCrossings * 1_440 +
      geometricBends * 300 +
      sidewaysDepartures * 340 +
      normalizedDetour * 350 +
      normalizedWireSpan * 2.5 +
      outOfCorridorGrids * 18 +
      collinearAbutments * 360 +
      trueLabelClearance * 220 +
      labels.labelOverlaps * 800 +
      labelOwnerDistance * 180 +
      potentialInversions * 1_800 +
      transistorOrientationViolations * 1_800 +
      flow.violations * 480 +
      symmetryViolations * 1_000 +
      envelopeBreaches * 720 +
      enclosedSignalPorts * 600 +
      brokenStacks * 480 +
      unalignedMirrorGates * 360 +
      motifIntrusions * 480 +
      (buriedSupplyMarkers + diffPassiveAsymmetry) * 1_000) /
    scale;

  // 4. Tier 4: Spatial economy (route-inclusive envelope aspect ratio band & void ratio; strictly < 1)
  const inkRefArea = boxes.reduce(
    (sum, b) => sum + (b.bounds.width + 60) * (b.bounds.height + 60),
    0,
  );
  const voidRatio = inkRefArea > 0 ? (env.width * env.height) / inkRefArea : 1;
  const compactnessPenalty = 180 * Math.max(0, voidRatio - 1.8);
  const rawSpace = aspectPenalty + compactnessPenalty;
  const space = rawSpace > 0 ? rawSpace / (rawSpace + 300) : 0;

  const energy: RoutingEnergyV2 = {
    total: topo + struct + route + space,
    topo,
    struct,
    route,
    space,
    details: {
      envelopeBreaches,
      upsideDownLabels,
      crossings: crossingStats.totalCrossings,
      signalCrossings: crossingStats.signalCrossings,
      railCrossings: crossingStats.railCrossings,
      crossCoupledExemptCrossings: crossingStats.crossCoupledExemptCrossings,
      potentialInversions,
      transistorOrientationViolations,
      forwardFlowInversions: flow.violations,
      forwardFlowOpportunities: flow.opportunities,
      symmetryViolations,
      brokenStacks,
      unalignedMirrorGates,
      motifIntrusions,
      buriedSupplyMarkers,
      interiorSignalPorts: interiorPortIds.size,
      enclosedSignalPorts,
      diffPassiveAsymmetry,
      bends: geometricBends,
      sidewaysDepartures,
      visibleCorners,
      wireLength: totalWireLength,
      normalizedDetour,
      outOfCorridorGrids,
      collinearAbutments,
      labelClearance: trueLabelClearance,
      labelOverlaps: labels.labelOverlaps,
      labelOwnerDistance,
      aspectRatio,
      voidRatio,
    },
  };
  return {
    energy,
    scale,
    assess: () => {
      const visual = assessVisualReadabilityV2({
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
        interiorPortIds,
        portExteriors,
        aspectRatio,
        scale,
        project,
      });
      return {
        ...functionalDefects(
          {
            document,
            devices,
            pins: contacts,
            base: baseRoles,
            logical: logicalRoles,
            rails: effectiveRails,
            resolver,
            passSwitches: passSwitchIds,
            project,
          },
          missing,
          routePairs,
          twoLegMirrors,
          signalCrossings ?? [],
        ),
        ...visual.defects,
        visualCost: visual.extraCost,
        crowdedCrossings: crowded?.size ?? 0,
      };
    },
  };
}

/**
 * Compare a layout result directly against its Human Reference schematic,
 * computing Gate-0-first rank, Energy v2 deltas, and order-independent Structural Fidelity.
 */
export function compareWithHumanReference(
  humanDoc: SchematicDocument,
  resultDoc: SchematicDocument,
  resolver: SymbolResolver,
  project?: Pick<CircuitProject, "componentDefinitions">,
): HumanComparisonMetricsV2 {
  const humanGate0 = checkGate0Integrity(humanDoc, humanDoc, resolver, project);
  const resultGate0 = checkGate0Integrity(
    humanDoc,
    resultDoc,
    resolver,
    project,
  );
  const humanEnergy = computeEnergyV2(humanDoc, resolver, project);
  const resultEnergy = computeEnergyV2(resultDoc, resolver, project);

  const grid = humanDoc.presentation.grid;
  const { logicalRoles: hRoles } = deriveLogicalNetRolesV2(
    humanDoc,
    resolver,
    project,
  );
  const hEffectiveRails = deriveEffectiveRails(humanDoc, resolver, hRoles);
  const hProxy = toRecognizerProxyDoc(humanDoc, resolver, project);
  const hDevices = humanDoc.instances
    .filter((i) => !isMarkerV2(i, resolver, project) && i.placement)
    .sort((a, b) => compareIds(a.id, b.id));
  const hById = new Map(hDevices.map((i) => [i.id, i]));
  const rById = new Map(
    resultDoc.instances.filter((i) => i.placement).map((i) => [i.id, i]),
  );
  const hPlaced = new Map(hDevices.map((i) => [i.id, i.placement!]));
  const rPlaced = new Map(
    resultDoc.instances
      .filter((i) => i.placement)
      .map((i) => [i.id, i.placement!]),
  );
  const hPos = new Map(hDevices.map((i) => [i.id, i.placement!.position]));
  const rPos = new Map(
    resultDoc.instances
      .filter((i) => i.placement)
      .map((i) => [i.id, i.placement!.position]),
  );

  // Collect intra-motif pairs so bias/mirror/differential internals do not enter signal flow
  const hSymComps = symmetryTopology(
    hProxy.doc,
    hProxy.resolver,
    hRoles,
  ).components;
  const hMotifSets: Set<string>[] = [
    ...hSymComps.map((c) => new Set([...c.pairs.flat(), ...c.axis])),
    ...recognizeStructures({ ...hProxy.doc, layoutGroups: [] }, hRoles).map(
      (g) =>
        new Set([
          ...g.members,
          ...(g.extraMemberIds ?? []),
          ...(g.tailInstanceId ? [g.tailInstanceId] : []),
        ]),
    ),
    ...recognizeSubstructures(hProxy.doc, hRoles).structures.map(
      (s) => new Set(s.members.flatMap((m) => m.instanceIds)),
    ),
  ];
  const sameHumanMotif = (a: string, b: string) =>
    hMotifSets.some((s) => s.has(a) && s.has(b));

  const { stimulusNets } = signalDistancesV2(
    humanDoc,
    hDevices,
    resolver,
    hRoles,
    project,
  );
  const netDevs = new Map<string, string[]>();
  for (const d of hDevices) {
    for (const p of devicePins(d, resolver)) {
      const net = hRoles.pinNet(d.id, p.name);
      if (!net || hEffectiveRails.has(net)) continue;
      const list = netDevs.get(net) ?? [];
      if (!list.includes(d.id)) list.push(d.id);
      netDevs.set(net, list);
    }
  }

  let potOk = 0;
  let potTotal = 0;
  let flowOk = 0;
  let flowTotal = 0;
  const seenPotPairs = new Set<string>();
  const seenFlowPairs = new Set<string>();
  const conductingSet = new Set(
    hDevices.flatMap((d) =>
      conductingPinsV2(d, resolver, project).map((p) => `${d.id}:${p.name}`),
    ),
  );

  for (const net of [...netDevs.keys()].sort(compareIds)) {
    const devs = [...netDevs.get(net)!].sort(compareIds);
    for (let i = 0; i < devs.length; i++) {
      for (const b of devs.slice(i + 1)) {
        const a = devs[i]!;
        const pairKey = `${a}\u0000${b}`;
        const ha = hPos.get(a);
        const hb = hPos.get(b);
        const ra = rPos.get(a);
        const rb = rPos.get(b);
        if (!ha || !hb || !ra || !rb) continue;

        const devA = hById.get(a)!;
        const devB = hById.get(b)!;
        const aCond = devicePins(devA, resolver).some(
          (p) =>
            hRoles.pinNet(a, p.name) === net &&
            conductingSet.has(`${a}:${p.name}`),
        );
        const bCond = devicePins(devB, resolver).some(
          (p) =>
            hRoles.pinNet(b, p.name) === net &&
            conductingSet.has(`${b}:${p.name}`),
        );
        if (
          !seenPotPairs.has(pairKey) &&
          aCond &&
          bCond &&
          Math.abs(ha.y - hb.y) >= grid
        ) {
          seenPotPairs.add(pairKey);
          potTotal++;
          if (Math.sign(ha.y - hb.y) === Math.sign(ra.y - rb.y)) potOk++;
        }

        if (
          !seenFlowPairs.has(pairKey) &&
          !sameHumanMotif(a, b) &&
          isDirectionalSignalPairOnNet(
            devA,
            devB,
            net,
            hRoles,
            resolver,
            stimulusNets,
            project,
          ) &&
          Math.abs(ha.x - hb.x) >= 2 * grid
        ) {
          seenFlowPairs.add(pairKey);
          flowTotal++;
          if (Math.sign(ha.x - hb.x) === Math.sign(ra.x - rb.x)) flowOk++;
        }
      }
    }
  }

  // Symmetry retention on pairs that are genuinely mirrored in human reference
  let symRetained = 0;
  let humanSymPairs = 0;
  for (const comp of hSymComps) {
    const hSymPairs: [string, string][] = [];
    const mids: number[] = [];
    for (const [a, b] of comp.pairs) {
      const ha = hPos.get(a);
      const hb = hPos.get(b);
      const haInst = hById.get(a);
      const hbInst = hById.get(b);
      if (
        !ha ||
        !hb ||
        !haInst ||
        !hbInst ||
        Math.abs(ha.y - hb.y) > grid ||
        !isSymmetryPairOrientationMirrored(haInst, hbInst, resolver, project)
      ) {
        continue;
      }
      hSymPairs.push([a, b]);
      mids.push((ha.x + hb.x) / 2);
    }
    if (!hSymPairs.length) continue;
    const hAxis = mids.sort((a, b) => a - b)[Math.floor(mids.length / 2)]!;
    const rMids: number[] = [];
    for (const [a, b] of hSymPairs) {
      const ra = rPos.get(a);
      const rb = rPos.get(b);
      if (ra && rb) rMids.push((ra.x + rb.x) / 2);
    }
    const rAxis = rMids.length
      ? rMids.sort((a, b) => a - b)[Math.floor(rMids.length / 2)]!
      : 0;
    for (const [a, b] of hSymPairs) {
      const ha = hPos.get(a)!;
      const hb = hPos.get(b)!;
      if (Math.abs(ha.x + hb.x - 2 * hAxis) > 4 * grid) continue;
      humanSymPairs++;
      const ra = rPos.get(a);
      const rb = rPos.get(b);
      const raInst = rById.get(a);
      const rbInst = rById.get(b);
      if (
        ra &&
        rb &&
        raInst &&
        rbInst &&
        Math.abs(ra.y - rb.y) <= grid &&
        Math.abs(ra.x + rb.x - 2 * rAxis) <= 4 * grid &&
        isSymmetryPairOrientationMirrored(raInst, rbInst, resolver, project)
      ) {
        symRetained++;
      }
    }
  }

  // DC column alignment retention via full v2StackHolds validity on both drawings
  const { ids: hPassSwitchIds } = classifyPassSwitchesV2(
    humanDoc,
    hDevices,
    resolver,
    hRoles,
    hEffectiveRails,
    project,
  );
  const hStacks = v2StackPairs(
    hDevices,
    resolver,
    hRoles,
    hEffectiveRails,
    hSymComps,
    hPassSwitchIds,
    project,
  );
  let humanDcColumns = 0;
  let dcColumnRetained = 0;
  for (const st of hStacks) {
    if (!v2StackHolds(st, hPlaced)) continue;
    humanDcColumns++;
    if (v2StackHolds(st, rPlaced)) dcColumnRetained++;
  }

  const crossingsDelta =
    resultEnergy.details.crossings - humanEnergy.details.crossings;
  const visibleCornersDelta =
    resultEnergy.details.visibleCorners - humanEnergy.details.visibleCorners;
  const brokenStacksDelta =
    resultEnergy.details.brokenStacks - humanEnergy.details.brokenStacks;
  const symmetryViolationsDelta =
    resultEnergy.details.symmetryViolations -
    humanEnergy.details.symmetryViolations;
  const potentialInversionsDelta =
    resultEnergy.details.potentialInversions -
    humanEnergy.details.potentialInversions;
  const energyDelta = resultEnergy.total - humanEnergy.total;
  const cmp = compareEnergyV2(resultEnergy, humanEnergy);

  let outcome: "better" | "tie" | "worse";
  if (!resultGate0.ok && humanGate0.ok) {
    outcome = "worse";
  } else if (!resultGate0.ok) {
    const visualNoWorse = CRITICAL_VISUAL_CODES.every(
      (code) =>
        (resultGate0.criticalVisualViolations[code] ?? 0) <=
        (humanGate0.criticalVisualViolations[code] ?? 0),
    );
    const noRegression =
      resultGate0.missingConnections <= humanGate0.missingConnections &&
      resultGate0.floatingPins <= humanGate0.floatingPins &&
      resultGate0.unplacedInstances <= humanGate0.unplacedInstances &&
      resultGate0.unsafeProblems <= humanGate0.unsafeProblems &&
      resultGate0.terminalEquivalent &&
      resultGate0.logicalTerminalEquivalent &&
      resultGate0.electricalDefinitionEquivalent &&
      !resultGate0.lostNameClaim &&
      resultGate0.introducedLabelOwnership === 0 &&
      resultGate0.introducedErcCount === 0 &&
      visualNoWorse;
    outcome =
      noRegression && cmp === 0 && crossingsDelta === 0 ? "tie" : "worse";
  } else {
    // When the candidate passes Gate 0, still compare by energy even if the
    // human reference has textbook shorthand that fails strict Gate 0, so the
    // candidate never gets a free win over a cleaner human layout (pinned by
    // v2-round13-objective-eval.test.ts).
    outcome = cmp === 0 ? "tie" : cmp < 0 ? "better" : "worse";
  }

  return {
    outcome,
    humanEnergy,
    resultEnergy,
    deltas: {
      energy: energyDelta,
      crossings: crossingsDelta,
      visibleCorners: visibleCornersDelta,
      brokenStacks: brokenStacksDelta,
      symmetryViolations: symmetryViolationsDelta,
      potentialInversions: potentialInversionsDelta,
    },
    fidelity: {
      potentialOrderAgreement: potTotal ? potOk / potTotal : null,
      potentialPairs: potTotal,
      signalFlowAgreement: flowTotal ? flowOk / flowTotal : null,
      signalPairs: flowTotal,
      symmetryRetention: humanSymPairs ? symRetained / humanSymPairs : null,
      humanSymmetricPairs: humanSymPairs,
      dcColumnRetention: humanDcColumns
        ? dcColumnRetained / humanDcColumns
        : null,
      humanDcColumns,
    },
  };
}

/**
 * Lexicographically compares two Energy v2 breakdowns across strict tiers
 * (`topo`, `struct`, `route`, `space`), returning `-1` if `a < b`, `1` if
 * `a > b`, or `0` if tied within floating precision.
 */
export function compareEnergyV2(
  a: RoutingEnergyV2,
  b: RoutingEnergyV2,
): -1 | 0 | 1 {
  if (a.topo !== b.topo) return a.topo < b.topo ? -1 : 1;
  if (a.struct !== b.struct) return a.struct < b.struct ? -1 : 1;
  if (a.route !== b.route) return a.route < b.route ? -1 : 1;
  if (a.space !== b.space) return a.space < b.space ? -1 : 1;
  return 0;
}
