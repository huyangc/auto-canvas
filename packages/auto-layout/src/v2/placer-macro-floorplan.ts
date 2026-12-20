import { isTrueRailV2 } from "./placement-rails.js";
import { coreDeviceCountV2 } from "./component-semantics.js";
import {
  buildColumnBox,
  type StageSectionV2,
  type TopologyState,
} from "./placer-stages.js";
import type { CompiledCircuitIR, CompiledNetV2, StageNodeV2 } from "./types.js";

const targetMaxDevices = 10;
const maxExactClusters = 6;

interface Unit {
  sections: StageSectionV2[];
  members: string[];
  width: number;
  fixed: boolean;
  bias: boolean;
  input: boolean;
  output: boolean;
}

interface Link {
  a: number;
  b: number;
  net: string;
  weight: number;
}

interface Cluster {
  units: number[];
  devices: number;
  width: number;
  fixed: boolean;
}

export interface MacroFloorplanV2 {
  clusters: readonly StageSectionV2[][];
  oneRow: TopologyState;
  twoRow?: TopologyState;
}

// A stage can include a remote bias feed. Moving the entire stage to
// shorten that feed also moves both signal paths. Only release columns
// that contain no part of the matched core (including the tail).
function stageSections(
  stageIndex: number,
  stage: StageNodeV2,
  order: number[],
  separate: boolean,
): StageSectionV2[] {
  const symmetry = stage.symmetry;
  if (!symmetry) return order.map((i) => ({ stageIndex, columns: [i] }));
  const whole = [{ stageIndex, columns: order }];
  if (!separate) return whole;
  const matched = new Set([...symmetry.axis, ...symmetry.pairs.flat()]);
  const core = order.filter((i) =>
    stage.columns[i]!.members.some((id) => matched.has(id)),
  );
  if (!core.length || core.length === order.length) return whole;
  return order.flatMap<StageSectionV2>((i) => {
    if (i === core[0]) return [{ stageIndex, columns: core }];
    return core.includes(i)
      ? []
      : [{ stageIndex, columns: [i], auxiliary: true }];
  });
}

export function columnUnits(
  ir: CompiledCircuitIR,
  base: TopologyState,
  separate = false,
): Unit[] {
  const units: Unit[] = [];
  const cohorts = new Map<string, Unit>();
  const fixedPlacements = new Map(
    ir.cleaned.instances.flatMap(({ id, placement }) =>
      ir.instances.get(id)?.fixed && placement
        ? [[id, placement] as const]
        : [],
    ),
  );
  for (const stageIndex of base.stageOrder) {
    const stage = ir.stages[stageIndex]!;
    const order = base.colOrders[stageIndex]!;
    const columns = base.stageMirror[stageIndex] ? [...order].reverse() : order;
    const cohort = ir.sharedStageAxes.get(stage.id);
    const sections: StageSectionV2[] = cohort
      ? [{ stageIndex, columns }]
      : stageSections(stageIndex, stage, columns, separate);
    for (const section of sections) {
      const group = section.columns;
      if (!group.length) continue;
      const members = group.flatMap((i) => stage.columns[i]!.members);
      const width = group.reduce((sum, i) => {
        const box = buildColumnBox(
          ir,
          base,
          stage.columns[i]!,
          i,
          fixedPlacements,
          true,
        );
        return sum + box.maxX - box.minX + 3 * ir.grid;
      }, 0);
      const fixed = members.some((id) => ir.instances.get(id)?.fixed);
      const existing = cohort && cohorts.get(cohort);
      if (existing) {
        existing.sections.push(section);
        existing.members.push(...members);
        existing.width = Math.max(existing.width, width);
        existing.fixed ||= fixed;
        existing.bias &&= stage.role === "bias";
      } else {
        const unit = {
          sections: [section],
          members,
          width,
          fixed,
          bias: section.auxiliary
            ? stage.columns[group[0]!]!.role === "bias"
            : stage.role === "bias",
          input: false,
          output: false,
        };
        units.push(unit);
        if (cohort) cohorts.set(cohort, unit);
      }
    }
  }
  return units;
}

function connectivity(ir: CompiledCircuitIR, units: Unit[]): Link[] {
  const unitOf = new Map(
    units.flatMap(({ members }, index) =>
      members.map((id) => [id, index] as const),
    ),
  );
  const nets = new Map<string, CompiledNetV2["terminals"]>();
  for (const net of ir.nets.values()) {
    if (net.isRail || isTrueRailV2(ir, net.logicalNetId)) continue;
    const terminals = nets.get(net.logicalNetId) ?? [];
    terminals.push(...net.terminals);
    nets.set(net.logicalNetId, terminals);
  }
  const links: Link[] = [];
  for (const [net, terminals] of nets) {
    const owners = [
      ...new Set(
        terminals.flatMap(({ instanceId }) => {
          const unit = unitOf.get(instanceId);
          return unit === undefined ? [] : [unit];
        }),
      ),
    ];
    const weight = 1 / Math.max(1, terminals.length - 1);
    const direction = ir.logicalRoles.byNet.get(net);
    for (const [index, a] of owners.entries()) {
      const unit = units[a]!;
      unit.input ||= direction === "input";
      unit.output ||= direction === "output";
      for (const b of owners.slice(index + 1))
        links.push({ a, b, net, weight });
    }
  }
  return links;
}

