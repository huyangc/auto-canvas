import { parallelPassiveGroupsV2 } from "./motif-passives.js";
import { reflectOrientation, type Point } from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { draftingBounds } from "../geometry.js";
import { compareIds } from "../recognize.js";
import type { AutoLayoutOptions, Placement } from "../types.js";
import {
  deriveEffectiveRails,
  deriveLogicalNetRolesV2,
  isMarkerV2,
} from "./energy-device-roles.js";
import { enclosedSignalPortsV2 } from "./energy-envelope.js";
import {
  countGeometricBendsV2,
  extractRouteGeometryPairs,
} from "./energy-routing.js";
import { countPinDeparturesV2 } from "./energy-wire-cost.js";
import {
  buildMergedNetWires,
  buildSubdividedWireGraph,
  collectNetPairCrossings,
  mergedNetSegments,
  properCrossingHit,
} from "./energy-wire-merge.js";
import { compareEnergyV2, computeEnergyV2, routingEnergyV2 } from "./energy.js";
import { emitAndPolishLayoutV2, type EmitOutcomeV2 } from "./label-and-emit.js";
import type { MarkerAnchorV2 } from "./marker-anchors.js";
import { routeLayoutV2 } from "./pathfinder-router.js";
import { oppositePortSeatV2 } from "./port-perimeter.js";
import {
  findLocalBiasPortSeatV2,
  isLocalBiasOrRepeatedPortV2,
} from "./port-local-bias.js";
import { portPeersV2, pushedOutPortSeatV2 } from "./port-seats.js";
import { portNet } from "./port-topology.js";
import {
  complementaryInverterPairsV2,
  hasAlignedBlockFlowV2,
  isPinAlignmentSignalV2,
  pinAlignmentUnitsV2,
  placedAlignmentPinsV2,
  translatePinAlignmentUnitV2,
} from "./placer-pin-alignment.js";
import {
  perturbation,
  runPinAlignmentMicroShiftV2,
  worldPin,
} from "./post-route-micro-shift.js";
import {
  placementEscapeBoundsV2,
  poseOf,
  snapToGrid,
} from "./placer-scoring.js";
import type {
  CompiledCircuitIR,
  CompiledNetV2,
  EnergyBreakdownV2,
  RoutingEnergyV2,
  PlacementCandidateV2,
  RoutedLayoutV2,
} from "./types.js";

interface EvaluatedLayoutV2<T extends RoutingEnergyV2 = RoutingEnergyV2> {
  routed: RoutedLayoutV2;
  outcome: EmitOutcomeV2;
  energy: T;
}

const pointKey = ({ x, y }: Point) => `${x},${y}`;

function measureTrouble(
  document: EmitOutcomeV2["finalDocument"],
  resolver: SymbolResolver,
  hasCrossings: boolean,
) {
  const pairs = extractRouteGeometryPairs(document, resolver);
  const nets = [...buildMergedNetWires(pairs)].map(([id, wires]) => {
    const nodes = buildSubdividedWireGraph(wires);
    const netPairs = pairs.filter(({ logicalNet }) => logicalNet === id);
    const baseIds = new Set(netPairs.map(({ netId }) => netId));
    const departures = countPinDeparturesV2(
      {
        ...document,
        routes: document.routes.filter(({ netId }) => baseIds.has(netId)),
      },
      resolver,
    );
    return {
      id,
      nodes,
      byPoint: new Map(nodes.map((node) => [pointKey(node.point), node])),
      segments: mergedNetSegments(wires),
      crossings: new Set<string>(),
      crossedNets: new Set<string>(),
      corners:
        countGeometricBendsV2(document, resolver, netPairs) +
        departures.tangential +
        departures.sideways,
    };
  });
  if (hasCrossings) {
    for (const [index, a] of nets.entries()) {
      for (const b of nets.slice(index + 1)) {
        const record = (
          hit: NonNullable<ReturnType<typeof properCrossingHit>>,
        ) => {
          const key = hit.exactKey ?? pointKey(hit.pt);
          a.crossings.add(key);
          b.crossings.add(key);
          a.crossedNets.add(b.id);
          b.crossedNets.add(a.id);
        };
        for (const [a0, a1] of a.segments) {
          for (const [b0, b1] of b.segments) {
            const hit = properCrossingHit(a0, a1, b0, b1);
            if (hit) record(hit);
          }
        }
        collectNetPairCrossings(
          a.nodes,
          a.segments,
          b.nodes,
          b.segments,
          record,
        );
      }
    }
  }
  return new Map(nets.map((net) => [net.id, net]));
}

function branchBends(
  net: ReturnType<typeof measureTrouble> extends Map<string, infer Net>
    ? Net
    : never,
  contact: Point,
  outward: Point,
  terminals: ReadonlySet<string>,
): number {
  const start = net.byPoint.get(pointKey(contact));
  if (!start) return 0;
  let bends = 0;
  for (const first of start.nbrs) {
    let before = start.point;
    let here = first;
    let direction = outward;
    const seen = new Set([pointKey(before)]);
    while (true) {
      const key = pointKey(here);
      const step = { x: here.x - before.x, y: here.y - before.y };
      if (
        direction.x * step.y !== direction.y * step.x ||
        direction.x * step.x + direction.y * step.y < 0
      )
        bends++;
      const node = net.byPoint.get(key);
      if (
        !node ||
        node.nbrs.length !== 2 ||
        terminals.has(key) ||
        seen.has(key)
      )
        break;
      seen.add(key);
      const next = node.nbrs.find(
        (point) => pointKey(point) !== pointKey(before),
      )!;
      direction = step;
      before = here;
      here = next;
    }
  }
  return bends;
}

