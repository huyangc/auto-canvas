import type { Constraints } from "./topology-constraints.js";
import { reflectOrientation, type Point } from "@icm/model";
import type { Placement } from "../types.js";
import {
  type Anchor,
  type Axis,
  type Graph,
  type Lead,
  type Part,
  largeLayout,
  straightGroups,
  add,
  along,
  axes,
  difference,
  from,
  key,
  length,
  marker,
  other,
  same,
} from "./topology-graph.js";
import {
  signalCost,
  spanCost,
  type Symmetry,
  type SearchMode,
  type Track,
  type Estimate,
} from "./topology-cost.js";
import type { PoseOptionV2 } from "./types.js";
import {
  placementEscapeBoundsV2,
  rectsOverlap,
  snapToGrid,
} from "./placer-scoring.js";

export type Change = { id: string; at: Placement } | { tap: Point; at: Point };
const owner = (c: Change) => ("id" in c ? c.id : c.tap);
type Move = Change[];
// During a sweep a tree may change shape, but its physical slot
// stays in the same position. Distinguish slots from device IDs and taps.
export type Action = Move | { treeIndex: number };
export function targets(action: Action): (Anchor | number)[] {
  return Array.isArray(action) ? action.map(owner) : [action.treeIndex];
}

export function offset(graph: Graph, id: Anchor, delta: Point): Change {
  if (typeof id !== "string") return { tap: id, at: add(id, delta) };
  // Only graph anchors can be passed here. The graph builder resolves
  // every terminal against its device before adding an incident edge.
  const at = graph.parts.get(id)?.at;
  if (!at) throw new Error("Missing device for an incident layout anchor");
  return { id, at: { ...at, position: add(at.position, delta) } };
}
export function at(id: string, position: Point, pose: PoseOptionV2): Change {
  return { id, at: { position, rotation: pose.rotation, mirror: pose.mirror } };
}

function* shifts(graph: Graph, grid: number) {
  for (const axis of graph.parts.size >= largeLayout
    ? (["y", "x"] as const)
    : axes) {
    const groups = straightGroups(graph, axis);
    for (const [id, leads] of graph.incident) {
      const deltas = new Set<number>();
      const offer = (d: number) => {
        if (d && Math.abs(d) <= 40 * grid && d % grid === 0) deltas.add(d);
      };
      for (const lead of leads) {
        const { start, end, line } = from(lead, id);
        const d = end[axis] - start[axis];
        offer(d);
        if (line.length > 3)
          for (const p of line.slice(1, 4)) offer(p[axis] - start[axis]);
        const step = grid * Math.sign(d);
        if (Math.abs(d) > 3 * grid) offer(d - 3 * step);
        if (Math.abs(d) > 6 * grid) offer(d - 5 * step);
        if (Math.abs(d) > grid) offer(step);
      }
      const group = groups.get(id);
      for (const d of deltas) {
        const delta = along(axis, d);
        yield [offset(graph, id, delta)];
        if (group && group.size > 1 && group.size <= 16)
          yield [...group].map((anchor) => offset(graph, anchor, delta));
      }
    }
  }
}

function poses(graph: Graph, part: Part) {
  const all = part.instance.poses;
  return graph.parts.size >= largeLayout
    ? all.toSorted((a, b) => Number(b === part.pose) - Number(a === part.pose))
    : all;
}