function clusterUnits(units: Unit[], links: Link[]): Cluster[] {
  const affinity = units.map(() => units.map(() => 0));
  for (const { a, b, weight } of links) {
    affinity[a]![b]! += weight;
    affinity[b]![a]! += weight;
  }

  const clusters = units.map(({ members, width, fixed }, i) => ({
    units: [i],
    devices: members.length,
    width,
    fixed,
  }));
  while (clusters.length > 2) {
    let best:
      { a: number; b: number; affinity: number; devices: number } | undefined;
    for (const [a, left] of clusters.entries()) {
      if (left.fixed) continue;
      for (let b = a + 1; b < clusters.length; b++) {
        const right = clusters[b]!;
        const devices = left.devices + right.devices;
        if (right.fixed || devices > targetMaxDevices) continue;
        const weight = left.units.reduce(
          (sum, i) =>
            right.units.reduce((total, j) => total + affinity[i]![j]!, sum),
          0,
        );
        // Normalize for cluster size so a large block does not absorb every
        // weakly connected singleton on a shared bias bus.
        const score =
          weight / Math.sqrt(left.units.length * right.units.length);
        if (clusters.length <= maxExactClusters && score < 1 / targetMaxDevices)
          continue;
        if (
          !best ||
          score > best.affinity ||
          (score === best.affinity && devices < best.devices)
        ) {
          best = { a, b, affinity: score, devices };
        }
      }
    }
    if (!best) break;
    const left = clusters[best.a]!;
    const right = clusters[best.b]!;
    left.units.push(...right.units);
    left.devices = best.devices;
    left.width += right.width;
    clusters.splice(best.b, 1);
  }
  return clusters;
}

function orderClusters(
  clusters: Cluster[],
  units: Unit[],
  links: Link[],
): Cluster[] {
  const side = ({ units: members }: Cluster) => {
    const input = members.some((i) => units[i]!.input);
    const output = members.some((i) => units[i]!.output);
    if (input !== output) return input ? -1 : 1;
    return members.every((i) => units[i]!.bias) ? -2 : 0;
  };
  const seed = clusters
    .map((_, index) => index)
    .sort((a, b) => side(clusters[a]!) - side(clusters[b]!));
  const owner: number[] = [];
  clusters.forEach(({ units }, i) =>
    units.forEach((unit) => {
      owner[unit] = i;
    }),
  );
  const weights = clusters.map(() => clusters.map(() => 0));
  for (const { a, b, weight } of links) {
    const left = owner[a]!;
    const right = owner[b]!;
    weights[left]![right]! += weight;
    weights[right]![left]! += weight;
  }
  const span = (order: number[]) =>
    order.reduce(
      (sum, a, i) =>
        sum +
        order
          .slice(i + 1)
          .reduce(
            (cost, b, distance) => cost + weights[a]![b]! * (distance + 1),
            0,
          ),
      0,
    );
  let best = seed;
  let bestCost = span(seed);
  const visit = (prefix: number[], rest: number[]) => {
    if (!rest.length) {
      const cost = span(prefix);
      if (cost < bestCost - 1e-9) {
        best = prefix;
        bestCost = cost;
      }
      return;
    }
    for (const [i, index] of rest.entries()) {
      if (side(clusters[index]!) !== side(clusters[rest[0]!]!)) break;
      visit(
        [...prefix, index],
        rest.filter((_, j) => j !== i),
      );
    }
  };
  if (seed.length <= maxExactClusters) {
    visit([], seed);
  } else {
    // Atomic or fixed units can make a six-cluster partition infeasible.
    for (let sweep = 0; sweep < 2; sweep++) {
      for (let i = 1; i < best.length; i++) {
        const left = best[i - 1]!;
        const right = best[i]!;
        if (side(clusters[left]!) !== side(clusters[right]!)) continue;
        const order = [...best];
        order[i - 1] = right;
        order[i] = left;
        const cost = span(order);
        if (cost < bestCost - 1e-9) {
          best = order;
          bestCost = cost;
        }
      }
    }
  }
  return best.map((i) => clusters[i]!);
}

