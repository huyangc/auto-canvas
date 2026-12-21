import { planningMemo } from "../planning-reuse.js";
import {
  branchClearance,
  clearanceChange,
  crossingsNearBranches,
} from "./intent-clearance.js";
import {
  type BranchPaths,
  branchPressure,
  branchSpacing,
} from "./intent-spacing.js";
import { branchPlacements } from "./intent-shifts.js";
import { supplyPlacements } from "./intent-supply.js";
import {
  maxBranchAnchors,
  trackLimit,
  trackPlacements,
  type TrackStart,
} from "./intent-tracks.js";
import { columnPlacements, type Columns } from "./intent-columns.js";
import { signalPlacements } from "./intent-signal.js";
import { connectedPlacements, returningParts } from "./intent-branches.js";
import {
  constraints,
  preservesStructure,
  type Constraints,
} from "./topology-constraints.js";
import type { SymbolResolver } from "@icm/symbols";
import {
  placementLabelBoundsV2,
  scorePlacementProxyV2,
} from "./placer-scoring.js";
import { placementSignatureV2 } from "./placer-small-exact.js";
import { buildObstacleModel, countRoutingMetrics } from "./router-grid.js";
import { routeVisualCostV2 } from "./router-rails.js";
import {
  type SearchMode,
  type Estimate,
  type Symmetry,
  symmetry,
  measure,
  offsets,
  savings,
} from "./topology-cost.js";
import {
  type Anchor,
  type Graph,
  connect,
  supported,
} from "./topology-graph.js";
import {
  type Action,
  type Change,
  moves,
  targets,
  carry,
  reflect,
} from "./topology-moves.js";
import { jointPlacements } from "./functional-branches.js";
import type { Relations } from "./functional-relations.js";
import { movedParts, routes } from "./topology-routes.js";
import type {
  CompiledCircuitIR,
  PlacementCandidateV2,
  RoutedLayoutV2,
} from "./types.js";

type Proposal = {
  move: Action;
  signature: string;
  gain: number;
  standalone: "path" | "clearance" | undefined;
};
export type BranchGoal =
  | { goal: "supplies" }
  | {
      goal: "tracks";
      start: TrackStart;
      rejected?: WeakMap<Graph, Set<string>>;
    }
  | {
      goal: "spacing";
      paths: BranchPaths;
      savedTurn: boolean;
      fitsOriginal: (parts: Graph["parts"]) => boolean;
    };
type Intent =
  | BranchGoal
  | { goal: "column"; columns: Columns }
  | { goal: "series" | "signals" };
type Objective =
  | SearchMode
  | ((Intent | { goal: "branches" | "align" | "compact" }) & {
      related: Relations;
    });

type Search = {
  intent: Intent | undefined;
  mode: SearchMode;
  relations: Relations | undefined;
  ir: CompiledCircuitIR;
  sym: Symmetry;
  tapCounts: WeakMap<Estimate, number>;
  restoresRow: ((next: Estimate) => boolean) | undefined;
  guards: Constraints;
  structure: ReturnType<typeof preservesStructure>;
  stop: () => boolean;
};

// A crossing one track away from a junction can look like a tap.
// Price it while comparing projected routes. The emitted drawing
// uses its visible dots, including contacts absorbed by a pin.
function crossingsByTaps(search: Search, state: Estimate) {
  const { ir, tapCounts } = search;
  const cached = tapCounts.get(state);
  if (cached !== undefined) return cached;
  const count = crossingsNearBranches(state, ir.grid);
  tapCounts.set(state, count);
  return count;
}

