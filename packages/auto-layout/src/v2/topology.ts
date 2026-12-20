import type { BranchPaths } from "./intent-spacing.js";
import { branchChoices } from "./intent-choices.js";
import { keepLocalStubs } from "./intent-stubs.js";
import type { Tracks } from "./intent-tracks.js";
import type { Columns } from "./intent-columns.js";
import { returningParts } from "./intent-branches.js";
import { tightenBranches } from "./functional-spacing.js";
import { functionalRelations, feedbackLimit } from "./functional-relations.js";
import type { SchematicDocument } from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import {
  checkedDrawing,
  drawingEnergy,
  functionalEnergy,
  preferOriginalDrawing,
} from "../drawing-guards.js";
import type { AutoLayoutOptions } from "../types.js";
import { compareEnergyV2 } from "./energy.js";
import type { EmitOutcomeV2 } from "./label-and-emit.js";
import { type Drawing, clearCaptions } from "./topology-captions.js";
import { preserveNotes } from "./topology-notes.js";
import { type SearchMode, signalCost, spanCost } from "./topology-cost.js";
import { constraints } from "./topology-constraints.js";
import { placementSignatureV2 } from "./placer-small-exact.js";
import {
  comparable,
  feedback,
  type Graph,
  canSearchTopology,
  guideGraph,
  supported,
  largeLayout,
} from "./topology-graph.js";
import {
  initialLayouts,
  type BranchGoal,
  type LayoutSearch,
} from "./topology-search.js";
import type {
  CompiledCircuitIR,
  CompiledNetV2,
  RoutedLayoutV2,
} from "./types.js";

type Projection = RoutedLayoutV2 & { sharedTrack?: true };

function eligible(
  ir: CompiledCircuitIR,
  layout: RoutedLayoutV2,
  options: AutoLayoutOptions,
) {
  return (
    canSearchTopology(ir, options) &&
    !layout.candidate.addedMarkers.length &&
    !layout.unroutedNets.length &&
    supported(layout.routes, ir.grid)
  );
}

// Run before the first edit. With a deadline, defer all optional work
// until the normal planner has a usable drawing. A long return can
// justify a different placement even when the guide has no crossings.
export function prepareTopologyV2(
  ir: CompiledCircuitIR,
  layouts: readonly RoutedLayoutV2[],
  resolver: SymbolResolver,
  options: AutoLayoutOptions,
  stop: () => boolean,
): Projection[] {
  const [root] = layouts;
  if (
    !root ||
    options.search?.deadline !== undefined ||
    stop() ||
    !eligible(ir, root, options)
  )
    return [];
  const guides = [root];
  const cost = (t: RoutedLayoutV2) => routeCost(t, ir.grid);
  const needsChannel = root.bends > 0 || root.crossings > 0;
  if (needsChannel && (options.search?.evaluations ?? 24) >= 4) {
    const others = layouts
      .slice(1)
      .filter(
        (t) => t.crossings <= root.crossings + 1 && eligible(ir, t, options),
      );
    others.sort((a, b) => cost(a) - cost(b) || a.routedEnergy - b.routedEnergy);
    const seen = new Set([placementSignatureV2(root.candidate)]);
    for (const other of others) {
      if (stop() || guides.length >= 3) break;
      const key = placementSignatureV2(other.candidate);
      if (seen.has(key)) continue;
      seen.add(key);
      guides.push(other);
    }
  }
  const prepared: Projection[] = [];
  for (const guide of guides) {
    if (stop()) break;
    const next = project(ir, guide, resolver, options, stop);
    if (next) prepared.push(next);
  }
  if (root.bends && (options.search?.evaluations ?? 24) >= 4 && !stop()) {
    const compact = project(ir, root, resolver, options, stop, "compact");
    if (compact) prepared.push(compact);
  }
  // Start the wider two-sided moves from the simplest provisional
  // geometry. An earlier alignment can open a track, but it may also
  // have made an avoidable detour. Keep the original in the comparison.
  if (!stop() && needsChannel) {
    const start = prepared.reduce((a, b) => (cost(a) <= cost(b) ? a : b), root);
    const wide = project(ir, start, resolver, options, stop, "explore");
    if (wide) prepared.push({ ...wide, sharedTrack: true });
  }
  return prepared;
}

