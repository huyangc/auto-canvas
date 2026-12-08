import { signalFlowGraphV2 } from "./energy-signal-flow.js";
import { classifyPassSwitchesV2 } from "./energy-conventions.js";
import { deviceClassV2 } from "./energy-net-conventions.js";
import {
  deriveElectricalTopologyProjection,
  endpointKey,
  isVisibleEndpoint,
} from "@icm/derived";
import type { SchematicEdit } from "@icm/edit-engine";
import type { SchematicDocument } from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { integerPoint, enclosingBox } from "../geometry.js";
import { decoupledSignalPortClusters } from "../multi-port-nets.js";
import { classifyNets, isMos } from "../net-roles.js";
import { netlistPresentation } from "../netlist-presentation.js";
import { findPassiveModules } from "../passive-skeleton.js";
import { devicePins, isSignalBlock } from "../placement-connectivity.js";
import { railMarkerClaim } from "../rail-marker-identity.js";
import {
  compareIds,
  recognizeStructures,
  recognizeSubstructures,
} from "../recognize.js";
import { findStages } from "../stages.js";
import { stageComponents } from "../stage-symmetry.js";
import { mirrorSymmetryTopology, symmetryTopology } from "../symmetry.js";
import type { AutoLayoutDiagnostic, AutoLayoutOptions } from "../types.js";
import {
  channelPinsV2,
  deriveEffectiveRails,
  deriveLogicalNetRolesV2,
  isMarkerV2,
  nonPolarPassiveV2,
  polarityV2,
  signalDistancesV2,
  toRecognizerProxyDoc,
} from "./energy-device-roles.js";
import { deriveRailAwareChannels, v2StackPairs } from "./energy-helpers.js";
import {
  findTappedRailStacksV2,
  internalDcDropIdsV2,
} from "./component-semantics.js";
import { computeTopologicalPotentialRanks } from "./motif-potential.js";
import { mergeConductingStagesV2 } from "./motif-stage-members.js";
import {
  addColumnBranchStacksV2,
  buildColumnsForDevices,
} from "./motif-columns.js";
import {
  collectMirrorGroups,
  currentSourceChannelPeersV2,
  dcBranchPeersV2,
  railBranchTerminalsV2,
  findRailBranchStacksV2,
  indexTransistorChannelsV2,
  isFoldedChannelJunctionV2,
  lateralChannelIdsV2,
  loadedSeriesChannelIdsV2,
} from "./motif-dc-branches.js";
import {
  passiveModuleRolesV2,
  sourceOnlyNetsV2,
  stageRailCutsV2,
} from "./placement-rails.js";
import {
  augmentSymmetryAxisV2,
  alignSymmetryPairsForPlacementV2,
} from "./symmetry-chirality.js";
import {
  classifyInstanceKindV2,
  computeCleanupV2,
  computeFlowPairsV2,
  estimateLabelRoomV2,
  filterLegalPosesV2,
} from "./motif-poses.js";
import type {
  CompiledCircuitIR,
  CompiledInstanceV2,
  CompiledNetV2,
  PassiveModuleV2,
  StageNodeV2,
  SymmetryUnitV2,
} from "./types.js";

/**
 * Stage 1: Compile a SchematicDocument (existing drawing or netlist) into a pure-memory
 * CompiledCircuitIR with unified motifs, 3-way DAG decomposition, net policies, and 8-pose tables.
 */
