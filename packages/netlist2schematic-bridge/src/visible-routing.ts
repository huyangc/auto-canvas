import type { SchematicDocument, Point } from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { resolveEndpointConnection, resolveRouteGeometry } from "@icm/derived";
import type { NativePlan } from "./native-plan.js";
import {
  key,
  position,
  wireGraph,
  pairs,
  same,
  type Line,
  type XY,
} from "./native-geometry.js";

type InputLine = [Point | XY, Point | XY];
function lines(input: InputLine[]): Line[] {
  const point = (p: Point | XY) => (Array.isArray(p) ? position(p) : p);
  return input.map(([a, b]) => [point(a), point(b)]);
}
export function conductorGraph(segments: InputLine[], contacts: Point[] = []) {
  const graph = wireGraph(
    lines(segments).filter(([a, b]) => !same(a, b)),
    contacts,
    "NATIVE_NONORTHOGONAL_SIGNAL",
  );
  for (const p of contacts)
    if (!graph.has(key(p)))
      graph.set(key(p), { point: p, neighbors: new Set() });
  const components = new Map<string, number>();
  let count = 0,
    edges = 0;
  for (const [id, node] of graph) {
    edges += node.neighbors.size;
    if (components.has(id)) continue;
    const todo = [node];
    components.set(id, count);
    while (todo.length) {
      const next = todo.pop();
      if (!next) break;
      for (const neighbor of next.neighbors) {
        const id = key(neighbor.point);
        if (components.has(id)) continue;
        components.set(id, count);
        todo.push(neighbor);
      }
    }
    count++;
  }
  return {
    components,
    cycles: edges / 2 - graph.size + count,
    componentCount: count,
  };
}
function covered(a: Point, b: Point, segments: Line[]) {
  if (same(a, b)) return true;
  const vertical = a.x === b.x,
    axis = vertical ? "y" : "x",
    fixed = vertical ? "x" : "y";
  let end = Math.min(a[axis], b[axis]);
  const hi = Math.max(a[axis], b[axis]);
  const intervals = segments
    .filter(([c, d]) => c[fixed] === a[fixed] && d[fixed] === a[fixed])
    .map(([c, d]): [number, number] => [
      Math.min(c[axis], d[axis]),
      Math.max(c[axis], d[axis]),
    ])
    .sort(([a], [b]) => a - b);
  for (const [start, stop] of intervals) {
    if (start > end) break;
    end = Math.max(end, stop);
    if (end >= hi) return true;
  }
  return false;
}
export function verifySignalConductors(
  core: InputLine[],
  drawn: InputLine[],
  contacts: Point[],
  { allowIncomplete = false } = {},
) {
  const segments = lines(drawn),
    graph = conductorGraph(segments, contacts),
    original = conductorGraph(core);
  const joined = new Set(contacts.map((p) => graph.components.get(key(p))));
  if (joined.size > 1 && !allowIncomplete)
    throw new Error(
      "NATIVE_VISIBLE_SIGNAL_DISCONNECTED: drawn wires do not connect every signal pin",
    );
  for (const [a, b] of lines(core))
    if (!covered(a, b, segments))
      throw new Error(`NATIVE_CORE_SIGNAL_REMOVED: ${key(a)} to ${key(b)}`);
  if (graph.cycles > original.cycles)
    throw new Error(
      "NATIVE_SIGNAL_LOOP_ADDED: the port adapter introduced a wire cycle",
    );
  if ([...graph.components.values()].some((c) => !joined.has(c)))
    throw new Error(
      "NATIVE_SIGNAL_ISLAND_ADDED: wire island has no signal terminal",
    );
  return {
    connected: joined.size <= 1,
    components: joined.size,
    coreCovered: true,
    cycles: graph.cycles,
    originalCycles: original.cycles,
    terminals: contacts.length,
  };
}
export function drawnSegments(
  document: SchematicDocument,
  resolver: SymbolResolver,
  netId: string,
  error: string,
): Line[] {
  return document.routes
    .filter((r) => r.netId === netId)
    .flatMap((r) => {
      const geometry = resolveRouteGeometry(document, resolver, r);
      if (!geometry) throw new Error(error);
      return pairs(geometry.centerline);
    });
}
export function verifyVisibleRouting(
  document: SchematicDocument,
  resolver: SymbolResolver,
  plan: NativePlan,
  { allowIncomplete = false } = {},
) {
  if (!plan.signalGeometry)
    return { status: "legacy-plan-without-geometry", checked: false };
  const nets = Object.entries(plan.signalGeometry).map(([netId, expected]) => {
    const contacts = expected.terminals.map((e) => {
      const geometry = resolveEndpointConnection(document, resolver, e);
      if (!geometry) throw new Error("NATIVE_SIGNAL_PIN_MISSING");
      return geometry.contactPoint;
    });
    return {
      netId,
      ...verifySignalConductors(
        expected.coreSegments,
        drawnSegments(
          document,
          resolver,
          netId,
          "NATIVE_SIGNAL_ROUTE_UNRESOLVED",
        ),
        contacts,
        { allowIncomplete },
      ),
    };
  });
  const remainingConnections = nets.reduce(
    (sum, net) => sum + Math.max(0, net.components - 1),
    0,
  );
  return {
    status: remainingConnections ? "incomplete" : "valid",
    checked: true,
    nets,
    remainingConnections,
  };
}
