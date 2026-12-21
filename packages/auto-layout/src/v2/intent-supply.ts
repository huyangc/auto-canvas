import { alignedBranches, maxBranchAnchors } from "./intent-tracks.js";
import type { CompiledCircuitIR } from "./types.js";
import type { Estimate } from "./topology-cost.js";
import {
  axes,
  difference,
  type Graph,
  type Pin,
  type Lead,
  from,
  straightGroups,
  terminals,
  marker,
} from "./topology-graph.js";
import { type Change, offset } from "./topology-moves.js";

// The return attached to the other side of a source can travel with
// it. A second branch on that marker makes its ownership ambiguous.
function* placeFeed(
  g: Graph,
  pin: Pin,
  loads: Pin[],
  direction: number,
  grid: number,
): Generator<Change[]> {
  const rest = (g.incident.get(pin.id) ?? []).filter(
    (l) => l.a !== pin && l.b !== pin,
  );
  const lead = rest.length === 1 ? rest[0] : undefined;
  const end = lead && from(lead, pin.id).end;
  const part = end?.outward ? g.parts.get(end.id) : undefined;
  const attached =
    part &&
    marker(part) &&
    part.instance.kind !== "port" &&
    g.incident.get(part.instance.id)?.length === 1
      ? part.instance.id
      : undefined;
  for (const load of loads) {
    if (load.id === pin.id || load.outward.y !== direction) continue;
    const levels = new Set([
      pin.y,
      ...[1, 2, 3].map((n) => load.y + direction * grid * n),
    ]);
    for (const y of levels)
      for (const x of new Set([pin.x, load.x])) {
        const d = { x: x - pin.x, y: y - pin.y };
        if (
          (!d.x && !d.y) ||
          (y - load.y) * direction <= 0 ||
          Math.abs(d.x) + Math.abs(d.y) > 40 * grid ||
          d.x % grid ||
          d.y % grid
        )
          continue;
        const change = offset(g, pin.id, d);
        yield [change];
        if (attached) yield [change, offset(g, attached, d)];
      }
  }
}

// Keep the source and drain order. Give the load enough room to
// approach the rail from its normal side or to clear a crossing.
function levels(
  state: Estimate,
  pin: Pin,
  pins: Pin[],
  leads: Lead[],
  direction: number,
  grid: number,
) {
  const ys = new Set<number>();
  for (const q of pins) {
    if (q === pin) continue;
    for (const n of [0, 1, 2, 3, 4, 6]) {
      ys.add(q.y - direction * n * grid);
      if (q.outward.y === direction) ys.add(q.y + direction * n * grid);
    }
  }
  const tree = leads[0]?.tree;
  if (tree)
    for (const tap of tree.junctions)
      for (const n of [0, 1, 2]) ys.add(tap.y - direction * grid * n);
  for (const [a, b] of state.pairs) {
    const other = leads.includes(a.lead)
      ? b
      : leads.includes(b.lead)
        ? a
        : undefined;
    if (!other) continue;
    for (const q of [other.a, other.b])
      for (const n of [1, 2, 4, 6]) ys.add(q.y + direction * grid * n);
  }
  return [...ys].sort((a, b) => Math.abs(a - pin.y) - Math.abs(b - pin.y));
}

