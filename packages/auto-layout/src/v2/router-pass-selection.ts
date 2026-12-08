import type { AutoLayoutOptions } from "../types.js";
import type { RoutedLayoutV2 } from "./types.js";

export function hasRoutingSearchTimeV2(options: AutoLayoutOptions): boolean {
  const search = options.search;
  return (
    !search?.signal?.aborted &&
    (search?.deadline === undefined || Date.now() < search.deadline)
  );
}

export function tryAlternateNetOrderV2<
  T extends { layout: RoutedLayoutV2; settled: boolean },
>(
  primary: T,
  routeAlternate: () => T,
  signalNetCount: number,
  grid: number,
  options: AutoLayoutOptions,
  crossingLast?: (best: T) => T,
): T {
  if (
    !primary.settled ||
    primary.layout.crossings === 0 ||
    signalNetCount < 2 ||
    !hasRoutingSearchTimeV2(options)
  )
    return primary;
  const alternate = routeAlternate();
  const better = (a: T, b: T) =>
    b.settled && pickBetterRoutedLayoutV2(a.layout, b.layout, grid) === b.layout
      ? b
      : a;
  const best = better(primary, alternate);
  if (
    !crossingLast ||
    !alternate.settled ||
    alternate.layout.crossings === 0 ||
    !best.layout.crossings ||
    !hasRoutingSearchTimeV2(options)
  )
    return best;
  return better(best, crossingLast(best));
}

/** Shared Stage-3/4 visual routing trade-off aligned with Energy v2 Tier 3 (`uRoute`). */
export function routeVisualCostV2(
  {
    envelopeBreaches,
    crossings,
    railCrossings,
    bends,
    sidewaysDepartures,
    wireLength,
  }: Pick<
    RoutedLayoutV2,
    | "envelopeBreaches"
    | "crossings"
    | "railCrossings"
    | "bends"
    | "sidewaysDepartures"
    | "wireLength"
  >,
  grid: number,
): number {
  return Math.round(
    envelopeBreaches * 720 +
      (crossings - railCrossings) * 960 +
      railCrossings * 1_440 +
      bends * 210 +
      sidewaysDepartures * 245 +
      (wireLength / Math.max(1, grid)) * 2.5,
  );
}

export function pickBetterRoutedLayoutV2(
  a: RoutedLayoutV2,
  b: RoutedLayoutV2,
  grid: number,
): RoutedLayoutV2 {
  const cmp =
    a.unroutedNets.length - b.unroutedNets.length ||
    routeVisualCostV2(a, grid) - routeVisualCostV2(b, grid) ||
    a.crossings - b.crossings ||
    a.wireLength - b.wireLength;
  return cmp <= 0 ? a : b;
}