function project(
  ir: CompiledCircuitIR,
  guide: RoutedLayoutV2,
  resolver: SymbolResolver,
  options: AutoLayoutOptions,
  stop: () => boolean,
  mode: SearchMode = "align",
) {
  const graph = guideGraph(ir, guide);
  if (!graph) return;
  const search = initialLayouts(
    ir,
    graph,
    guide.candidate,
    resolver,
    stop,
    undefined,
    mode,
  );
  const first = search.next();
  if (first.done) return;
  let tentative = first.value;
  // An early projection can open a second alignment. Keep a complete
  // layout at every step and never trade extra crossings for fewer bends.
  if (
    (options.search?.evaluations ?? 24) >= 4 &&
    tentative.bends < guide.bends &&
    tentative.crossings <= guide.crossings
  ) {
    for (let i = 0; i < 2 && !stop(); i++) {
      const next = search.next(true);
      if (
        next.done ||
        next.value.bends > tentative.bends ||
        next.value.crossings > tentative.crossings
      )
        break;
      tentative = next.value;
    }
  }
  return stop() ? undefined : tentative;
}

function routeCost(layout: RoutedLayoutV2, grid: number) {
  return (
    layout.crossings * signalCost +
    layout.bends +
    (layout.wireLength / grid) * spanCost
  );
}

type SupplyGroups = RoutedLayoutV2["candidate"]["localRailClusters"];

// Independent placements can share the same physical supply trees.
// Keep the base net and every pin in its own tree. Group, pin and map
// iteration order do not affect electrical membership.
export function sameSupplyGroups(a: SupplyGroups, b: SupplyGroups) {
  if (a === b) return true;
  if ((a?.size ?? 0) !== (b?.size ?? 0)) return false;
  if (!a?.size) return true;
  const key = (pins: CompiledNetV2["terminals"]) =>
    JSON.stringify(
      pins
        .map(({ instanceId, pinName }) => JSON.stringify([instanceId, pinName]))
        .sort(),
    );
  for (const [net, groups] of a) {
    const other = b?.get(net);
    if (!other || other.length !== groups.length) return false;
    const right = other.map(key).sort();
    if (
      groups
        .map(key)
        .sort()
        .some((s, i) => s !== right[i])
    )
      return false;
  }
  return true;
}

// Alignment can open a channel or remove a useful orientation. Keep the
// raw route as the first start and add at most one aligned start before
// emission. Both have to beat the completed drawing.
export function prepareBranchesV2(
  ir: CompiledCircuitIR,
  guide: RoutedLayoutV2 | undefined,
  resolver: SymbolResolver,
  options: AutoLayoutOptions,
  stop: () => boolean,
  prepared: readonly RoutedLayoutV2[] = [],
) {
  if (
    !guide ||
    options.search?.deadline !== undefined ||
    ir.instances.size >= largeLayout ||
    (!guide.bends && !guide.crossings) ||
    stop() ||
    !eligible(ir, guide, options)
  )
    return;
  const starts = [guide];
  // Try one placement already aligned by the normal projections. Require
  // a distinct pose and the same physical supply grouping as the guide.
  const key = placementSignatureV2(guide.candidate);
  let bestGuide = guide;
  for (const start of prepared) {
    if (stop()) return;
    if (
      routeCost(start, ir.grid) < routeCost(bestGuide, ir.grid) &&
      sameSupplyGroups(
        start.candidate.localRailClusters,
        guide.candidate.localRailClusters,
      ) &&
      placementSignatureV2(start.candidate) !== key &&
      eligible(ir, start, options)
    )
      bestGuide = start;
  }
  if (bestGuide !== guide) starts.push(bestGuide);
  const proposals: RoutedLayoutV2[] = [];
  for (const start of starts) {
    if (stop()) return;
    const layout = branchPlacement(ir, start, resolver, stop);
    if (layout) proposals.push(layout);
  }
  return !stop() && proposals.length ? proposals : undefined;
}

function branchPlacement(
  ir: CompiledCircuitIR,
  guide: RoutedLayoutV2,
  resolver: SymbolResolver,
  stop: () => boolean,
) {
  const graph = guideGraph(ir, guide);
  if (!graph || stop()) return;
  const related = functionalRelations(ir, graph, resolver, stop, "guide");
  if (!related || stop()) return;
  const offers = initialLayouts(
    ir,
    graph,
    guide.candidate,
    resolver,
    stop,
    undefined,
    { goal: "branches", related },
  );
  let trial = offers.next();
  let best: RoutedLayoutV2 | undefined;
  let retries = 4;
  while (!trial.done && !stop()) {
    const next = trial.value;
    const previous = best ?? guide;
    if (next.crossings > previous.crossings || next.bends > previous.bends) {
      // Assembly can lose a cross-coupled exemption despite equal raw
      // crossings. Split a rejected opening batch from the same guide.
      if (best || !retries) break;
      retries--;
      trial = offers.next(false);
      continue;
    }
    best = next;
    trial = offers.next(true);
  }
  return stop() ? undefined : best;
}