function crossedColumnPairs(
  ir: CompiledCircuitIR,
  candidate: PlacementCandidateV2,
  trouble: ReturnType<typeof measureTrouble>,
  terminals: ReadonlyMap<string, CompiledNetV2["terminals"]>,
  locked: (id: string) => boolean,
  distance: 1 | 2,
) {
  const netsByDevice = new Map<string, Set<string>>();
  const spans: { left: number; right: number }[] = [];
  for (const [net, pins] of terminals) {
    if (!trouble.get(net)?.crossings.size) continue;
    const xs = pins.flatMap(({ instanceId, pinName }) => {
      const nets = netsByDevice.get(instanceId) ?? new Set<string>();
      nets.add(net);
      netsByDevice.set(instanceId, nets);
      const pin = worldPin(ir, candidate, instanceId, pinName);
      return pin ? [pin.contact.x] : [];
    });
    spans.push({ left: Math.min(...xs), right: Math.max(...xs) });
  }

  const links = [...ir.stacks, ...ir.columnAlignmentStacks];
  const inverters = complementaryInverterPairsV2(ir);
  const clusters = [...(candidate.localRailClusters?.values() ?? [])].flat();
  const pairs = ir.stages.flatMap(({ symmetry, columns }) => {
    const symmetric = new Set(
      symmetry ? [...symmetry.pairs.flat(), ...symmetry.axis] : [],
    );
    const ordered = columns
      .flatMap(({ members }) => {
        if (
          !members.length ||
          members.some((id) => !candidate.placements.has(id))
        )
          return [];
        const boxes = members.map((id) => {
          const at = candidate.placements.get(id)!;
          return placementEscapeBoundsV2(
            poseOf(ir.instances.get(id)!, at)!,
            at.position,
          );
        });
        const left = Math.min(...boxes.map(({ x }) => x));
        const right = Math.max(...boxes.map(({ x, width }) => x + width));
        const band = candidate.bandByInstance?.get(members[0]!) ?? 0;
        const safe =
          members.every(
            (id) => (candidate.bandByInstance?.get(id) ?? 0) === band,
          ) &&
          members.every((id) => !symmetric.has(id) && !locked(id)) &&
          links.every(
            ({ a, b }) => members.includes(a.id) === members.includes(b.id),
          ) &&
          inverters.every(
            ([a, b]) => members.includes(a.id) === members.includes(b.id),
          ) &&
          clusters.every((pins) => {
            const inside = pins.filter(({ instanceId }) =>
              members.includes(instanceId),
            ).length;
            return inside === 0 || inside === pins.length;
          });
        const nets = new Set(
          members.flatMap((id) => [...(netsByDevice.get(id) ?? [])]),
        );
        return [{ members, left, right, safe, nets, band }];
      })
      .sort((a, b) => a.band - b.band || a.left - b.left);
    return ordered.slice(distance).flatMap((b, i) => {
      const a = ordered[i]!;
      if (!a.safe || !b.safe || a.band !== b.band || a.right + ir.grid > b.left)
        return [];
      const directlyCrossed = [...a.nets].some((net) =>
        [...trouble.get(net)!.crossedNets].some((other) => b.nets.has(other)),
      );
      if (distance === 2) {
        const middle = ordered[i + 1]!;
        return (a.nets.size || b.nets.size) &&
          a.right + ir.grid <= middle.left &&
          middle.right + ir.grid <= b.left
          ? [{ a, b, directlyCrossed }]
          : [];
      }
      const spansBoth = spans.some(
        ({ left, right }) =>
          left <= (a.left + a.right) / 2 && right >= (b.left + b.right) / 2,
      );
      return directlyCrossed || spansBoth ? [{ a, b, directlyCrossed }] : [];
    });
  });
  return pairs.sort(
    (a, b) => Number(b.directlyCrossed) - Number(a.directlyCrossed),
  );
}

