import { localStubs } from "./intent-stubs.js";
import type { AutoLayoutOptions } from "../types.js";
import type { CompiledCircuitIR, PlacementCandidateV2 } from "./types.js";
import {
  type Anchor,
  type Axis,
  type Graph,
  type Pin,
  along,
  axes,
  canSearchTopology,
  graphParts,
  marker,
  other,
  straightGroups,
} from "./topology-graph.js";
import { turnCost } from "./topology-cost.js";
import { offset } from "./topology-moves.js";

// The axis is the coordinate held constant on this track. A pin can
// point along the track, or meet it on a short perpendicular lead.
type Track = {
  netId: string;
  axis: Axis;
  anchor: { id: string; name: string };
  gap: number;
  direct: boolean;
  support: number;
};
export type Tracks = readonly Track[];
export type TrackStart = {
  tracks: Tracks;
  target: "contacts" | "junctions" | "approaches";
};
// Apply the same cap to the base group and its expanded alternatives.
export const maxBranchAnchors = 12;

// A pin can meet a line at a junction or leave a short approach.
const shortLeads = [1, 2, 3, 4, 6];
const clearances = [0, ...shortLeads, 8];

function contacts(ir: CompiledCircuitIR, parts: Graph["parts"], netId: string) {
  const pins: Pin[] = [];
  const net = ir.nets.get(netId);
  if (net)
    for (const t of net.terminals) {
      const part = parts.get(t.instanceId);
      if (!part || marker(part)) continue;
      const pin = part.pins.get(t.pinName);
      if (pin) pins.push(pin);
    }
  return pins;
}

// Prefer existing straight exits. Perpendicular pins on the correct
// side of a track support the track but still need a branch.
function support(pins: Pin[], axis: Axis, level: number) {
  let votes = 0;
  for (const p of pins) {
    const delta = level - p[axis],
      normal = p.outward[axis];
    if (!normal && !delta) votes += 3;
    if (normal * delta > 0) votes++;
  }
  return votes;
}

// Keep the track relative to one of the initial contacts. Placements
// with different orientations can offer different anchors for one net.
export function initialTracks(
  ir: CompiledCircuitIR,
  primary: readonly PlacementCandidateV2[],
  options: AutoLayoutOptions,
): Tracks {
  const stop = () => !!options.search?.signal?.aborted;
  if (
    options.search?.deadline !== undefined ||
    stop() ||
    !canSearchTopology(ir, options)
  )
    return [];
  const plans = new Map<string, Track>();
  for (const seed of primary.slice(0, 2)) {
    const parts = graphParts(ir, seed.placements);
    if (!parts) continue;
    for (const net of ir.nets.values()) {
      if (stop()) return [];
      if (
        net.isRail ||
        ir.effectiveRails.has(net.logicalNetId) ||
        net.policy === "local-port-clusters" ||
        net.terminals.length > 14
      )
        continue;
      const pins = contacts(ir, parts, net.netId);
      if (new Set(pins.map((p) => p.id)).size < 2) continue;
      for (const axis of axes) {
        // A perpendicular pin can share the level of a straight
        // exit on one seed. They have different approach distances
        // and can separate later. Deduplicate after projection.
        for (const p of pins) {
          const side = p.outward[axis];
          for (const gap of side ? clearances : [0]) {
            const k = p[axis] + side * gap * ir.grid;
            const key = JSON.stringify([
              net.netId,
              axis,
              p.id,
              p.name,
              gap,
              !side,
            ]);
            const votes = support(pins, axis, k);
            if ((plans.get(key)?.support ?? -1) < votes)
              plans.set(key, {
                netId: net.netId,
                axis,
                anchor: { id: p.id, name: p.name },
                gap,
                support: votes,
                direct: !side,
              });
          }
        }
      }
    }
  }
  return [...plans.values()].sort(
    (a, b) => b.support - a.support || Number(b.direct) - Number(a.direct),
  );
}

// Move conducting columns and matching rows as units. Only couple a
// dimension that is already aligned, leaving the other one free.
export function alignedBranches(ir: CompiledCircuitIR, g: Graph) {
  const held = {
    x: new Map<string, Set<string>>(),
    y: new Map<string, Set<string>>(),
  };
  function tie(axis: Axis, a: string, b: string) {
    const m = held[axis],
      left = m.get(a) ?? new Set([a]),
      right = m.get(b) ?? new Set([b]);
    if (left === right) return;
    for (const id of right) left.add(id);
    for (const id of left) m.set(id, left);
  }
  for (const { a, b } of [...ir.stacks, ...ir.columnAlignmentStacks]) {
    const p = g.parts.get(a.id)?.pins.get(a.pin.name),
      q = g.parts.get(b.id)?.pins.get(b.pin.name);
    if (
      !p ||
      !q ||
      p.outward.y !== -q.outward.y ||
      p.outward.x !== -q.outward.x
    )
      continue;
    const normal = p.outward.x ? "x" : "y",
      axis = other(normal);
    if (p[axis] === q[axis] && (q[normal] - p[normal]) * p.outward[normal] >= 0)
      tie(axis, p.id, q.id);
  }
  for (const { symmetry } of ir.stages)
    for (const [a, b] of symmetry?.pairs ?? []) {
      const p = g.parts.get(a),
        q = g.parts.get(b);
      if (p && q && p.at.position.y === q.at.position.y) tie("y", a, b);
    }
  // At the standard two-grid seat the marker and host can travel
  // together. Moving either end alone would shorten or bend the stub.
  for (const { marker, host, gap, straight } of localStubs(ir, g)) {
    if (straight && gap === 2 * ir.grid)
      for (const axis of axes) tie(axis, marker.id, host.id);
  }
  return held;
}