// This final pass translates an already selected edit sequence. Keep it
// separate from the topology chooser, which must return exactly one of
// the accepted emissions or its original drawing. A timed plan reserves
// the end of its budget for delivery.
export function finishBranchSpacingV2(
  ir: CompiledCircuitIR,
  guide: RoutedLayoutV2,
  selected: Drawing,
  resolver: SymbolResolver,
  options: AutoLayoutOptions,
  stop: () => boolean,
) {
  if (
    options.search?.deadline !== undefined ||
    stop() ||
    !eligible(ir, guide, options) ||
    !comparable(selected.final)
  )
    return selected;
  const compact = tightenBranches(
    ir,
    selected,
    guide.candidate,
    resolver,
    stop,
  );
  return compact && !stop() ? compact : selected;
}

type SearchContext = {
  refined: boolean;
  captionAttempts: number;
  repairs: number;
  ir: CompiledCircuitIR;
  guide: RoutedLayoutV2;
  resolver: SymbolResolver;
  emit: (layout: RoutedLayoutV2, stop: () => boolean) => EmitOutcomeV2 | null;
  finish: (emitted: EmitOutcomeV2, stop: () => boolean) => Drawing;
  stop: () => boolean;
  onWinner: ((drawing: Drawing) => void) | undefined;
};

export function topologyLayoutsV2(
  ir: CompiledCircuitIR,
  guide: RoutedLayoutV2,
  prepared: readonly Projection[],
  original: Drawing,
  resolver: SymbolResolver,
  options: AutoLayoutOptions,
  emit: (layout: RoutedLayoutV2, stop: () => boolean) => EmitOutcomeV2 | null,
  finish: (emitted: EmitOutcomeV2, stop: () => boolean) => Drawing,
  stopped: () => boolean,
  onWinner?: (drawing: Drawing) => void,
  earlyBranches: readonly RoutedLayoutV2[] = [],
  onOrdinary?: (drawing: Drawing) => void,
) {
  const { evaluations = 24, deadline } = options.search ?? {};
  // A helper may have returned a partial result on interruption. Never
  // resume the trial, even if a later wall-clock reading moves backwards.
  let interrupted = false;
  const stop = () => {
    interrupted ||=
      stopped() || (deadline !== undefined && Date.now() + 100 >= deadline);
    return interrupted;
  };
  if (stop() || !eligible(ir, guide, options) || !comparable(original.final))
    return original;
  const context = {
    ir,
    guide,
    resolver,
    emit,
    finish,
    stop,
    onWinner,
    refined: false,
    captionAttempts: 0,
    repairs: 0,
  };
  const prior = searchLayouts(
    context,
    original,
    evaluations,
    prepared,
    "ordinary",
  );
  if (stop() || !comparable(prior.final)) return prior;
  onOrdinary?.(prior);
  // Start a fresh comparison against the actual winner, including
  // its physical rail membership, caption owners and pin alignments.
  return searchLayouts(context, prior, evaluations, earlyBranches, "branches");
}

export function prepareIntentV2(
  ir: CompiledCircuitIR,
  guide: RoutedLayoutV2 | undefined,
  resolver: SymbolResolver,
  options: AutoLayoutOptions,
  stop: () => boolean,
  columns: Columns,
  tracks: Tracks = [],
  paths: BranchPaths = [],
) {
  const layouts: RoutedLayoutV2[] = [];
  const result = {
    columns,
    layouts,
    ...(tracks.length ? { tracks } : {}),
    ...(paths.length ? { paths } : {}),
  };
  if (
    !columns.length ||
    !guide ||
    options.search?.deadline !== undefined ||
    stop() ||
    !eligible(ir, guide, options)
  )
    return result;
  const graph = guideGraph(ir, guide);
  if (!graph || stop()) return result;
  const related = functionalRelations(ir, graph, resolver, stop, "intent");
  if (!related || stop()) return result;
  const trial = initialLayouts(
    ir,
    graph,
    guide.candidate,
    resolver,
    stop,
    undefined,
    { goal: "column", columns, related },
  ).next();
  if (!trial.done && !stop()) layouts.push(trial.value);
  return result;
}