function bestMove(
  search: Search,
  state: Estimate,
  move: Action,
  prior: number[],
) {
  const { ir, sym, stop } = search;
  let best: Estimate | undefined,
    gain = 0;
  if (stop()) return;
  const change = movedParts(ir, state, move, !!search.intent);
  if (
    !change ||
    stop() ||
    (search.relations &&
      (!search.relations.placement(change.parts) || stop())) ||
    !search.guards.placement(change.parts) ||
    stop() ||
    offsets(change.parts, sym).some(
      (v, i) => v > (prior[i] ?? -Infinity) + 1e-6,
    )
  )
    return;
  if (stop()) return;
  for (const trial of routes(
    ir,
    state,
    change,
    stop,
    search.mode,
    !!search.relations,
  )) {
    if (stop()) return;
    // Removing a crossing can add bends. Bound the entire replacement
    // before building incidence lists or scoring pairs of segments.
    if (!supported(trial.trees, ir.grid, state.graph)) continue;
    if (stop()) return;
    const graph = connect(ir, trial.parts, trial.trees, state.graph);
    if (stop()) return;
    if (!graph) continue;
    const valid = search.guards.leads(graph);
    // A complete measurement compares segment pairs across the graph.
    // Only start it if the lead checks left time for another scan.
    if (stop()) return;
    if (!valid) continue;
    const next = measure(ir, graph);
    if (stop()) return;
    if (
      search.intent?.goal === "spacing" &&
      (!Number.isFinite(next.cost) ||
        next.railCrossings > state.railCrossings ||
        next.crossings - next.railCrossings >
          state.crossings - state.railCrossings ||
        next.excess > state.excess ||
        crossingsByTaps(search, next) > crossingsByTaps(search, state))
    )
      continue;
    // Only the spacing start can use a turn saved by the previous
    // starts. The complete drawing must still pass both comparisons.
    const restore =
      next.bends === state.bends + 1 && search.restoresRow?.(next);
    let delta = savings(state, next, ir.grid, search.mode);
    // A move can restore a functional relationship while leaving
    // the wires unchanged. Let the replay check it before discarding.
    if (
      search.intent &&
      delta <= 0 &&
      next.wire <= state.wire &&
      next.crossings <= state.crossings &&
      next.bends <= state.bends &&
      next.tight <= state.tight &&
      next.contact <= state.contact
    ) {
      delta = 0.1;
    }
    if (
      search.intent?.goal === "spacing" &&
      next.crossings <= state.crossings &&
      (next.bends <= state.bends || restore) &&
      next.wire <= state.wire + 4 * ir.grid
    ) {
      const amount =
        branchPressure(ir.grid, search.intent.paths, state.graph.parts) -
        branchPressure(ir.grid, search.intent.paths, next.graph.parts);
      if (
        restore ||
        amount > 0 ||
        crossingsByTaps(search, next) < crossingsByTaps(search, state)
      )
        delta = Math.max(0, delta) + Math.max(0.1, amount);
      else delta += amount;
    }
    if (search.relations && delta > 0) {
      if (search.mode === "explore") {
        // Joint changes touch many leads. Prefer batches that already
        // fit, since packing cannot fix a new contact or a pin turn.
        if (
          next.tight > state.tight ||
          (next.bends > state.bends && !restore) ||
          next.contact > state.contact + 1
        )
          continue;
        delta +=
          (state.crossings - next.crossings) * 3 +
          Math.max(0, (state.wire - next.wire) / ir.grid) * 0.065;
      }
      const after = search.relations.alignment(next.graph.parts);
      if (stop()) return;
      const before = search.relations.alignment(state.graph.parts);
      if (stop()) return;
      delta += 2 * (after - before);
      if (search.intent)
        delta += crossingsByTaps(search, state) - crossingsByTaps(search, next);
    }
    if (delta > gain) {
      // For an intent move the verified final drawing checks each
      // structural defect. A provisional partial batch need not
      // satisfy the placer's approximation of those same terms.
      if (!search.intent && !search.structure(state.graph.parts, trial.parts))
        break;
      if (stop()) return;
      gain = delta;
      best = next;
    }
  }
  return best && { next: best, gain };
}

