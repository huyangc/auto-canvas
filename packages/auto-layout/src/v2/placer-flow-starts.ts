import type { AutoLayoutOptions } from "../types.js";
import { coreDeviceCountV2 } from "./component-semantics.js";
import type { BranchPaths } from "./intent-spacing.js";
import { biasColumns } from "./placer-flow-bias.js";
import { complementaryInverterPairsV2 } from "./placer-pin-alignment.js";
import { alignContacts, type Alignment } from "./placer-flow-align.js";
import {
  canSearchSignalFlow,
  contactPlan,
  matchedDevices,
  type ContactPlan,
} from "./placer-flow-contacts.js";
import { estimateContacts } from "./placer-flow-estimate.js";
import { explorePoses } from "./placer-flow-poses.js";
import { signalStartsV2 } from "./placer-flow.js";
import { measurePlacementProxyV2, poseOf } from "./placer-scoring.js";
import { placementSignatureV2 } from "./placer-small-exact.js";
import { routeVisualCostV2 } from "./router-pass-selection.js";
import type {
  CompiledCircuitIR,
  PlacementCandidateV2,
  RoutedLayoutV2,
} from "./types.js";

interface Proposal {
  candidate: PlacementCandidateV2;
  cost: number;
  wire: number;
  facing: string;
}
type BranchSlot = "load" | "tap";

const stripStyles: Alignment[] = [
  { gap: 1, scale: 0.8, vertical: true, tiers: true },
  { gap: 2, scale: 0.9, vertical: false, keepOrder: true, tiers: true },
  { gap: 1, scale: 0.8, vertical: true, mirrors: true },
  { gap: 1, scale: 1, vertical: false, keepOrder: true },
  { gap: 2, scale: 1, vertical: true },
  { gap: 2, scale: 1, vertical: true, mirrors: true },
];
const compactStyles: Alignment[] = [
  { gap: 1, scale: 0.7, vertical: true },
  { gap: 1, scale: 1, vertical: false, keepOrder: true },
  { gap: 1, scale: 0.7, vertical: true, perimeter: true },
  { gap: 1, scale: 0.85, vertical: true, keepOrder: true },
  { gap: 2, scale: 1, vertical: true, mirrors: true, perimeter: true },
  { gap: 1, scale: 0.5, vertical: false, perimeter: true },
  { gap: 2, scale: 0.9, vertical: false },
].map((style) => ({ ...style, compact: true }));

// Without an external terminal, identified rail or signal root
// the circuit has no reference for orienting a strip.
function hasFreeBranch(ir: CompiledCircuitIR) {
  if (
    !ir.effectiveRails.size &&
    !ir.forwardRanks.size &&
    ![...ir.nets.values()].some(
      (n) => n.role === "input" || n.role === "output",
    )
  )
    return false;
  // Contract feedback devices into their owning stage. A single
  // closed loop has no inter-stage order to search.
  const returns = new Set(ir.feedbackModules.flatMap((m) => m.memberIds));
  if (coreDeviceCountV2(ir) - returns.size < 2) return false;
  const held = matchedDevices(ir);
  const inverters = complementaryInverterPairsV2(ir);
  for (const pair of inverters) for (const part of pair) held.add(part.id);
  for (const device of ir.instances.values()) {
    if (
      device.kind === "ground" ||
      device.kind === "vdd" ||
      device.kind === "port"
    )
      continue;
    if (!held.has(device.id)) return true;
  }
  // External terminals leave room to improve the perimeter around
  // a fully matched core. Without them keep the supply, tail and
  // return on the original common axis. Inverter chains already
  // have a dedicated orientation search.
  return (
    !inverters.length &&
    [...ir.instances.values()].some((d) => d.kind === "port") &&
    ir.stages.some(
      ({ symmetry }) => symmetry?.pairs.length && symmetry.axis.length,
    )
  );
}

// The provisional seed already expresses the orientation of a series
// stimulus path and a horizontal return. Reordering the stage must
// not fold that path back across the driven device.
function keepsFeed(
  ir: CompiledCircuitIR,
  plan: ContactPlan,
  candidate: PlacementCandidateV2,
) {
  for (const { rail, role, ends } of plan.trees) {
    if (rail) continue;
    for (const end of ends) {
      const { device } = end.body;
      const drive =
        device.kind === "source" &&
        (role === "input" || ir.forwardRanks.get(device.id) === -1);
      const output = end.body.port && role === "output";
      if (!drive && !output) continue;
      const old = plan.seed.placements.get(device.id);
      if (
        output &&
        old &&
        poseOf(device, old)?.pinOffsets.get(end.name)?.outward.x &&
        !end.body.pose.pinOffsets.get(end.name)?.outward.x
      )
        return false;
      const pin = (e: typeof end) => {
        const pos = candidate.placements.get(e.body.device.id)!.position;
        const q = e.body.pose.pinOffsets.get(e.name)!.contact;
        return { x: pos.x + q.x, y: pos.y + q.y };
      };
      const here = pin(end);
      for (const q of ends) {
        if (q === end || q.body.port) continue;
        const peer = pin(q);
        if (
          drive &&
          (peer.x <= here.x ||
            (q.body.device.kind === "passive" &&
              q.body.pose.pinOffsets.get(q.name)?.outward.x &&
              peer.y !== here.y))
        )
          return false;
        if (
          output &&
          end.body.pose.pinOffsets.get(end.name)?.outward.x &&
          peer.x >= here.x
        )
          return false;
      }
    }
  }
  return true;
}