export function finishIntentV2(
  ir: CompiledCircuitIR,
  guide: RoutedLayoutV2,
  prepared: ReturnType<typeof prepareIntentV2>,
  original: Drawing,
  resolver: SymbolResolver,
  options: AutoLayoutOptions,
  emit: SearchContext["emit"],
  finish: SearchContext["finish"],
  stop: () => boolean,
  onWinner?: (drawing: Drawing) => void,
  ordinary?: Drawing,
) {
  if (
    options.search?.deadline !== undefined ||
    stop() ||
    !eligible(ir, guide, options) ||
    !comparable(original.final)
  )
    return original;
  const context: SearchContext = {
    ir,
    guide,
    resolver,
    emit,
    finish,
    stop,
    onWinner,
    refined: false,
    repairs: 0,
    captionAttempts: 0,
  };
  const evaluations = options.search?.evaluations ?? 24;
  const winner = searchLayouts(
    context,
    original,
    evaluations,
    prepared.layouts,
    { columns: prepared.columns },
  );
  const prior = restoreEarlier(context, winner, ordinary);
  if (stop() || !comparable(prior.final)) return prior;
  return searchLayouts(context, prior, evaluations, [], {
    // Physical supplies can have bent leads even on a circuit with no
    // eligible signal track, such as loads between power and ground.
    tracks: prepared.tracks ?? [],
    paths: prepared.paths ?? [],
  });
}

function restoreEarlier(
  context: SearchContext,
  winner: Drawing,
  ordinary?: Drawing,
) {
  const { ir, guide, resolver, stop } = context;
  // The fully verified layout from before joint placement can still
  // be the clearest choice. Only reconsider it for wire-only savings.
  if (!ordinary || ordinary === winner || stop()) return winner;
  const prior = drawingEnergy(ordinary.final, resolver).details;
  if (stop()) return winner;
  const result = functionalEnergy(winner.final, resolver);
  if (
    prior.crossings !== result.details.crossings ||
    prior.visibleCorners !== result.details.visibleCorners ||
    prior.wireLength <= result.details.wireLength ||
    stop()
  )
    return winner;
  const previous = functionalEnergy(ordinary.final, resolver);
  if (stop() || !preferOriginalDrawing(previous, result)) return winner;
  // Moving a crossing away from one junction can move it onto a
  // different feedback loop. Check the actual two drawings again,
  // using the current winner as the baseline for every local limit.
  const seed = guide.candidate;
  const current = feedback(ir, seed, winner.final, resolver, stop);
  if (!current || stop()) return winner;
  const earlier = feedback(ir, seed, ordinary.final, resolver, stop);
  if (!earlier || stop()) return winner;
  const keep = feedbackLimit(ir, current, resolver, stop);
  if (!keep || stop() || !keep(earlier) || stop()) return winner;
  const related = functionalRelations(ir, current, resolver, stop, "intent");
  if (!related || stop() || !related.placement(earlier.parts) || stop())
    return winner;
  // Equal fork counts can hide a change of the centred stem. Do not
  // allow any of the regroupings used to construct new placements.
  const preserve = constraints(ir, current, seed, resolver);
  if (
    stop() ||
    !preserve.placement(earlier.parts) ||
    stop() ||
    !preserve.leads(earlier) ||
    stop()
  )
    return winner;
  const notes = preserveNotes(winner.final, resolver, ir.source, stop, true);
  if (stop() || !notes.readable(ordinary.final) || stop()) return winner;
  // Restoring the old wire length may undo more than the saving.
  // Recheck clearance and the other drawing guards in this direction.
  const restored = checkedDrawing(
    winner.final,
    ordinary.final,
    ir.presentedSource,
    resolver,
    stop,
    "v2-reroute",
    { regrouped: 0, extraWire: prior.wireLength - result.details.wireLength },
  );
  return restored && !stop() ? ordinary : winner;
}

