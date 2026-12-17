import type { Point } from "@icm/model";
import type { Graph, Part, Pin, Axis, Lead, End } from "./topology-graph.js";
import {
  add,
  along,
  difference,
  from,
  key,
  marker,
  other,
  terminals,
  axes,
} from "./topology-graph.js";
import { type Change, at } from "./topology-moves.js";
import type { Estimate } from "./topology-cost.js";
import type { CompiledCircuitIR } from "./types.js";
import { snapToGrid } from "./placer-scoring.js";

type Link = { part: Part; a: Pin; b: Pin };
type Side = { anchor: End; tree: Lead[]; p: Pin };

// Follow only unbranched signal connections. Keep both ends of a
// compensation chain in one proposal, without inferring an order
// from reference names or allowing a common rail to connect stages.
function* chains(ir: CompiledCircuitIR, g: Graph, stop: () => boolean) {
  const passives = new Map<string, { part: Part; left: Lead; right: Lead }>();
  for (const [id, p] of g.parts) {
    if (p.instance.kind !== "passive" || p.pins.size !== 2) continue;
    const links = g.incident.get(id);
    if (links?.length !== 2) continue;
    const [left, right] = links;
    if (
      left &&
      right &&
      left.tree !== right.tree &&
      links.every((e) => !ir.nets.get(e.tree.netId)?.isRail)
    )
      passives.set(id, { part: p, left, right });
  }
  const seen = new Set<string>();
  for (const [id, { part, left, right }] of passives) {
    if (stop()) return;
    if (seen.has(id)) continue;
    const path: Link[] = [];
    function side(lead: Lead, here: string, first: boolean): Side | undefined {
      const { start, end } = from(lead, here);
      if (!start.outward) return;
      const tree = g.trees.get(lead.tree);
      if (!tree) return;
      const link = end.outward ? passives.get(end.id) : undefined;
      if (!end.outward || !link || tree.length !== 1)
        return { anchor: end, p: start, tree };
      if (path.length >= 3 || seen.has(end.id)) return;
      const outgoing = link.left === lead ? link.right : link.left;
      const tip = from(outgoing, end.id).start;
      if (!tip.outward || tip.name === end.name) return;
      seen.add(end.id);
      if (first) path.unshift({ part: link.part, a: tip, b: end });
      else path.push({ part: link.part, a: end, b: tip });
      return side(outgoing, end.id, first);
    }
    const p = from(left, id).start,
      q = from(right, id).start;
    if (!p.outward || !q.outward || p.name === q.name) continue;
    seen.add(id);
    path.push({ part, a: p, b: q });
    const a = side(left, id, true),
      b = side(right, id, false);
    if (!a || !b || a.tree === b.tree) continue;
    yield { path, a, b };
  }
}

function seat(cell: Link, axis: Axis, dir: number) {
  const { part, a, b } = cell;
  for (const pose of [part.pose, ...part.instance.poses]) {
    const start = pose.pinOffsets.get(a.name),
      end = pose.pinOffsets.get(b.name);
    if (
      !start ||
      !end ||
      start.outward[axis] !== -dir ||
      end.outward[axis] !== dir
    )
      continue;
    const d = difference(end.contact, start.contact);
    if (!d[other(axis)] && d[axis] * dir > 0)
      return { part, pose, start: start.contact, size: Math.abs(d[axis]) };
  }
}

function choices(side: Side, g: Graph) {
  const { anchor, tree, p } = side;
  const targets = new Map<string, Point>();
  targets.set(key(anchor), anchor);
  for (const q of terminals(tree)) {
    const host = g.parts.get(q.id);
    if (q !== p && host && !marker(host)) targets.set(key(q), q);
  }
  return [...targets.values()].slice(0, 4);
}

// Try a common track on either side of the return, including tracks
// through the existing taps. Use the legal pose with outward-facing
// end contacts and seat the elements by contact span, not ink centre.
export function* lanes(
  ir: CompiledCircuitIR,
  state: Estimate,
  stop: () => boolean,
) {
  const { graph: g } = state,
    grid = ir.grid;
  for (const { path, a, b } of chains(ir, g, stop)) {
    if (stop()) return;
    const first = choices(a, g),
      last = choices(b, g);
    const span = [...first, ...last];
    for (const axis of axes) {
      const across = other(axis);
      const tracks = new Set<number>();
      for (const pt of span) tracks.add(pt[across]);
      for (const s of [a, b]) tracks.add(s.p[across]);
      const low = Math.min(...span.map((q) => q[across])),
        high = Math.max(...span.map((q) => q[across]));
      for (const d of [2, 4, 6, 9]) {
        tracks.add(low - d * grid);
        tracks.add(high + d * grid);
      }
      const dx = b.anchor[axis] - a.anchor[axis];
      const sign = Math.sign(dx) || 1;
      for (const dir of [sign, -sign]) {
        const row = path
          .map((x) => seat(x, axis, dir))
          .filter((x) => x !== undefined);
        if (row.length !== path.length) continue;
        const gap = 2 * grid;
        const len =
          row.reduce((s, c) => s + c.size, 0) + (row.length - 1) * gap;
        const start = new Set([a.p[axis], b.p[axis] - dir * len]);
        const centre = snapToGrid(
          (a.anchor[axis] + b.anchor[axis] - dir * len) / 2,
          grid,
        );
        start.add(centre);
        for (const x of [0, 2, 4, 6]) {
          for (const q of first) start.add(q[axis] + dir * x * grid);
          for (const q of last) start.add(q[axis] - dir * (len + x * grid));
        }
        for (const y of tracks)
          for (const x of start) {
            if (stop()) return;
            let here = add(along(axis, x), along(across, y));
            const changes: Change[] = [];
            for (const c of row) {
              changes.push(
                at(c.part.instance.id, difference(here, c.start), c.pose),
              );
              here = add(here, along(axis, dir * (c.size + gap)));
            }
            yield changes;
          }
      }
    }
  }
}
