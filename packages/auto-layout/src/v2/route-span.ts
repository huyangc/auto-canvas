import { equalJsonValue } from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import {
  checkedDrawing,
  drawingEnergy,
  functionalEnergy,
} from "../drawing-guards.js";
import { draftingGroups } from "../drafting-groups.js";
import { auditRouting } from "../routing-audit.js";
import type { AutoLayoutOptions } from "../types.js";
import { compareEnergyV2 } from "./energy.js";
import type { EmitOutcomeV2 } from "./label-and-emit.js";
import { routeLayoutV2 } from "./pathfinder-router.js";
import {
  pinAlignmentUnitsV2,
  placedAlignmentPinsV2,
  translatePinAlignmentUnitV2,
} from "./placer-pin-alignment.js";
import {
  placementEscapeBoundsV2,
  poseOf,
  rectsOverlap,
  snapToGrid,
} from "./placer-scoring.js";
import type {
  CompiledCircuitIR,
  PlacementCandidateV2,
  RoutedLayoutV2,
  RoutingEnergyV2,
} from "./types.js";

type Axis = "x" | "y";
type Drawing = {
  result: EmitOutcomeV2["result"];
  final: EmitOutcomeV2["finalDocument"];
};

const MAX_UNIT_SHIFTS = 128;

function* moves(
  ir: CompiledCircuitIR,
  seed: PlacementCandidateV2,
  axis: Axis,
  stopped: () => boolean,
) {
  const { grid } = ir;
  const { placements } = seed;
  const bounds = [...placements].flatMap(([id, at]) => {
    const inst = ir.instances.get(id);
    const pose = inst && poseOf(inst, at);
    return pose
      ? [{ id, box: placementEscapeBoundsV2(pose, at.position) }]
      : [];
  });
  if (bounds.length !== placements.size) return;
  // A physical tree only spans its own marker cluster. Don't pull two
  // separate ground symbols together because they share a logical rail.
  const trees = [...ir.nets.values()].flatMap((net) =>
    (seed.localRailClusters?.get(net.netId) ?? [net.terminals]).flatMap(
      (terminals) => {
        if (terminals.length < 2 || terminals.length > 32) return [];
        const pins = placedAlignmentPinsV2(ir, placements, {
          ...net,
          terminals,
        });
        return [{ pins, weight: net.isRail ? 0.35 : 1 }];
      },
    ),
  );
  const proposals: { ids: string[]; delta: number; gain: number }[] = [];
  for (const { ids, movable } of pinAlignmentUnitsV2(ir, seed, axis)) {
    if (stopped()) return;
    if (!movable) continue;
    const group = new Set(ids);
    const moving = bounds.filter((p) => group.has(p.id));
    const stationary = bounds.filter((p) => !group.has(p.id));
    // Include small steps that open a track without changing column order.
    const shifts = new Set([
      -grid,
      grid,
      -2 * grid,
      2 * grid,
      -3 * grid,
      3 * grid,
    ]);
    const terms: ((delta: number) => number)[] = [];
    for (const { pins, weight } of trees) {
      if (stopped()) return;
      const a = pins.filter((p) => group.has(p.id)).map((p) => p[axis]);
      const b = pins.filter((p) => !group.has(p.id)).map((p) => p[axis]);
      if (!a.length || !b.length) continue;
      const start = Math.min(...a),
        end = Math.max(...a),
        lo = Math.min(...b),
        hi = Math.max(...b);
      const span = (delta: number) =>
        Math.max(hi, end + delta) - Math.min(lo, start + delta);
      const old = span(0);
      const aligned = new Set<number>();
      for (const pin of a)
        for (const peer of b) {
          const shift = snapToGrid(peer - pin, grid);
          // Try pin alignment, then leave room for a device on either side.
          for (const steps of [0, -2, 2, -4, 4, -6, 6, -10, 10])
            if (shifts.size < MAX_UNIT_SHIFTS) shifts.add(shift + steps * grid);
          if (shift === peer - pin) aligned.add(shift);
        }
      // Approximate one saved jog by eight grid steps for ordering only.
      terms.push(
        (delta) =>
          weight *
          (old -
            span(delta) +
            8 * grid * (Number(aligned.has(delta)) - Number(aligned.has(0)))),
      );
    }
    if (!terms.length) continue;
    for (const delta of shifts) {
      if (!delta) continue;
      if (stopped()) return;
      const gain = terms.reduce((sum, term) => sum + term(delta), 0);
      // Opening a track may cost one alignment but save a full detour.
      if (gain < 0 && Math.abs(delta) !== grid) continue;
      if (
        moving.some(({ box }) => {
          const at = { ...box, [axis]: box[axis] + delta };
          return stationary.some((other) => rectsOverlap(at, other.box, grid));
        })
      )
        continue;
      proposals.push({ ids, delta, gain });
    }
  }
  proposals.sort(
    (a, b) => b.gain - a.gain || Math.abs(a.delta) - Math.abs(b.delta),
  );
  // Give both nearby tracks and a more distant pin alignment a chance
  // before trying another small adjustment on the same axis.
  const local = proposals.filter((p) => Math.abs(p.delta) <= 9 * grid);
  const distant = proposals.filter((p) => Math.abs(p.delta) > 9 * grid);
  const ordered =
    local[0] && local[0].gain >= 0 && distant[0]
      ? [
          ...[local[0], distant[0]].sort((a, b) => b.gain - a.gain),
          ...local.slice(1),
          ...distant.slice(1),
        ]
      : proposals;
  for (const { ids, delta, gain } of ordered.slice(0, 24)) {
    if (stopped()) return;
    const result = translatePinAlignmentUnitV2(ir, seed, ids, axis, delta);
    if (!result) continue;
    yield result.candidate;
    if (gain < 0) return;
  }
}