// A batch may recover space from a neighbour. An individual move
// must already preserve the placement and port limits on its own.
function standaloneGain(
  before: Estimate,
  after: Estimate,
  reserve: number,
): Proposal["standalone"] {
  if (
    after.crossings <= before.crossings &&
    after.wire <= before.wire + reserve &&
    after.bends <= before.bends &&
    after.contact <= before.contact + 1e-6 &&
    after.tight <= before.tight &&
    after.closed <= before.closed &&
    after.interior <= before.interior
  ) {
    return after.crossings < before.crossings ||
      after.bends < before.bends ||
      after.wire < before.wire
      ? "path"
      : "clearance";
  }
  return undefined;
}

function* functionalMoves(
  state: Estimate,
  ir: CompiledCircuitIR,
  intent: Intent,
  sym: Symmetry,
  stop: () => boolean,
) {
  const { graph } = state;
  function proposalsForGoal(intent: Intent) {
    switch (intent.goal) {
      case "spacing":
        return branchPlacements(ir, state, intent.paths, stop);
      case "tracks":
        return trackPlacements(ir, graph, intent.start, stop);
      case "supplies":
        return supplyPlacements(ir, state, stop);
      case "column":
        return columnPlacements(graph, intent.columns, stop);
      case "signals":
        return signalPlacements(ir, state, stop);
      case "series":
        return connectedPlacements(ir, graph, stop);
    }
  }
  const moves = proposalsForGoal(intent);
  // Moving either end of a held row can propose the same set of shifts.
  // Deduplicate after the mates and taps have joined, without changing
  // the execution order of the first proposal.
  const order =
    intent.goal === "spacing"
      ? new Map<Anchor, number>(
          [...graph.parts.keys(), ...graph.taps.values()].map((id, i) => [
            id,
            i,
          ]),
        )
      : undefined;
  const key = (c: Change) => order?.get("id" in c ? c.id : c.tap) ?? 0;
  const bounded =
    intent.goal === "spacing" ||
    intent.goal === "tracks" ||
    intent.goal === "supplies";
  const seen = new Set<string>();
  for (const proposal of moves) {
    if (stop()) return;
    for (const base of [proposal, reflect(graph, proposal, sym)]) {
      if (!base || (bounded && base.length > maxBranchAnchors)) continue;
      // Series moves already choose both parts and their two outer
      // anchors. Other moves can carry a neighbouring tap or marker.
      const options =
        intent.goal === "series" ? [base] : [base, carry(graph, base)];
      for (const move of options) {
        if (!move?.length || (bounded && move.length > maxBranchAnchors))
          continue;
        // A single-lead port may follow its host in carry(). The
        // original shift never starts from a port or a pass switch.
        if (
          intent.goal === "spacing" &&
          move.some((c) => "id" in c && ir.passSwitches.ids.has(c.id))
        )
          continue;
        const signature = JSON.stringify(
          order && move.length > 1
            ? move.toSorted((a, b) => key(a) - key(b))
            : move,
        );
        if (seen.has(signature)) continue;
        seen.add(signature);
        yield { move, signature };
      }
    }
  }
}

function candidates(search: Search, state: Estimate) {
  const { ir, intent, stop, sym, mode, relations, guards } = search;
  if (intent) return functionalMoves(state, ir, intent, sym, stop);
  if (relations && mode === "explore")
    return jointPlacements(ir, state, sym, guards, relations, stop);
  return moves(state, ir.grid, sym, guards, stop, mode);
}

function proposalLimit({ intent, relations, mode }: Search) {
  if (
    intent?.goal === "spacing" ||
    intent?.goal === "signals" ||
    intent?.goal === "supplies"
  )
    return 1200;
  if (intent?.goal === "tracks") return trackLimit(intent.start);
  if (intent) return 3600;
  return relations && mode === "explore" ? 8192 : 3200;
}

// For packing and exploration, spend more time around crossed tracks.
// Crossing a rail affects both the total and the rail allowance. Keep
// every alignment and dedicated intent sweep. Without crossings the
// last removable turns can come from much later joint shifts.
function stallWindow({ intent, mode }: Search, state: Estimate) {
  if (!state.crossings || intent || mode === "align") return Infinity;
  const base = mode === "compact" ? 512 : 768;
  return base + 16 * (state.crossings + state.railCrossings);
}