function runCornerSlides(
  ir: CompiledCircuitIR,
  current: () => EvaluatedLayoutV2,
  resolver: SymbolResolver,
  options: AutoLayoutOptions,
  hasTime: () => boolean,
  tryMove: (candidate: PlacementCandidateV2) => boolean,
) {
  const nets = [...ir.nets.values()].filter((net) =>
    isPinAlignmentSignalV2(ir, net),
  );
  const degrees = new Map<string, Set<string>>();
  for (const net of nets) {
    const ids = new Set(net.terminals.map(({ instanceId }) => instanceId));
    for (const id of ids) {
      const peers = degrees.get(id) ?? new Set<string>();
      for (const peer of ids) if (peer !== id) peers.add(peer);
      degrees.set(id, peers);
    }
  }
  const locked = new Set(options.fixedInstanceIds);
  for (const owner of [...ir.cleaned.layoutGroups, ...ir.cleaned.constraints]) {
    if (owner.locked) owner.objectIds.forEach((id) => locked.add(id));
  }
  const drafting = (ir.cleaned.drafting?.objects ?? []).filter(
    ({ id, locked: isLocked }) => isLocked || locked.has(id),
  );
  const obstacles = drafting.length
    ? draftingBounds(ir.cleaned, resolver)
        .filter(({ id }) => drafting.some((object) => object.id === id))
        .map(({ bounds }) => bounds)
    : [];
  let trouble = measureTrouble(
    current().outcome.finalDocument,
    resolver,
    false,
  );
  const corners = (net: CompiledNetV2) =>
    trouble.get(net.logicalNetId)?.corners ?? 0;
  const ranked = nets
    .filter((net) => corners(net) >= 2)
    .sort((a, b) => corners(b) - corners(a) || compareIds(a.netId, b.netId));
  const getUnits = () =>
    new Map(
      pinAlignmentUnitsV2(ir, current().routed.candidate, "y", locked).flatMap(
        ({ ids, movable }) =>
          movable ? ids.map((id) => [id, ids] as const) : [],
      ),
    );
  let movable = getUnits();
  const xs = new Map(
    [...current().routed.candidate.placements].map(([id, at]) => [
      id,
      at.position.x,
    ]),
  );
  const columns = [
    ...new Set(
      [...xs]
        .filter(([id]) => {
          const kind = ir.instances.get(id)?.kind;
          return kind !== "ground" && kind !== "vdd";
        })
        .map(([, x]) => x),
    ),
  ].sort((a, b) => a - b);
  const columnIndex = new Map(columns.map((x, index) => [x, index]));
  let proposals = 24;
  for (const net of ranked) {
    if (!hasTime() || proposals === 0) break;
    if (corners(net) < 2) continue;
    const candidate = current().routed.candidate;
    const pins = placedAlignmentPinsV2(ir, candidate.placements, net);
    const slides = pins.flatMap((a) => {
      const ids = movable.get(a.id);
      if (!ids) return [];
      const aColumn = columnIndex.get(xs.get(a.id)!);
      return pins.flatMap((b) => {
        const bColumn = columnIndex.get(xs.get(b.id)!);
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        if (
          ids.includes(b.id) ||
          aColumn === undefined ||
          bColumn === undefined ||
          Math.abs(aColumn - bColumn) !== 1 ||
          !dx ||
          (!a.outward.x && !b.outward.x) ||
          dx * a.outward.x < 0 ||
          dx * b.outward.x > 0 ||
          !dy ||
          Math.abs(dy) > 3 * ir.grid ||
          dy % ir.grid !== 0
        )
          return [];
        return [{ a, b, ids, dy }];
      });
    });
    slides.sort(
      (a, b) =>
        degrees.get(a.a.id)!.size - degrees.get(b.a.id)!.size ||
        Math.abs(a.dy) - Math.abs(b.dy) ||
        compareIds(a.a.id, b.a.id) ||
        compareIds(a.b.id, b.b.id) ||
        compareIds(a.a.pinName, b.a.pinName) ||
        compareIds(a.b.pinName, b.b.pinName),
    );
    const tried = new Set<string>();
    for (const { ids, dy } of slides) {
      if (!hasTime() || proposals === 0) break;
      const key = JSON.stringify([ids[0], dy]);
      if (tried.has(key)) continue;
      tried.add(key);
      proposals--;
      const moved = translatePinAlignmentUnitV2(
        ir,
        candidate,
        ids,
        "y",
        dy,
        obstacles,
      );
      if (moved && tryMove(moved.candidate)) {
        trouble = measureTrouble(
          current().outcome.finalDocument,
          resolver,
          false,
        );
        movable = getUnits();
        break;
      }
    }
  }
}

function swapColumns(
  ir: CompiledCircuitIR,
  candidate: PlacementCandidateV2,
  { a, b }: ReturnType<typeof crossedColumnPairs>[number],
) {
  const moves = new Map<string, Placement>();
  // Round inward to keep both columns within their original outer span.
  for (const [column, delta] of [
    [a, Math.floor((b.right - a.right) / ir.grid) * ir.grid],
    [b, Math.ceil((a.left - b.left) / ir.grid) * ir.grid],
  ] as const) {
    for (const id of column.members) {
      const at = candidate.placements.get(id)!;
      moves.set(id, {
        ...at,
        position: { ...at.position, x: at.position.x + delta },
      });
    }
  }
  return perturbation(ir, candidate, moves, [a.members, b.members]);
}

type Refinement<T extends RoutingEnergyV2> = [
  ir: CompiledCircuitIR,
  initial: EvaluatedLayoutV2<T>,
  resolver: SymbolResolver,
  options: AutoLayoutOptions,
  probes?: readonly MarkerAnchorV2[],
  onWinner?: (outcome: EmitOutcomeV2) => void,
];