// Alternate axes so a broad horizontal fanout cannot starve the row trials.
export function* spanAlternativesV2(
  ir: CompiledCircuitIR,
  seed: PlacementCandidateV2,
  limit: number,
  stopped: () => boolean,
) {
  if (
    limit <= 0 ||
    stopped() ||
    seed.addedMarkers.length ||
    ir.instances.size > 64
  )
    return;
  const queues = [moves(ir, seed, "x", stopped), moves(ir, seed, "y", stopped)];
  let count = 0;
  while (count < limit) {
    let found = false;
    for (const queue of queues) {
      if (stopped() || count === limit) return;
      const next = queue.next();
      if (next.done) continue;
      found = true;
      count++;
      yield next.value;
    }
    if (!found) return;
  }
}

function unchangedDrafting(
  before: Drawing["final"],
  after: Drawing["final"],
  resolver: SymbolResolver,
) {
  if (!before.drafting?.objects.length) return !after.drafting?.objects.length;
  if (
    !equalJsonValue(before.drafting, after.drafting) ||
    auditRouting(after, resolver).draftingProblems.length
  )
    return false;
  const owners = (doc: Drawing["final"]) =>
    draftingGroups(doc, resolver).map(({ objects, owner }) => [
      objects.map((o) => o.id),
      owner?.kind,
      owner?.kind === "instance" ? [owner.id, owner.pinName] : owner?.net,
    ]);
  return equalJsonValue(owners(before), owners(after));
}

export function improveRouteSpanV2(
  ir: CompiledCircuitIR,
  seed: PlacementCandidateV2,
  original: Drawing,
  resolver: SymbolResolver,
  options: AutoLayoutOptions,
  emit: (layout: RoutedLayoutV2) => EmitOutcomeV2 | null,
  finish: (outcome: EmitOutcomeV2) => Drawing,
  stopped: () => boolean,
  onWinner?: (drawing: Drawing) => void,
) {
  const evaluations = options.search?.evaluations ?? 24;
  const deadline = options.search?.deadline;
  const outOfTime = () =>
    stopped() || (deadline !== undefined && Date.now() + 40 >= deadline);
  const doc = ir.source;
  if (
    evaluations < 2 ||
    outOfTime() ||
    doc.constraints.length ||
    doc.layoutGroups.length ||
    doc.drafting?.objects.some((o) => o.locked || o.kind !== "text") ||
    ir.instances.size < 3 ||
    ir.instances.size > 64 ||
    seed.addedMarkers.length
  )
    return original;
  const energy = drawingEnergy(original.final, resolver);
  if (!energy.details.visibleCorners && !energy.details.crossings)
    return original;
  // A span move pays for a full reroute. Keep the leading shift on a
  // sparse drawing. With multiple crossings, try the other axis too
  // before leaving more distant regrouping to the functional search.
  const cap = energy.details.crossings >= 2 ? 2 : 1;
  const limit = Math.min(cap, Math.floor(evaluations / 2));
  return bestRoutedDrawingV2(
    ir,
    spanAlternativesV2(ir, seed, limit, outOfTime),
    original,
    resolver,
    options,
    emit,
    finish,
    stopped,
    onWinner,
    energy,
  );
}

