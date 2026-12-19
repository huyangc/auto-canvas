import { simplifyPolyline } from "./router-grid.js";
import { paths } from "./topology-trees.js";
import type { Point } from "@icm/model";
import type { CompiledCircuitIR, PoseOptionV2 } from "./types.js";
import { type Change, at } from "./topology-moves.js";
import {
  type Graph,
  type End,
  type Pin,
  type Part,
  add,
  difference,
  length,
  terminals,
  from,
  other,
  along,
  same,
} from "./topology-graph.js";

type Step = { pose: PoseOptionV2; tip: Point; dir: Point; span: Point };
type Arm = {
  part: Part;
  join: Pin;
  far: Pin;
  path: Point[];
  ends: End[];
  steps: Step[];
};

function arm(graph: Graph, p: Pin): Arm | undefined {
  const part = graph.parts.get(p.id);
  if (!part || part.instance.kind !== "passive" || part.pins.size !== 2) return;
  const far = [...part.pins.values()].find((q) => q !== p);
  const links = graph.incident.get(p.id);
  if (!far || !links) return;
  const external = links.find((l) => l.a === far || l.b === far);
  if (!external) return;
  const { end, line } = from(external, p.id);
  const ends = [
    end,
    ...terminals(graph.trees.get(external.tree) ?? []).filter(
      (s) => s !== far && s !== end,
    ),
  ].slice(0, 4);
  const steps: Step[] = [];
  for (const pose of [part.pose, ...part.instance.poses]) {
    const j = pose.pinOffsets.get(p.name),
      q = pose.pinOffsets.get(far.name);
    if (
      !j ||
      !q ||
      !j.visible ||
      !q.visible ||
      steps.some((s) => same(s.dir, j.outward))
    )
      continue;
    const span = difference(q.contact, j.contact);
    if (j.outward.x * span.x + j.outward.y * span.y >= 0) continue;
    steps.push({ pose, tip: j.contact, dir: j.outward, span });
  }
  return { part, join: p, far, path: line, ends, steps };
}

function times(p: Point, n: number) {
  return { x: p.x * n, y: p.y * n };
}

// Place the two elements at once. Their short internal link may be
// straight, turn once around a corner or fold back along a second
// track. Either outer terminal can anchor the whole branch.
// Regard the connection through both passives as one path. A slot is
// expressed in distance along that path, so a bend between two slots
// does not change the order of the series elements.
function* intervals(
  a: Arm,
  b: Arm,
  path: Point[],
  grid: number,
  stop: () => boolean,
) {
  type Slot = { change: Change; start: number; end: number };
  const left: Slot[] = [],
    right: Slot[] = [];
  let travelled = 0;
  for (const [i, to] of path.entries()) {
    if (stop()) return;
    const start = path[i - 1];
    if (!start) continue;
    const span = length(start, to);
    if (!span) continue;
    const dir = { x: Math.sign(to.x - start.x), y: Math.sign(to.y - start.y) };
    const seat = (arm: Arm, first: boolean) => {
      const step = arm.steps.find((t) =>
        same(t.dir, first ? dir : times(dir, -1)),
      );
      if (!step) return;
      const w = length(step.span, { x: 0, y: 0 }),
        room = span - w;
      if (room < 2 * grid) return;
      const target =
        (arm.join.x - start.x) * dir.x +
        (arm.join.y - start.y) * dir.y -
        (first ? w : 0);
      const locations = new Set<number>([grid, room - grid, target]);
      for (const g of [2, 3, 4, 6, 8]) {
        locations.add(g * grid);
        locations.add(room - g * grid);
      }
      for (const offset of locations) {
        if (offset < grid || offset > room - grid) continue;
        const contact = add(start, times(dir, offset + (first ? w : 0)));
        const change = at(
          arm.join.id,
          difference(contact, step.tip),
          step.pose,
        );
        (first ? left : right).push({
          change,
          start: travelled + offset,
          end: travelled + offset + w,
        });
      }
    };
    seat(a, true);
    seat(b, false);
    travelled += span;
  }
  for (const p of left)
    for (const q of right) {
      if (stop()) return;
      if (p.end + grid > q.start || q.start - p.end > length(a.join, b.join))
        continue;
      yield [p.change, q.change];
    }
}
function* alongPath(
  graph: Graph,
  a: Arm,
  b: Arm,
  g: number,
  stop: () => boolean,
) {
  const inside = graph.incident
    .get(a.join.id)
    ?.find((l) => l.a === a.join || l.b === a.join);
  if (!inside) return;
  const meeting = from(inside, a.join.id);
  if (meeting.end !== b.join) return;
  const lane = simplifyPolyline(
    [...a.path].reverse().concat(meeting.line, b.path),
  );
  const start = a.ends[0],
    end = b.ends[0];
  if (!start || !end) return;
  yield* intervals(a, b, lane, g, stop);
  let budget = 12;
  for (const path of paths(start, end, lane, g, () => true)) {
    if (stop() || --budget < 0) return;
    yield* intervals(a, b, path, g, stop);
  }
}
function* pairMoves(a: Arm, b: Arm, g: number, stop: () => boolean) {
  for (const left of a.steps)
    for (const right of b.steps) {
      if (stop()) return;
      const p = left.dir,
        q = right.dir;
      const folded = same(p, q),
        elbow = !folded && p.x * q.x + p.y * q.y === 0;
      const make = (d: Point) => {
        const move = (x: Point) => [
          at(a.join.id, difference(x, left.tip), left.pose),
          at(b.join.id, difference(add(x, d), right.tip), right.pose),
        ];
        const out = add(d, right.span);
        const anchors = (arm: Arm, span: Point, dir: Point, delta: Point) => {
          const turns = [
            difference(arm.join, delta),
            difference(arm.far, span),
          ];
          for (const end of arm.ends) {
            for (const n of [2, 4]) {
              turns.push(difference(add(end, times(dir, n * g)), span));
            }
          }
          return turns;
        };
        const A = anchors(a, left.span, p, { x: 0, y: 0 }),
          B = anchors(b, out, q, d);
        const result: Change[][] = [];
        for (const x of [...A, ...B]) result.push(move(x));
        const u = difference(a.far, left.span),
          v = difference(b.far, out);
        result.push(move({ x: u.x, y: v.y }), move({ x: v.x, y: u.y }));
        for (const x of A.slice(2, 4))
          for (const y of B.slice(2, 4)) {
            result.push(move({ x: x.x, y: y.y }), move({ x: y.x, y: x.y }));
          }
        return result;
      };
      if (folded) {
        const axis = other(p.x ? "x" : "y");
        for (const h of [3, -3, 5, -5]) yield* make(along(axis, h * g));
      } else if (elbow) {
        for (const i of [1, 2])
          for (const j of [1, 2])
            yield* make(difference(times(p, i * g), times(q, j * g)));
      } else {
        for (const i of [1, 2, 4]) yield* make(times(p, i * g));
      }
    }
}