// The endpoints of every branch, not just the adjacent bend, vote for
// pin rows and columns. Opposing pins can be joined with no turn. Keep
// a small Cartesian product to combine independent X and Y constraints.
function* projections(graph: Graph, part: Part, grid: number) {
  const { instance, at: current } = part;
  const links = graph.incident.get(instance.id);
  if (!links || links.length > 8) return;
  const linksAtPin = links.map((lead) => {
    const { start, end, line } = from(lead, instance.id);
    const targets = new Map<
      string,
      { point: Point; normal: Point | undefined }
    >();
    for (const branch of graph.trees.get(lead.tree) ?? []) {
      for (const p of [branch.a, branch.b])
        if (p.id !== instance.id)
          targets.set(key(p), { point: p, normal: p.outward });
    }
    for (const p of line.slice(1, -1))
      targets.set(key(p), { point: p, normal: undefined });
    return { name: start.name, end, line, targets: [...targets.values()] };
  });
  for (const pose of poses(graph, part)) {
    const votes = {
      x: new Map([[current.position.x, 2]]),
      y: new Map([[current.position.y, 2]]),
    };
    const offer = (axis: Axis, n: number, w: number) => {
      if (n % grid || Math.abs(n - current.position[axis]) > 60 * grid) return;
      const ranks = votes[axis];
      ranks.set(n, (ranks.get(n) ?? 0) + w);
    };
    for (const { name, end, line, targets } of linksAtPin) {
      const pin = name === undefined ? undefined : pose.pinOffsets.get(name);
      if (!pin) continue;
      const across = pin.outward.x ? "y" : "x",
        forward = other(across);
      for (const { point, normal } of targets) {
        const paired = normal?.[forward] === -pin.outward[forward];
        offer(across, point[across] - pin.contact[across], paired ? 3 : 1);
      }
      if (line.length > 2) {
        for (const p of [end, ...line.slice(1, -1)]) {
          const target = p[forward] - pin.contact[forward];
          for (const space of [3, 6])
            offer(forward, target - pin.outward[forward] * space * grid, 1);
        }
      }
    }
    const best = (axis: Axis) =>
      [...votes[axis]]
        .sort(
          ([a, v], [b, w]) =>
            w - v ||
            Math.abs(current.position[axis] - a) -
              Math.abs(current.position[axis] - b),
        )
        .slice(0, 5);
    const rows = best("y");
    for (const [x] of best("x"))
      for (const [y] of rows) {
        if (
          pose === part.pose &&
          x === current.position.x &&
          y === current.position.y
        )
          continue;
        const box = placementEscapeBoundsV2(pose, { x, y });
        let blocked = false;
        for (const other of graph.parts.values())
          if (
            part !== other &&
            !marker(other) &&
            rectsOverlap(box, other.box, 0.75 * grid)
          ) {
            blocked = true;
            break;
          }
        if (!blocked) yield [at(instance.id, { x, y }, pose)];
      }
    // A two-terminal bridge can also pivot about a contact and place the
    // opposite pin on the centre line of a neighbouring terminal.
    if (
      links.length === 2 &&
      pose.pinOffsets.size === 2 &&
      pose !== part.pose
    ) {
      const xs = new Set([current.position.x]),
        ys = new Set([current.position.y]);
      for (const lead of links) {
        const { start, end } = from(lead, instance.id);
        const pin = start.outward && pose.pinOffsets.get(start.name);
        if (pin)
          for (const p of [start, end]) {
            xs.add(p.x - pin.contact.x);
            ys.add(p.y - pin.contact.y);
          }
      }
      for (const x of xs)
        for (const y of ys)
          if (length(current.position, { x, y }) <= 25 * grid)
            yield [at(instance.id, { x, y }, pose)];
    }
  }
}

function* interfaces(graph: Graph, part: Part, grid: number) {
  const { instance } = part;
  const links = graph.incident.get(instance.id);
  if (!links || links.length !== 1) return;
  const [lead] = links;
  if (!lead) return;
  const { start, end, line } = from(lead, instance.id);
  const targets = new Set([end, ...line.slice(1, 3)]);
  for (const branch of graph.trees.get(lead.tree) ?? []) {
    for (const p of branch.line.slice(1, -1)) targets.add(p);
    for (const p of [branch.a, branch.b]) if (!p.outward) targets.add(p);
  }
  for (const pose of poses(graph, part)) {
    const pin = start.outward && pose.pinOffsets.get(start.name);
    if (!pin) continue;
    for (const q of targets) {
      const distances =
        q === end
          ? [
              2 * grid,
              3 * grid,
              5 * grid,
              8 * grid,
              snapToGrid(length(start, q), grid),
            ]
          : [2 * grid, 4 * grid];
      for (const d of distances) {
        if (d < 2 * grid) continue;
        const p = difference(q, pin.contact);
        yield [
          at(
            instance.id,
            { x: p.x - d * pin.outward.x, y: p.y - d * pin.outward.y },
            pose,
          ),
        ];
      }
    }
  }
}