function orderColumns(clusters: Cluster[], links: Link[]): void {
  const position: number[] = [];
  let start = 0;
  for (const cluster of clusters) {
    cluster.units.sort((a, b) => a - b);
    cluster.units.forEach((unit, i) => {
      position[unit] = start + i;
    });
    start += cluster.units.length;
  }

  start = 0;
  for (const cluster of clusters) {
    const offset = start;
    start += cluster.units.length;
    if (cluster.units.length < 2) continue;
    const members = new Set(cluster.units);
    // Neighbor-cluster endpoints stay fixed during this cluster's sweeps.
    const localLinks = links.filter(
      ({ a, b }) => members.has(a) || members.has(b),
    );
    if (!localLinks.length) continue;
    const score = (order: number[]) => {
      order.forEach((unit, i) => {
        position[unit] = offset + i;
      });
      const spans = localLinks.map(({ a, b, net, weight }) => ({
        left: Math.min(position[a]!, position[b]!),
        right: Math.max(position[a]!, position[b]!),
        net,
        weight,
      }));
      let cost = 0;
      for (const [i, a] of spans.entries()) {
        cost += a.weight * (a.right - a.left);
        // Interleaved endpoints compete for tracks on the same side of a strip.
        for (let j = 0; j < i; j++) {
          const b = spans[j]!;
          if (
            a.net !== b.net &&
            ((a.left < b.left && b.left < a.right && a.right < b.right) ||
              (b.left < a.left && a.left < b.right && b.right < a.right))
          ) {
            cost += a.weight * b.weight;
          }
        }
      }
      return cost;
    };

    let best = cluster.units;
    let bestCost = score(best);
    for (let sweep = 0; sweep < 2; sweep++) {
      const previous = best;
      score(best);
      const centers = best.map((unit) => {
        let weight = 0;
        let sum = 0;
        for (const link of localLinks) {
          const peer =
            link.a === unit ? link.b : link.b === unit ? link.a : undefined;
          if (peer === undefined) continue;
          weight += link.weight;
          sum += link.weight * position[peer]!;
        }
        return { unit, center: weight ? sum / weight : position[unit]! };
      });
      const barycenter = centers
        .sort((a, b) => a.center - b.center)
        .map(({ unit }) => unit);
      const consider = (order: number[]) => {
        const cost = score(order);
        if (cost < bestCost - 1e-9) {
          best = order;
          bestCost = cost;
        }
      };
      consider(barycenter);
      for (let i = 0; i < best.length - 1; i++) {
        for (let j = i + 2; j <= best.length; j++) {
          consider([
            ...best.slice(0, i),
            ...best.slice(i, j).reverse(),
            ...best.slice(j),
          ]);
        }
      }
      if (best === previous) break;
    }
    cluster.units = best;
    score(best);
  }
}

function splitBoundary(clusters: Cluster[], links: Link[]): number | undefined {
  const width = clusters.reduce((sum, cluster) => sum + cluster.width, 0);
  const firstRow = new Set<number>();
  let firstWidth = 0;
  let bestCost = Infinity;
  let split: number | undefined;
  for (const [index, cluster] of clusters.slice(0, -1).entries()) {
    firstWidth += cluster.width;
    for (const unit of cluster.units) firstRow.add(unit);
    const cut = links.reduce(
      (sum, { a, b, weight }) =>
        sum + (firstRow.has(a) !== firstRow.has(b) ? weight : 0),
      0,
    );
    const cost = Math.max(firstWidth, width - firstWidth) + 40 * cut;
    if (cost < bestCost) {
      bestCost = cost;
      split = index + 1;
    }
  }
  return split;
}

/** Build contiguous macro strips. A stage section is atomic if it owns a symmetry axis. */
export function buildMacroClusterPlanV2(
  ir: CompiledCircuitIR,
  baseState: TopologyState,
): MacroFloorplanV2 | undefined {
  // S/M stays on the existing search even when its devices occupy many columns.
  if (coreDeviceCountV2(ir) <= 10) return;
  const units = columnUnits(ir, baseState);
  if (!units.length) return;
  const links = connectivity(ir, units);
  const ordered = orderClusters(clusterUnits(units, links), units, links);
  orderColumns(ordered, links);
  const clusters = ordered.map(({ units: members }) => {
    const sections: StageSectionV2[] = [];
    for (const { stageIndex, columns } of members.flatMap(
      (i) => units[i]!.sections,
    )) {
      const previous = sections.at(-1);
      if (previous?.stageIndex === stageIndex) {
        sections[sections.length - 1] = {
          stageIndex,
          columns: [...previous.columns, ...columns],
        };
      } else {
        sections.push({ stageIndex, columns });
      }
    }
    return sections;
  });
  const oneRow: TopologyState = {
    ...baseState,
    stageSections: clusters.flat(),
    bandCount: 1,
  };
  delete oneRow.bandSplitStageIndex;
  const split = splitBoundary(ordered, links);
  return {
    clusters,
    oneRow,
    ...(split !== undefined
      ? {
          twoRow: {
            ...oneRow,
            bandCount: 2,
            bandSplitStageIndex: clusters
              .slice(0, split)
              .reduce((sum, sections) => sum + sections.length, 0),
          },
        }
      : {}),
  };
}

/** Reuse the macro planner's atomic columns and rail-filtered signal graph. */
export function functionalGraphV2(ir: CompiledCircuitIR, state: TopologyState) {
  const units = columnUnits(ir, state);
  return { units, links: connectivity(ir, units) };
}
