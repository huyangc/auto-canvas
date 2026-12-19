import {
  type BridgePlacement,
  initialBridges,
  bridgePlacements,
} from "./intent-bridges.js";
import { type Bank, initialBanks, bankPlacements } from "./intent-banks.js";
import type { AutoLayoutOptions } from "../types.js";
import type { CompiledCircuitIR, PlacementCandidateV2 } from "./types.js";
import { flip } from "./functional-branches.js";

import {
  type Part,
  type Pin,
  type Graph,
  type Anchor,
  graphParts,
  canSearchTopology,
  add,
  along,
  makePart,
  straightGroups,
  marker,
} from "./topology-graph.js";
import { type Change, offset } from "./topology-moves.js";
import { rectsOverlap } from "./placer-scoring.js";

type Position = { id: string; column: number; direction: number };
type Arrangement =
  | BridgePlacement
  | Bank
  | {
      positions: Position[];
      dx: number;
      dy: number;
      benefit: number;
      grid: number;
    };
export type Columns = readonly Arrangement[];

// Estimate the length and direction of the entire signal. A control
// facing away from all other terminals needs a return around the body.
// Multiple controls may share a track even if the driver has to turn.
function cost(pins: Pin[], grid: number) {
  let x = Infinity,
    y = Infinity,
    right = -Infinity,
    bottom = -Infinity;
  for (const p of pins) {
    x = Math.min(x, p.x);
    y = Math.min(y, p.y);
    right = Math.max(right, p.x);
    bottom = Math.max(bottom, p.y);
  }
  let score = (right - x + bottom - y) / grid;
  for (const p of pins) {
    if ((p.outward.x > 0 && p.x === right) || (p.outward.x < 0 && p.x === x))
      score += 12;
    if ((p.outward.y > 0 && p.y === bottom) || (p.outward.y < 0 && p.y === y))
      score += 12;
  }
  if (right !== x && bottom !== y) score += 6;
  return score;
}