// Move a marker with its host, or keep a neighbouring junction on the
// pin's perpendicular track. Both proposals use the new pin offset.
export function carry(graph: Graph, move: Move) {
  const attached = new Map(move.map((c) => [owner(c), c]));
  for (const change of move) {
    const id = owner(change);
    const part = typeof id === "string" ? graph.parts.get(id) : undefined;
    if (part?.instance.kind === "port") continue;
    const pose =
      "id" in change
        ? part?.instance.poses.find(
            (p) =>
              p.rotation === change.at.rotation &&
              p.mirror === change.at.mirror,
          )
        : undefined;
    for (const lead of graph.incident.get(id) ?? []) {
      if (lead.line.length !== 2) continue;
      const { start, end } = from(lead, id);
      if (attached.has(end.id)) continue;
      let to: Point;
      if ("id" in change) {
        const pin = start.outward && pose?.pinOffsets.get(start.name);
        if (!pin) continue;
        to = add(change.at.position, pin.contact);
      } else to = change.at;
      if (same(start, to)) continue;
      const delta = difference(to, start);
      if (typeof end.id === "string") {
        const neighbour = graph.parts.get(end.id);
        if (
          neighbour &&
          marker(neighbour) &&
          graph.incident.get(end.id)?.length === 1
        )
          attached.set(end.id, offset(graph, end.id, delta));
      } else {
        const axis = start.x === end.x ? "x" : "y";
        if (delta[axis])
          attached.set(end.id, offset(graph, end.id, along(axis, delta[axis])));
      }
    }
  }
  if (attached.size > move.length) return [...attached.values()];
}

export function reflect(graph: Graph, move: Move, sym: Symmetry) {
  const pairs = new Map(move.map((c) => [owner(c), c]));
  for (const change of move) {
    if (!("id" in change)) continue;
    const mate = sym.mates.get(change.id);
    if (!mate || pairs.has(mate) || !graph.incident.has(mate)) continue;
    const left = graph.parts.get(change.id),
      right = graph.parts.get(mate);
    if (!left || !right) continue;
    const d = difference(change.at.position, left.at.position);
    const span = difference(left.at.position, right.at.position);
    const axis = Math.abs(span.x) > Math.abs(span.y) ? "x" : "y";
    d[axis] *= -1;
    let pose = right.pose;
    if (
      change.at.rotation !== left.at.rotation ||
      change.at.mirror !== left.at.mirror
    ) {
      const orientation = reflectOrientation(
        change.at,
        axis === "x" ? "left-right" : "top-bottom",
      );
      const next = right.instance.poses.find(
        (p) =>
          p.rotation === orientation.rotation &&
          p.mirror === orientation.mirror,
      );
      if (!next) continue;
      pose = next;
    }
    pairs.set(mate, at(mate, add(right.at.position, d), pose));
  }
  if (pairs.size > move.length) return [...pairs.values()];
}

// A long list of pose combinations on one device must not consume
// the entire budget. On larger graphs reserve space for straight runs
// and visit the devices in rounds before returning to the remaining runs.
function* positions(graph: Graph, grid: number) {
  const runs = shifts(graph, grid);
  const large = graph.parts.size >= largeLayout;
  if (large) {
    for (let i = 0; i < 400; i++) {
      const shift = runs.next();
      if (shift.done) break;
      yield shift.value;
    }
  }
  const streams = new Set<Generator<Move>>();
  for (const [id, part] of graph.parts) {
    if (!graph.incident.has(id)) continue;
    const stream = marker(part)
      ? interfaces(graph, part, grid)
      : projections(graph, part, grid);
    if (large) streams.add(stream);
    else yield* stream;
  }
  while (streams.size) {
    for (const stream of streams) {
      const next = stream.next();
      if (next.done) streams.delete(stream);
      else yield next.value;
    }
  }
  yield* runs;
}

