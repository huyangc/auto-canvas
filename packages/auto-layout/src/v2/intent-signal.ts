import { driveTaps, sampleTaps } from "./intent-drive.js";
import { flip } from "./functional-branches.js";
import type { CompiledCircuitIR } from "./types.js";
import { type Change, offset } from "./topology-moves.js";
import {
  type Axis,
  type Pin,
  along,
  add,
  same,
  from,
  makePart,
  straightGroups,
  terminals,
} from "./topology-graph.js";
import type { Estimate } from "./topology-cost.js";
import { snapToGrid } from "./placer-scoring.js";

// The usual crossing moves jump past the other conductor. If the
// crossing is right beside a junction, also try keeping the two
// signals apart by moving the whole perpendicular stem one track.
function* separateJunctions(
  state: Estimate,
  grid: number,
  groups: Record<Axis, ReturnType<typeof straightGroups>>,
) {
  const { graph: g, pairs } = state;
  for (const pair of pairs)
    for (const [s, t] of [pair, [pair[1], pair[0]] as const]) {
      const axis: Axis = s.vertical ? "y" : "x";
      for (const end of [s.lead.a, s.lead.b]) {
        if (!same(end, s.a) && !same(end, s.b)) continue;
        const delta = end[axis] - t.a[axis];
        if (
          !delta ||
          Math.abs(delta) > grid ||
          end.outward ||
          (g.incident.get(end.id)?.length ?? 0) < 3
        )
          continue;
        for (const scale of [1, 2]) {
          const d = along(axis, Math.sign(delta) * scale * grid);
          yield [offset(g, end.id, d)];
          const stem = groups[axis].get(end.id);
          if (stem && stem.size > 1 && stem.size <= 12)
            yield [...stem].map((id) => offset(g, id, d));
          for (const opposite of [t.lead.a, t.lead.b]) {
            if (!same(opposite, t.a) && !same(opposite, t.b)) continue;
            const v = along(axis, -d[axis]);
            const group = groups[axis].get(opposite.id);
            if (group && group.size <= 12)
              yield [...group].map((id) => offset(g, id, v));
            if (same(opposite, t.a)) break;
          }
        }
      }
    }
}
export function* signalPlacements(
  ir: CompiledCircuitIR,
  state: Estimate,
  stop: () => boolean,
) {
  const g = state.graph;
  const grid = ir.grid;
  const groups = { x: straightGroups(g, "x"), y: straightGroups(g, "y") };
  yield* separateJunctions(state, grid, groups);
  const priority = new Map(
    [...g.trees].map(([t, links]) => [
      t,
      links.reduce((v, e) => v + e.line.length - 2, 0),
    ]),
  );
  for (const pair of state.pairs)
    for (const { lead } of pair)
      priority.set(lead.tree, (priority.get(lead.tree) ?? 0) + 3);
  const order = [...g.trees.entries()].sort(
    ([a], [b]) => (priority.get(b) ?? 0) - (priority.get(a) ?? 0),
  );

  function* align(p: Pin, axis: Axis, n: number, reverse?: Change) {
    const part = g.parts.get(p.id);
    if (!part) return;
    const d = n - p[axis],
      v = along(axis, d);
    if ((!d && !reverse) || d % grid || Math.abs(d) > 36 * grid) return;
    const base = reverse && "id" in reverse ? reverse.at : part.at;
    const x: Change = {
      id: p.id,
      at: { ...base, position: add(base.position, v) },
    };
    yield [x];
    if (!d) return;
    const members = groups[axis].get(p.id);
    if (!members || members.size <= 1 || members.size > 12) return;
    const others = [...members].filter((t) => t !== p.id);
    const rigid = [x, ...others.map((t) => offset(g, t, v))];
    yield rigid;
    const physical = rigid.filter((c) => "id" in c);
    if (physical.length > 1 && physical.length < rigid.length) yield physical;
  }

  for (const [tree, leads] of order) {
    if (stop()) return;
    const n = ir.nets.get(tree.netId);
    if (!n || n.isRail || ir.effectiveRails.has(n.logicalNetId)) continue;
    const pins = terminals(leads);
    if (pins.length < 2 || pins.length > 14) continue;
    const part = (p: Pin) => g.parts.get(p.id);
    const conducting = pins.filter((p) => {
      const c = part(p)?.instance.channel;
      return c && (c.drain === p.name || c.source === p.name);
    });
    const controls = pins.filter((p) => {
      const q = part(p);
      return (
        q &&
        (p.name === q.instance.channel?.gate ||
          q.pose.pinOffsets.get(p.name)?.role.includes("input"))
      );
    });
    const outputs = pins.filter((p) =>
      part(p)?.pose.pinOffsets.get(p.name)?.role.includes("output"),
    );
    const [a, b] = conducting;
    if (
      a &&
      b &&
      a.id !== b.id &&
      conducting.length === 2 &&
      a.outward.y &&
      a.outward.y === -b.outward.y &&
      a.x !== b.x
    ) {
      yield* align(a, "x", b.x);
      yield* align(b, "x", a.x);
      const mid = snapToGrid((a.x + b.x) / 2, grid);
      yield [
        offset(g, a.id, along("x", mid - a.x)),
        offset(g, b.id, along("x", mid - b.x)),
      ];
    }
    if (!controls.length) continue;
    yield* sampleTaps(ir, g, pins, tree.junctions, stop);
    if (outputs.length) yield* driveTaps(ir, g, pins, tree.junctions, stop);
    const ys = [...new Set(controls.map((p) => p.y))];
    if (controls.length > 1 && ys.length > 1) {
      for (const y of ys) {
        const move = controls
          .filter((p) => p.y !== y)
          .map((p) => offset(g, p.id, along("y", y - p.y)));
        yield move;
      }
    }
    const reversed: Change[] = [];
    for (const p of controls) {
      if (stop()) return;
      const host = part(p);
      if (!host || ir.passSwitches.ids.has(p.id) || !p.outward.x) continue;
      const reverse = flip(host);
      if (reverse) reversed.push(reverse);
      const link = leads.find((l) => l.a === p || l.b === p);
      if (!link) continue;
      const { end, line } = from(link, p.id);
      const targets = new Set<number>([
        end.y,
        ...line.slice(1, -1).map((q) => q.y),
        ...ys,
      ]);
      for (const q of outputs) {
        if (q.id === p.id) continue;
        targets.add(q.y);
        yield* align(q, "y", p.y);
        const m = snapToGrid((p.y + q.y) / 2, grid);
        yield [
          offset(g, p.id, along("y", m - p.y)),
          offset(g, q.id, along("y", m - q.y)),
        ];
      }
      for (const q of conducting)
        if (q.id !== p.id) {
          targets.add(q.y);
          if (q.outward.y)
            for (const gap of [1, 2])
              targets.add(q.y + q.outward.y * grid * gap);
        }
      for (const alt of reverse ? [undefined, reverse] : [undefined]) {
        if (alt) yield [alt];
        for (const y of targets) yield* align(p, "y", y, alt);
        if (!alt || !("id" in alt)) continue;
        const next = makePart(host.instance, alt.at)?.pins.get(p.name);
        if (!next) continue;
        if (!end.outward) {
          for (const dist of [1, 2, 4]) {
            const x = next.x + dist * grid * next.outward.x;
            yield [alt, { tap: end.id, at: { x, y: next.y } }];
            yield [alt, { tap: end.id, at: { x, y: end.y } }];
          }
        }
        break;
      }
    }
    if (reversed.length >= 2) yield reversed;
  }
}
