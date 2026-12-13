import { WIRE_HOP_RADIUS, wireHopRuns } from "@icm/derived";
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
      if (from.y === to.y && from.x !== to.x) {
        const direction = Math.sign(to.x - from.x);
        // Left to right the arc over the top turns clockwise (sweep 1).
        const sweep = direction > 0 ? 1 : 0;
        for (const x of runs.get(index - 1) ?? []) {
          parts.push(
            `L ${x - direction * r} ${from.y} A ${r} ${r} 0 0 ${sweep} ${x + direction * r} ${from.y}`,
          );
        }
      }
      parts.push(`L ${to.x} ${to.y}`);
    }
    paths.set(routeId, parts.join(" "));
  }
  return paths;
}
