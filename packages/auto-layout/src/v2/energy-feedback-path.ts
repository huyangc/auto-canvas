import type { Point } from "@icm/model";

export interface RoutePathLike {
  readonly startNodeId: string;
  readonly endNodeId: string;
  readonly points: readonly Point[];
}

function samePointExact(a: Point, b: Point): boolean {
  return Math.hypot(a.x - b.x, a.y - b.y) <= 1e-9;
}

export function pointOnSegment(pt: Point, a: Point, b: Point): boolean {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len <= 1e-9) return samePointExact(pt, a);
  const proj = ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / len;
  if (proj < 0 || proj > len) return false;
  const perp = Math.abs((pt.x - a.x) * dy - (pt.y - a.y) * dx) / len;
  return perp <= 1e-9;
}

/**
 * Check whether an exact vertex-simple conductor path connects `startNodeId -> midPt -> endNodeId`
 * along actual route-endpoint incidence (from document contact evidence) on one physical base net,
 * without bridging across un-junctioned geometric crossings or unattached mid-segment points.
 */
export function existsSimplePathThrough(
  netRoutes: readonly RoutePathLike[],
  startNodeId: string,
  midPt: Point,
  endNodeId: string,
): boolean {
  if (startNodeId === endNodeId || netRoutes.length === 0) {
    return false;
  }

  const adj = new Map<string, Set<string>>();
  const link = (u: string, v: string) => {
    if (u === v) return;
    if (!adj.has(u)) adj.set(u, new Set());
    if (!adj.has(v)) adj.set(v, new Set());
    adj.get(u)!.add(v);
    adj.get(v)!.add(u);
  };

  const vertexId = (rIdx: number, idx: number, route: RoutePathLike) =>
    idx === 0
      ? route.startNodeId
      : idx === route.points.length - 1
        ? route.endNodeId
        : `B:${rIdx}:${idx}`;

  const midIds: string[] = [];
  for (let rIdx = 0; rIdx < netRoutes.length; rIdx++) {
    const route = netRoutes[rIdx]!;
    const pts = route.points;
    for (let m = 1; m < pts.length; m++) {
      const a = pts[m - 1]!;
      const b = pts[m]!;
      const idA = vertexId(rIdx, m - 1, route);
      const idB = vertexId(rIdx, m, route);
      if (samePointExact(a, midPt)) {
        midIds.push(idA);
        link(idA, idB);
      } else if (samePointExact(b, midPt)) {
        midIds.push(idB);
        link(idA, idB);
      } else if (!samePointExact(a, b) && pointOnSegment(midPt, a, b)) {
        const midId = `M:${rIdx}:${m}`;
        midIds.push(midId);
        link(idA, midId);
        link(midId, idB);
      } else {
        link(idA, idB);
      }
    }
  }

  if (!adj.has(startNodeId) || !adj.has(endNodeId) || midIds.length === 0) {
    return false;
  }

  const keys = [...adj.keys()];
  const keyToId = new Map(keys.map((k, idx) => [k, idx]));
  const idStart = keyToId.get(startNodeId)!;
  const idEnd = keyToId.get(endNodeId)!;
  const n = keys.length;
  const sink = 2 * n;

  for (const midKey of new Set(midIds)) {
    const idMid = keyToId.get(midKey);
    if (idMid === undefined || idMid === idStart || idMid === idEnd) continue;
    // Exact node-split 2-augmenting-path BFS (Menger's theorem):
    // Simple path startNode -> ... -> midKey -> ... -> endNode exists iff 2
    // internally vertex-disjoint paths connect midKey to {startNode, endNode}.
    const source = 2 * idMid + 1;
    const graph: Array<Array<{ to: number; rev: number; cap: number }>> =
      Array.from({ length: sink + 1 }, () => []);
    const addCap1Edge = (u: number, v: number) => {
      const gu = graph[u]!;
      const gv = graph[v]!;
      gu.push({ to: v, rev: gv.length, cap: 1 });
      gv.push({ to: u, rev: gu.length - 1, cap: 0 });
    };
    for (let v = 0; v < n; v++) {
      if (v !== idMid) addCap1Edge(2 * v, 2 * v + 1);
    }
    for (let u = 0; u < n; u++) {
      for (const nk of adj.get(keys[u]!) ?? []) {
        const w = keyToId.get(nk)!;
        if (u >= w) continue;
        if (w !== idMid) addCap1Edge(2 * u + 1, 2 * w);
        if (u !== idMid) addCap1Edge(2 * w + 1, 2 * u);
      }
    }
    addCap1Edge(2 * idStart + 1, sink);
    addCap1Edge(2 * idEnd + 1, sink);

    const parentNode = new Int32Array(sink + 1);
    const parentEdge = new Int32Array(sink + 1);
    let flow = 0;
    for (let pass = 0; pass < 2; pass++) {
      parentNode.fill(-1);
      parentNode[source] = source;
      const queue = [source];
      let found = false;
      for (let qi = 0; qi < queue.length && !found; qi++) {
        const u = queue[qi]!;
        const edges = graph[u]!;
        for (let ei = 0; ei < edges.length; ei++) {
          const edge = edges[ei]!;
          if (edge.cap > 0 && parentNode[edge.to] === -1) {
            parentNode[edge.to] = u;
            parentEdge[edge.to] = ei;
            if (edge.to === sink) {
              found = true;
              break;
            }
            queue.push(edge.to);
          }
        }
      }
      if (!found) break;
      flow++;
      for (let v = sink; v !== source; v = parentNode[v]!) {
        const u = parentNode[v]!;
        const edge = graph[u]![parentEdge[v]!]!;
        edge.cap -= 1;
        graph[v]![edge.rev]!.cap += 1;
      }
    }
    if (flow === 2) return true;
  }
  return false;
}