// Align the ends of a bent lead as a single cut. Moving one endpoint
// can push other devices into the next channel. Close over those bodies,
// the perpendicular tracks, and leads that would collapse or reverse.
function* alignCuts(graph: Graph, grid: number, stop: () => boolean) {
  function grow(start: Anchor, fixed: Anchor, axis: Axis, d: number) {
    const delta = along(axis, d);
    const members = new Set([start]);
    for (const id of members) {
      if (stop() || members.has(fixed) || members.size > 16) return;
      if (typeof id === "string") {
        const part = graph.parts.get(id);
        if (!part) return;
        const box = { ...part.box, ...add(part.box, delta) };
        for (const [other, t] of graph.parts)
          if (!members.has(other) && rectsOverlap(box, t.box, 0.85 * grid)) {
            if (!graph.incident.has(other)) return;
            members.add(other);
          }
      }
      for (const lead of graph.incident.get(id) ?? []) {
        if (lead.line.length !== 2) continue;
        const { start, end } = from(lead, id);
        const span = end[axis] - start[axis];
        if (
          span === 0 ||
          (Math.sign(span) === Math.sign(d) &&
            Math.abs(span) <= Math.abs(d) + grid)
        )
          members.add(end.id);
      }
    }
    if (members.size > 1)
      return [...members].map((id) => offset(graph, id, delta));
  }
  for (const { a, b, line } of graph.leads) {
    if (line.length <= 2) continue;
    for (const axis of axes)
      for (const [start, end] of [
        [a, b],
        [b, a],
      ] as const) {
        const gap = end[axis] - start[axis];
        if (!gap || Math.abs(gap) > 40 * grid) continue;
        for (const d of new Set([
          gap,
          ...line.slice(1, -1).map((p) => p[axis] - start[axis]),
        ])) {
          if (!d || d % grid) continue;
          const move = grow(start.id, end.id, axis, d);
          if (move) yield move;
        }
      }
  }
}

function companions(graph: Graph, move: Move, guards: Constraints) {
  const linked = new Map(move.map((c) => [owner(c), c]));
  function delta(id: string) {
    const c = linked.get(id);
    const p = graph.parts.get(id);
    if (c && "id" in c && p) return difference(c.at.position, p.at.position);
  }
  for (const [host, load] of guards.loads) {
    const a = delta(host),
      b = delta(load);
    if (a && !b && graph.incident.has(load))
      linked.set(load, offset(graph, load, a));
    if (b && !a && graph.incident.has(host))
      linked.set(host, offset(graph, host, b));
  }
  for (const row of guards.rows) {
    const shift = row.map(delta).find((d) => d?.y);
    if (!shift) continue;
    for (const id of row)
      if (!linked.has(id) && graph.incident.has(id))
        linked.set(id, offset(graph, id, along("y", shift.y)));
  }
  if (linked.size > move.length) return [...linked.values()];
}

// Clear a crossing by moving either end of its straight run beyond the
// opposite track. Also try sliding a full column or a row of taps in one move.
function* clearCrossings(
  graph: Graph,
  grid: number,
  pairs: Estimate["pairs"],
  stop: () => boolean,
) {
  if (!pairs.length) return;
  const groups = {
    x: straightGroups(graph, "x"),
    y: straightGroups(graph, "y"),
  };
  function* clear(s: Track, t: Track) {
    const axis = s.vertical ? "x" : "y",
      span = other(axis);
    function* offer(id: Anchor, k: Axis, distance: number) {
      if (!distance || Math.abs(distance) > 40 * grid || distance % grid)
        return;
      const d = along(k, distance);
      yield [offset(graph, id, d)];
      const block = groups[k].get(id);
      if (block && block.size > 1 && block.size <= 16)
        yield [...block].map((a) => offset(graph, a, d));
    }
    for (const end of [s.lead.a, s.lead.b]) {
      const p = end === s.lead.a ? s.a : s.b;
      if (!same(end, p)) continue;
      // Shorten this run past the crossing, or slide it beyond either
      // end of the perpendicular run. Leave room for the body and leads.
      const delta = t.a[span] - end[span];
      for (const gap of [2, 4, 1])
        yield* offer(end.id, span, delta + Math.sign(delta) * gap * grid);
      for (const gap of [2, 4, 1])
        for (const q of [t.a, t.b]) {
          const diff = q[axis] - end[axis];
          yield* offer(end.id, axis, diff + Math.sign(diff) * gap * grid);
        }
    }
  }
  for (const [a, b] of pairs) {
    if (stop()) return;
    yield* clear(a, b);
    yield* clear(b, a);
  }
}