type Shift = { id: string; distance: number; rank: number; direct: boolean };
type Plan = { axis: Axis; shifts: Shift[]; rank: number };

type Target = { netId: string; axis: Axis; level: number; fixed?: string };

// Project each initial track relative to the actual pin, including
// changes of direction. Try a second start on the same signals where
// a bend or a junction has already reserved space for a branch.
function* targets(
  g: Graph,
  start: TrackStart,
  grid: number,
  stop: () => boolean,
): Generator<Target> {
  if (start.target !== "junctions") {
    for (const { netId, axis, anchor, gap, direct } of start.tracks) {
      if (stop()) return;
      if (start.target === "contacts" && !direct && !shortLeads.includes(gap))
        continue;
      const p = g.parts.get(anchor.id)?.pins.get(anchor.name);
      if (!p || direct !== !p.outward[axis]) continue;
      yield {
        netId,
        axis,
        level: p[axis] + p.outward[axis] * gap * grid,
        fixed: p.id,
      };
    }
    return;
  }
  const active = new Set(start.tracks.map((t) => t.netId));
  for (const [tree, leads] of g.trees) {
    if (stop()) return;
    if (!active.has(tree.netId)) continue;
    const points = [
      ...tree.junctions,
      ...leads.flatMap((l) => l.line.slice(1, -1)),
    ];
    for (const axis of axes)
      for (const p of points) yield { netId: tree.netId, axis, level: p[axis] };
  }
}

function proposals(
  ir: CompiledCircuitIR,
  g: Graph,
  start: TrackStart,
  stop: () => boolean,
) {
  const result: Plan[] = [];
  const seen = new Map<string, Set<number>>();
  const byNet = new Map<string, Pin[]>();
  const { grid } = ir;
  const corners = new Map<Pin, number>();
  const initial = start.target === "contacts";
  if (!initial)
    for (const { a, b, line, firstStep, lastStep } of g.leads) {
      for (const [p, step] of [
        [a, firstStep],
        [b, lastStep],
      ] as const) {
        if (!p.outward) continue;
        const turns = Number(turnCost(p, step) > 0) + Number(line.length > 2);
        corners.set(p, Math.max(turns, corners.get(p) ?? 0));
      }
    }
  for (const { netId, axis, level, fixed } of targets(g, start, grid, stop)) {
    if (stop()) return [];
    const key = axis + netId;
    const levels = seen.get(key) ?? new Set<number>();
    if (levels.has(level)) continue;
    levels.add(level);
    seen.set(key, levels);
    const pins = byNet.get(netId) ?? contacts(ir, g.parts, netId);
    byNet.set(netId, pins);
    const votes = support(pins, axis, level);
    const shifts: Shift[] = [];
    for (const p of pins) {
      if (p.id === fixed || ir.passSwitches.ids.has(p.id)) continue;
      const d = level - p[axis],
        normal = p.outward[axis];
      if (Math.abs(d) > 24 * grid || normal * d > (initial ? 6 : 8) * grid)
        continue;
      for (const space of normal ? (initial ? shortLeads : clearances) : [0]) {
        const distance = d - normal * space * grid;
        if (!distance || distance % grid) continue;
        const rank =
          votes +
          2 * (corners.get(p) ?? 0) +
          (normal ? 4 : 3) -
          Math.abs(d) / (4 * grid) -
          Math.max(0, space - 1);
        const shift = { id: p.id, distance, rank, direct: !normal };
        if (rank >= 0) result.push({ axis, shifts: [shift], rank });
        // A straight driver/receiver can move with a tapped leg. Do
        // not enumerate the cross product of two free branch lengths.
        for (const prev of shifts) {
          if (prev.id === shift.id || (!prev.direct && !shift.direct)) continue;
          const pair = (rank + prev.rank + 1) / 2;
          if (pair >= 0)
            result.push({ axis, shifts: [shift, prev], rank: pair });
        }
        shifts.push(shift);
      }
    }
  }
  return result.sort((a, b) => b.rank - a.rank);
}

export function* trackPlacements(
  ir: CompiledCircuitIR,
  g: Graph,
  start: TrackStart,
  stop: () => boolean,
) {
  if (stop() || !start.tracks.length) return;
  const groups = alignedBranches(ir, g);
  const lines = { x: straightGroups(g, "x"), y: straightGroups(g, "y") };
  const seen = new Set<string>();
  for (const { axis, shifts } of proposals(ir, g, start, stop)) {
    if (stop()) return;
    // An attached straight line can end at a tap. Compare moving
    // the stack alone with carrying the rest of that line with it.
    for (const follow of ["stack", "parts", "line"] as const) {
      const changes = new Map<Anchor, number>();
      let valid = true;
      for (const { id, distance } of shifts) {
        const set = new Set<Anchor>(groups[axis].get(id) ?? [id]);
        if (follow !== "stack")
          for (const member of set) {
            if (set.size > maxBranchAnchors) break;
            for (const neighbour of lines[axis].get(member) ?? []) {
              if (typeof neighbour === "string") {
                set.add(neighbour);
                for (const mate of groups[axis].get(neighbour) ?? [])
                  set.add(mate);
              } else if (follow === "line") set.add(neighbour);
            }
          }
        for (const owner of set) {
          if (changes.has(owner) && changes.get(owner) !== distance)
            valid = false;
          changes.set(owner, distance);
        }
      }
      if (!valid || changes.size > maxBranchAnchors) continue;
      if (
        [...changes.keys()].some(
          (id) => typeof id === "string" && ir.passSwitches.ids.has(id),
        )
      )
        continue;
      const key = JSON.stringify([axis, ...changes]);
      if (seen.has(key)) continue;
      seen.add(key);
      yield [...changes].map(([id, d]) => offset(g, id, along(axis, d)));
    }
  }
}