function proposals(search: Search, state: Estimate, limit: number) {
  const out: Proposal[] = [];
  const { sym, ir, stop } = search;
  const prior = offsets(state.graph.parts, sym);
  if (stop()) return out;
  const window = stallWindow(search, state);
  let remaining = window,
    bestGain = 0;
  const memo =
    search.intent?.goal === "tracks" ? search.intent.rejected : undefined;
  const rejected = memo && (memo.get(state.graph) ?? new Set<string>());
  if (rejected) memo?.set(state.graph, rejected);
  for (const m of candidates(search, state)) {
    if (--limit < 0 || stop() || --remaining < 0) break;
    // Count the offer against its own start even on a hit. A batch
    // still rechecks every accepted move against its changed graph.
    if (rejected?.has(m.signature)) continue;
    const trial = bestMove(search, state, m.move, prior);
    if (stop()) return [];
    if (!trial) rejected?.add(m.signature);
    if (trial) {
      // A new best earns another window, never a larger hard cap.
      if (trial.gain > bestGain) {
        bestGain = trial.gain;
        remaining = window;
      }
      const standalone =
        search.relations && search.mode === "explore"
          ? standaloneGain(state, trial.next, search.intent ? ir.grid * 4 : 0)
          : undefined;
      out.push({ ...m, gain: trial.gain, standalone });
    }
  }
  return out.sort((a, b) => b.gain - a.gain);
}

// Recheck every move against the combined graph. Disjoint placements
// can still compete for the same corridor, port or symmetry axis.
function combine(
  search: Search,
  state: Estimate,
  choices: Proposal[],
  failed: Set<string>,
) {
  const batch: Proposal[] = [],
    used = new Set<Anchor | number>();
  for (const proposal of choices) {
    if (search.stop() || batch.length >= 10) break;
    if (failed.has(proposal.signature)) continue;
    const members = targets(proposal.move);
    if (members.some((id) => used.has(id))) continue;
    const prior = offsets(state.graph.parts, search.sym);
    const trial = bestMove(search, state, proposal.move, prior);
    if (!trial) continue;
    for (const id of members) used.add(id);
    batch.push(proposal);
    state = trial.next;
  }
  return { state, batch };
}

function devicePositions(graph: Graph) {
  return new Map([...graph.parts].map(([id, p]) => [id, p.at]));
}

function candidateForGraph(
  ir: CompiledCircuitIR,
  seed: PlacementCandidateV2,
  graph: Graph,
  placements: PlacementCandidateV2["placements"],
) {
  const reservedLabelBoxes = [];
  for (const { instance, pose, at } of graph.parts.values()) {
    const bounds = placementLabelBoundsV2(instance, pose, at.position);
    if (bounds) reservedLabelBoxes.push(bounds);
  }
  return {
    tag: "pin-topology",
    placements,
    reservedLabelBoxes,
    addedMarkers: [],
    ...(seed.localRailClusters
      ? { localRailClusters: seed.localRailClusters }
      : {}),
    proxyEnergy: scorePlacementProxyV2(ir, placements, seed.localRailClusters),
  };
}

function assemble(
  ir: CompiledCircuitIR,
  candidate: PlacementCandidateV2,
  graph: Graph,
  resolver: SymbolResolver,
  stop: () => boolean,
): RoutedLayoutV2 | undefined {
  const routes = [...graph.trees.keys()];
  const obstacles = buildObstacleModel(ir, candidate, resolver);
  if (stop()) return;
  const stats = countRoutingMetrics(routes, ir, obstacles);
  if (stop()) return;
  return {
    routes,
    candidate,
    ...stats,
    unroutedNets: [],
    routedEnergy: candidate.proxyEnergy + routeVisualCostV2(stats, ir.grid),
  };
}