// Compare against the original winner throughout the pool. A single
// bend can be absorbed at a terminal. A longer path with two extra
// corners needs a whole detour removed, so reserve half the usual
// 8% topology window for it unless it already saves a crossing.
function needsRefinement(base: RoutingEnergyV2, preview: RoutingEnergyV2) {
  if (preview.total <= base.total) return true;
  const before = base.details,
    after = preview.details;
  if (
    after.signalCrossings > before.signalCrossings ||
    after.railCrossings > before.railCrossings
  )
    return false;
  if (
    after.crossings >= before.crossings &&
    after.visibleCorners > before.visibleCorners + 1 &&
    after.wireLength > before.wireLength &&
    preview.total > base.total * 1.04
  )
    return false;
  // Total crossings also include exempt cross-coupled intersections.
  return !(
    preview.total > base.total * 1.08 &&
    after.crossings > before.crossings &&
    after.visibleCorners > before.visibleCorners
  );
}

export function bestRoutedDrawingV2(
  ir: CompiledCircuitIR,
  alternatives: Iterable<PlacementCandidateV2>,
  original: Drawing,
  resolver: SymbolResolver,
  options: AutoLayoutOptions,
  emit: (layout: RoutedLayoutV2) => EmitOutcomeV2 | null,
  finish: (outcome: EmitOutcomeV2) => Drawing,
  stopped: () => boolean,
  onWinner?: (drawing: Drawing) => void,
  energy?: RoutingEnergyV2,
  useFunctional = false,
) {
  const deadline = options.search?.deadline;
  const baseFunc = useFunctional
    ? functionalEnergy(original.final, resolver)
    : undefined;
  const baseEnergy =
    baseFunc ?? energy ?? drawingEnergy(original.final, resolver);
  let best = original,
    minimum: RoutingEnergyV2 = baseEnergy;
  for (const alternate of alternatives) {
    if (stopped() || (deadline !== undefined && Date.now() + 40 >= deadline))
      break;
    const routed = routeLayoutV2(ir, alternate, resolver, options);
    if (stopped()) break;
    if (routed.unroutedNets.length) continue;
    const outcome = emit(routed);
    if (!outcome?.gate0.ok || stopped()) continue;
    const preview = baseFunc
      ? functionalEnergy(outcome.finalDocument, resolver)
      : drawingEnergy(outcome.finalDocument, resolver);
    if (stopped()) break;
    if (!needsRefinement(baseEnergy, preview)) continue;
    const drawing = finish(outcome);
    if (stopped()) break;
    let regrouped = 0;
    let regroupedNets: Set<string> | undefined;
    let extraWire = 0;
    let extraCorners = 0;
    let next: RoutingEnergyV2;
    if (baseFunc) {
      const nextFunc = functionalEnergy(drawing.final, resolver);
      next = nextFunc;
      const a = baseFunc.details;
      const b = nextFunc.details;
      const nonExemptCrossDrop = Math.max(
        0,
        a.crossings - b.crossings,
        a.signalCrossings +
          a.railCrossings -
          (b.signalCrossings + b.railCrossings),
      );
      const repairedDefect =
        nonExemptCrossDrop > 0 ||
        b.crowdedCrossings < a.crowdedCrossings ||
        b.brokenStacks < a.brokenStacks ||
        b.misalignedLoads < a.misalignedLoads ||
        b.symmetryViolations < a.symmetryViolations ||
        b.unalignedMirrorGates < a.unalignedMirrorGates ||
        b.motifIntrusions < a.motifIntrusions ||
        b.misalignedDrives < a.misalignedDrives ||
        b.splitDividers < a.splitDividers ||
        b.displacedBridges < a.displacedBridges ||
        b.splitOutputColumns < a.splitOutputColumns ||
        b.reverseControls < a.reverseControls ||
        b.elevatedGroundMarkers < a.elevatedGroundMarkers ||
        b.buriedRailSources < a.buriedRailSources ||
        b.wireStruckLabels < a.wireStruckLabels ||
        b.wireSeparatedLabels < a.wireSeparatedLabels ||
        b.tightGrazedPorts < a.tightGrazedPorts ||
        b.fourWayJunctions < a.fourWayJunctions ||
        b.crowdedJunctions < a.crowdedJunctions ||
        b.offCenterPassives < a.offCenterPassives ||
        b.standaloneRightGates < a.standaloneRightGates ||
        b.tightSymbolWires < a.tightSymbolWires ||
        b.interiorSignalPorts < a.interiorSignalPorts ||
        b.diffPassiveAsymmetry < a.diffPassiveAsymmetry - 1e-6 ||
        b.seriesSeparation < a.seriesSeparation - 1e-6 ||
        b.parallelSeparation < a.parallelSeparation - 1e-6;
      if (repairedDefect) {
        const movedIds = new Set<string>();
        for (const inst of original.final.instances) {
          const p0 = inst.placement;
          const p1 = alternate.placements.get(inst.id);
          if (
            !p0 ||
            !p1 ||
            p0.position.x !== p1.position.x ||
            p0.position.y !== p1.position.y ||
            p0.rotation !== p1.rotation ||
            p0.mirror !== p1.mirror
          ) {
            movedIds.add(inst.id);
          }
        }
        const touchedBaseNets = new Set<string>();
        const touchedLogicalNets = new Set<string>();
        for (const net of ir.nets.values()) {
          if (net.terminals.some((t) => movedIds.has(t.instanceId))) {
            touchedBaseNets.add(net.netId);
            touchedLogicalNets.add(net.logicalNetId);
          }
        }
        for (const net of original.final.nets) {
          const irNet = ir.nets.get(net.id);
          if (
            net.terminals.some((t) => movedIds.has(t.instanceId)) ||
            (irNet && touchedLogicalNets.has(irNet.logicalNetId))
          ) {
            touchedBaseNets.add(net.id);
          }
        }
        regroupedNets = touchedBaseNets;
        regrouped = touchedBaseNets.size;
        extraWire = Math.min(
          36 * ir.grid,
          Math.max(10 * ir.grid, Math.round(a.wireLength * 0.35)),
        );
        const structDrop =
          Math.max(0, a.misalignedLoads - b.misalignedLoads) +
          Math.max(0, a.brokenStacks - b.brokenStacks) +
          Math.max(0, a.symmetryViolations - b.symmetryViolations) +
          Math.max(0, a.motifIntrusions - b.motifIntrusions) +
          Math.max(0, a.displacedBridges - b.displacedBridges) +
          Math.max(0, a.offCenterPassives - b.offCenterPassives) +
          Math.max(0, a.splitDividers - b.splitDividers) +
          Math.max(0, a.splitOutputColumns - b.splitOutputColumns) +
          Math.max(0, a.reverseControls - b.reverseControls) +
          Math.max(0, a.standaloneRightGates - b.standaloneRightGates) +
          Math.max(0, a.elevatedGroundMarkers - b.elevatedGroundMarkers) +
          Math.max(0, a.interiorSignalPorts - b.interiorSignalPorts) +
          Math.ceil(
            Math.max(0, a.diffPassiveAsymmetry - b.diffPassiveAsymmetry - 1e-6),
          );
        const compactBonus = a.wireLength - b.wireLength >= 6 * ir.grid ? 2 : 0;
        extraCorners = 2 * nonExemptCrossDrop + 4 * structDrop + compactBonus;
      }
    } else {
      next = drawingEnergy(drawing.final, resolver);
    }
    if (
      next.total >= minimum.total ||
      compareEnergyV2(next, minimum) >= 0 ||
      next.details.wireLength > baseEnergy.details.wireLength + extraWire ||
      !unchangedDrafting(original.final, drawing.final, resolver)
    )
      continue;
    if (
      !checkedDrawing(
        original.final,
        drawing.final,
        ir.presentedSource,
        resolver,
        stopped,
        "v2-reroute",
        baseFunc
          ? {
              regrouped,
              ...(regroupedNets ? { regroupedNets } : {}),
              extraWire,
              extraCorners,
            }
          : undefined,
      )
    )
      continue;
    best = drawing;
    minimum = next;
    onWinner?.(best);
  }
  return best;
}
