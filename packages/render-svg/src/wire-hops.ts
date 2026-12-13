import { WIRE_HOP_RADIUS, wireHopRuns, wireHopSegments } from "@icm/derived";
import type { Point } from "@icm/model";

export function wireHopPaths(
  centerlines: ReadonlyMap<string, readonly Point[]>,
  hopping: ReadonlySet<string>,
  contacts: readonly Point[],
): Map<string, string> {
  const r = WIRE_HOP_RADIUS;
  const paths = new Map<string, string>();
  for (const [routeId, runs] of wireHopRuns(centerlines, hopping, contacts)) {
    const points = centerlines.get(routeId);
    if (!points || points.length < 2) continue;
    const parts = [`M ${points[0]!.x} ${points[0]!.y}`];
    for (let index = 1; index < points.length; index += 1) {
      const from = points[index - 1]!,
        to = points[index]!;
      for (const piece of wireHopSegments(
        from,
        to,
        runs.get(index - 1) ?? [],
      )) {
        if ("centre" in piece) {
          const sweep = piece.to.x > piece.from.x ? 1 : 0;
          parts.push(`A ${r} ${r} 0 0 ${sweep} ${piece.to.x} ${piece.to.y}`);
        } else parts.push(`L ${piece.to.x} ${piece.to.y}`);
      }
    }
    paths.set(routeId, parts.join(" "));
  }
  return paths;
}