const poseSlots = 16;
const stripSlots = 6;
const branchSlots = 2;

// Never let a short local return displace a trunk or shunt layout on
// an estimate alone. Reserve their places before sorting the final list.
export function stripShortlist<T extends { cost: number }>(
  regular: T[],
  shunts: T[],
  alternate: T[],
  evaluations: number,
) {
  const byCost = (a: T, b: T) => a.cost - b.cost;
  const chosen = regular.sort(byCost).slice(0, stripSlots);
  const room = stripSlots - chosen.length;
  chosen.push(...shunts.sort(byCost).slice(0, branchSlots));
  const free = Math.min(room, branchSlots, evaluations - chosen.length);
  if (free > 0) chosen.push(...alternate.sort(byCost).slice(0, free));
  return chosen.sort(byCost).slice(0, evaluations);
}

// A tap layout must fit the existing strip budget. Keep every ordinary
// proposal and use its longest estimated wire length as a limit.
export function completeStrip<T extends { cost: number; wire: number }>(
  chosen: T[],
  taps: T[],
  evaluations: number,
) {
  const free = Math.min(
    branchSlots,
    Math.min(stripSlots + branchSlots, evaluations) - chosen.length,
  );
  if (free <= 0 || !taps.length || !chosen.length) return chosen;
  const limit = Math.max(...chosen.map((p) => p.wire));
  return [
    ...chosen,
    ...taps
      .filter((p) => p.wire <= limit)
      .sort((a, b) => a.cost - b.cost)
      .slice(0, free),
  ];
}

function compactSearch(ir: CompiledCircuitIR) {
  return coreDeviceCountV2(ir) <= 10 && ir.instances.size <= 22;
}

// The first group covers distinct orientations, the second explores
// spacings. Keep real routes from each so several pitches of one
// orientation cannot crowd out every alternative before edit replay.
export function flowFinalists(
  ir: CompiledCircuitIR,
  routes: readonly (RoutedLayoutV2 | undefined)[],
) {
  const complete = (
    route: RoutedLayoutV2 | undefined,
  ): route is RoutedLayoutV2 =>
    !!route && !route.unroutedNets.length && !route.envelopeBreaches;
  if (!compactSearch(ir)) return routes.filter(complete);
  const best = (trials: typeof routes) => {
    const group = trials.filter(complete);
    return group.length <= 4
      ? group
      : group
          .sort(
            (a, b) =>
              routeVisualCostV2(a, ir.grid) - routeVisualCostV2(b, ir.grid),
          )
          .slice(0, 4);
  };
  return [
    ...best(routes.slice(0, poseSlots)),
    ...best(routes.slice(poseSlots)),
  ];
}