function fromPlacement(
  ir: CompiledCircuitIR,
  parts: Graph["parts"],
  stop: () => boolean,
) {
  const { grid } = ir;
  const links = new Map<string, Pin[][]>();
  for (const net of ir.nets.values()) {
    if (net.isRail || ir.effectiveRails.has(net.logicalNetId)) continue;
    const pins: Pin[] = [];
    for (const t of net.terminals) {
      const p = parts.get(t.instanceId)?.pins.get(t.pinName);
      if (p) pins.push(p);
    }
    if (pins.length < 2 || pins.length > 16) continue;
    for (const id of new Set(pins.map((p) => p.id))) {
      const group = links.get(id) ?? [];
      group.push(pins);
      links.set(id, group);
    }
  }
  const flipped = new Map<string, Part>();
  for (const [id, part] of parts) {
    if (stop()) return [];
    if (ir.passSwitches.ids.has(id)) continue;
    const change = flip(part, "x");
    if (!change || !("id" in change)) continue;
    const p = makePart(part.instance, change.at);
    if (p) flipped.set(id, p);
  }
  // Consider joint changes to adjacent stages. Estimate the net cost
  // once per affected signal and include the rest of the conducting
  // stack when its pins already share the proposed column.
  const plans: Arrangement[] = [
    ...initialBridges(ir, parts, stop),
    ...initialBanks(ir, parts, stop),
  ];
  for (const [id, next] of flipped) {
    if (stop()) return [];
    const ch = next.instance.channel;
    if (!ch) continue;
    const a = parts.get(id)?.pins.get(ch.gate);
    const b = next.pins.get(ch.gate);
    const d = next.pins.get(ch.drain);
    if (!a || !b || !d) continue;
    // A straight drive can also be recovered with the original gate
    // side, by changing the spacing of the two stages together.
    const translations = new Set<number>();
    const deltas = new Set([0, a.x - b.x, a.x - next.at.position.x]);
    const adjacent = new Set<string>();
    const column = new Set<string>();
    const incident = links.get(id) ?? [];
    for (const pins of incident) {
      for (const p of pins) {
        if (p.id === id) continue;
        const other = parts.get(p.id);
        if (other && !marker(other)) adjacent.add(p.id);
        if (pins.includes(a)) {
          for (const g of [1, 2, 4]) {
            deltas.add(p.x - b.x - b.outward.x * g * grid);
            translations.add(p.x - a.x - a.outward.x * g * grid);
          }
        } else if (p.outward.y) {
          deltas.add(p.x - d.x);
          translations.add(p.x - d.x);
          if (p.x === d.x) column.add(p.id);
        }
      }
    }
    const consider = (
      members: string[],
      dx: number,
      dy = 0,
      reflect = true,
    ) => {
      const moved = new Map<string, Part>();
      for (const i of members) {
        const other = reflect ? flipped.get(i) : parts.get(i);
        if (!other) continue;
        const v =
          !dx && !dy
            ? other
            : makePart(other.instance, {
                ...other.at,
                position: add(other.at.position, { x: dx, y: dy }),
              });
        if (v) moved.set(i, v);
      }
      const nets = new Set(members.flatMap((k) => links.get(k) ?? []));
      let benefit = 0;
      for (const pins of nets) {
        const after = pins.map((p) => moved.get(p.id)?.pins.get(p.name) ?? p);
        benefit += cost(pins, grid) - cost(after, grid);
      }
      const positions: Position[] = [];
      for (const [k, t] of moved) {
        for (const [other, part] of parts) {
          if (
            k === other ||
            moved.has(other) ||
            column.has(other) ||
            marker(part)
          )
            continue;
          if (rectsOverlap(t.box, part.box, grid * 0.75)) {
            benefit -= 12;
            break;
          }
        }
        const channel = t.instance.channel;
        if (!channel) return;
        const drain = t.pins.get(channel.drain),
          gate = t.pins.get(channel.gate);
        if (!drain || !gate) return;
        positions.push({ id: k, column: drain.x, direction: gate.outward.x });
      }
      // Preserve horizontal spacing unless the estimate breaks even.
      // A flip or a level change can still unlock a straight connection
      // when a neighbouring signal takes a longer path.
      const floor = !reflect && dx !== 0 ? 0 : -16;
      if (positions.length && benefit >= floor)
        plans.push({ positions, dx, dy, benefit, grid });
    };
    for (const dx of deltas) {
      if (stop()) return [];
      if (Math.abs(dx) > 30 * grid || dx % grid) continue;
      consider([id], dx);
      if (column.size) consider([id, ...column], dx);
    }
    for (const dx of translations) {
      if (stop()) return [];
      if (!dx || dx % grid || Math.abs(dx) > 30 * grid) continue;
      consider([id], dx, 0, false);
      if (column.size) consider([id, ...column], dx, 0, false);
    }
    for (const pins of incident) {
      if (!pins.includes(a)) continue;
      for (const q of pins) {
        if (q.id === id) continue;
        const dy = q.y - a.y;
        const dx = q.x - b.x - b.outward.x * grid * 2;
        if (Math.abs(dy) > grid * 26 || !dy || dy % grid) continue;
        for (const k of new Set([
          0,
          q.outward.y * grid,
          q.outward.y * 2 * grid,
        ])) {
          consider([id], 0, dy + k);
          if (Math.abs(dx) <= grid * 18) consider([id], dx, dy + k);
          consider([id], 0, dy + k, false);
        }
      }
    }
    for (const k of adjacent) if (flipped.has(k)) consider([id, k], 0);
    if (adjacent.size > 1) consider([id, ...adjacent], 0);
  }
  return plans;
}

// Compile independent contact arrangements before routing. They are
// ordered across the whole drawing, not committed as individual edits.
export function initialColumns(
  ir: CompiledCircuitIR,
  primary: readonly PlacementCandidateV2[],
  options: AutoLayoutOptions,
): Columns {
  const stop = () => !!options.search?.signal?.aborted;
  if (
    options.search?.deadline !== undefined ||
    stop() ||
    !canSearchTopology(ir, options)
  )
    return [];
  const plans: Arrangement[] = [];
  for (const seed of primary.slice(0, 2)) {
    if (stop()) return [];
    const parts = graphParts(ir, seed.placements);
    if (parts) plans.push(...fromPlacement(ir, parts, stop));
  }
  return plans.sort((a, b) => b.benefit - a.benefit);
}

