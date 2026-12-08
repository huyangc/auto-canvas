import { coreDeviceCountV2 } from "./component-semantics.js";
import { reflectOrientation } from "@icm/model";
import { compareIds } from "../recognize.js";
import type { AutoLayoutOptions } from "../types.js";
import { getPose, type TopologyState } from "./placer-stages.js";
import type { CompiledCircuitIR, PlacementCandidateV2 } from "./types.js";

export function placementSignatureV2(candidate: PlacementCandidateV2): string {
  return JSON.stringify(
    [...candidate.placements]
      .sort(([a], [b]) => compareIds(a, b))
      .map(([id, { position, rotation, mirror }]) => [
        id,
        position.x,
        position.y,
        rotation,
        mirror,
      ]),
  );
}

function* permutations(order: readonly number[]): Generator<number[]> {
  if (order.length === 0) {
    yield [];
    return;
  }
  for (const [i, head] of order.entries()) {
    const rest = [...order.slice(0, i), ...order.slice(i + 1)];
    for (const suffix of permutations(rest)) yield [head, ...suffix];
  }
}

function* topologyPermutations(
  ir: CompiledCircuitIR,
  state: TopologyState,
): Generator<TopologyState> {
  const stageOrders =
    ir.stages.length <= 3 ? permutations(state.stageOrder) : [state.stageOrder];
  const orderChoices = state.colOrders.map((order, index) =>
    !ir.stages[index]!.symmetry && order.length <= 4
      ? [...permutations(order)]
      : [order],
  );

  function* columnOrders(
    index: number,
    prefix: number[][],
  ): Generator<number[][]> {
    if (index === orderChoices.length) {
      yield prefix;
      return;
    }
    for (const order of orderChoices[index]!) {
      yield* columnOrders(index + 1, [...prefix, order]);
    }
  }

  // Visit stage permutations for each column combination before truncating.
  const orders = [...stageOrders];
  for (const colOrders of columnOrders(0, [])) {
    for (const stageOrder of orders) yield { ...state, stageOrder, colOrders };
  }
}

type Trial = { state: TopologyState; candidate: PlacementCandidateV2 };

export function enumerateSmallExactCandidatesV2(
  ir: CompiledCircuitIR,
  baseState: TopologyState,
  realize: (state: TopologyState) => PlacementCandidateV2,
  search?: AutoLayoutOptions["search"],
): PlacementCandidateV2[] {
  if (
    coreDeviceCountV2(ir) > 6 ||
    ir.stages.reduce((sum, stage) => sum + stage.columns.length, 0) > 5
  )
    return [];

  const canTry = () =>
    !search?.signal?.aborted &&
    (search?.deadline === undefined || Date.now() < search.deadline);
  const distinct = new Map<string, Trial>();
  const evaluate = (state: TopologyState): Trial => {
    const candidate = realize(state);
    const trial = { state, candidate };
    const signature = placementSignatureV2(candidate);
    if (!distinct.has(signature)) distinct.set(signature, trial);
    return trial;
  };
  const ranked = () =>
    [...distinct.values()].sort(
      (a, b) => a.candidate.proxyEnergy - b.candidate.proxyEnergy,
    );

  if (!canTry()) return [];
  let remaining = 48;
  for (const state of topologyPermutations(ir, baseState)) {
    if (remaining-- === 0 || !canTry()) break;
    evaluate(state);
  }

  const pairs = new Map(
    ir.stages.flatMap(({ symmetry }) => symmetry?.pairs ?? []),
  );
  const rightIds = new Set(pairs.values());
  const movable = [...ir.instances.values()].filter(
    ({ id, kind, fixed }) =>
      !fixed &&
      !rightIds.has(id) &&
      (kind === "mos" || kind === "bjt" || kind === "diode"),
  );
  for (const seed of ranked().slice(0, 2)) {
    let best = seed;
    for (let sweep = 0; sweep < 2 && canTry(); sweep++) {
      const start = best;
      for (const { id } of movable) {
        if (!canTry()) break;
        const peer = pairs.get(id);
        const poseIndex = new Map(best.state.poseIndex);
        const flips = (peer ? [id, peer] : [id]).every((member) => {
          const inst = ir.instances.get(member)!;
          if (inst.fixed) return false;
          const base = getPose(ir, best.state, member);
          if (base.rotation % 180 !== 0) return false;
          const flipped = reflectOrientation(base, "left-right");
          const index = inst.poses.findIndex(
            ({ rotation, mirror }) =>
              rotation === flipped.rotation && mirror === flipped.mirror,
          );
          if (index < 0) return false;
          poseIndex.set(member, index);
          return true;
        });
        if (!flips) continue;
        const trial = evaluate({ ...best.state, poseIndex });
        if (trial.candidate.proxyEnergy < best.candidate.proxyEnergy)
          best = trial;
      }
      if (best === start) break;
    }
  }

  return ranked()
    .slice(0, 4)
    .map(({ candidate }) => candidate);
}