// On a large graph a sweep can run out of proposals. Visit the most
// crossed and folded branches first, without changing the circuit order
// used to build, score or emit the resulting placement.
function priority(state: Estimate, grid: number): Graph {
  const { graph } = state;
  if (graph.parts.size < largeLayout) return graph;
  const pressure = new Map<Anchor, number>();
  const cost = new Map<Lead, number>();
  for (const pair of state.pairs)
    for (const { lead } of pair)
      cost.set(lead, (cost.get(lead) ?? 0) + signalCost);
  for (const lead of graph.leads) {
    const score =
      (cost.get(lead) ?? 0) +
      (lead.line.length - 2) +
      (length(lead.a, lead.b) / grid) * spanCost;
    for (const end of [lead.a, lead.b])
      pressure.set(end.id, (pressure.get(end.id) ?? 0) + score);
  }
  const sort = <K extends Anchor, T>(m: Map<K, T>) =>
    new Map(
      [...m].sort(
        ([a], [b]) => (pressure.get(b) ?? 0) - (pressure.get(a) ?? 0),
      ),
    );
  return { ...graph, incident: sort(graph.incident), parts: sort(graph.parts) };
}

// Move the same side of a bent or crossed lead together. Trace the
// signal path for one or more hops, stopping at the opposite endpoint.
// Carry a local supply marker but never spread through a common rail.
function* signalCuts(state: Estimate, grid: number, stop: () => boolean) {
  const { graph } = state;
  const rails = new Set(state.tracks.filter((t) => t.rail).map((t) => t.lead));
  function side(start: Anchor, fixed: Anchor, depth: number) {
    const seen = new Map([[start, 0]]);
    for (const [id, d] of seen) {
      if (d >= depth) continue;
      for (const lead of graph.incident.get(id) ?? []) {
        const { end } = from(lead, id);
        if (seen.has(end.id) || end.id === fixed) continue;
        if (rails.has(lead)) {
          const part = end.outward && graph.parts.get(end.id);
          if (!part || !marker(part)) continue;
        }
        if (seen.size >= 15) return;
        seen.set(end.id, d + 1);
      }
    }
    if (seen.size > 1) return [...seen.keys()];
  }
  const crossed = new Set(
    state.pairs.flatMap((pair) => pair.map((t) => t.lead)),
  );
  for (const lead of graph.leads) {
    if (stop()) return;
    if (lead.line.length < 3 && !crossed.has(lead)) continue;
    for (const [start, end] of [
      [lead.a, lead.b],
      [lead.b, lead.a],
    ] as const) {
      const groups = [1, 2, 6].map((n) => side(start.id, end.id, n));
      for (const axis of axes) {
        const ds = new Set([
          end[axis] - start[axis],
          ...lead.line.slice(1, -1).map((p) => p[axis] - start[axis]),
        ]);
        for (const d of ds) {
          if (!d || d % grid || Math.abs(d) > 36 * grid) continue;
          const delta = along(axis, d);
          for (const group of groups)
            if (group) yield group.map((id) => offset(graph, id, delta));
        }
      }
    }
  }
}

