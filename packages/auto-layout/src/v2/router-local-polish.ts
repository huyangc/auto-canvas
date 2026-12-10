import type { RoutedLayoutV2 } from "./types.js";
import { compareIds } from "../recognize.js";
import type { Point } from "@icm/model";
import { canTurnAtTip, type RoutingPin } from "./router-pin-exits.js";
import { routeVisualCostV2 } from "./router-pass-selection.js";
import {
  addNetToCongestion,
  removeNetFromCongestion,
  type CongestionMap,
  type RoutingGrid,
} from "./router-grid.js";

export function hasRouteConflictV2(id: string, congestion: CongestionMap) {
  const footprint = congestion.footprints.get(id);
  if (!footprint) return false;
  const foreign = (owners: ReadonlySet<string> | undefined) =>
    owners && owners.size > Number(owners.has(id));
  return (
    footprint.edges.some((edge) => foreign(congestion.edges[edge])) ||
    footprint.horiz.some((vertex) =>
      foreign(congestion.nodeTouch.get(vertex)),
    ) ||
    footprint.vert.some((vertex) =>
      foreign(congestion.nodeTouch.get(vertex)),
    ) ||
    footprint.touch.some(
      (vertex) =>
        foreign(congestion.nodeTouch.get(vertex)) ||
        foreign(congestion.horizPass.get(vertex)) ||
        foreign(congestion.vertPass.get(vertex)),
    )
  );
}

function measureNet(
  id: string,
  paths: Point[][],
  congestion: CongestionMap,
  terminals: readonly RoutingPin[],
) {
  const footprint = congestion.footprints.get(id)!;
  const selfIsRail = congestion.railNets.has(id);
  const crosses = new Set<number>();
  const railCrosses = new Set<number>();
  for (const [vertices, other] of [
    [footprint.horiz, congestion.vertPass],
    [footprint.vert, congestion.horizPass],
  ] as const) {
    for (const vertex of vertices) {
      const owners = other.get(vertex);
      if (owners && owners.size > Number(owners.has(id))) {
        crosses.add(vertex);
        if (
          selfIsRail ||
          [...owners].some(
            (owner) => owner !== id && congestion.railNets.has(owner),
          )
        ) {
          railCrosses.add(vertex);
        }
      }
    }
  }
  let bends = 0;
  let sidewaysDepartures = 0;
  let wireLength = 0;
  for (const path of paths) {
    if (path.length < 2) continue;
    bends += path.length - 2;
    for (const [end, next] of [
      [path[0]!, path[1]!],
      [path.at(-1)!, path.at(-2)!],
    ] as const) {
      const terminal = terminals.find(
        ({ landing }) => landing.x === end.x && landing.y === end.y,
      );
      if (terminal) {
        const dx = Math.sign(next.x - end.x);
        const dy = Math.sign(next.y - end.y);
        if (dx !== terminal.outward.x || dy !== terminal.outward.y) {
          if (canTurnAtTip(terminal, dx, dy)) bends++;
          else sidewaysDepartures++;
        }
      }
    }
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1]!;
      const b = path[i]!;
      wireLength += Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
    }
  }
  return {
    envelopeBreaches: 0,
    crossings: crosses.size,
    railCrossings: railCrosses.size,
    bends,
    sidewaysDepartures,
    wireLength,
  };
}

/** Re-rank the worst signal nets after each improving sweep. */
export function polishSettledRoutesV2(
  routes: Map<string, Point[][]>,
  graph: RoutingGrid,
  congestion: CongestionMap,
  grid: number,
  terminalsOf: (id: string) => readonly RoutingPin[],
  reroute: (id: string) => { polylines: Point[][]; failed: boolean },
  canContinue: () => boolean = () => true,
  maxNets = 10,
) {
  if ([...routes.keys()].some((id) => hasRouteConflictV2(id, congestion)))
    return false;
  const cost = (metrics: ReturnType<typeof measureNet>) =>
    routeVisualCostV2(metrics, grid);
  const worst = () =>
    [...routes]
      .filter(([id]) => !congestion.railNets.has(id))
      .map(([id, paths]) => {
        const terminals = terminalsOf(id);
        const { crossings, bends, sidewaysDepartures } = measureNet(
          id,
          paths,
          congestion,
          terminals,
        );
        return {
          id,
          terminals,
          severity: crossings * 3 + bends + sidewaysDepartures,
        };
      })
      .filter(({ severity }) => severity > 0)
      .sort((a, b) => b.severity - a.severity || compareIds(a.id, b.id))
      .slice(0, maxNets);

  let changed = false;
  for (let pass = 0; pass < 2 && canContinue(); pass++) {
    let improved = false;
    for (const { id, terminals } of worst()) {
      if (!canContinue()) return changed;
      const before = routes.get(id)!;
      const beforeMetrics = measureNet(id, before, congestion, terminals);
      const previousCost = cost(beforeMetrics);
      removeNetFromCongestion(id, congestion);
      const { failed, polylines } = reroute(id);
      if (!failed && polylines.length) {
        addNetToCongestion(id, polylines, graph, congestion);
        const afterMetrics = measureNet(id, polylines, congestion, terminals);
        if (
          !hasRouteConflictV2(id, congestion) &&
          afterMetrics.railCrossings <= beforeMetrics.railCrossings &&
          cost(afterMetrics) < previousCost
        ) {
          improved = changed = true;
          routes.set(id, polylines);
          continue;
        }
        removeNetFromCongestion(id, congestion);
      }
      addNetToCongestion(id, before, graph, congestion);
    }
    if (!improved) break;
  }
  return changed;
}

/** Preserve the incumbent route and congestion footprint until a trial wins. */
export function reduceCrossingsV2(
  initial: RoutedLayoutV2,
  routes: Map<string, Point[][]>,
  graph: RoutingGrid,
  congestion: CongestionMap,
  crossingNetIds: () => string[],
  reroute: (id: string) => { polylines: Point[][]; failed: boolean },
  summarize: () => RoutedLayoutV2,
  canContinue: () => boolean,
): RoutedLayoutV2 {
  let best = initial;
  for (let pass = 0; pass < 2 && best.crossings > 0 && canContinue(); pass++) {
    const before = best;
    for (const id of crossingNetIds()) {
      if (!best.crossings || !canContinue()) return best;
      const previous = routes.get(id)!;
      removeNetFromCongestion(id, congestion);
      const { failed, polylines } = reroute(id);
      if (!failed && polylines.length && canContinue()) {
        addNetToCongestion(id, polylines, graph, congestion);
        if (!hasRouteConflictV2(id, congestion)) {
          routes.set(id, polylines);
          const next = summarize();
          if (
            next.envelopeBreaches === 0 &&
            (next.routedEnergy < best.routedEnergy ||
              (next.routedEnergy === best.routedEnergy &&
                (next.crossings < best.crossings ||
                  (next.crossings === best.crossings &&
                    (next.bends < best.bends ||
                      (next.bends === best.bends &&
                        next.wireLength < best.wireLength))))))
          ) {
            best = next;
            continue;
          }
        }
        removeNetFromCongestion(id, congestion);
      }
      routes.set(id, previous);
      addNetToCongestion(id, previous, graph, congestion);
    }
    if (best === before) break;
  }
  return best;
}