export function compileCircuitV2(
  sourceInput: SchematicDocument,
  resolver: SymbolResolver,
  options: AutoLayoutOptions,
): CompiledCircuitIR | { error: AutoLayoutDiagnostic } {
  const earlyDiagnostics: AutoLayoutDiagnostic[] = [];
  let source = sourceInput;
  let presentationEdits: SchematicEdit[] = [];

  if (options.presentation === "netlist") {
    const presented = netlistPresentation(sourceInput, resolver);
    earlyDiagnostics.push(...presented.diagnostics);
    if (presented.edits.length > 0) {
      source = presented.document;
      presentationEdits = presented.edits;
    }
  }

  const grid = source.presentation.grid;
  const fixed = new Set(options.fixedInstanceIds ?? []);
  for (const owner of [...source.layoutGroups, ...source.constraints]) {
    if (owner.locked) {
      for (const id of owner.objectIds) fixed.add(id);
    }
  }

  const roles = classifyNets(source, resolver);
  const groups = recognizeStructures(source, roles);
  const idConflict = groups.find((g) =>
    source.layoutGroups.some((existing) => existing.id === g.id),
  );
  if (idConflict) {
    return {
      error: {
        severity: "error",
        code: "AUTO_LAYOUT_RULE_UNSATISFIED",
        rule: "R5",
        message: `R5: layout group id ${idConflict.id} already exists`,
      },
    };
  }

  const cleanupResult = computeCleanupV2(source, resolver);
  if ("error" in cleanupResult) return { error: cleanupResult.error };

  const cleaned = cleanupResult.cleaned;
  const cleanupEdits = presentationEdits.length
    ? [...presentationEdits, ...cleanupResult.edits]
    : cleanupResult.edits;

  const cleanedRoles = classifyNets(cleaned, resolver);
  const { logicalRoles, anyDrains, nonDiodeDrains } = deriveLogicalNetRolesV2(
    cleaned,
    resolver,
  );
  const effectiveRails = deriveEffectiveRails(cleaned, resolver, logicalRoles);
  const nonMarkerDevices = cleaned.instances.filter(
    (i) => !isMarkerV2(i, resolver),
  );
  const kinds = new Map(
    cleaned.instances.map((inst) => [
      inst.id,
      classifyInstanceKindV2(inst, resolver),
    ]),
  );
  const sourceOnlyNets = sourceOnlyNetsV2(
    nonMarkerDevices,
    kinds,
    resolver,
    logicalRoles,
  );
  const moduleRoles = passiveModuleRolesV2(
    cleaned,
    logicalRoles,
    sourceOnlyNets,
  );
  const dcRails = new Map(
    [...effectiveRails].filter(
      ([net, kind]) =>
        kind !== "supply" ||
        !sourceOnlyNets.has(net) ||
        moduleRoles.rails.get(net) === "supply",
    ),
  );
  const passSwitches = classifyPassSwitchesV2(
    cleaned,
    nonMarkerDevices,
    resolver,
    logicalRoles,
    effectiveRails,
  );
  const transistorChannels = indexTransistorChannelsV2(
    nonMarkerDevices,
    resolver,
    logicalRoles,
  );
  const railBranches = railBranchTerminalsV2(
    nonMarkerDevices,
    resolver,
    logicalRoles,
    effectiveRails,
  );
  const lateralChannels = lateralChannelIdsV2(
    transistorChannels,
    effectiveRails,
    passSwitches.ids,
    new Set(railBranches.map(({ net }) => net)),
  );
  const seriesChannels = transistorChannels.filter(
    ({ id }) => !lateralChannels.has(id),
  );
  const loadedSeries = loadedSeriesChannelIdsV2(
    seriesChannels,
    findRailBranchStacksV2(
      railBranches,
      dcBranchPeersV2(
        nonMarkerDevices,
        seriesChannels,
        resolver,
        logicalRoles,
        effectiveRails,
        new Set(),
      ),
      new Map(),
    ),
    effectiveRails,
  );
  for (const id of loadedSeries) {
    if (!passSwitches.complements.has(id)) passSwitches.ids.delete(id);
  }
  const nonStackChannels = new Set([...passSwitches.ids, ...lateralChannels]);
  const railChannels = deriveRailAwareChannels(
    nonMarkerDevices,
    resolver,
    logicalRoles,
    dcRails,
    nonStackChannels,
  );
  const proxy = toRecognizerProxyDoc(cleaned, resolver);
  const substructures = recognizeSubstructures(proxy.doc, logicalRoles);
  const labelRooms = estimateLabelRoomV2(cleaned, resolver);
  const instances = new Map<string, CompiledInstanceV2>();
  for (const inst of cleaned.instances) {
    const kind = kinds.get(inst.id)!;
    const rightFacing = logicalRoles.rightFacing?.has(inst.id) ?? false;
    const pol = polarityV2(inst, resolver);
    const ch = channelPinsV2(inst, resolver);
    const condCh = railChannels.get(inst.id);
    const condPair =
      condCh?.length === 2 ? ([condCh[0]!, condCh[1]!] as const) : undefined;
    const poses = filterLegalPosesV2(
      inst,
      kind,
      resolver,
      fixed,
      rightFacing,
      grid,
      condPair,
      logicalRoles,
      effectiveRails,
      passSwitches.ids.has(inst.id) || lateralChannels.has(inst.id),
    );
    const room = labelRooms.get(inst.id) ?? { width: 0, height: 0 };
    const preferredLabelSide: CompiledInstanceV2["preferredLabelSide"] =
      kind === "port" ? "left" : "right";
    instances.set(inst.id, {
      id: inst.id,
      symbolId: inst.symbolId,
      reference: inst.reference,
      deviceClass: deviceClassV2(inst, resolver),
      kind,
      fixed: fixed.has(inst.id),
      poses,
      labelSize: room,
      preferredLabelSide,
      rightFacing,
      ...(pol ? { polarity: pol } : {}),
      ...(ch ? { channel: ch } : {}),
      ...(condPair ? { conductingChannel: condPair } : {}),
    });
  }

  const rawSymResult = symmetryTopology(
    proxy.doc,
    proxy.resolver,
    logicalRoles,
  );
  const rawSym = rawSymResult.components;
  const mirrorSymResult = mirrorSymmetryTopology(
    proxy.doc,
    proxy.resolver,
    logicalRoles,
  );
  const augmentedRawSym = (
    rawSym.length ? rawSym : mirrorSymResult.components
  ).map((component) => ({
    ...component,
    axis: augmentSymmetryAxisV2(
      component.pairs,
      component.axis,
      cleaned.instances,
      resolver,
      logicalRoles,
      effectiveRails,
    ),
  }));
  const stageRoles = stageRailCutsV2(
    cleaned,
    logicalRoles,
    effectiveRails,
    instances,
  );
  const symComps = stageComponents(
    proxy.doc,
    proxy.resolver,
    stageRoles,
    rawSym.length ? rawSym : mirrorSymResult.components,
  ).map((component) => ({
    ...component,
    axis: augmentSymmetryAxisV2(
      component.pairs,
      component.axis,
      cleaned.instances,
      resolver,
      logicalRoles,
      stageRoles.rails,
    ),
  }));
  const symNetMap = rawSym.length
    ? rawSymResult.netMap
    : mirrorSymResult.netMap;

  const { pairs: flowPairs, feedbackDevices } = computeFlowPairsV2(
    cleaned,
    nonMarkerDevices,
    resolver,
    logicalRoles,
    stageRoles.rails,
    groups,
    substructures.structures,
    symComps,
  );

  const channelById = new Map(
    transistorChannels.map((channel) => [channel.id, channel]),
  );
  const allStacks = v2StackPairs(
    nonMarkerDevices,
    resolver,
    logicalRoles,
    effectiveRails,
    augmentedRawSym,
    nonStackChannels,
  ).filter(
    ({ a, b, net }) =>
      !isFoldedChannelJunctionV2(
        channelById.get(a.id),
        channelById.get(b.id),
        net,
      ),
  );
  const tappedStacks = findTappedRailStacksV2(
    nonMarkerDevices,
    instances,
    resolver,
    logicalRoles,
    effectiveRails,
    symComps,
  ).filter(
    ({ a, b }) => !nonStackChannels.has(a.id) && !nonStackChannels.has(b.id),
  );
  const sides = new Map(
    symComps.flatMap(({ pairs }) => [
      ...alignSymmetryPairsForPlacementV2(
        pairs,
        nonMarkerDevices,
        resolver,
        logicalRoles,
        stageRoles.rails,
      ).halfSideByDevice,
    ]),
  );
  const branchPeers = dcBranchPeersV2(
    nonMarkerDevices,
    transistorChannels,
    resolver,
    logicalRoles,
    effectiveRails,
    nonStackChannels,
  );
  const currentSourcePeers = currentSourceChannelPeersV2(
    railBranches,
    transistorChannels,
    effectiveRails,
  );
  const railStacksFor = (
    sides: ReadonlyMap<string, -1 | 1>,
    members?: ReadonlySet<string>,
  ) =>
    findRailBranchStacksV2(
      railBranches,
      branchPeers,
      sides,
      members,
      currentSourcePeers,
    ).filter(({ a, b }) => !fixed.has(a.id) && !fixed.has(b.id));
  const railBranchStacks = railStacksFor(sides);
  const columnAlignmentStacks = [...allStacks, ...tappedStacks];
  const columnStackPassiveIds = new Set<string>();
  for (const st of [...columnAlignmentStacks, ...railBranchStacks]) {
    for (const sideId of [st.a.id, st.b.id]) {
      const k = instances.get(sideId)?.kind;
      if (k === "passive" || k === "diode" || k === "source") {
        columnStackPassiveIds.add(sideId);
      }
    }
  }

  const activeCount = nonMarkerDevices.filter((i) => {
    const k = instances.get(i.id)?.kind;
    return k === "mos" || k === "bjt" || k === "block";
  }).length;
  const symmetricIds = new Set(
    symComps.flatMap((c) => [...c.pairs.flat(), ...c.axis]),
  );
  const lockAndStackIds = new Set([
    ...fixed,
    ...columnStackPassiveIds,
    ...currentSourcePeers.keys(),
    ...railBranches
      .filter(
        ({ kind, net }) => kind === "current-source" && branchPeers.has(net),
      )
      .map(({ id }) => id),
    ...internalDcDropIdsV2(
      nonMarkerDevices,
      instances,
      resolver,
      logicalRoles,
      dcRails,
    ),
    ...symmetricIds,
  ]);
  const rawPassiveInfo = findPassiveModules(
    proxy.doc,
    proxy.resolver,
    moduleRoles,
    groups,
    { components: symComps, netMap: symNetMap },
    lockAndStackIds,
  );
  const filteredModules =
    activeCount >= 1
      ? rawPassiveInfo.modules.filter(
          (m) =>
            !m.members.some((id) => lockAndStackIds.has(id)) &&
            // Keep the series path from a stimulus source in the stage graph.
            !(
              m.role === "two-port-bridge" &&
              m.ends.some((net) => sourceOnlyNets.has(net))
            ),
        )
      : [];
  const detachedIds = new Set(filteredModules.flatMap((m) => m.members));
  const coreOnlyDevices = nonMarkerDevices.filter(
    (d) => !detachedIds.has(d.id),
  );

  const coreSigDist = signalDistancesV2(
    cleaned,
    coreOnlyDevices.length ? coreOnlyDevices : nonMarkerDevices,
    resolver,
    logicalRoles,
    undefined,
    effectiveRails,
  );

  const fullSigDist = signalDistancesV2(
    cleaned,
    nonMarkerDevices,
    resolver,
    logicalRoles,
    undefined,
    effectiveRails,
  );
  const forwardRanks = new Map(
    [...coreSigDist.devices, ...fullSigDist.devices].filter(([, rank]) =>
      Number.isFinite(rank),
    ),
  );
  for (const id of fullSigDist.stimulusNets.keys()) forwardRanks.set(id, -1);

  const correctedInputs = new Map<string, string[]>();
  if ([...instances.values()].some(({ kind }) => kind === "block")) {
    const { topologyEdges } = signalFlowGraphV2(
      cleaned,
      nonMarkerDevices,
      resolver,
      logicalRoles,
      stageRoles.rails,
    );
    const portNets = new Set(
      [...instances.values()]
        .filter(({ kind }) => kind === "port")
        .flatMap(({ id }) => logicalRoles.pinNet(id, "P") ?? []),
    );
    for (const { from, to, net } of topologyEdges) {
      const target = instances.get(to)!;
      if (target.kind !== "block" || feedbackDevices.has(to)) continue;
      const auxiliary = [...target.poses[0]!.pinOffsets].some(
        ([pin, info]) =>
          info.role.includes("input") &&
          logicalRoles.pinNet(to, pin) !== net &&
          portNets.has(logicalRoles.pinNet(to, pin) ?? ""),
      );
      if (!auxiliary && instances.get(from)?.kind !== "block") continue;
      const drivers = correctedInputs.get(to) ?? [];
      drivers.push(from);
      correctedInputs.set(to, drivers);
    }
    const pending = new Set(correctedInputs.keys());
    const rankOf = (id: string): number => {
      if (pending.delete(id))
        forwardRanks.set(
          id,
          1 + Math.max(...correctedInputs.get(id)!.map(rankOf)),
        );
      return forwardRanks.get(id) ?? 0;
    };
    for (const id of pending) rankOf(id);
  }

  const { groups: mirrorGroups, biasNets } = collectMirrorGroups(
    nonMarkerDevices,
    resolver,
    logicalRoles,
    effectiveRails,
  );
  for (const s of substructures.structures) {
    if (s.kind !== "current-mirror") continue;
    for (const m of s.members.filter((x) => x.role === "reference")) {
      for (const id of m.instanceIds) {
        const inst = cleaned.instances.find((x) => x.id === id);
        const ch = inst ? channelPinsV2(inst, resolver) : undefined;
        const dNet = ch ? logicalRoles.pinNet(id, ch.drain) : undefined;
        if (dNet && !effectiveRails.has(dNet)) biasNets.add(dNet);
      }
    }
  }

  const symUnits: SymmetryUnitV2[] = symComps.map((c, idx) => {
    const memberSet = new Set([...c.pairs.flat(), ...c.axis]);
    const hasDiffPair = groups.some(
      (g) =>
        g.kind === "differential-pair" &&
        g.members.some((id) => memberSet.has(id)),
    );
    return {
      id: `sym-${idx}`,
      pairs: c.pairs,
      axis: c.axis,
      defaultLeftPoseMirror: hasDiffPair ? "none" : "horizontal",
    };
  });

  const diffTails = new Set(
    groups.flatMap((g) =>
      g.kind === "differential-pair" && g.tailInstanceId
        ? [g.tailInstanceId]
        : [],
    ),
  );
  // A shared mirror bias does not make separately driven differential
  // tails a single gain stage.
  const stageGroups = groups.filter(
    (g) =>
      g.kind !== "current-mirror" ||
      [...g.members, ...(g.extraMemberIds ?? [])].filter((id) =>
        diffTails.has(id),
      ).length < 2,
  );
  const rawStages = findStages(
    coreOnlyDevices,
    proxy.resolver,
    stageRoles,
    stageGroups,
    symComps,
  );
  const symByDevice = new Map<string, SymmetryUnitV2>();
  for (const su of symUnits) {
    for (const id of [...su.pairs.flat(), ...su.axis]) symByDevice.set(id, su);
  }

  const flowStarts = new Set(
    flowPairs.map(({ aId, bId, sign }) => (sign === 1 ? aId : bId)),
  );
  const flowEnds = new Set(
    flowPairs.map(({ aId, bId, sign }) => (sign === 1 ? bId : aId)),
  );
  const forwardBridges = rawStages.bridges.filter(
    ({ device }) => flowStarts.has(device.id) && flowEnds.has(device.id),
  );
  const forwardBridgeIds = new Set(
    forwardBridges.map(({ device }) => device.id),
  );
  const stageMembers = [
    ...rawStages.stages,
    ...forwardBridges.map(({ device }) => ({
      id: device.id,
      devices: [device],
    })),
  ].map((s) => ({
    id: s.id,
    devices: s.devices
      .map((d) => cleaned.instances.find((x) => x.id === d.id) ?? d)
      .filter((d) => instances.has(d.id)),
  }));
  mergeConductingStagesV2(
    cleaned,
    stageMembers,
    symByDevice,
    passSwitches,
    [...columnAlignmentStacks, ...railBranchStacks],
    railBranches,
    branchPeers,
    currentSourcePeers,
    fixed,
    mirrorGroups,
  );

  const placedRailBranchStacks: typeof railBranchStacks = [];
  const stages: StageNodeV2[] = stageMembers
    .filter((s) => s.devices.length > 0)
    .map((s) => {
      const units = new Set(
        s.devices.flatMap((d) => symByDevice.get(d.id) ?? []),
      );
      const unitPairs = [...units].flatMap((u) => u.pairs);
      const axis = augmentSymmetryAxisV2(
        unitPairs,
        [...units].flatMap((u) => u.axis),
        s.devices,
        resolver,
        logicalRoles,
        effectiveRails,
      );
      const { pairs, halfSideByDevice, tailSubpairs } =
        alignSymmetryPairsForPlacementV2(
          unitPairs,
          s.devices,
          resolver,
          logicalRoles,
          effectiveRails,
        );
      const stageRailBranchStacks = railStacksFor(
        halfSideByDevice,
        new Set(s.devices.map(({ id }) => id)),
      );
      placedRailBranchStacks.push(...stageRailBranchStacks);
      const su: SymmetryUnitV2 | undefined = units.size
        ? {
            id: [...units][0]!.id,
            pairs,
            axis,
            ...(tailSubpairs.length ? { tailSubpairs } : {}),
            defaultLeftPoseMirror: [...units].some(
              (u) => u.defaultLeftPoseMirror === "none",
            )
              ? "none"
              : "horizontal",
          }
        : undefined;
      const dists = s.devices
        .map(
          ({ id }) =>
            (correctedInputs.has(id) ? forwardRanks : coreSigDist.devices).get(
              id,
            ) ?? Infinity,
        )
        .filter(Number.isFinite);
      const minDist = dists.length ? Math.min(...dists) : 999;
      const touchesInput = s.devices.some((d) =>
        devicePins(d, resolver).some(
          (p) =>
            logicalRoles.byNet.get(logicalRoles.pinNet(d.id, p.name) ?? "") ===
            "input",
        ),
      );
      const touchesOutput = s.devices.some((d) =>
        devicePins(d, resolver).some(
          (p) =>
            logicalRoles.byNet.get(logicalRoles.pinNet(d.id, p.name) ?? "") ===
            "output",
        ),
      );
      const allBias =
        !(su && s.devices.length >= 3) &&
        s.devices.every((d) =>
          devicePins(d, resolver).some((p) => {
            const n = logicalRoles.pinNet(d.id, p.name);
            return n && biasNets.has(n);
          }),
        );
      const stageKinds = new Set(s.devices.map(({ id }) => kinds.get(id)));
      const allPassive = stageKinds.size === 1 && stageKinds.has("passive");
      const allSource = stageKinds.size === 1 && stageKinds.has("source");
      const role: StageNodeV2["role"] =
        allBias && !touchesInput && !touchesOutput
          ? "bias"
          : touchesInput
            ? "input"
            : touchesOutput
              ? "output"
              : allPassive
                ? "passive"
                : su
                  ? "gain"
                  : "other";
      const rank =
        role === "bias" ? -1 : allSource && !touchesOutput ? -0.5 : minDist;
      return {
        id: s.id,
        role,
        rank,
        columns: buildColumnsForDevices(
          s.devices,
          resolver,
          logicalRoles,
          stageRoles.rails,
          su,
          halfSideByDevice,
          biasNets,
          tappedStacks,
          passSwitches,
          nonStackChannels,
          stageRailBranchStacks,
          fixed,
        ),
        ...(su ? { symmetry: su } : {}),
        memberIds: s.devices.map((d) => d.id).sort(compareIds),
      };
    })
    .sort((a, b) => a.rank - b.rank || compareIds(a.id, b.id));

  addColumnBranchStacksV2(
    stages,
    placedRailBranchStacks,
    columnAlignmentStacks,
  );

  const sharedStageAxes = new Map<string, string>();
  if (stageRoles.rails.size > effectiveRails.size) {
    for (const component of augmentedRawSym) {
      const pairMembers = new Set(component.pairs.flat());
      const owners = stages.filter((stage) =>
        stage.symmetry?.pairs.some(([id]) => pairMembers.has(id)),
      );
      if (owners.length < 2) continue;
      for (const stage of owners) sharedStageAxes.set(stage.id, owners[0]!.id);
    }
  }
  const devRank = new Map<string, number>();
  stages.forEach((st, idx) => {
    for (const id of st.memberIds) devRank.set(id, idx);
  });
  const netRank = (netId: string) => {
    const ranks = coreOnlyDevices.flatMap((d) => {
      const touches = devicePins(d, resolver).some(
        (p) => logicalRoles.pinNet(d.id, p.name) === netId,
      );
      const r = devRank.get(d.id);
      return touches && r !== undefined ? [r] : [];
    });
    return ranks.length
      ? ranks.reduce((a, b) => a + b, 0) / ranks.length
      : undefined;
  };

  const feedbackModules: PassiveModuleV2[] = [];
  const bridgeModules: PassiveModuleV2[] = [];
  const attachmentModules: PassiveModuleV2[] = [];
  for (const mod of filteredModules) {
    const [netA, netB] = mod.ends;
    if (mod.role === "rail-attachment") {
      attachmentModules.push({
        id: mod.id,
        kind: mod.role,
        memberIds: mod.members,
        netA,
        netB,
        isFeedback: false,
      });
      continue;
    }
    const rA = netRank(netA);
    const rB = netRank(netB);
    const isAmpFeedback = coreOnlyDevices.some(
      (d) =>
        isSignalBlock(d, resolver) &&
        devicePins(d, resolver).some(
          (p) =>
            p.role.includes("input") &&
            (logicalRoles.pinNet(d.id, p.name) === netA ||
              logicalRoles.pinNet(d.id, p.name) === netB),
        ) &&
        devicePins(d, resolver).some(
          (p) =>
            p.role.includes("output") &&
            (logicalRoles.pinNet(d.id, p.name) === netA ||
              logicalRoles.pinNet(d.id, p.name) === netB),
        ),
    );
    const isCrossStageFeedback =
      isAmpFeedback ||
      (rA !== undefined && rB !== undefined && Math.abs(rA - rB) >= 0.8);
    const entry: PassiveModuleV2 = {
      id: mod.id,
      kind: mod.role,
      memberIds: mod.members,
      netA,
      netB,
      isFeedback: isCrossStageFeedback,
    };
    if (isCrossStageFeedback) feedbackModules.push(entry);
    else bridgeModules.push(entry);
  }
  const coveredModuleMembers = new Set(
    [...feedbackModules, ...bridgeModules, ...attachmentModules].flatMap(
      (m) => m.memberIds,
    ),
  );
  for (const b of rawStages.bridges) {
    if (
      coveredModuleMembers.has(b.device.id) ||
      lockAndStackIds.has(b.device.id) ||
      forwardBridgeIds.has(b.device.id)
    ) {
      continue;
    }
    const rA = netRank(b.nets[0]);
    const rB = netRank(b.nets[1]);
    const isFb =
      rA !== undefined && rB !== undefined && Math.abs(rA - rB) >= 1.5;
    const entry: PassiveModuleV2 = {
      id: `cap-bridge-${b.device.id}`,
      kind: "two-port-bridge",
      memberIds: [b.device.id],
      netA: b.nets[0],
      netB: b.nets[1],
      isFeedback: isFb,
    };
    if (isFb) feedbackModules.push(entry);
    else bridgeModules.push(entry);
  }

  const potentialRanks = computeTopologicalPotentialRanks(
    nonMarkerDevices,
    resolver,
    logicalRoles,
    effectiveRails,
    passSwitches.ids,
  );

  const topology = deriveElectricalTopologyProjection(cleaned, resolver);
  const nets = new Map<string, CompiledNetV2>();
  const localRailEligible = new Set<string>();
  const crossCoupledPairs: [string, string][] = [];
  for (const s of substructures.structures) {
    if (s.kind !== "cross-coupled-pair") continue;
    const [a, b] = s.members.flatMap((m) => m.instanceIds.slice(0, 1));
    if (a !== undefined && b !== undefined) crossCoupledPairs.push([a, b]);
  }

  const allPins = cleaned.instances.flatMap((inst) =>
    devicePins(inst, resolver)
      .filter(
        (p) =>
          !(isMos(inst.symbolId) && p.name === "B") &&
          isVisibleEndpoint(cleaned, resolver, {
            kind: "terminal",
            instanceId: inst.id,
            pinName: p.name,
          }),
      )
      .map((pin) => ({
        instanceId: inst.id,
        pinName: pin.name,
        role: pin.role,
        netId: topology.endpointToBaseNet.get(
          endpointKey({
            kind: "terminal",
            instanceId: inst.id,
            pinName: pin.name,
          }),
        ),
      })),
  );

  for (const net of cleaned.nets) {
    const terms = allPins
      .filter((p) => p.netId === net.id)
      .map(({ instanceId, pinName, role }) => ({ instanceId, pinName, role }));
    const logicalNetId = topology.logicalNetByBaseNet.get(net.id) ?? net.id;
    const role =
      logicalRoles.byNet.get(logicalNetId) ??
      cleanedRoles.byNet.get(net.id) ??
      "internal";
    const isRail =
      logicalRoles.rails.has(logicalNetId) || cleanedRoles.rails.has(net.id);
    const claim = isRail ? railMarkerClaim(cleaned, net.id) : undefined;
    const hasGroundMarker = terms.some(
      (t) =>
        cleaned.instances.find((i) => i.id === t.instanceId)?.symbolId ===
        "ground",
    );
    const hasVddMarker = terms.some(
      (t) =>
        cleaned.instances.find((i) => i.id === t.instanceId)?.symbolId ===
        "vdd-port",
    );
    const markerSymbolId: "ground" | "vdd-port" | undefined =
      hasGroundMarker || claim?.powerDomain === "ground"
        ? "ground"
        : hasVddMarker || claim?.powerDomain === "vdd"
          ? "vdd-port"
          : undefined;
    const hasPowerClaim = Boolean(claim);
    const canMultiPort =
      terms.length >= 4 &&
      Boolean(
        decoupledSignalPortClusters(cleaned, net.id, terms, cleanedRoles, []),
      );
    const markerCount = new Set(
      terms
        .filter((t) => instances.get(t.instanceId)?.symbolId === markerSymbolId)
        .map((t) => t.instanceId),
    ).size;
    const policy: CompiledNetV2["policy"] =
      isRail && markerSymbolId
        ? hasPowerClaim && markerCount >= 2 && terms.length > markerCount
          ? "local-markers"
          : "rail-trunk"
        : canMultiPort
          ? "local-port-clusters"
          : "wire-tree";
    nets.set(net.id, {
      netId: net.id,
      logicalNetId,
      hasNonDiodeDriver: nonDiodeDrains.has(logicalNetId),
      diodeOnlyDriver:
        anyDrains.has(logicalNetId) && !nonDiodeDrains.has(logicalNetId),
      role,
      isRail,
      terminals: terms,
      policy,
      hasPowerClaim,
      ...(markerSymbolId ? { markerSymbolId } : {}),
    });
  }

  const nonPolarPassiveIds = new Set(
    nonMarkerDevices
      .filter((inst) =>
        nonPolarPassiveV2(inst, devicePins(inst, resolver).length, resolver),
      )
      .map(({ id }) => id),
  );

  const box = enclosingBox(sourceInput, resolver);
  return {
    source: sourceInput,
    presentedSource: source,
    cleaned,
    cleanupEdits,
    freedAnnotations: cleanupResult.freed,
    frozenPinGroups: cleanupResult.frozen,
    roles: cleanedRoles,
    groups,
    instances,
    nets,
    stages,
    sharedStageAxes,
    feedbackModules,
    bridgeModules,
    attachmentModules,
    stacks: allStacks,
    columnAlignmentStacks,
    sourceOnlyNets,
    columnStackPassiveIds,
    mirrorGroups,
    crossCoupledPairs,
    potentialRanks,
    forwardRanks,
    flowPairs: flowPairs.map((pair) =>
      correctedInputs.get(pair.aId)?.includes(pair.bId)
        ? { ...pair, sign: -1 }
        : correctedInputs.get(pair.bId)?.includes(pair.aId)
          ? { ...pair, sign: 1 }
          : pair,
    ),
    feedbackDevices,
    passSwitches,
    nonPolarPassiveIds,
    effectiveRails,
    logicalRoles,
    localRailEligible,
    earlyDiagnostics,
    grid,
    sourceAnchor: integerPoint({ x: box.x, y: box.y }),
  };
}
