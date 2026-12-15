import { coreDeviceCountV2 } from "./component-semantics.js";
import { buildBarycenterLinearSeedV2 } from "./placer-graph-seed.js";
import { splitStageAxesV2 } from "./placer-stage-axes.js";
import { buildMacroClusterPlanV2 } from "./placer-macro-floorplan.js";
import { reflectOrientation } from "@icm/model";
import type { Placement } from "../types.js";
import {
  measurePlacementProxyV2,
  placementLabelBoundsV2,
  poseOf,
  scorePlacementProxyV2,
  snapToGrid,
} from "./placer-scoring.js";
import type { AutoLayoutOptions } from "../types.js";
import { compactPlacementSpacingV2 } from "./dc-spine-compaction.js";
import {
  polishColumnOrderV2,
  polishPlacementV2,
} from "./placer-local-polish.js";
import {
  enumerateSmallExactCandidatesV2,
  placementSignatureV2 as signature,
} from "./placer-small-exact.js";
import { selectPlacementFinalistsV2 } from "./placer-pin-alignment.js";
import {
  buildInitialState,
  mutateTopology,
  type TopologyState,
} from "./placer-stages.js";
import type { CompiledCircuitIR, PlacementCandidateV2 } from "./types.js";

export function focusedRoutingBudgetV2(coreCount: number): number | undefined {
  return coreCount >= 14 ? 6 : undefined;
}

/** Deterministic Mulberry32 PRNG (never Math.random). */
function createRng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// A rejected mutation can propose the same topology on many steps.
// Retain every map key and value, including ids that contain delimiters.
// Spacing and shared axes are constant within the annealing loop.
function annealingKey(state: TopologyState) {
  return JSON.stringify({
    ...state,
    colYSteps: [...state.colYSteps],
    poseIndex: [...state.poseIndex],
    feedbackAbove: [...state.feedbackAbove],
    portEdgeSide: [...state.portEdgeSide],
    flippedHorizontalPorts: [...state.flippedHorizontalPorts],
  });
}

interface PlacementTrial {
  state: TopologyState;
  candidate: PlacementCandidateV2;
}

function polishStageOrder(
  initial: PlacementTrial,
  realize: (state: TopologyState) => PlacementCandidateV2,
  search: AutoLayoutOptions["search"],
): PlacementTrial {
  const count = initial.state.stageOrder.length;
  if (count < 2 || count > 6) return initial;
  let best = initial;
  for (let sweep = 0; sweep < 2; sweep++) {
    const before = best;
    for (let i = 0; i < count - 1; i++) {
      if (
        search?.signal?.aborted ||
        (search?.deadline !== undefined && Date.now() >= search.deadline)
      )
        return best;
      const stageOrder = [...best.state.stageOrder];
      [stageOrder[i], stageOrder[i + 1]] = [stageOrder[i + 1]!, stageOrder[i]!];
      const state = { ...best.state, stageOrder };
      const candidate = realize(state);
      if (candidate.proxyEnergy < best.candidate.proxyEnergy)
        best = { state, candidate };
    }
    if (before === best || count === 2) break;
  }
  return best;
}

/**
 * Stage 2: Generate and rank diverse topological placement candidates using pure-memory
 * difference-constraint compaction, deterministic Multi-Start SA, and 1D pin-snap polish.
 */
