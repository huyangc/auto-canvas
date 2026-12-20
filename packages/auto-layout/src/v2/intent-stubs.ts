import type { CompiledCircuitIR } from "./types.js";
import { type Graph, length, terminals } from "./topology-graph.js";

const isGroundSymbol = (symbolId?: string) =>
  symbolId === "ground" || symbolId === "named-ground";

function matchesRailMarker(symbolId: string | undefined, expected: string) {
  return (
    symbolId === expected ||
    (isGroundSymbol(expected) && isGroundSymbol(symbolId))
  );
}

// The routing policy belongs to one base net. Two independent trunks
// can still carry different markers for the same resolved supply.
function repeatedRails(ir: CompiledCircuitIR) {
  const markers = new Map<string, Set<string>>();
  for (const net of ir.nets.values()) {
    const expected = net.markerSymbolId;
    if (!net.isRail || !expected) continue;
    const ids = markers.get(net.logicalNetId) ?? new Set<string>();
    for (const { instanceId } of net.terminals) {
      if (matchesRailMarker(ir.instances.get(instanceId)?.symbolId, expected))
        ids.add(instanceId);
    }
    markers.set(net.logicalNetId, ids);
  }
  return new Set(
    [...markers].filter(([, ids]) => ids.size > 1).map(([rail]) => rail),
  );
}

// A repeated rail can have several independent physical trees. A marker
// owns a dedicated lead only when its entire tree ends at one host pin.
// Sum segment lengths so splitting the stub does not affect the test.
export function* localStubs(
  ir: CompiledCircuitIR,
  graph: Graph,
  repeated = repeatedRails(ir),
) {
  for (const [tree, leads] of graph.trees) {
    const net = ir.nets.get(tree.netId);
    const expected = net?.markerSymbolId;
    if (!net || !expected || !repeated.has(net.logicalNetId)) continue;
    const pins = terminals(leads);
    if (pins.length !== 2) continue;
    const isMarker = (id: string) =>
      matchesRailMarker(ir.instances.get(id)?.symbolId, expected);
    const marker = pins.find((p) => isMarker(p.id));
    const host = pins.find((p) => !isMarker(p.id));
    if (!marker || !host) continue;
    const gap = (marker.y - host.y) * (isGroundSymbol(expected) ? 1 : -1);
    let wire = 0;
    for (const { line } of leads)
      for (let i = 1; i < line.length; i++) {
        const a = line[i - 1],
          b = line[i];
        if (a && b) wire += length(a, b);
      }
    const straight = marker.x === host.x && gap > 0 && wire === gap;
    yield { marker, host, gap, straight };
  }
}

// A reflected proposal or the final compaction can change a different
// branch. Recheck the actual marker and host contacts on the replay.
export function keepLocalStubs(ir: CompiledCircuitIR, before: Graph) {
  const repeated = repeatedRails(ir);
  const expected = new Map(
    [...localStubs(ir, before, repeated)].map((s) => [s.marker.id, s]),
  );
  if (!expected.size) return;
  const clearance = 2 * ir.grid;
  return (after: Graph) => {
    let kept = 0;
    for (const { marker, host, gap, straight } of localStubs(
      ir,
      after,
      repeated,
    )) {
      const prior = expected.get(marker.id);
      if (!prior) continue;
      if (
        marker.name !== prior.marker.name ||
        host.id !== prior.host.id ||
        host.name !== prior.host.name
      )
        return false;
      // Keep a direct drop direct. A new straight run needs the full
      // clearance even when the previous bent lead had less. Existing
      // tighter seats can stay, but must not become any tighter.
      if (prior.straight && (!straight || gap > Math.max(clearance, prior.gap)))
        return false;
      const minimum =
        straight && !prior.straight
          ? clearance
          : Math.min(clearance, prior.gap);
      if (gap < minimum) return false;
      kept++;
    }
    return kept === expected.size;
  };
}
