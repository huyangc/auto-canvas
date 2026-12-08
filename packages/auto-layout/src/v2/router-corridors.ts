import type { SignalEnvelopeV2 } from "./energy-envelope.js";
import type { ObstacleModel, RoutingGrid } from "./router-grid.js";
import type { RoutingNetV2, TerminalSpecV2 } from "./router-rails.js";
import type { CompiledCircuitIR, PlacementCandidateV2 } from "./types.js";

export interface OuterCorridorV2 {
  minX: number;
  maxX: number;
  y: number;
  direction: -1 | 1;
}

export function outerCorridorV2(
  ir: CompiledCircuitIR,
  candidate: PlacementCandidateV2,
  obstacles: ObstacleModel,
  graph: RoutingGrid,
  net: RoutingNetV2,
  terms: TerminalSpecV2[],
  limits: SignalEnvelopeV2 | undefined,
  crosses: boolean,
): OuterCorridorV2 | undefined {
  if (net.isRail || !limits || terms.length < 2) return;
  const xs = terms.map(({ landing }) => landing.x);
  const ys = terms.map(({ landing }) => landing.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  if (maxX - minX < 2 * ir.grid) return;
  const ids = new Set(net.terminals.map(({ instanceId }) => instanceId));
  const columns = new Set(
    [...ids].flatMap((id) => candidate.placements.get(id)?.position.x ?? []),
  );
  if (columns.size < 2) return;
  const modules = ir.feedbackModules.filter(
    ({ netA, netB, memberIds }) =>
      net.logicalNetId === netA ||
      net.logicalNetId === netB ||
      memberIds.some((id) => ids.has(id)),
  );
  const backwardArc = () =>
    ir.flowPairs.some(({ aId, bId, sign }) => {
      const [driver, sink] = sign === 1 ? [aId, bId] : [bId, aId];
      if (!ids.has(driver) || !ids.has(sink)) return false;
      const from = candidate.placements.get(driver)?.position.x;
      const to = candidate.placements.get(sink)?.position.x;
      return from !== undefined && to !== undefined && from - to >= 2 * ir.grid;
    });
  const feedback =
    modules.length > 0 ||
    [...ids].some((id) => ir.feedbackDevices.has(id)) ||
    backwardArc();
  const controls = net.terminals.filter(({ instanceId, role }) => {
    const kind = ir.instances.get(instanceId)?.kind;
    return (
      (kind === "mos" && role === "gate") || (kind === "bjt" && role === "base")
    );
  });
  const bias =
    net.role === "internal" &&
    net.terminals.length >= 3 &&
    controls.length * 2 > net.terminals.length &&
    new Set(
      controls.map(
        ({ instanceId }) => candidate.placements.get(instanceId)?.position.x,
      ),
    ).size >= 2;
  if (!feedback && !bias) return;
  const between = obstacles.bodies.filter(
    ({ instanceId, hit }) =>
      !ids.has(instanceId) && hit.x < maxX && hit.x + hit.width > minX,
  );
  if (
    !crosses &&
    !between.some(
      ({ hit }) =>
        hit.y < maxY + ir.grid && hit.y + hit.height > minY - ir.grid,
    )
  )
    return;
  const top = Math.min(minY, ...between.map(({ hit }) => hit.y)) - ir.grid;
  const bottom =
    Math.max(maxY, ...between.map(({ hit }) => hit.y + hit.height)) + ir.grid;
  const above = graph.ys.findLast((y) => y <= top && y >= limits.ceiling);
  const below = graph.ys.find((y) => y >= bottom && y <= limits.floor);
  if (above === undefined && below === undefined) return;
  const topCost =
    above === undefined ? Infinity : ys.reduce((sum, y) => sum + y - above, 0);
  const bottomCost =
    below === undefined ? Infinity : ys.reduce((sum, y) => sum + below - y, 0);
  const feedbackYs = modules.flatMap(({ memberIds }) =>
    memberIds.flatMap((id) =>
      ids.has(id) ? (candidate.placements.get(id)?.position.y ?? []) : [],
    ),
  );
  const otherYs = [...ids]
    .filter((id) => !modules.some(({ memberIds }) => memberIds.includes(id)))
    .flatMap((id) => candidate.placements.get(id)?.position.y ?? []);
  const feedbackSide =
    feedbackYs.length && otherYs.length
      ? Math.sign(
          feedbackYs.reduce((a, b) => a + b, 0) / feedbackYs.length -
            otherYs.reduce((a, b) => a + b, 0) / otherYs.length,
        )
      : 0;
  return above !== undefined &&
    (below === undefined ||
      (feedbackSide ? feedbackSide < 0 : topCost <= bottomCost))
    ? { minX, maxX, y: above, direction: -1 }
    : { minX, maxX, y: below!, direction: 1 };
}