// A fixed endpoint can block either one-sided alignment. Try a common
// intermediate track, moving both ends and their perpendicular runs.
function* sharedTracks(state: Estimate, grid: number, stop: () => boolean) {
  const graph = state.graph;
  const blocks = {
    x: straightGroups(graph, "x"),
    y: straightGroups(graph, "y"),
  };
  const crossed = new Set(
    state.pairs.flatMap((pair) => pair.map((s) => s.lead)),
  );
  const list = graph.leads
    .filter((lead) => lead.line.length > 2)
    .sort(
      (a, b) =>
        Number(crossed.has(b)) - Number(crossed.has(a)) ||
        b.line.length - a.line.length,
    );
  for (const { a, b, line } of list) {
    if (stop()) return;
    for (const axis of axes) {
      const first = blocks[axis].get(a.id),
        second = blocks[axis].get(b.id);
      if (
        !first ||
        !second ||
        first === second ||
        a.id === b.id ||
        a[axis] === b[axis]
      )
        continue;
      const leftGroups: Anchor[][] =
        first.size === 1 || first.size > 10 ? [[a.id]] : [[...first], [a.id]];
      const rightGroups: Anchor[][] =
        second.size === 1 || second.size > 10
          ? [[b.id]]
          : [[...second], [b.id]];
      const d = Math.sign(b[axis] - a[axis]);
      const points = new Set([
        snapToGrid((a[axis] + b[axis]) / 2, grid),
        ...line.slice(1, -1).map((p) => p[axis]),
      ]);
      for (const i of [1, 2, -1, 4, -2])
        for (const p of [a[axis] + i * d * grid, b[axis] - i * d * grid])
          points.add(p);
      for (const p of points) {
        if (
          p === a[axis] ||
          p === b[axis] ||
          Math.max(Math.abs(p - a[axis]), Math.abs(p - b[axis])) > 40 * grid
        )
          continue;
        for (const left of leftGroups)
          for (const right of rightGroups) {
            const deltaA = along(axis, p - a[axis]),
              deltaB = along(axis, p - b[axis]);
            yield [
              ...left.map((k) => offset(graph, k, deltaA)),
              ...right.map((k) => offset(graph, k, deltaB)),
            ];
          }
      }
    }
  }
}
export function* moves(
  state: Estimate,
  grid: number,
  sym: Symmetry,
  guards: Constraints,
  stop: () => boolean,
  mode: SearchMode,
) {
  const graph = priority(state, grid);
  // Moving a neighbouring block can free up a shorter route even
  // when neither endpoint of that route needs to move.
  if (mode === "explore" || graph.parts.size >= largeLayout) {
    const crossed = new Set(
      state.pairs.flatMap((pair) => pair.map((t) => t.lead.tree)),
    );
    let index = 0;
    for (const [tree, links] of graph.trees) {
      const treeIndex = index++;
      if (stop()) return;
      if (
        links.length > 22 ||
        (!crossed.has(tree) && !links.some((e) => e.line.length > 2))
      )
        continue;
      yield { move: { treeIndex }, signature: "tree:" + treeIndex };
    }
  }
  function* generate() {
    let n = 0;
    for (const m of clearCrossings(graph, grid, state.pairs, stop)) {
      yield m;
      if (++n >= 200) break;
    }
    if (mode === "explore") {
      for (const extra of [sharedTracks, signalCuts]) {
        let count = 0;
        for (const move of extra(state, grid, stop)) {
          yield move;
          if (++count >= 320) break;
        }
      }
    }
    yield* positions(graph, grid);
  }
  for (const move of alignCuts(graph, grid, stop))
    yield { move, signature: JSON.stringify(move) };
  const seen = new Set<string>();
  for (const m of generate()) {
    if (stop()) return;
    const group = companions(graph, m, guards);
    for (const move of [
      m,
      carry(graph, m),
      group,
      group && carry(graph, group),
    ]) {
      if (!move) continue;
      for (const offer of [move, reflect(graph, move, sym)]) {
        if (!offer) continue;
        const signature = JSON.stringify(offer);
        if (seen.has(signature)) continue;
        seen.add(signature);
        yield { move: offer, signature };
      }
    }
  }
}