function searchLayouts(
  context: SearchContext,
  original: Drawing,
  evaluations: number,
  prepared: readonly Projection[],
  phase:
    | "ordinary"
    | "branches"
    | { columns: Columns }
    | { tracks: Tracks; paths: BranchPaths },
) {
  const { ir, guide, resolver, emit, finish, stop, onWinner } = context;
  if (stop()) return original;
  const doc = original.final,
    seed = guide.candidate;
  const joint = phase !== "ordinary";
  const intent = typeof phase !== "string";
  const scoreDrawing = intent ? functionalEnergy : drawingEnergy;
  const baseline = scoreDrawing(doc, resolver);
  // Straight branches can still crowd each other. Only spacing and
  // prepared alternatives can improve an already straight drawing.
  const branches =
    intent && "tracks" in phase && phase.paths.length ? phase.paths : undefined;
  const straight =
    !baseline.details.visibleCorners && !baseline.details.crossings;
  if (stop() || (straight && !branches && !(joint && prepared.length)))
    return original;
  const prior = feedback(ir, seed, doc, resolver, stop);
  if (!prior || stop()) return original;
  const guards = constraints(
    ir,
    prior,
    seed,
    resolver,
    intent ? returningParts(ir, prior, stop) : undefined,
  );
  if (stop()) return original;
  const keepsStubs =
    intent && "tracks" in phase ? keepLocalStubs(ir, prior) : undefined;
  const related = joint
    ? functionalRelations(
        ir,
        prior,
        resolver,
        stop,
        intent ? "intent" : "checked",
      )
    : undefined;
  const choices = branches
    ? branchChoices(ir, branches, original, prior, resolver)
    : undefined;
  let comparison: "spacing" | "recovery" | undefined;
  let repair: Drawing | undefined;
  if (stop() || (joint && !related)) return original;
  const keepsFeedback = joint
    ? feedbackLimit(ir, prior, resolver, stop)
    : undefined;
  if (stop() || (joint && !keepsFeedback)) return original;
  const { readable, follow } = preserveNotes(
    doc,
    resolver,
    ir.source,
    stop,
    intent,
  );
  if (stop()) return original;
  let best = original,
    bestGraph = prior,
    lastIntact = prior,
    minimum = baseline;

  // A table of geometry trials is shared by the independent starts, but
  // each start can make progress on its own way to beating the incumbent.
  const rejected = { score: Infinity, kept: false };
  const scores = new Map<string, typeof rejected>();
  // Without captions, rank all trials on actual emitted geometry. Repeating
  // track refinement and packing for every trial dominates even small
  // graphs. Send a single finalist through that pipeline.
  const rankFirst = !doc.annotations.length && !doc.drafting?.objects.length;
  const large = rankFirst && ir.instances.size >= largeLayout;
  const preferred = (next: typeof baseline, current: typeof baseline) =>
    next.total < current.total ||
    (next.total === current.total && compareEnergyV2(next, current) < 0);
  let finalist: { initial: EmitOutcomeV2; energy: typeof baseline } | undefined;
  // Apply the same validation to fully refined and directly emitted
  // alternatives. A rejected batch never becomes the new drawing.
  const validate = (drawing: SchematicDocument) => {
    if (stop()) return;
    const next = scoreDrawing(drawing, resolver);
    let extraWire = 0;
    if (
      intent &&
      next.details.wireLength > baseline.details.wireLength &&
      (next.details.crossings < baseline.details.crossings ||
        next.details.visibleCorners < baseline.details.visibleCorners)
    ) {
      extraWire = Math.min(4 * ir.grid, baseline.details.wireLength * 0.08);
    }
    if (
      next.total >= baseline.total ||
      next.details.wireLength > baseline.details.wireLength + extraWire ||
      stop()
    )
      return;
    const graph = feedback(ir, seed, drawing, resolver, stop);
    if (!graph || stop() || !guards.placement(graph.parts) || stop()) return;
    if (keepsStubs && !keepsStubs(graph)) return;
    const regrouped = guards.checkLeads(graph);
    if (
      regrouped === undefined ||
      stop() ||
      (related && !related.placement(graph.parts)) ||
      stop() ||
      (keepsFeedback && !keepsFeedback(graph, extraWire)) ||
      stop() ||
      !readable(drawing) ||
      stop()
    )
      return;
    const energy = checkedDrawing(
      doc,
      drawing,
      ir.presentedSource,
      resolver,
      stop,
      "v2-reroute",
      intent ? { regrouped, extraWire } : undefined,
    );
    return energy && { energy, graph };
  };

  const accept = (alternative: Drawing) => {
    if (!comparable(alternative.final)) return rejected;
    let valid = validate(alternative.final);
    // Only spend a caption retry on a drawing that can win. Arrangement
    // and routes are frozen here. Retry the original replay with just
    // the changed captions appended and check it from scratch.
    if (
      !valid &&
      !stop() &&
      doc.annotations.length &&
      context.captionAttempts < 5
    ) {
      const { total, details } = scoreDrawing(alternative.final, resolver);
      if (
        total < minimum.total &&
        details.wireLength <= baseline.details.wireLength &&
        details.visibleCorners <= baseline.details.visibleCorners &&
        !stop()
      ) {
        // An unsuccessful search can spend its full allowance of probes.
        context.captionAttempts++;
        const moved = clearCaptions(
          ir.source,
          doc,
          alternative,
          resolver,
          stop,
        );
        if (moved) {
          alternative = moved;
          valid = validate(moved.final);
        }
      }
    }
    if (!valid || stop()) return rejected;
    const { energy: next, graph } = valid;
    const result = {
      score: next.total,
      kept: choices?.record(alternative, graph) ?? true,
    };
    if (comparison) {
      // During recovery the incumbent is fixed and all earlier choices
      // failed. Check a new intact drawing before requesting another
      // trial, including when this was a nested compaction.
      if (comparison === "recovery" && result.kept && choices) {
        const selected = choices.choose(best, bestGraph, stop);
        if (selected !== best) repair = selected;
      }
      return result;
    }
    // checkedDrawing already requires both improvements against the
    // original. A previous winner must not impose a new routing floor.
    if (preferred(next, minimum)) {
      best = alternative;
      bestGraph = graph;
      // One start can verify several winners. A later winner can
      // lose an interval before the next start sees the intact one.
      if (choices && result.kept) lastIntact = graph;
      minimum = next;
      onWinner?.(best);
    }
    return result;
  };
  const evaluate = (trial: RoutedLayoutV2) => {
    if (stop()) return rejected;
    const emitted = emit(trial, stop);
    if (
      stop() ||
      !emitted?.gate0.ok ||
      !comparable(emitted.finalDocument) ||
      !emitted.result.edits.length ||
      emitted.result.diagnostics.some((d) => d.severity === "error")
    )
      return rejected;
    const initial = follow(ir, emitted, stop);
    if (!initial || stop()) return rejected;
    const estimate = scoreDrawing(initial.finalDocument, resolver);
    const a = baseline.details,
      b = estimate.details;
    if (
      stop() ||
      b.crossings > a.crossings ||
      b.railCrossings > a.railCrossings ||
      b.signalCrossings > a.signalCrossings ||
      b.visibleCorners > a.visibleCorners + 1 ||
      estimate.total > baseline.total * 1.08
    )
      return rejected;
    if (!rankFirst) return accept(finish(initial, stop));
    const previous = best;
    const score =
      b.visibleCorners <= a.visibleCorners
        ? accept({ final: initial.finalDocument, result: initial.result })
        : rejected;
    // Send the actual verified winner to refinement. Never choose a
    // different finalist by re-ranking the estimates after a total tie.
    if (best !== previous) {
      finalist = { initial, energy: minimum };
    } else if (
      best === original &&
      (!finalist || preferred(estimate, finalist.energy))
    ) {
      finalist = { initial, energy: estimate };
    }
    return score;
  };
  const scoreTrial = (
    trial: RoutedLayoutV2,
    allowCompaction = true,
    chargeRecovery?: () => void,
  ): number => {
    if (stop() || !supported(trial.routes, ir.grid)) return Infinity;
    const key = JSON.stringify([
      placementSignatureV2(trial.candidate),
      trial.routes,
    ]);
    const cached = scores.get(key);
    const result = cached ?? evaluate(trial);
    // A shorter path can advance a track search even when it loses
    // a landing. Reuse its verification, but only advance spacing
    // and recovery on a drawing that kept the branch intervals.
    const score = comparison && !result.kept ? Infinity : result.score;
    if (cached) return score;
    scores.set(key, result);
    // An alignment may be too long to survive replay on its own. Try a
    // single compact batch to recover the extra span before discarding it.
    // The original trial still counts as rejected for its own search.
    const a = baseline.details;
    if (
      allowCompaction &&
      !Number.isFinite(score) &&
      context.repairs < 2 &&
      !stop() &&
      trial.crossings <= a.crossings &&
      trial.bends < a.visibleCorners &&
      trial.wireLength > a.wireLength &&
      trial.wireLength <= a.wireLength * 1.12
    ) {
      const graph = guideGraph(ir, trial);
      if (graph) {
        context.repairs++;
        const step = initialLayouts(
          ir,
          graph,
          trial.candidate,
          resolver,
          stop,
          guards,
          related ? { goal: "compact", related } : "compact",
        ).next();
        if (!step.done && !stop()) {
          chargeRecovery?.();
          scoreTrial(step.value, false);
        }
      }
    }
    return score;
  };
  function run(search: LayoutSearch, limit: number, reserve = 0) {
    // Give each search room to explore a different path from its seed.
    // Only accept() can replace the verified winner. A step that beats
    // the ordinary drawing can still open up a better next sweep.
    let frontier = baseline.total;
    let choice = search.next();
    while (!choice.done && limit > 0 && !stop()) {
      // Each functional start owns its emission limit, including its
      // compact retries. Reserve the current slot before offering one.
      // Ordinary and branch searches share a separate repair allowance.
      const score = intent
        ? scoreTrial(choice.value, limit > 1, () => {
            limit--;
          })
        : scoreTrial(choice.value);
      if (repair || stop()) break;
      const better = score < frontier;
      if (better) frontier = score;
      if (--limit === 0) {
        // Spend the reserve only when every trial so far was rejected.
        // Leave the original sequence intact after any accepted drawing.
        if (!reserve || best !== original) break;
        limit = reserve;
        reserve = 0;
      }
      choice = search.next(better);
    }
  }
  // Both searches share one unlabelled refinement. Keep the ordinary
  // winner fully comparable with the same budget as before.
  function refineFinalist() {
    if (
      finalist &&
      !context.refined &&
      !stop() &&
      (best === original || finalist.energy.total <= minimum.total * 1.06)
    ) {
      context.refined = true;
      accept(finish(finalist.initial, stop));
    }
  }
  // Each phase prepares at most two starts. Evaluate them on the
  // emitted drawing. An elbow at the end of another lead becomes
  // a three-way junction and contributes no visible corner.
  function compareStarts() {
    for (const trial of prepared) {
      if (stop()) return false;
      scoreTrial(trial);
    }
    return true;
  }
  if (intent && related) {
    if ("tracks" in phase) {
      // Compare the same four starts and reuse the actual, checked
      // graph of each winner. Each pass keeps its own six-trial cap.
      // A signal may suggest the same move in consecutive starts.
      // Reuse only failed projections from the same input graph and
      // keep retries with stronger placement constraints independent.
      const rejected = new WeakMap<Graph, Set<string>>();
      const projectBranch = (
        graph: Graph,
        objective: BranchGoal,
        links = related,
      ) =>
        run(
          initialLayouts(ir, graph, seed, resolver, stop, guards, {
            ...objective,
            related: links,
            ...(objective.goal === "tracks" && links === related
              ? { rejected }
              : {}),
          }),
          6,
        );
      const goals: BranchGoal[] = [{ goal: "supplies" }];
      if (phase.tracks.length)
        for (const target of ["contacts", "junctions", "approaches"] as const)
          goals.push({
            goal: "tracks",
            start: { tracks: phase.tracks, target },
          });
      let entry = 0;
      let finalistGoal = 0;
      for (const [index, objective] of goals.entries()) {
        if (straight || stop()) break;
        const checkpoint = lastIntact;
        const startsIntact = bestGraph === checkpoint;
        const previous = finalist;
        projectBranch(bestGraph, objective);
        if (finalist !== previous) finalistGoal = index;
        // Retry this goal if it started intact or recovered an intact
        // winner along the way, including inside a compact retry.
        if (startsIntact || lastIntact !== checkpoint) entry = index;
      }
      // Refinement can move the devices of a finalist from an
      // earlier goal. If this is the first loss, retry that goal.
      const intact = bestGraph === lastIntact;
      refineFinalist();
      if (!choices || stop()) return best;
      if (intact && bestGraph !== lastIntact) entry = finalistGoal;

      // The spacing pass cannot replace an ordinary winner until all
      // complete drawings have been compared with that same winner.
      comparison = "spacing";
      projectBranch(bestGraph, {
        goal: "spacing",
        paths: phase.paths,
        fitsOriginal: choices.projection,
        savedTurn:
          minimum.details.visibleCorners < baseline.details.visibleCorners,
      });
      if (stop()) return best;
      let selected = choices.choose(best, bestGraph, stop);
      if (selected === best && !choices.fits(bestGraph)) {
        // Only revisit the suffix that used up the landing. Each
        // remaining goal starts from the same undisturbed graph.
        comparison = "recovery";
        for (const objective of goals.slice(entry)) {
          if (stop()) return best;
          projectBranch(lastIntact, objective, {
            ...related,
            placement: (parts) =>
              choices.projection(parts) && related.placement(parts),
          });
          if (repair) {
            selected = repair;
            break;
          }
        }
      }
      if (selected !== best) onWinner?.(selected);
      return selected;
    }
    const { columns } = phase;
    // Project the plans from the unmodified placement first. Later
    // sweeps can restore a series return or a control from the last
    // verified drawing, and only polish a winning alternative.
    if (!compareStarts()) return best;
    if (!straight)
      for (const goal of ["column", "series", "signals"] as const) {
        if (stop()) return best;
        if (goal === "column" && !columns.length) continue;
        const start: ReturnType<typeof feedback> =
          best === original
            ? prior
            : feedback(ir, seed, best.final, resolver, stop);
        if (start)
          run(
            initialLayouts(
              ir,
              start,
              seed,
              resolver,
              stop,
              guards,
              goal === "column"
                ? { goal, related, columns }
                : { goal, related },
            ),
            6,
          );
        // A bank adjustment may occupy space needed by a tapped signal.
        // Offer that signal its own start only if the defect survived.
        if (goal === "signals" && start !== prior && !stop()) {
          const a = functionalEnergy(doc, resolver).details;
          const b = functionalEnergy(best.final, resolver).details;
          if (
            (a.splitDividers && b.splitDividers) ||
            (a.misalignedDrives && b.misalignedDrives)
          )
            run(
              initialLayouts(ir, prior, seed, resolver, stop, guards, {
                goal,
                related,
              }),
              4,
            );
        }
      }
    if (best !== original && !straight)
      for (const goal of ["align", "compact"] as const) {
        if (stop()) return best;
        const start = feedback(ir, seed, best.final, resolver, stop);
        if (!start) break;
        run(
          initialLayouts(ir, start, seed, resolver, stop, guards, {
            goal,
            related,
          }),
          3,
        );
      }
    if (best !== original) refineFinalist();
    return best;
  }
  if (related) {
    if (!straight)
      run(
        initialLayouts(ir, prior, seed, resolver, stop, guards, {
          goal: "branches",
          related,
        }),
        8,
        4,
      );
    if (!compareStarts()) return best;
    // A new pose can open a path that was blocked on the last pass.
    // Try each objective only on a new verified drawing. Stop after
    // at most two branch searches, each with alignment and compaction.
    const tried = new Map<string, Drawing>();
    if (!straight && best !== original)
      for (const mode of [
        "align",
        "compact",
        "branches",
        "align",
        "compact",
      ] as const) {
        if (tried.get(mode) === best) continue;
        tried.set(mode, best);
        if (stop()) return best;
        const current = feedback(ir, seed, best.final, resolver, stop);
        if (!current || stop()) return best;
        run(
          initialLayouts(ir, current, seed, resolver, stop, guards, {
            goal: mode,
            related,
          }),
          4,
        );
      }
    refineFinalist();
    return best;
  }
  const limit = Math.min(10, Math.max(4, evaluations));
  const shared: RoutedLayoutV2[] = [];
  for (const trial of prepared) {
    if (stop()) break;
    if (trial.sharedTrack) shared.push(trial);
    else scoreTrial(trial);
  }
  if (!stop()) {
    const graph = guideGraph(ir, guide);
    if (graph)
      run(initialLayouts(ir, graph, seed, resolver, stop, guards), limit);
  }
  if (!stop())
    run(initialLayouts(ir, prior, seed, resolver, stop, guards), limit);
  if (best === original && !stop()) {
    run(
      initialLayouts(ir, prior, seed, resolver, stop, guards, "compact"),
      Math.min(4, limit),
    );
  }
  // Closing an alignment can open the next channel. Alternate between
  // shortening spans and removing turns from the last verified layout.
  // On large unlabelled graphs compact before ranking for refinement.
  const order: SearchMode[] = large
    ? ["compact", "align"]
    : ["align", "compact"];
  // Give the original alignments a chance to settle before the wider
  // projection can change the starting point of the next search.
  const schedule: (SearchMode | RoutedLayoutV2)[] = [...order, ...order];
  // A shorter return can make a previously blocked channel available.
  // Only repeat a search when its last verified starting drawing changed.
  for (let round = 0; round < 4; round++) {
    if (round === 1) schedule.push(...shared);
    schedule.push("explore", "compact");
  }
  const tried = new Map<SearchMode, Drawing>();
  for (const step of schedule) {
    if (stop()) break;
    if (typeof step !== "string") {
      scoreTrial(step);
      continue;
    }
    const mode = step;
    if (tried.get(mode) === best || (best === original && mode !== "explore"))
      continue;
    tried.set(mode, best);
    const current = feedback(ir, seed, best.final, resolver, stop);
    if (!current) break;
    const trials =
      mode === "compact" || large ? 4 : Math.min(4, Math.ceil(limit / 2));
    run(
      initialLayouts(ir, current, seed, resolver, stop, guards, mode),
      trials,
    );
  }
  refineFinalist();
  return best;
}