export type LayoutSearch = Generator<RoutedLayoutV2, void, boolean>;

// Each accepted batch supplies the geometry for the next sweep. The
// pre-emission pilot uses routing metrics, later starts use edit replay.
export function* initialLayouts(
  ir: CompiledCircuitIR,
  initial: Graph,
  seed: PlacementCandidateV2,
  resolver: SymbolResolver,
  stop: () => boolean,
  guards?: Constraints,
  objective: Objective = "align",
): LayoutSearch {
  if (stop()) return;
  // Branch placement uses its own moves. It shares the wider track
  // allowance with exploration and the original guards with all modes.
  const relations =
    typeof objective === "string" ? undefined : objective.related;
  const intent =
    typeof objective !== "string" &&
    (objective.goal === "signals" ||
      objective.goal === "column" ||
      objective.goal === "spacing" ||
      objective.goal === "tracks" ||
      objective.goal === "supplies" ||
      objective.goal === "series")
      ? objective
      : undefined;
  const mode =
    typeof objective === "string"
      ? objective
      : objective.goal === "align" || objective.goal === "compact"
        ? objective.goal
        : "explore";
  // Keep the marker assignment of this start through scoring and emission.
  if (initial.replayedRails)
    seed = { ...seed, localRailClusters: initial.replayedRails };
  guards ??= constraints(
    ir,
    initial,
    seed,
    resolver,
    intent ? returningParts(ir, initial, stop) : undefined,
  );
  if (stop()) return;
  let best = measure(ir, initial);
  if (
    stop() ||
    !Number.isFinite(best.cost) ||
    (!best.crossings && !best.bends && intent?.goal !== "spacing")
  )
    return;
  // Symmetry comes from the compiled stages, not the current graph.
  // Share only within one plan, and only for this compilation.
  const axes = planningMemo(
    ir.cleaned,
    resolver,
    "v2-placement-symmetry",
    () => new WeakMap<CompiledCircuitIR, Symmetry>(),
  );
  let sym = axes.get(ir);
  if (!sym) {
    sym = symmetry(ir, resolver);
    axes.set(ir, sym);
  }
  if (stop()) return;
  // Keep the provisional drawing fixed. A batch may shorten several
  // references, but the whole start can only restore one turn.
  const basis = best;
  const spacing =
    intent?.goal === "spacing"
      ? branchSpacing(ir, intent.paths, initial)
      : undefined;
  const search: Search = {
    tapCounts: new WeakMap(),
    restoresRow:
      spacing && intent?.goal === "spacing" && intent.savedTurn
        ? (next) =>
            next.bends === basis.bends + 1 &&
            next.wire <= basis.wire + 4 * ir.grid &&
            spacing.recoversRow(initial, next.graph)
        : undefined,
    intent,
    ir,
    stop,
    mode,
    relations,
    sym,
    guards,
    structure: preservesStructure(ir, seed, stop),
  };
  if (stop()) return;
  // A junction can move without changing the device coordinates.
  const signatureOf = (candidate: PlacementCandidateV2, graph: Graph) =>
    JSON.stringify([placementSignatureV2(candidate), [...graph.trees.keys()]]);
  // A signature only needs placements and trees. Delay the placement
  // score and label boxes until a trial actually needs to be emitted.
  const seen = new Set([
    signatureOf({ ...seed, placements: devicePositions(initial) }, initial),
  ]);
  if (stop()) return;
  const failed = new Set<string>();

  // The extra start only earns a full replay for a placement that
  // could improve a branch, clearance or a signal path.
  let initialClearance: ReturnType<typeof branchClearance> | undefined;
  function promising(next: Estimate, clearanceOnly: boolean) {
    if (!spacing) return true;
    if (next.bends > basis.bends && !search.restoresRow?.(next)) return false;
    // A track start may already have lost a reference interval. Do
    // not use a replay slot on a batch that still misses the original
    // limits. A possible new straight control needs the wire check.
    if (intent?.goal === "spacing" && !intent.fitsOriginal(next.graph.parts))
      return false;
    if (!spacing.keeps(next.graph)) return false;
    // Rebuilding a path or widening a landing can shift run ends.
    // Check those on the final drawing. For compaction, also avoid
    // spending trials on a predicted loss of clearance.
    if (
      !clearanceOnly &&
      (next.bends < basis.bends ||
        next.crossings < basis.crossings ||
        spacing.improves(next.graph, "widen"))
    )
      return true;
    initialClearance ??= branchClearance(ir, basis, stop);
    if (stop()) return false;
    const change = clearanceChange(
      initialClearance,
      branchClearance(ir, next, stop),
    );
    if (stop() || change === "worse") return false;
    if (clearanceOnly) return change === "better";
    return (
      change === "better" ||
      spacing.improves(next.graph) ||
      next.contact < basis.contact ||
      next.tight < basis.tight ||
      crossingsByTaps(search, next) < crossingsByTaps(search, basis)
    );
  }

  // Split rejected batches so that a crowded label at one end cannot
  // veto an independent improvement at the opposite end.
  function* verify(
    { batch, state }: ReturnType<typeof combine>,
    retry?: Proposal["standalone"],
  ): LayoutSearch {
    if (!batch.length || stop()) return;
    const placements = devicePositions(state.graph);
    if (stop()) return;
    const signature = signatureOf({ ...seed, placements }, state.graph);
    if (!seen.has(signature)) {
      if (stop()) return;
      const eligible = promising(state, retry === "clearance");
      // A shift that already failed the spacing checks cannot produce
      // a drawing. Keep that slot for a later standalone alternative.
      if (spacing && retry && !eligible) return;
      seen.add(signature);
      if (eligible) {
        const candidate = candidateForGraph(ir, seed, state.graph, placements);
        if (stop()) return;
        const proposal = assemble(ir, candidate, state.graph, resolver, stop);
        if (!proposal || stop()) return;
        if (yield proposal) {
          best = state;
          return;
        }
      }
    }
    if (batch.length === 1 && batch[0]) failed.add(batch[0].signature);
    else if (!stop()) {
      const mid = Math.ceil(batch.length / 2);
      yield* verify(combine(search, best, batch.slice(0, mid), failed));
      yield* verify(combine(search, best, batch.slice(mid), failed));
    }
  }
  for (let sweep = 0; sweep < 3 && !stop(); sweep++) {
    const start = best;
    const offers = proposals(search, start, proposalLimit(search)).filter(
      (p) => p.gain >= (sweep ? 0.25 : 0.04),
    );
    for (let retry = 0; retry < 3 && best === start && !stop(); retry++) {
      const trial = combine(search, start, offers, failed);
      if (!trial.batch.length) break;
      yield* verify(trial);
      if (best === start) {
        const excluded = new Set(trial.batch.flatMap((p) => targets(p.move)));
        for (const p of offers)
          if (targets(p.move).some((id) => excluded.has(id)))
            failed.add(p.signature);
      }
    }
    // A failed batch blocks its devices on subsequent batch retries.
    // Before giving up on the first sweep, try alternative placements
    // of those same branches individually, within the existing replay cap.
    if (sweep === 0 && start === best && relations && mode === "explore") {
      const retry = new Set<string>();
      let remaining = 6;
      // Keep the path-saving alternatives first. Only spend spare
      // trials on shifts that measurably separate nearby conductors.
      const first = offers.slice(0, 64);
      const singles = first.filter((p) => p.standalone === "path");
      if (spacing)
        singles.push(...first.filter((p) => p.standalone === "clearance"));
      for (const offer of singles) {
        if (stop()) return;
        const prior = seen.size;
        yield* verify(combine(search, start, [offer], retry), offer.standalone);
        if (start !== best) break;
        if (seen.size > prior && --remaining === 0) break;
      }
    }
    if (start === best) break;
  }
}