/** Try a bounded set of edits against the same electrical and energy checks as the finalists. */
export function refineRoutedLayoutV2(
  ...args: Refinement<EnergyBreakdownV2>
): EvaluatedLayoutV2<EnergyBreakdownV2>;
export function refineRoutedLayoutV2(
  ...args: Refinement<RoutingEnergyV2>
): EvaluatedLayoutV2;
export function refineRoutedLayoutV2(
  ir: CompiledCircuitIR,
  initial: EvaluatedLayoutV2,
  resolver: SymbolResolver,
  options: AutoLayoutOptions,
  probes: readonly MarkerAnchorV2[] = [],
  onWinner?: (outcome: EmitOutcomeV2) => void,
): EvaluatedLayoutV2 {
  // Keep the incumbent and every replacement on the same scale. The
  // planner still has a later functional pass. A standalone caller
  // may have supplied a completed drawing with full energy instead.
  const score =
    "splitDividers" in initial.energy.details
      ? computeEnergyV2
      : routingEnergyV2;
  const markers = new Set(
    ir.cleaned.instances
      .filter((inst) => isMarkerV2(inst, resolver))
      .map(({ id }) => id),
  );
  const deviceCount = ir.instances.size - markers.size;
  const trialBudget = Math.min(24, options.search?.evaluations ?? 24);
  let trials = trialBudget;
  const { deadline, signal } = options.search ?? {};
  const stopped = () =>
    signal?.aborted || (deadline !== undefined && Date.now() >= deadline);
  // Leave time for a complete route and edit preview near a caller deadline.
  const hasTime = () =>
    trials > 0 &&
    !signal?.aborted &&
    (deadline === undefined || Date.now() + 40 < deadline);
  if (!initial.outcome.gate0.ok || !hasTime()) return initial;

  const fixed = (id: string) =>
    ir.instances.get(id)?.fixed || options.fixedInstanceIds?.has(id);
  let best = initial;
  const tryMove = (
    candidate: PlacementCandidateV2 | undefined,
    cornerSlide = false,
  ) => {
    if (!candidate || !hasTime()) return false;
    trials--;
    const routed = routeLayoutV2(ir, candidate, resolver, options);
    if (stopped()) return false;
    const outcome = emitAndPolishLayoutV2(
      ir,
      routed,
      resolver,
      options,
      probes,
    );
    if (!outcome?.gate0.ok || stopped()) return false;
    const energy = score(outcome.finalDocument, resolver);
    if (
      stopped() ||
      compareEnergyV2(energy, best.energy) >= 0 ||
      (cornerSlide &&
        (energy.details.visibleCorners >= best.energy.details.visibleCorners ||
          energy.details.potentialInversions >
            best.energy.details.potentialInversions))
    )
      return false;
    best = { routed, outcome, energy };
    onWinner?.(outcome);
    return true;
  };

  const attemptedPorts = new Set<string>();
  while (
    best.energy.details.enclosedSignalPorts > 0 &&
    attemptedPorts.size < 4 &&
    hasTime()
  ) {
    const document = best.outcome.finalDocument;
    const { logicalRoles } = deriveLogicalNetRolesV2(document, resolver);
    const rails = deriveEffectiveRails(document, resolver, logicalRoles);
    const port = enclosedSignalPortsV2(
      document,
      resolver,
      rails,
      extractRouteGeometryPairs(document, resolver),
    ).find(({ id }) => !fixed(id) && !attemptedPorts.has(id));
    if (!port) break;
    attemptedPorts.add(port.id);
    const candidate = best.routed.candidate;
    const seat = pushedOutPortSeatV2(ir, candidate.placements, port);
    if (seat) tryMove(perturbation(ir, candidate, new Map([[port.id, seat]])));
  }

  const legacyLimit =
    ir.instances.size >= 16 &&
    (best.energy.details.crossings >= 2 ||
      best.energy.details.visibleCorners >= 24)
      ? 12
      : 6;
  const legacyTrials = legacyLimit - (trialBudget - trials);
  const microReserve =
    best.energy.details.crossings > 0 ? Math.max(0, legacyTrials) : 0;
  const deferMicroShift =
    ir.instances.size >= 16 && best.energy.details.crossings >= 2;
  const microCap =
    ir.instances.size >= 16 && best.energy.details.visibleCorners >= 24 ? 6 : 4;
  // Keep up to four remaining trials available for corner slides.
  const cornerReserve = best.energy.details.visibleCorners >= 2 ? 4 : 0;
  let microTrials = Math.min(
    microCap,
    Math.max(0, trials - Math.max(microReserve, cornerReserve)),
  );
  if (
    !deferMicroShift &&
    ((deviceCount <= 24 && best.energy.details.visibleCorners >= 4) ||
      (deviceCount <= 40 && best.energy.details.visibleCorners >= 12)) &&
    microTrials > 0 &&
    hasTime()
  ) {
    runPinAlignmentMicroShiftV2(
      ir,
      best.routed.candidate,
      resolver,
      options,
      measureTrouble(best.outcome.finalDocument, resolver, false),
      () => microTrials > 0 && hasTime(),
      (candidate) => {
        microTrials--;
        return tryMove(candidate);
      },
    );
  }
  const savedMicroTrials = deferMicroShift ? microTrials : 0;
  let slideTrials = Math.min(
    8,
    trials,
    Math.max(cornerReserve, trials - microReserve - savedMicroTrials),
  );
  if (slideTrials > 0 && hasTime() && best.energy.details.visibleCorners >= 2) {
    runCornerSlides(
      ir,
      () => best,
      resolver,
      options,
      () => slideTrials > 0 && hasTime(),
      (candidate) => {
        slideTrials--;
        return tryMove(candidate, true);
      },
    );
  }
  // The deferred micro-shift pass can still spend its saved trials later.
  trials = Math.min(trials - savedMicroTrials, legacyTrials);

  const { crossings, visibleCorners } = best.energy.details;
  if (!hasTime() || (crossings === 0 && visibleCorners <= 2 * deviceCount))
    return best;

  let trouble = measureTrouble(
    best.outcome.finalDocument,
    resolver,
    crossings > 0,
  );
  const tryTroubledMove = (candidate: PlacementCandidateV2 | undefined) => {
    if (tryMove(candidate))
      trouble = measureTrouble(
        best.outcome.finalDocument,
        resolver,
        best.energy.details.crossings > 0,
      );
  };
  const crossingCount = (net: string) => trouble.get(net)?.crossings.size ?? 0;
  const symmetryPairs = ir.stages.flatMap(
    ({ symmetry }) => symmetry?.pairs ?? [],
  );
  const symmetryAxis = new Set(
    ir.stages.flatMap(({ symmetry }) => symmetry?.axis ?? []),
  );
  const stacked = [...ir.stacks, ...ir.columnAlignmentStacks].flatMap(
    ({ a, b }) => [a.id, b.id],
  );
  const mirrored = new Set<string>();
  if (crossings >= 2) {
    const devices = [...ir.instances.values()].filter(({ id }) => !fixed(id));
    const ports = devices.flatMap((port) => {
      if (port.kind !== "port") return [];
      const net = portNet(ir, port);
      return net &&
        crossingCount(net.logicalNetId) >= 2 &&
        isLocalBiasOrRepeatedPortV2(ir, port, net)
        ? [{ port, net, count: crossingCount(net.logicalNetId) }]
        : [];
    });
    ports.sort((a, b) => b.count - a.count || compareIds(a.port.id, b.port.id));
    for (const { port, net } of ports.slice(0, 6)) {
      if (!hasTime()) break;
      if (crossingCount(net.logicalNetId) < 2) continue;
      const candidate = best.routed.candidate;
      const peers = portPeersV2(ir, net, candidate.placements);
      const local = findLocalBiasPortSeatV2(
        ir,
        port,
        net,
        peers,
        candidate.placements,
        () => true,
      );
      if (local)
        tryTroubledMove(
          perturbation(
            ir,
            candidate,
            new Map([
              [
                port.id,
                {
                  position: local.pos,
                  rotation: local.pose.rotation,
                  mirror: local.pose.mirror,
                },
              ],
            ]),
          ),
        );
      if (!hasTime() || crossingCount(net.logicalNetId) < 2) continue;
      const current = best.routed.candidate;
      const nearer = oppositePortSeatV2(ir, current.placements, port, true);
      const at = current.placements.get(port.id);
      if (
        nearer &&
        at &&
        (nearer.position.x !== at.position.x ||
          nearer.position.y !== at.position.y ||
          nearer.rotation !== at.rotation ||
          nearer.mirror !== at.mirror)
      )
        tryTroubledMove(
          perturbation(ir, current, new Map([[port.id, nearer]])),
        );
    }

    const transistors = devices.flatMap(({ id, channel }) => {
      const net = channel && ir.logicalRoles.pinNet(id, channel.gate);
      const count = net ? crossingCount(net) : 0;
      return net && count >= 2 ? [{ id, net, count }] : [];
    });
    transistors.sort((a, b) => b.count - a.count || compareIds(a.id, b.id));
    for (const { id, net } of transistors.slice(0, 6)) {
      if (!hasTime()) break;
      if (crossingCount(net) < 2 || mirrored.has(id) || symmetryAxis.has(id))
        continue;
      const ids = symmetryPairs.find((pair) => pair.includes(id)) ?? [id];
      if (ids.some(fixed)) continue;
      const candidate = best.routed.candidate;
      const moves = new Map<string, Placement>();
      for (const member of ids) {
        const inst = ir.instances.get(member)!;
        const at = candidate.placements.get(member);
        if (!at) break;
        const orientation = reflectOrientation(at, "left-right");
        const pose = inst.poses.find(
          ({ rotation, mirror }) =>
            rotation === orientation.rotation && mirror === orientation.mirror,
        );
        const oldPose = poseOf(inst, at);
        if (
          !pose ||
          (stacked.includes(member) &&
            inst.conductingChannel?.some(
              (pin) =>
                pose.pinOffsets.get(pin)?.contact.x !==
                oldPose?.pinOffsets.get(pin)?.contact.x,
            ))
        )
          break;
        moves.set(member, { ...at, ...orientation });
      }
      if (moves.size !== ids.length) continue;
      ids.forEach((member) => mirrored.add(member));
      tryTroubledMove(perturbation(ir, candidate, moves));
    }
  }
  if (ir.instances.size > 60 || !hasTime()) return best;

  const parallelPassives = new Set([
    ...parallelPassiveGroupsV2(ir).flat(),
    ...ir.stages.flatMap(({ columns }) =>
      columns.flatMap(({ members, parallelPassives }) =>
        parallelPassives ? members : [],
      ),
    ),
  ]);
  const rigid = new Set([
    ...parallelPassives,
    ...stacked,
    ...complementaryInverterPairsV2(ir).flatMap((pair) =>
      pair.map(({ id }) => id),
    ),
    ...ir.stages.flatMap(({ symmetry }) =>
      symmetry ? [...symmetry.pairs.flat(), ...symmetry.axis] : [],
    ),
    ...(best.routed.candidate.alignedStageRowIds ?? []),
    ...[...(best.routed.candidate.localRailClusters?.values() ?? [])].flatMap(
      (clusters) =>
        clusters.flatMap((pins) => pins.map(({ instanceId }) => instanceId)),
    ),
  ]);
  const canTranslate = (id: string) =>
    !fixed(id) &&
    !markers.has(id) &&
    !rigid.has(id) &&
    !hasAlignedBlockFlowV2(ir, best.routed.candidate.placements, id);
  const logicalTerminals = new Map<string, CompiledNetV2["terminals"]>();
  for (const net of ir.nets.values()) {
    const pins = logicalTerminals.get(net.logicalNetId) ?? [];
    pins.push(...net.terminals);
    logicalTerminals.set(net.logicalNetId, pins);
  }
  const severity = new Map<string, number>();
  for (const [netId, pins] of logicalTerminals) {
    const net = trouble.get(netId);
    if (!net) continue;
    for (const id of new Set(pins.map(({ instanceId }) => instanceId))) {
      severity.set(
        id,
        (severity.get(id) ?? 0) + 4 * net.crossings.size + net.corners,
      );
    }
  }
  const devices = [...severity]
    .filter(([id, score]) => score > 0 && !fixed(id) && !markers.has(id))
    .sort(([a, scoreA], [b, scoreB]) => scoreB - scoreA || compareIds(a, b))
    .slice(0, ir.instances.size >= 16 ? 8 : 4);

  if (crossings > 0) {
    const ports = [...ir.instances.values()]
      .flatMap((port) => {
        if (port.kind !== "port" || fixed(port.id)) return [];
        const netId = portNet(ir, port)?.logicalNetId;
        const count = netId ? (trouble.get(netId)?.crossings.size ?? 0) : 0;
        return netId && count ? [{ port, netId, count }] : [];
      })
      .sort((a, b) => b.count - a.count || compareIds(a.port.id, b.port.id))
      .slice(0, 4);
    for (const { port, netId } of ports) {
      if (!hasTime() || best.energy.details.crossings === 0) break;
      if (!trouble.get(netId)?.crossings.size) continue;
      const candidate = best.routed.candidate;
      const seat = oppositePortSeatV2(ir, candidate.placements, port);
      if (seat)
        tryTroubledMove(
          perturbation(ir, candidate, new Map([[port.id, seat]])),
        );
    }
  }

  const attempted = new Map<string[], Set<string[]>>();
  for (const distance of [1, 2] as const) {
    const limit = distance === 1 ? 4 : 3;
    for (
      let swap = 0;
      swap < limit && best.energy.details.crossings >= distance && hasTime();
      swap++
    ) {
      const candidate = best.routed.candidate;
      const pair = crossedColumnPairs(
        ir,
        candidate,
        trouble,
        logicalTerminals,
        (id) => Boolean(fixed(id)) || markers.has(id),
        distance,
      ).find(
        ({ a, b }) =>
          !attempted.get(a.members)?.has(b.members) &&
          !attempted.get(b.members)?.has(a.members),
      );
      if (!pair) break;
      const peers = attempted.get(pair.a.members) ?? new Set<string[]>();
      peers.add(pair.b.members);
      attempted.set(pair.a.members, peers);
      tryTroubledMove(swapColumns(ir, candidate, pair));
    }
  }

  if (best.energy.details.railCrossings > 0 && hasTime()) {
    const railDevices = new Map<
      string,
      { count: number; direction: -1 | 1; net: string }
    >();
    for (const {
      netId,
      logicalNetId,
      isRail,
      role,
      terminals,
    } of ir.nets.values()) {
      if (!isRail) continue;
      const count = trouble.get(logicalNetId)?.crossings.size ?? 0;
      const rail = ir.effectiveRails.get(netId) ?? role;
      if (!count || (rail !== "supply" && rail !== "ground")) continue;
      for (const { instanceId: id } of terminals) {
        if (
          count > (railDevices.get(id)?.count ?? 0) &&
          ir.instances.get(id)?.kind !== "port" &&
          canTranslate(id)
        ) {
          railDevices.set(id, {
            count,
            direction: rail === "supply" ? -1 : 1,
            net: logicalNetId,
          });
        }
      }
    }
    const targets = [...railDevices]
      .sort(([a, x], [b, y]) => y.count - x.count || compareIds(a, b))
      .slice(0, 3);
    for (const [id, { direction, net }] of targets) {
      if (!hasTime() || best.energy.details.railCrossings === 0) break;
      if (!trouble.get(net)?.crossings.size) continue;
      const candidate = best.routed.candidate;
      const at = candidate.placements.get(id);
      if (!at) continue;
      for (const steps of [2, 4]) {
        if (!hasTime()) break;
        const move = {
          ...at,
          position: {
            ...at.position,
            y: at.position.y + direction * steps * ir.grid,
          },
        };
        const before = best;
        tryTroubledMove(perturbation(ir, candidate, new Map([[id, move]])));
        if (best !== before) break;
      }
    }
  }

  for (const [id] of devices) {
    if (!hasTime()) break;
    const inst = ir.instances.get(id)!;
    const candidate = best.routed.candidate;
    const at = candidate.placements.get(id);
    if (!at) continue;
    const pose = poseOf(inst, at)!;
    const flipped = { ...at, ...reflectOrientation(at, "left-right") };
    const mirror = inst.poses.find(
      ({ rotation, mirror }) =>
        rotation === flipped.rotation && mirror === flipped.mirror,
    );
    if (
      mirror &&
      !mirrored.has(id) &&
      !symmetryPairs.some((pair) => pair.includes(id)) &&
      !parallelPassives.has(id) &&
      (inst.channel || pose.pinOffsets.size === 2) &&
      (!rigid.has(id) ||
        !inst.conductingChannel ||
        inst.conductingChannel.every(
          (name) =>
            mirror.pinOffsets.get(name)?.contact.x ===
            pose.pinOffsets.get(name)?.contact.x,
        ))
    ) {
      tryTroubledMove(perturbation(ir, candidate, new Map([[id, flipped]])));
    }
    if (
      hasTime() &&
      inst.kind === "passive" &&
      !rigid.has(id) &&
      !symmetryPairs.some((pair) => pair.includes(id)) &&
      [...pose.pinOffsets.values()].filter((p) => p.visible).length === 2
    ) {
      const currentAfterFlip = best.routed.candidate;
      const curAt = currentAfterFlip.placements.get(id);
      if (curAt) {
        const altRot = (curAt.rotation + 90) % 180;
        const rotatedPose = inst.poses.find(
          ({ rotation, mirror }) => rotation === altRot && mirror === "none",
        );
        if (rotatedPose) {
          tryTroubledMove(
            perturbation(
              ir,
              currentAfterFlip,
              new Map([
                [
                  id,
                  {
                    ...curAt,
                    rotation: rotatedPose.rotation,
                    mirror: rotatedPose.mirror,
                  },
                ],
              ]),
            ),
          );
        }
      }
    }
    if (!canTranslate(id)) {
      if (hasTime() && ir.instances.size >= 16) {
        const currentCol = best.routed.candidate;
        const stage = ir.stages.find(
          (s) => !s.symmetry && s.memberIds.includes(id),
        );
        const col = stage?.columns.find((c) => c.members.includes(id));
        const colIds = col?.members.filter((m) => currentCol.placements.has(m));
        if (
          colIds &&
          colIds.length >= 2 &&
          colIds.every(
            (m) =>
              !fixed(m) &&
              !markers.has(m) &&
              !parallelPassives.has(m) &&
              !hasAlignedBlockFlowV2(ir, currentCol.placements, m),
          )
        ) {
          const colSet = new Set(colIds);
          const colDeltas: { delta: number; weight: number }[] = [];
          for (const [netId, pins] of logicalTerminals) {
            const net = trouble.get(netId);
            if (!net || net.corners < 2) continue;
            const inside = pins.filter((p) => colSet.has(p.instanceId));
            const outside = pins.filter((p) => !colSet.has(p.instanceId));
            if (!inside.length || !outside.length) continue;
            for (const a of inside) {
              const pa = worldPin(ir, currentCol, a.instanceId, a.pinName);
              if (!pa) continue;
              for (const b of outside) {
                const pb = worldPin(ir, currentCol, b.instanceId, b.pinName);
                if (!pb) continue;
                const dy = snapToGrid(pb.contact.y - pa.contact.y, ir.grid);
                if (dy !== 0 && Math.abs(dy) <= 8 * ir.grid) {
                  colDeltas.push({ delta: dy, weight: net.corners });
                }
              }
            }
          }
          if (colDeltas.length) {
            const byDelta = new Map<number, number>();
            for (const { delta, weight } of colDeltas) {
              byDelta.set(delta, (byDelta.get(delta) ?? 0) + weight);
            }
            const topDelta = [...byDelta.entries()].sort(
              (a, b) => b[1] - a[1] || Math.abs(a[0]) - Math.abs(b[0]),
            )[0]?.[0];
            if (topDelta) {
              const colMoves = new Map(
                colIds.map((m) => {
                  const p = currentCol.placements.get(m)!;
                  return [
                    m,
                    {
                      ...p,
                      position: { ...p.position, y: p.position.y + topDelta },
                    },
                  ] as const;
                }),
              );
              tryTroubledMove(perturbation(ir, currentCol, colMoves, [colIds]));
            }
          }
        }
      }
      continue;
    }
    if (!hasTime()) continue;

    const current = best.routed.candidate;
    const position = current.placements.get(id)!;
    const alignments = [...logicalTerminals]
      .flatMap(([netId, pins]) => {
        const net = trouble.get(netId);
        if (!net || !pins.some(({ instanceId }) => instanceId === id))
          return [];
        const located = pins.flatMap(({ instanceId, pinName }) => {
          const pin = worldPin(ir, current, instanceId, pinName);
          return pin ? [{ ...pin, instanceId }] : [];
        });
        const terminals = new Set(
          located.map(({ contact }) => pointKey(contact)),
        );
        return located
          .filter(({ instanceId }) => instanceId === id)
          .flatMap((own) =>
            located
              .filter(({ instanceId }) => instanceId !== id)
              .map(({ contact }) => ({
                bends: branchBends(net, own.contact, own.outward, terminals),
                netCorners: net.corners,
                delta: contact.y - own.contact.y,
                distance:
                  Math.abs(contact.x - own.contact.x) +
                  Math.abs(contact.y - own.contact.y),
              })),
          );
      })
      .filter(
        ({ delta }) =>
          delta !== 0 &&
          snapToGrid(position.position.y + delta, ir.grid) ===
            position.position.y + delta,
      );
    alignments.sort(
      (a, b) =>
        b.bends - a.bends ||
        b.netCorners - a.netCorners ||
        a.distance - b.distance,
    );

    let trial: PlacementCandidateV2 | undefined;
    for (const { delta } of alignments) {
      trial = perturbation(
        ir,
        current,
        new Map([
          [
            id,
            {
              ...position,
              position: {
                ...position.position,
                y: position.position.y + delta,
              },
            },
          ],
        ]),
      );
      if (trial) break;
    }
    if (!trial) {
      const stage = ir.stages.find(({ memberIds }) => memberIds.includes(id));
      const sameClass =
        stage?.memberIds
          .filter((peer) => {
            const other = ir.instances.get(peer)!;
            return (
              current.placements.has(peer) &&
              (other.deviceClass ?? other.kind) ===
                (inst.deviceClass ?? inst.kind)
            );
          })
          .sort((a, b) => {
            const pa = current.placements.get(a)!.position;
            const pb = current.placements.get(b)!.position;
            return pa.x - pb.x || pa.y - pb.y || compareIds(a, b);
          }) ?? [];
      const index = sameClass.indexOf(id);
      for (const peer of [sameClass[index + 1], sameClass[index - 1]]) {
        if (!peer || !canTranslate(peer)) continue;
        const other = current.placements.get(peer)!;
        trial = perturbation(
          ir,
          current,
          new Map([
            [id, { ...position, position: other.position }],
            [peer, { ...other, position: position.position }],
          ]),
        );
        if (trial) break;
      }
    }
    const beforeMove = best;
    tryTroubledMove(trial);
    if (best === beforeMove && hasTime() && ir.instances.size >= 16) {
      const curX = best.routed.candidate;
      const posX = curX.placements.get(id);
      if (posX) {
        const xTargets: { delta: number; weight: number }[] = [];
        for (const [netId, pins] of logicalTerminals) {
          const net = trouble.get(netId);
          if (!net || !pins.some(({ instanceId }) => instanceId === id))
            continue;
          const ownPins = pins
            .filter(({ instanceId }) => instanceId === id)
            .flatMap(({ pinName }) => worldPin(ir, curX, id, pinName) ?? []);
          const peerPins = pins
            .filter(({ instanceId }) => instanceId !== id)
            .flatMap(
              ({ instanceId, pinName }) =>
                worldPin(ir, curX, instanceId, pinName) ?? [],
            );
          for (const own of ownPins) {
            for (const peer of peerPins) {
              const dx = snapToGrid(peer.contact.x - own.contact.x, ir.grid);
              if (dx !== 0 && Math.abs(dx) <= 12 * ir.grid) {
                xTargets.push({
                  delta: dx,
                  weight: 4 * net.crossings.size + net.corners,
                });
              }
            }
          }
        }
        xTargets.sort(
          (a, b) =>
            b.weight - a.weight || Math.abs(a.delta) - Math.abs(b.delta),
        );
        for (const { delta } of xTargets.slice(0, 2)) {
          if (!hasTime()) break;
          const xTrial = perturbation(
            ir,
            curX,
            new Map([
              [
                id,
                {
                  ...posX,
                  position: { ...posX.position, x: posX.position.x + delta },
                },
              ],
            ]),
          );
          if (xTrial) {
            tryTroubledMove(xTrial);
            if (best !== beforeMove) break;
          }
        }
      }
    }
  }
  if (
    deferMicroShift &&
    savedMicroTrials > 0 &&
    ((deviceCount <= 24 && best.energy.details.visibleCorners >= 4) ||
      (deviceCount <= 40 && best.energy.details.visibleCorners >= 12)) &&
    !stopped()
  ) {
    let postMicro = savedMicroTrials;
    trials = Math.max(trials, postMicro);
    runPinAlignmentMicroShiftV2(
      ir,
      best.routed.candidate,
      resolver,
      options,
      measureTrouble(best.outcome.finalDocument, resolver, false),
      () => postMicro > 0 && hasTime(),
      (candidate) => {
        postMicro--;
        return tryMove(candidate);
      },
    );
  }
  return best;
}
