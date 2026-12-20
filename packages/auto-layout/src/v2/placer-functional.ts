import { polishPinAlignmentV2 } from "./placer-pin-alignment.js";
import type { DerivedRect } from "@icm/model";
import type { AutoLayoutOptions } from "../types.js";
import { isTrueRailV2 } from "./placement-rails.js";
import { flowEdgesBetweenNodesV2 } from "./dc-spine-compaction.js";
import { functionalGraphV2 } from "./placer-macro-floorplan.js";
import { buildInitialState, type TopologyState } from "./placer-stages.js";
import { findGainStagesV2 } from "./cascade-rows.js";
import { realizeCoordinatesV2 } from "./parametric-placer.js";
import { placementSignatureV2 } from "./placer-small-exact.js";
import type { CompiledCircuitIR, PlacementCandidateV2 } from "./types.js";

type Rows = [number[], number[]];
type Graph = ReturnType<typeof functionalGraphV2>;

// Work in grid steps. Signal connections bind a driver to its loads.
// Supply fanout must not join unrelated stages into one large module.
function floorplans(
  ir: CompiledCircuitIR,
  { units, links }: Graph,
  stop: () => boolean,
) {
  const unitOf = new Map(
    units.flatMap((u, i) => u.members.map((id) => [id, i] as const)),
  );
  const flow = flowEdgesBetweenNodesV2(ir, unitOf);
  const onNet = new Map<string, Set<number>>();
  for (const net of ir.nets.values()) {
    if (net.isRail || isTrueRailV2(ir, net.logicalNetId)) continue;
    const owners = onNet.get(net.logicalNetId) ?? new Set<number>();
    for (const { instanceId } of net.terminals) {
      const i = unitOf.get(instanceId);
      if (i !== undefined) owners.add(i);
    }
    onNet.set(net.logicalNetId, owners);
  }
  // A passive return path can span two different signal nets. Its
  // endpoints otherwise look disconnected in the column graph.
  const returns = ir.feedbackModules.map((m) => ({
    id: m.id,
    ends: [
      ...new Set([...(onNet.get(m.netA) ?? []), ...(onNet.get(m.netB) ?? [])]),
    ],
  }));
  const widths = units.map((u) => u.width / ir.grid);
  function cost(rows: Rows) {
    const x: number[] = [],
      y: number[] = [];
    const lengths = rows.map((row, k) => {
      let left = 0;
      for (const i of row) {
        const w = widths[i]!;
        x[i] = left + w / 2;
        y[i] = k;
        left += w;
      }
      return left;
    });
    const width = Math.max(...lengths);
    let score = width * 0.35;
    for (const { a, b, weight } of links) {
      if (x[a] === undefined || x[b] === undefined) continue;
      score += weight * (Math.abs(x[a] - x[b]) + (y[a] === y[b] ? 0 : 16));
    }
    for (const { from, to } of flow) {
      if (x[from] === undefined || x[to] === undefined) continue;
      score += Math.max(0, x[from] - x[to]) + (y[from] === y[to] ? 0 : 6);
    }
    for (const { ends } of returns) {
      const xs = ends.flatMap((i) => x[i] ?? []);
      if (xs.length > 1) score += Math.max(...xs) - Math.min(...xs);
    }
    for (const [i, u] of units.entries()) {
      const at = x[i];
      if (at === undefined) continue;
      if (u.input || u.bias) score += 0.5 * at;
      if (u.output) score += 0.5 * (width - at);
    }
    return score;
  }
  // A bounded beam can separate interleaved branches without having
  // to choose a single break in the linear flow order.
  const order = units.map((_, i) => i);
  let beam: { rows: Rows; score: number }[] = [{ rows: [[0], []], score: 0 }];
  for (const i of order.slice(1)) {
    if (stop()) return [];
    beam = beam
      .flatMap(({ rows: [a, b] }) => {
        const choices: Rows[] = [
          [[...a, i], b],
          [a, [...b, i]],
        ];
        return choices.map((rows) => ({ rows, score: cost(rows) }));
      })
      .sort((a, b) => a.score - b.score)
      .slice(0, 16);
  }
  // Optimize order inside each row, retaining paired and shared-axis
  // columns as rigid units. Try a return sweep for cyclic paths.
  const plans: Rows[] = [[order, []]];
  const split = beam.find((t) => t.rows[1].length)?.rows;
  if (split) plans.push(split);
  return plans.map((rows) => {
    let best = cost(rows);
    for (const k of [0, 1] as const) {
      const current = rows[k];
      if (current.length < 2) continue;
      const tryOrder = (row: number[]) => {
        const trial: Rows = [...rows];
        trial[k] = row;
        const score = cost(trial);
        if (score < best - 1e-8) {
          best = score;
          rows = trial;
        }
      };
      tryOrder([...current].reverse());
      for (let i = 0; i < current.length && !stop(); i++) {
        const trial = [...rows[k]];
        const [moved] = trial.splice(i, 1);
        for (let j = 0; j <= trial.length; j++) {
          if (i !== j)
            tryOrder([...trial.slice(0, j), moved!, ...trial.slice(j)]);
        }
      }
    }
    const lower = new Set(rows[1]);
    const feedbackAbove = new Map(
      returns.map(({ id, ends }) => [
        id,
        rows[1].length > 0 &&
          ends.filter((i) => lower.has(i)).length * 2 < ends.length,
      ]),
    );
    const sections = rows.map((row) => row.flatMap((i) => units[i]!.sections));
    return {
      stageSections: sections.flat(),
      bandCount: rows[1].length ? (2 as const) : (1 as const),
      bandSplitStageIndex: sections[0]!.length,
      feedbackAbove,
    };
  });
}