export function searchPlacementsV2(
  ir: CompiledCircuitIR,
  options: AutoLayoutOptions,
  realize: (
    state: TopologyState,
    spacing?: boolean | "columns",
    axes?: CompiledCircuitIR["sharedStageAxes"],
  ) => PlacementCandidateV2,
  fitsDrafting: (candidate: PlacementCandidateV2) => boolean = () => true,
): PlacementCandidateV2[] {
  const totalColumns = ir.stages.reduce(
    (sum, stage) => sum + stage.columns.length,
    0,
  );
  const coreCount = coreDeviceCountV2(ir);
  const canSearch = () =>
    !options.search?.signal?.aborted &&
    (options.search?.deadline === undefined ||
      Date.now() < options.search.deadline);
  const variants: ("flow" | "compact" | "folded")[] = [
    "flow",
    "compact",
    ...(ir.stages.length >= 4 || totalColumns >= 6
      ? (["folded"] as const)
      : []),
  ];

  const pool: PlacementCandidateV2[] = [];
  const seenSig = new Set<string>();
  const addCandidate = (cand: PlacementCandidateV2) => {
    const sig = signature(cand);
    if (!seenSig.has(sig)) {
      seenSig.add(sig);
      pool.push(cand);
    }
  };

  const flowState = buildInitialState(ir, "flow");
  const flowSeed = realize(flowState);
  const columnSeed = polishColumnOrderV2(
    ir,
    { state: flowState, candidate: flowSeed },
    realize,
    options.search,
  );
  const crossingSeed = polishStageOrder(columnSeed, realize, options.search);
  const mirroredSeed = mirrorPlacementSeedV2(ir, crossingSeed.candidate);
  const requiredSeeds = [
    flowSeed,
    crossingSeed.candidate,
    ...(mirroredSeed ? [mirroredSeed] : []),
  ];
  requiredSeeds.forEach(addCandidate);
  addCandidate(columnSeed.candidate);
  let bestState = crossingSeed.state;
  let bestCand = crossingSeed.candidate;

  const graphState = canSearch()
    ? buildBarycenterLinearSeedV2(ir, flowState)
    : undefined;
  let graphSeed: PlacementTrial | undefined;
  if (graphState) {
    const seed = polishColumnOrderV2(
      ir,
      { state: graphState, candidate: realize(graphState) },
      realize,
      options.search,
    );
    if (signature(seed.candidate) !== signature(crossingSeed.candidate)) {
      graphSeed = seed;
      addCandidate(seed.candidate);
      if (seed.candidate.proxyEnergy < bestCand.proxyEnergy) {
        bestState = seed.state;
        bestCand = seed.candidate;
      }
    }
  }

  const macro = canSearch()
    ? buildMacroClusterPlanV2(ir, flowState)
    : undefined;
  const macroSeeds: PlacementCandidateV2[] = [];
  if (macro) {
    const oneRowBase: PlacementCandidateV2 = {
      ...realize(macro.oneRow, true),
      tag: "macro-1row",
      compactSpacing: true,
    };
    macroSeeds.push(oneRowBase);
    if (canSearch()) {
      const refinedOne = polishPlacementV2(ir, oneRowBase, options.search);
      if (
        refinedOne.proxyEnergy < oneRowBase.proxyEnergy &&
        signature(refinedOne) !== signature(oneRowBase)
      ) {
        macroSeeds.push({
          ...refinedOne,
          tag: "macro-1row-polished",
          compactSpacing: true,
        });
      }
    }
    if (macro.twoRow && canSearch()) {
      const twoRowBase: PlacementCandidateV2 = {
        ...realize(macro.twoRow, true),
        tag: "macro-2row",
        compactSpacing: true,
      };
      macroSeeds.push(twoRowBase);
    }
  }

  const exact = enumerateSmallExactCandidatesV2(
    ir,
    flowState,
    realize,
    options.search,
  );
  exact.forEach(addCandidate);
  let foldedSeed: PlacementCandidateV2 | undefined;
  for (const v of variants.slice(1)) {
    if (!canSearch()) break;
    const st = buildInitialState(ir, v);
    const cand = realize(st);
    const refined = polishStageOrder(
      { state: st, candidate: cand },
      realize,
      options.search,
    );
    addCandidate(cand);
    addCandidate(refined.candidate);
    if (v === "folded" && refined.candidate.tag === "b2") {
      foldedSeed = refined.candidate;
    }
    if (refined.candidate.proxyEnergy < bestCand.proxyEnergy) {
      bestCand = refined.candidate;
      bestState = refined.state;
    }
  }

  const evalBudget = options.search?.evaluations ?? 24;
  if (evalBudget > 0) {
    const rng = createRng(options.search?.seed ?? 1);
    const legacySteps = Math.max(240, Math.min(320, evalBudget * 18));
    const basins = [
      { state: flowState, candidate: flowSeed },
      crossingSeed,
      ...(graphSeed ? [graphSeed] : []),
    ];
    // Share the same annealing budget across all starting arrangements.
    const basinSteps = Math.round(
      (2 * legacySteps * (options.search?.deadline === undefined ? 0.8 : 0.5)) /
        basins.length,
    );
    const t0 = 600;
    // One cost per distinct trial, bounded by the existing step limit.
    // Realize it once, but keep all transitions, RNG draws and progress.
    const scores = new Map<string, number>();
    const deadline = options.search?.deadline;

    for (const [basin, start] of basins.entries()) {
      let curState = start.state;
      let current = start.candidate.proxyEnergy;
      for (let step = 0; step < basinSteps; step++) {
        if (options.search?.signal?.aborted) break;
        if (deadline !== undefined && Date.now() >= deadline) break;

        const propState = mutateTopology(ir, curState, rng);
        const key = annealingKey(propState);
        let score = scores.get(key);
        if (score === undefined) {
          const candidate = realize(propState);
          score = candidate.proxyEnergy;
          scores.set(key, score);
          addCandidate(candidate);
          // A repeated trial cannot improve the best since its first visit.
          if (score < bestCand.proxyEnergy) {
            bestCand = candidate;
            bestState = propState;
          }
        }

        const delta = score - current;
        const temp = t0 * Math.pow(0.01, step / basinSteps);
        if (delta <= 0 || rng() < Math.exp(-delta / Math.max(1, temp))) {
          curState = propState;
          current = score;
        }
        if (options.search?.onProgress && step % 30 === 0) {
          options.search.onProgress({
            evaluations: Math.min(
              evalBudget,
              Math.max(
                1,
                Math.round(
                  ((basin * basinSteps + step + 1) /
                    (basins.length * basinSteps)) *
                    evalBudget,
                ),
              ),
            ),
            best: bestCand.proxyEnergy,
            current,
          });
        }
      }
    }
  }

  if (bestState !== crossingSeed.state) {
    const columns = polishColumnOrderV2(
      ir,
      { state: bestState, candidate: bestCand },
      realize,
      options.search,
    );
    const polished = polishStageOrder(columns, realize, options.search);
    bestState = polished.state;
    bestCand = polished.candidate;
    addCandidate(bestCand);
  }
  const hasRoutingTime =
    !options.search?.signal?.aborted &&
    (options.search?.deadline === undefined ||
      options.search.deadline - Date.now() >= 250);
  const focusedBudget = focusedRoutingBudgetV2(coreCount);
  const maxFinalists =
    focusedBudget ?? (hasRoutingTime && coreCount <= 10 ? 14 : 12);
  const routeLimit = Math.min(maxFinalists, evalBudget || 12);
  const compactSeeds: PlacementCandidateV2[] = [];
  for (const [index, state, standard] of [
    [0, crossingSeed.state, crossingSeed.candidate],
    [1, bestState, bestCand],
  ] as const) {
    if (
      options.search?.signal?.aborted ||
      (options.search?.deadline !== undefined &&
        Date.now() >= options.search.deadline)
    )
      break;
    const compact = compactPlacementSpacingV2(ir, realize(state, true));
    if (signature(compact) !== signature(standard)) {
      compactSeeds.push({
        ...compact,
        compactSpacing: true,
        tag: `tight-${index}-${standard.tag}`,
      });
    }
  }
  const finalists = selectPlacementFinalistsV2(
    ir,
    pool,
    routeLimit,
    options.search,
  );
  finalists.sort((a, b) => a.proxyEnergy - b.proxyEnergy);
  // Retain a seed finalist so a tight pull-in cannot exhaust the routing alternatives.
  const polishCount = Math.min(
    finalists.length,
    focusedBudget === undefined ? 4 : 2,
  );
  const polished: PlacementCandidateV2[] = [];
  for (let i = 0; i < polishCount && canSearch(); i++) {
    const candidate = polishPlacementV2(ir, finalists[i]!, options.search);
    finalists[i] = candidate;
    polished.push(candidate);
  }
  polished.sort((a, b) => a.proxyEnergy - b.proxyEnergy);
  const compactPolished: PlacementCandidateV2[] = [];
  for (const candidate of polished.slice(0, 2)) {
    if (!canSearch()) break;
    const compact = compactPlacementSpacingV2(ir, candidate, ["x"]);
    if (signature(compact) === signature(candidate)) continue;
    const withinTolerance =
      compact.proxyEnergy <=
      candidate.proxyEnergy + 0.05 * Math.abs(candidate.proxyEnergy);
    if (!withinTolerance) {
      const measure = ({
        placements,
        localRailClusters,
      }: PlacementCandidateV2) =>
        measurePlacementProxyV2(ir, placements, localRailClusters);
      const before = measure(candidate);
      const after = measure(compact);
      if (
        after.wireEst >= before.wireEst ||
        after.sigCross > before.sigCross ||
        after.railCross > before.railCross
      )
        continue;
    }
    const variant = {
      ...compact,
      compactSpacing: true,
      tag: `tight-polished-${candidate.tag}`,
    };
    addCandidate(variant);
    compactPolished.push(variant);
  }
  const axisSeeds: PlacementCandidateV2[] = [];
  if (evalBudget > 1 && canSearch()) {
    for (const { axes, folded } of splitStageAxesV2(ir, flowState.stageOrder)) {
      if (!canSearch() || axisSeeds.length >= routeLimit) break;
      const state = folded
        ? { ...flowState, bandCount: 2 as const }
        : flowState;
      const candidate = realize(state, folded ? "columns" : false, axes);
      if (!fitsDrafting(candidate)) continue;
      axisSeeds.push({
        ...candidate,
        tag: folded ? "folded-axis" : "split-axis",
        requiredSeed: true,
      });
    }
  }
  const distinct = new Map<string, PlacementCandidateV2>();
  for (const candidate of [
    ...macroSeeds,
    crossingSeed.candidate,
    ...(graphSeed ? [graphSeed.candidate] : []),
    ...exact,
    ...(coreCount <= 10 && foldedSeed ? [foldedSeed] : []),
    ...polished.slice(0, 1),
    ...compactPolished,
    ...compactSeeds.slice(0, 1),
    ...finalists,
    ...compactSeeds.slice(1),
    bestCand,
    ...requiredSeeds,
    ...pool,
  ]) {
    if (axisSeeds.length && !fitsDrafting(candidate)) continue;
    const sig = signature(candidate);
    if (!distinct.has(sig)) distinct.set(sig, candidate);
    if (distinct.size >= routeLimit) break;
  }
  if (axisSeeds.length) {
    // Prefer a two-row macro when shortlisted. Otherwise retain the best
    // original by proxy, including any successful one-row polish.
    const original = [...distinct.values()].sort(
      (a, b) => a.proxyEnergy - b.proxyEnergy,
    );
    const incumbent =
      original.find((c) => c.tag === "macro-2row") ?? original[0];
    // A polished variant can have a lower proxy but route worse than the
    // crossing-reduced seed. Keep that seed if it made the original cut.
    const crossing = distinct.get(signature(crossingSeed.candidate));
    const protectedSeeds = new Set<PlacementCandidateV2>();
    if (incumbent) protectedSeeds.add(incumbent);
    if (original[0]) protectedSeeds.add(original[0]);
    if (crossing) protectedSeeds.add(crossing);
    const ranked = [
      ...protectedSeeds,
      ...original.filter((c) => !protectedSeeds.has(c)),
    ];
    // Try the first alternative immediately, then protect up to three
    // original finalists before spending a second slot on a new axis.
    distinct.clear();
    for (const candidate of [
      ...ranked.slice(0, 1),
      ...axisSeeds.slice(0, 1),
      ...ranked.slice(1, 3),
      ...axisSeeds.slice(1),
      ...ranked.slice(3),
    ]) {
      const sig = signature(candidate);
      if (!distinct.has(sig)) distinct.set(sig, candidate);
      if (distinct.size >= routeLimit) break;
    }
  }
  for (const seed of [
    ...requiredSeeds,
    ...(graphSeed ? [graphSeed.candidate] : []),
  ]) {
    const sig = signature(seed);
    const candidate = distinct.get(sig);
    if (candidate) {
      distinct.set(sig, {
        ...(macroSeeds.includes(candidate) ? candidate : seed),
        requiredSeed: true,
      });
    }
  }
  // A deadline may stop routing after the first layout. Always try the
  // retained originals first so an unexpired deadline changes neither the
  // selection nor the order of these trials.
  return [...distinct.values()].sort((a, b) => {
    if (axisSeeds.length) {
      const order =
        Number(axisSeeds.includes(a)) - Number(axisSeeds.includes(b));
      if (order !== 0) return order;
    }
    return a.proxyEnergy - b.proxyEnergy;
  });
}