function* series(ir: CompiledCircuitIR, graph: Graph, stop: () => boolean) {
  for (const [tree, leads] of graph.trees) {
    if (stop()) return;
    const net = ir.nets.get(tree.netId);
    if (!net || net.isRail || ir.effectiveRails.has(net.logicalNetId)) continue;
    const pins = terminals(leads);
    const [p, q] = pins;
    if (
      !p ||
      !q ||
      pins.length !== 2 ||
      !ir.nonPolarPassiveIds.has(p.id) ||
      !ir.nonPolarPassiveIds.has(q.id)
    )
      continue;
    const a = arm(graph, p),
      b = arm(graph, q);
    if (!a || !b || p.id === q.id) continue;
    const x = ir.logicalRoles.pinNet(p.id, a.far.name),
      y = ir.logicalRoles.pinNet(q.id, b.far.name);
    if (!x || !y || x === y || x === net.logicalNetId || y === net.logicalNetId)
      continue;
    yield { a, b };
  }
}

// A short straight stub joining a return and a multi-way fork can
// look reflected by accident. Only move that tap when its own pair
// starts far apart and the exposed internal span actually contracts.
export function returningParts(
  ir: CompiledCircuitIR,
  graph: Graph,
  stop: () => boolean,
) {
  const branches = new Map<Pin, (g: Graph) => boolean>();
  for (const { a, b } of series(ir, graph, stop)) {
    const p = a.join,
      q = b.join;
    const before = length(p, q);
    if (before <= length(p, a.far) + length(q, b.far)) continue;
    const closer = (g: Graph) => {
      const x = g.parts.get(p.id)?.pins.get(p.name),
        y = g.parts.get(q.id)?.pins.get(q.name);
      return !!x && !!y && length(x, y) < before;
    };
    branches.set(a.far, closer);
    branches.set(b.far, closer);
  }
  return (pin: Pin, after: Graph) => branches.get(pin)?.(after) ?? false;
}

export function* connectedPlacements(
  ir: CompiledCircuitIR,
  graph: Graph,
  stop: () => boolean,
) {
  for (const { a, b } of series(ir, graph, stop)) {
    const p = a.join,
      q = b.join;
    if (length(p, q) <= ir.grid * 2 && same(p.outward, times(q.outward, -1)))
      continue;
    yield* alongPath(graph, a, b, ir.grid, stop);
    yield* pairMoves(a, b, ir.grid, stop);
  }
}