// A single placement proxy can try every triple of terminals on a net.
// Bound even a single non-interruptible realization on timed searches,
// including split logical nets on multipin symbols.
function boundedPinWork(ir: CompiledCircuitIR) {
  const counts = new Map<string, number>();
  let total = 0;
  for (const { logicalNetId, terminals } of ir.nets.values()) {
    total += terminals.length;
    const fanout = (counts.get(logicalNetId) ?? 0) + terminals.length;
    if (total > 128 || fanout > 16) return false;
    counts.set(logicalNetId, fanout);
  }
  return true;
}

export function generateFunctionalCandidatesV2(
  ir: CompiledCircuitIR,
  options: AutoLayoutOptions,
  locked: readonly { id: string; bounds: DerivedRect }[],
  originals: readonly PlacementCandidateV2[] = [],
  triedStart?: PlacementCandidateV2,
) {
  const { evaluations = 24, signal } = options.search ?? {};
  // Share one cutoff with the pin-alignment sweeps, leaving time for routing.
  const deadline =
    options.search?.deadline === undefined
      ? undefined
      : options.search.deadline - 80;
  const stop = () =>
    !!signal?.aborted || (deadline !== undefined && Date.now() >= deadline);
  const choices: PlacementCandidateV2[] = [];
  if (
    evaluations < 2 ||
    stop() ||
    options.partition ||
    ir.source.constraints.length ||
    ir.source.layoutGroups.length ||
    ir.source.drafting?.objects.some((o) => o.locked || o.kind !== "text") ||
    ir.instances.size > 64 ||
    ir.nets.size > 128 ||
    (deadline !== undefined && !boundedPinWork(ir)) ||
    [...ir.instances.values()].some((i) => i.fixed)
  )
    return choices;
  const base = buildInitialState(ir, "flow");
  const graph = functionalGraphV2(ir, base);
  if (
    !graph.units.length ||
    graph.units.length > 18 ||
    graph.links.length > 128
  )
    return choices;
  const seen = new Set(originals.map(placementSignatureV2));
  // A contact layout may have won the initial comparison. Do not
  // retry it or use its proxy to tighten the original route cutoff.
  if (triedStart) seen.add(placementSignatureV2(triedStart));
  const gains = findGainStagesV2(ir);
  for (const plan of floorplans(ir, graph, stop)) {
    if (stop()) break;
    const state: TopologyState = {
      ...(plan.bandCount === 2 ? base : buildInitialState(ir, "compact")),
      ...plan,
    };
    if (stop()) break;
    const raw = realizeCoordinatesV2(ir, state, gains, locked, "functional");
    if (stop()) break;
    const candidate = polishPinAlignmentV2(ir, raw, () => !stop());
    if (stop()) break;
    const sig = placementSignatureV2(candidate);
    if (seen.has(sig)) continue;
    seen.add(sig);
    choices.push({
      ...candidate,
      tag: plan.bandCount === 2 ? "functional-rows" : "functional-strip",
    });
  }
  // Preserve the ordinary finalists. Only buy a second full route at
  // four or more evaluations. Tiny budgets need a competitive proxy.
  const best = Math.min(...originals.map((c) => c.proxyEnergy));
  const limit =
    best + Math.max(4000, Math.abs(best) * (evaluations < 4 ? 0.05 : 0.55));
  return choices
    .filter((c) => c.proxyEnergy <= limit)
    .sort((a, b) => a.proxyEnergy - b.proxyEnergy)
    .slice(0, evaluations < 4 ? 1 : 2);
}