function mirrorPlacementSeedV2(
  ir: CompiledCircuitIR,
  candidate: PlacementCandidateV2,
): PlacementCandidateV2 | undefined {
  if (
    candidate.placements.size === 0 ||
    ir.instances.size > 10 ||
    [...ir.instances.values()].some(
      ({ fixed, kind }) => fixed || kind === "block",
    )
  ) {
    return undefined;
  }
  const xs = [...candidate.placements.values()].map(
    ({ position }) => position.x,
  );
  const reflection = snapToGrid(Math.min(...xs) + Math.max(...xs), ir.grid);
  const placements = new Map<string, Placement>();
  const reservedLabelBoxes: PlacementCandidateV2["reservedLabelBoxes"] = [];
  for (const [id, at] of candidate.placements) {
    const inst = ir.instances.get(id)!;
    const reflected = reflectOrientation(at, "left-right");
    const base = poseOf(inst, at)!;
    const pose =
      inst.poses.find(
        ({ rotation, mirror }) =>
          rotation === reflected.rotation && mirror === reflected.mirror,
      ) ??
      inst.poses.find(({ pinOffsets }) =>
        [...base.pinOffsets].every(([name, pin]) => {
          if (!pin.visible) return true;
          const peer = pinOffsets.get(name);
          return (
            peer?.visible &&
            peer.contact.x === -pin.contact.x &&
            peer.contact.y === pin.contact.y &&
            peer.outward.x === -pin.outward.x &&
            peer.outward.y === pin.outward.y
          );
        }),
      );
    if (!pose) return undefined;
    const position = { x: reflection - at.position.x, y: at.position.y };
    placements.set(id, {
      position,
      rotation: pose.rotation,
      mirror: pose.mirror,
    });
    const label = placementLabelBoundsV2(inst, pose, position);
    if (label) reservedLabelBoxes.push(label);
  }
  return {
    ...candidate,
    placements,
    reservedLabelBoxes,
    proxyEnergy: scorePlacementProxyV2(
      ir,
      placements,
      candidate.localRailClusters,
    ),
  };
}