export function initialFlowLayouts(
  ir: CompiledCircuitIR,
  options: AutoLayoutOptions,
  originals: readonly PlacementCandidateV2[],
  primary: PlacementCandidateV2,
  paths: BranchPaths,
): PlacementCandidateV2[] {
  const stop = () => !!options.search?.signal?.aborted;
  if (!canSearchSignalFlow(ir, options, primary) || !hasFreeBranch(ir))
    return [];
  const compact = compactSearch(ir);
  // The multi-pose search needs a full four-way shortlist. Retain
  // the small exact search alone when the budget cannot cover it.
  const evaluations = options.search?.evaluations ?? 24;
  if (compact && evaluations < 4) return [];
  // Large custom blocks with many pins use the single-pose strip
  // search. Bound the work per pose during the compact search.
  const varyPoses =
    compact &&
    [...ir.nets.values()].reduce((n, net) => n + net.terminals.length, 0) <= 64;
  const seeds = compact
    ? [primary]
    : [primary, ...signalStartsV2(ir, options, originals, primary)];
  const seen = new Set(originals.map(placementSignatureV2));
  const measure = (c: PlacementCandidateV2) =>
    measurePlacementProxyV2(ir, c.placements, c.localRailClusters);
  const base = measure(primary);
  const bias = biasColumns(ir, paths, primary);
  const proposals: Proposal[] = [];
  const returns: Proposal[] = [];
  const loadRows = new Map<string, Proposal>();
  const taps = new Map<string, Proposal>();
  const tapTrials: (() => void)[] = [];
  for (const seed of seeds) {
    if (stop()) return [];
    const alternate = seed.tag === "signal-return";
    if (alternate && proposals.length >= Math.min(stripSlots, evaluations))
      continue;
    const plan = contactPlan(ir, seed, bias);
    if (!plan) continue;
    const offer = (candidate: PlacementCandidateV2, extra?: BranchSlot) => {
      const sig = placementSignatureV2(candidate);
      if (seen.has(sig)) return;
      // A local input/output return gives a direct stage assignment.
      // A repeated shunt alone is weaker evidence. Limit its variants
      // independently so changing the pitch cannot crowd out a strip.
      if ((extra || alternate) && loadRows.has(sig)) return;
      if (extra === "tap" && taps.has(sig)) return;
      if (!extra) {
        seen.add(sig);
        loadRows.delete(sig);
      }
      if (compact && !keepsFeed(ir, plan, candidate)) return;
      const pressure = bias?.cost(candidate) ?? 0;
      if (!Number.isFinite(pressure)) return;
      const proxy = measure(candidate);
      let cost = estimateContacts(plan, candidate, proxy);
      if (!compact) {
        const defects = (
          ["potInv", "oriViol", "symViol", "brokenStacks", "flowInv"] as const
        ).reduce((sum, key) => sum + Math.max(0, proxy[key] - base[key]), 0);
        const direct =
          2.8 * proxy.sigCross +
          4.8 * proxy.railCross +
          proxy.bendEst +
          proxy.wireEst / 1200 +
          proxy.bodyCrossPen / 160;
        cost = (cost + direct) / 2 + 8 * defects + pressure;
      }
      const proposal = {
        candidate: { ...candidate, proxyEnergy: proxy.score },
        cost,
        wire: proxy.wireEst,
        facing: compact
          ? plan.bodies.map(({ pose }) => pose.rotation + pose.mirror).join()
          : "",
      };
      if (extra === "tap") taps.set(sig, proposal);
      else if (extra === "load") loadRows.set(sig, proposal);
      else if (alternate) returns.push(proposal);
      else proposals.push(proposal);
      return cost;
    };
    const generate = (
      variant?: Pick<Alignment, "taps" | "repeated">,
      extra?: BranchSlot,
    ) => {
      let lowest = Infinity;
      for (const style of compact ? compactStyles : stripStyles) {
        if (stop()) break;
        const result = alignContacts(
          plan,
          variant ? { ...style, ...variant } : style,
          stop,
        );
        if (result) lowest = Math.min(lowest, offer(result, extra) ?? Infinity);
      }
      return lowest;
    };
    if (seed !== primary && !plan.dividers.length) offer(seed);
    if (varyPoses) explorePoses(plan, generate, stop);
    else generate();
    const { shunts, bridges, localLoads } = plan.patterns;
    // Keep the ordinary independent motion as well as a placement
    // that preserves the output branch. Give repeated rows precedence.
    if (
      !stop() &&
      !alternate &&
      localLoads.length &&
      (compact || !shunts.length)
    )
      generate({ repeated: "local-loads" }, compact ? undefined : "load");
    // A shunt row is independent of the orientation and centring of a
    // feedback arm. Try it before changing any of the bridge poses.
    if (!stop() && !compact && !alternate && shunts.length)
      generate({ repeated: "shunts" }, "load");
    if (
      !compact &&
      !alternate &&
      evaluations > stripSlots &&
      plan.trees.some((t) => !t.rail && t.ends.length >= 3)
    )
      tapTrials.push(() => generate({ taps: true }, "tap"));
    if (!stop() && (bridges.length || (compact && shunts.length))) {
      const prior = bridges.map(({ arm }) => arm.pose);
      for (const { arm, pose } of bridges) arm.pose = pose;
      generate({ repeated: "all" });
      for (const [i, { arm }] of bridges.entries()) arm.pose = prior[i]!;
    }
  }
  if (stop()) return [];
  if (!compact) {
    const chosen = stripShortlist(
      proposals,
      [...loadRows.values()],
      returns,
      evaluations,
    );
    // Count vacancies after deduplication and feedback selection.
    // Even two shunt rows can leave room in the general slots.
    if (
      chosen.length &&
      chosen.length < Math.min(evaluations, stripSlots + branchSlots)
    )
      for (const trial of tapTrials) {
        if (stop()) return [];
        trial();
      }
    if (stop()) return [];
    return completeStrip(chosen, [...taps.values()], evaluations).map(
      (p) => p.candidate,
    );
  }
  proposals.sort((a, b) => a.cost - b.cost);
  const chosen = proposals.slice(0, 8);
  // Leave half the first group for other orientations.
  const tried = new Set(chosen.map((p) => p.facing));
  for (const p of proposals) {
    if (chosen.length === poseSlots) break;
    const key = p.facing;
    if (tried.has(key)) continue;
    tried.add(key);
    chosen.push(p);
  }
  for (const p of proposals) {
    if (chosen.length >= 24 || chosen.length >= evaluations) break;
    if (!chosen.includes(p)) chosen.push(p);
  }
  return chosen.slice(0, evaluations).map((p) => p.candidate);
}