// Use the actual routed terminal partition. Two local markers on the
// same logical rail do not offer each other new seats or tap positions.
function* supplyMoves(
  ir: CompiledCircuitIR,
  state: Estimate,
  stop: () => boolean,
): Generator<Change[]> {
  if (stop()) return;
  const { grid } = ir,
    { graph: g } = state;
  const rows = straightGroups(g, "y");
  for (const [tree, leads] of g.trees) {
    if (stop()) return;
    const net = ir.nets.get(tree.netId);
    if (!net || net.policy === "local-port-clusters") continue;
    const rail =
      ir.effectiveRails.get(net.logicalNetId) ??
      (net.isRail ? net.role : undefined);
    if (rail !== "supply" && rail !== "ground") continue;
    const direction = rail === "ground" ? 1 : -1;
    const pins = terminals(leads);
    if (pins.length < 2 || pins.length > 22) continue;
    for (const p of pins) {
      if (stop()) return;
      const host = g.parts.get(p.id);
      if (
        !host ||
        host.instance.fixed ||
        host.instance.kind === "port" ||
        ir.passSwitches.ids.has(p.id)
      )
        continue;
      const feed = marker(host) || host.instance.kind === "source";
      if (p.outward.y !== (feed ? -direction : direction)) continue;
      if (feed) yield* placeFeed(g, p, pins, direction, grid);
      const links = leads.filter((l) => l.a === p || l.b === p);
      const row = rows.get(p.id);
      const carry =
        row &&
        row.size > 1 &&
        row.size <= maxBranchAnchors &&
        ![...row].some(
          (id) => typeof id === "string" && ir.passSwitches.ids.has(id),
        );
      for (const y of levels(state, p, pins, links, direction, grid)) {
        if (stop()) return;
        const dy = y - p.y;
        if (!dy || dy % grid || Math.abs(dy) > 20 * grid) continue;
        const d = { x: 0, y: dy };
        const change = offset(g, p.id, d);
        yield [change];
        if (carry) yield [...row].map((id) => offset(g, id, d));
        for (const lead of links) {
          const { end } = from(lead, p.id);
          if (end.outward) continue;
          for (const n of [1, 2, 3]) {
            const desired = y + (feed ? -direction : direction) * n * grid;
            if (desired !== end.y)
              yield [change, offset(g, end.id, { x: 0, y: desired - end.y })];
          }
        }
      }
    }
  }
}

// A straight run on the supply may contain only one member of a pair.
// Expand the selected move by the already aligned dimension, never by
// electrical rail membership. The companion can be on another branch.
export function* supplyPlacements(
  ir: CompiledCircuitIR,
  state: Estimate,
  stop: () => boolean,
): Generator<Change[]> {
  if (stop()) return;
  const g = state.graph;
  const held = alignedBranches(ir, g);
  const seen = new Set<string>();
  for (const move of supplyMoves(ir, state, stop)) {
    if (stop()) return;
    const added = new Map<string, { x: number; y: number }>();
    let valid = true;
    for (const c of move) {
      if (!("id" in c)) continue;
      const part = g.parts.get(c.id);
      if (!part) {
        valid = false;
        break;
      }
      const delta = difference(c.at.position, part.at.position);
      for (const axis of axes) {
        if (!delta[axis]) continue;
        for (const id of held[axis].get(c.id) ?? []) {
          if (id === c.id) continue;
          const mate = g.parts.get(id);
          if (!mate || ir.passSwitches.ids.has(id) || mate.instance.fixed) {
            valid = false;
            break;
          }
          const explicit = move.find((v) => "id" in v && v.id === id);
          if (explicit && "id" in explicit) {
            const d = explicit.at.position[axis] - mate.at.position[axis];
            if (d !== delta[axis]) valid = false;
            continue;
          }
          const shift = added.get(id) ?? { x: 0, y: 0 };
          shift[axis] = delta[axis];
          added.set(id, shift);
        }
      }
    }
    if (!valid || move.length + added.size > maxBranchAnchors) continue;
    const expanded = added.size
      ? [...move, ...[...added].map(([id, shift]) => offset(g, id, shift))]
      : move;
    const key = JSON.stringify(
      expanded
        .map((c) =>
          "id" in c
            ? [
                "p",
                c.id,
                c.at.position.x,
                c.at.position.y,
                c.at.rotation,
                c.at.mirror,
              ]
            : ["m", c.tap.x, c.tap.y, c.at.x, c.at.y],
        )
        .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
    );
    if (seen.has(key)) continue;
    seen.add(key);
    yield expanded;
  }
}