// A shorter connection may run into a neighbouring column. Try
// opening a lane on either side while keeping that column intact.
// The ordinary collision and signal checks still test the entire move.
function* clearLane(
  g: Graph,
  members: Change[],
  groups: Map<Anchor, Set<Anchor>>,
  grid: number,
) {
  const ids = new Set(members.flatMap((c) => ("id" in c ? [c.id] : [])));
  const neighbours = new Set<Anchor>();
  let left = 0,
    right = 0;
  for (const c of members) {
    if (!("id" in c)) continue;
    const part = g.parts.get(c.id);
    if (!part) return;
    const t = makePart(part.instance, c.at);
    if (!t) return;
    const a = t.box;
    for (const [id, orig] of g.parts) {
      if (ids.has(id)) continue;
      const b = orig.box,
        pad = 0.75 * grid;
      if (!rectsOverlap(a, b, pad)) continue;
      if (orig.instance.fixed) return;
      for (const other of groups.get(id) ?? [id]) {
        if (typeof other === "string" && ids.has(other)) return;
        neighbours.add(other);
        if (neighbours.size > 8) return;
      }
      left = Math.min(left, Math.floor((a.x - b.x - b.width - pad) / grid));
      right = Math.max(right, Math.ceil((a.x + a.width - b.x + pad) / grid));
    }
  }
  if (!neighbours.size) return;
  for (const amount of [left, right]) {
    if (!amount || Math.abs(amount) > 6) continue;
    yield [
      ...members,
      ...[...neighbours].map((id) => offset(g, id, along("x", amount * grid))),
    ];
  }
}

function* relocate(
  g: Graph,
  plan: Arrangement,
  groups: Map<Anchor, Set<Anchor>>,
) {
  if ("bridge" in plan) {
    yield* bridgePlacements(g, plan);
    return;
  }
  if ("bank" in plan) {
    yield* bankPlacements(g, plan);
    return;
  }
  const { positions, dx, dy } = plan;
  const first = positions[0];
  if (!first) return;
  const leader = g.parts.get(first.id);
  if (!leader?.instance.channel) return;
  const pin = leader.pins.get(leader.instance.channel.drain);
  if (!pin) return;
  for (const delta of new Set([dx, first.column - pin.x])) {
    const move: Change[] = [];
    const extra = new Set<Anchor>();
    for (const p of positions) {
      const part = g.parts.get(p.id),
        c = part?.instance.channel;
      if (!part || !c) return;
      const gate = part.pins.get(c.gate);
      if (!gate) return;
      const reversed = p.direction !== gate.outward.x;
      const alt = reversed ? flip(part, "x") : undefined;
      if (reversed && !alt) return;
      const placement = alt && "id" in alt ? alt.at : part.at;
      if (delta || dy || reversed)
        move.push({
          id: p.id,
          at: {
            ...placement,
            position: add(placement.position, { x: delta, y: dy }),
          },
        });
      if (delta) for (const a of groups.get(p.id) ?? []) extra.add(a);
    }
    if (!move.length) continue;
    yield move;
    if (plan.benefit >= 0 && positions.length <= 3)
      yield* clearLane(g, move, groups, plan.grid);
    for (const p of positions) extra.delete(p.id);
    if (extra.size && extra.size < 14)
      yield [
        ...move,
        ...[...extra].map((a) => offset(g, a, along("x", delta))),
      ];
  }
}

export function* columnPlacements(
  g: Graph,
  plans: Columns,
  stop: () => boolean,
) {
  const groups = straightGroups(g, "x");
  for (const plan of plans) {
    if (stop()) return;
    yield* relocate(g, plan, groups);
  }
}
