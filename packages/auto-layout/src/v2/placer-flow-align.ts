import type { Point } from "@icm/model";
import { leadRoom, rowPitch } from "./intent-spacing.js";
import { tapPairs } from "./placer-flow-taps.js";
import { type Axis, axes, other } from "./topology-graph.js";
import {
  type Body,
  type ContactPlan,
  contact,
} from "./placer-flow-contacts.js";
import {
  placementEscapeBoundsV2,
  placementLabelBoundsV2,
} from "./placer-scoring.js";
import type { PlacementCandidateV2 } from "./types.js";

type Rule = { axis: Axis; from: Body; to: Body; gap: number };
type Coordinates = Record<Axis, Float64Array>;
type Pin = ReturnType<typeof contact>;

function apart(axis: Axis, from: Body, to: Body, gap: number): Rule {
  return { axis, from, to, gap: Math.ceil(gap - 1e-6) };
}
function align(axis: Axis, a: Body, b: Body, dx: number) {
  return [apart(axis, a, b, dx), apart(axis, b, a, -dx)];
}

// Each edge requires to >= from + gap. Equalities have two edges.
// An entire proposal is discarded on a positive cycle. Earlier
// straight paths and all the mandatory constraints remain in force.
function spacing(bodies: Body[], scale: number) {
  const start = (axis: Axis) => {
    const min = Math.min(...bodies.map((p) => p.home[axis]));
    return Float64Array.from(bodies, (p) =>
      Math.round((p.home[axis] - min) * scale),
    );
  };
  const at: Coordinates = { x: start("x"), y: start("y") };
  // A newly satisfied bound may move only its successors. Propagate
  // the affected rows instead of rescanning every constraint. Commit
  // the whole batch or roll back both the edges and trial coordinates.
  const outgoing = bodies.map((): Rule[] => []);
  const active = new Uint8Array(bodies.length);
  function accept(batch: Rule[]) {
    if (!batch.length) return true;
    let satisfied = true;
    for (const rule of batch) {
      outgoing[rule.from.index]!.push(rule);
      const row = at[rule.axis];
      if (row[rule.to.index]! < row[rule.from.index]! + rule.gap)
        satisfied = false;
    }
    if (satisfied) return true;
    const trial = { x: at.x.slice(), y: at.y.slice() };
    const queue: number[] = [];
    const relax = (rules: Rule[]) => {
      for (const { axis, from, to, gap } of rules) {
        const row = trial[axis];
        const bound = row[from.index]! + gap;
        if (row[to.index]! >= bound) continue;
        row[to.index] = bound;
        if (!active[to.index]) {
          active[to.index] = 1;
          queue.push(to.index);
        }
      }
    };
    relax(batch);
    // Simple paths have at most N-1 edges. An improvement on the
    // Nth pass implies a positive cycle on at least one axis.
    let first = 0;
    for (let pass = 1; first < queue.length && pass < bodies.length; pass++) {
      const end = queue.length;
      while (first < end) {
        const index = queue[first++]!;
        active[index] = 0;
        relax(outgoing[index]!);
      }
    }
    if (first < queue.length) {
      for (const { from } of batch) outgoing[from.index]!.pop();
      active.fill(0);
      return false;
    }
    at.x = trial.x;
    at.y = trial.y;
    return true;
  }
  // A successful relaxation replaces coordinate arrays. Restore
  // their original references and discard just the temporary edges.
  function fits(batch: Rule[]) {
    const { x, y } = at;
    if (!accept(batch)) return false;
    for (const { from } of batch) outgoing[from.index]!.pop();
    at.x = x;
    at.y = y;
    return true;
  }
  return { at, accept, fits };
}
type Grid = ReturnType<typeof spacing>;

// Both end pins must face the interval. A perpendicular branch can
// enter at a T anywhere in that interval without adding a corner.
function spineOptions(pins: Pin[], gap: number, vertical: boolean) {
  const options: { cost: number; rules: Rule[] }[] = [];
  for (const axis of axes) {
    const normal = other(axis);
    const flat = pins.filter((p) => p.axis === axis);
    const taps = pins.filter((p) => p.axis !== axis);
    const ends = (sign: number) => {
      const matches = flat.filter((p) => p.sign === sign);
      return matches.length ? matches : [undefined];
    };
    if (!flat.length && pins.length === 2 && pins[0]!.sign !== pins[1]!.sign)
      continue;
    for (const start of ends(1))
      for (const end of ends(-1)) {
        if (start && end && start.body === end.body) continue;
        const rules: Rule[] = [];
        let cost = vertical && axis === "y" ? -2 : 0;
        const place = (
          a: Pin,
          b: Pin,
          axis: Axis,
          sign: number,
          space = gap,
        ) => {
          const [from, to] = sign > 0 ? ([a, b] as const) : ([b, a] as const);
          const delta = from.offset[axis] - to.offset[axis];
          rules.push(apart(axis, from.body, to.body, space + delta));
          if (to.body.home[axis] - from.body.home[axis] < delta) cost++;
        };
        if (start && end) {
          rules.push(
            ...align(
              normal,
              start.body,
              end.body,
              start.offset[normal] - end.offset[normal],
            ),
          );
          place(start, end, axis, 1);
          cost -= 6;
        }
        const anchor = start ?? end;
        for (const p of taps) {
          if (anchor) place(p, anchor, normal, p.sign);
          if (start) place(start, p, axis, 1);
          if (end) place(p, end, axis, 1);
        }
        if (!anchor)
          for (const p of taps)
            for (const q of taps)
              if (p.sign > 0 && q.sign < 0) place(p, q, normal, 1, 2 * gap);
        if (!rules.length) continue;
        const occupied = Number(!!start) + Number(!!end);
        // Prefer a through-connection over two escapes and penalize
        // additional pins that would have to turn back to this spine.
        cost += 3 * (flat.length - occupied) + 2 - occupied;
        options.push({ cost, rules });
      }
  }
  return options.sort((a, b) => a.cost - b.cost);
}

export interface Alignment {
  scale: number;
  gap: number;
  vertical: boolean;
  keepOrder?: boolean;
  perimeter?: boolean;
  mirrors?: boolean;
  tiers?: boolean;
  compact?: boolean;
  taps?: boolean;
  repeated?: "shunts" | "all" | "local-loads";
}

function preservePaths(
  plan: ContactPlan,
  grid: Grid,
  style: Alignment,
  boxes: Bounds,
) {
  const { ir, byId, dividers, groups } = plan;
  const required: Rule[] = [],
    preferred: Rule[][] = [];
  const loads =
    style.repeated === "local-loads"
      ? [...groups.parallel, ...plan.patterns.localLoads]
      : groups.parallel;
  for (const [host, p] of loads)
    for (const a of axes)
      required.push(...align(a, host, p, p.home[a] - host.home[a]));
  for (const [left, right] of groups.rows)
    required.push(
      ...align("y", left, right, right.home.y - left.home.y),
      apart("x", left, right, 1),
    );
  // Keep a feedback branch outside the block it spans.
  for (const [top, bottom] of groups.outside)
    required.push(
      apart(
        "y",
        top,
        bottom,
        boxes[top.index]!.y[1] - boxes[bottom.index]!.y[0] + 0.75,
      ),
    );
  for (const { symmetry: s } of ir.stages) {
    if (!s) continue;
    const core = [...s.pairs.flat(), ...s.axis].map((id) => byId.get(id));
    const first = core[0];
    if (!first) return false;
    for (const member of core.slice(1)) {
      if (!member) return false;
      required.push(...align("x", first, member, member.home.x - first.home.x));
    }
    for (const [left, right] of s.pairs)
      required.push(...align("y", byId.get(left)!, byId.get(right)!, 0));
  }
  const rows = new Map<number, Body>();
  for (const id of plan.seed.alignedStageRowIds ?? []) {
    const p = byId.get(id);
    if (!p) return false;
    const first = rows.get(p.home.y);
    if (first) required.push(...align("y", first, p, 0));
    else rows.set(p.home.y, p);
  }
  const column = (upper: Pin, lower: Pin) => [
    ...align("x", upper.body, lower.body, upper.offset.x - lower.offset.x),
    apart(
      "y",
      upper.body,
      lower.body,
      upper.offset.y - lower.offset.y + style.gap,
    ),
  ];
  for (const [u, v] of dividers)
    required.push(...column(contact(u, ir.grid), contact(v, ir.grid)));
  for (const { a, b, direction } of plan.stacks) {
    const p = contact(a, ir.grid);
    const q = contact(b, ir.grid);
    if (p.axis !== "y" || q.axis !== "y" || p.sign === q.sign) {
      if (direction) return false;
      continue;
    }
    if (direction && p.sign !== direction) return false;
    const top = p.sign > 0 ? p : q,
      bottom = top === p ? q : p;
    const rules = column(top, bottom);
    if (direction) required.push(...rules);
    else preferred.push(rules);
  }
  if (!grid.accept(required)) return false;
  for (const { a, b } of plan.bias?.references ?? []) {
    const u = byId.get(a.id),
      v = byId.get(b.id);
    if (!u || !v) return false;
    const p = contact({ body: u, name: a.name }, ir.grid);
    const q = contact({ body: v, name: b.name }, ir.grid);
    const offset = p.offset.y - q.offset.y;
    if (
      !grid.accept([
        ...column(p, q),
        apart("y", u, v, offset + leadRoom),
        apart("y", v, u, -offset - rowPitch),
      ])
    )
      return false;
  }
  // Align signal contacts, so unequal symbol lengths can share the
  // bus. Probe lateral clearance against required columns without
  // fixing the left-to-right order for later connections.
  for (const [first, ...rest] of plan.patterns.railLoads) {
    if (!first) continue;
    let prev = contact(first, ir.grid);
    const rules: Rule[] = [];
    const lateral: Rule[] = [];
    for (const end of rest) {
      const next = contact(end, ir.grid);
      if (prev.axis !== "y" || next.axis !== "y" || prev.sign !== next.sign)
        return false;
      rules.push(
        ...align("y", prev.body, next.body, prev.offset.y - next.offset.y),
      );
      lateral.push(separation(prev.body, next.body, "x", boxes));
      prev = next;
    }
    if (grid.fits(lateral)) grid.accept(rules);
  }
  if (style.repeated === "shunts" || style.repeated === "all") {
    let aligned = false;
    for (const row of plan.patterns.shunts) {
      const [first, ...rest] = row;
      if (!first || !rest.length) continue;
      const a = contact(first, ir.grid);
      const rules = rest.flatMap((end) => {
        const b = contact(end, ir.grid);
        return align("y", a.body, b.body, a.offset.y - b.offset.y);
      });
      if (grid.accept(rules)) aligned = true;
    }
    if (!aligned && style.repeated === "shunts") return false;
  }
  if (style.repeated === "all") {
    for (const { input, output, arm } of plan.patterns.bridges) {
      const mid =
        contact(input, ir.grid).offset.x + contact(output, ir.grid).offset.x;
      const span = [...arm.pose.pinOffsets.values()];
      const dx = mid - (span[0]!.contact.x + span[1]!.contact.x) / ir.grid;
      grid.accept(align("x", input.body, arm, Math.round(dx / 2)));
    }
  }
  if (style.tiers && plan.bias) {
    for (const { a, b } of plan.bias.outputs) {
      const first = byId.get(a.id),
        second = byId.get(b.id);
      if (!first || !second) continue;
      const p = contact({ body: first, name: a.name }, ir.grid);
      const q = contact({ body: second, name: b.name }, ir.grid);
      if (p.axis === "y" && q.axis === "y" && p.sign !== q.sign)
        grid.accept(p.sign > 0 ? column(p, q) : column(q, p));
    }
  }
  if (plan.bias && (style.keepOrder || style.mirrors || style.tiers)) {
    const peers = style.tiers ? plan.bias.rows : plan.bias.controls;
    for (const { a, b } of peers) {
      const u = byId.get(a.id),
        v = byId.get(b.id);
      if (!u || !v) continue;
      const p = contact({ body: u, name: a.name }, ir.grid);
      const q = contact({ body: v, name: b.name }, ir.grid);
      grid.accept(align("y", u, v, p.offset.y - q.offset.y));
    }
  }
  if (!style.keepOrder) for (const path of preferred) grid.accept(path);
  if (style.mirrors)
    for (const { memberIds } of ir.mirrorGroups) {
      const list = memberIds.flatMap((id) => byId.get(id) ?? []);
      for (const [i, p] of list.entries())
        for (const q of list.slice(i + 1)) grid.accept(align("y", p, q, 0));
    }
  return true;
}

function clearance(body: Body, grid: number, compact = false) {
  const b = placementEscapeBoundsV2(body.pose, { x: 0, y: 0 });
  return {
    // Large circuits need an additional track for passing signals.
    margin:
      body.rail || body.port ? (compact ? 0.5 : 0.7) : compact ? 0.8 : 1.25,
    x: [b.x / grid, (b.x + b.width) / grid],
    y: [b.y / grid, (b.y + b.height) / grid],
  } as const;
}
type Bounds = ReturnType<typeof clearance>[];

function separation(a: Body, b: Body, axis: Axis, boxes: Bounds) {
  const margin = Math.min(boxes[a.index]!.margin, boxes[b.index]!.margin);
  return apart(
    axis,
    a,
    b,
    boxes[a.index]![axis][1] - boxes[b.index]![axis][0] + margin,
  );
}

function alignTaps(plan: ContactPlan, grid: Grid, boxes: Bounds, gap: number) {
  const occupied = new Set<Pin>();
  for (const { start, end, through } of tapPairs(plan)) {
    const a = start.body,
      b = end.body;
    const axis = start.axis,
      normal = other(axis);
    if (through) {
      if (occupied.has(start) || occupied.has(end)) continue;
      if (
        !grid.accept([
          ...align(normal, a, b, start.offset[normal] - end.offset[normal]),
          apart(axis, a, b, gap + start.offset[axis] - end.offset[axis]),
        ])
      )
        continue;
      occupied.add(start);
      occupied.add(end);
    } else {
      // Accept the row and its lateral clearance together. A subsequent
      // through path must not land two taps on the same point.
      grid.accept([
        ...align(axis, a, b, start.offset[axis] - end.offset[axis]),
        separation(a, b, normal, boxes),
      ]);
    }
  }
}

function orderRules({ bodies }: ContactPlan, boxes: Bounds) {
  const orders: { cost: number; rule: Rule }[] = [];
  for (const i of bodies)
    for (const j of bodies) {
      if (j.index >= i.index) break;
      const cost = (axis: Axis) => {
        const delta = j.home[axis] - i.home[axis];
        const rule =
          delta > 0
            ? separation(i, j, axis, boxes)
            : separation(j, i, axis, boxes);
        return { rule, cost: rule.gap - Math.abs(delta) };
      };
      const x = cost("x"),
        y = cost("y");
      if (x.cost > 1 !== y.cost > 1) orders.push(x.cost < y.cost ? x : y);
    }
  return orders.sort((a, b) => a.cost - b.cost);
}

// Keep a visible gap at every symbol, including the full pin escape.
// Prefer the seed's order, but try all four separations before rejecting
// a layout. Each accepted edge permanently separates at least one pair.
function resolveOverlaps(
  plan: ContactPlan,
  grid: Grid,
  boxes: Bounds,
  stop: () => boolean,
) {
  const { bodies } = plan;
  const { at, accept } = grid;
  for (let pass = 0; pass < bodies.length; pass++) {
    if (stop()) return false;
    let changed = false;
    for (const a of bodies)
      for (const b of bodies) {
        if (b.index >= a.index) break;
        const choices: { rule: Rule; cost: number }[] = [];
        for (const axis of axes) {
          const diff = at[axis][b.index]! - at[axis][a.index]!;
          const forward =
            diff > 0 || (diff === 0 && b.home[axis] > a.home[axis]);
          const from = forward ? a : b,
            to = forward ? b : a;
          const rule = separation(from, to, axis, boxes);
          const shift = rule.gap - Math.abs(diff);
          if (shift <= 0) break;
          const bias = Math.max(
            -3,
            Math.min(3, (from.home[axis] - to.home[axis]) * 0.4),
          );
          const reverse = separation(to, from, axis, boxes);
          choices.push(
            { rule, cost: shift + bias },
            { rule: reverse, cost: reverse.gap + Math.abs(diff) + 1 },
          );
        }
        if (choices.length < 4) continue;
        choices.sort((p, q) => p.cost - q.cost);
        if (!choices.some(({ rule }) => accept([rule]))) return false;
        changed = true;
      }
    if (!changed) return true;
  }
  return false;
}

function place(
  plan: ContactPlan,
  boxes: Bounds,
  at: Coordinates,
): PlacementCandidateV2 {
  const { seed, ir, bodies } = plan;
  const delta = (a: Axis) => {
    const left = (i: number) => boxes[i]![a][0];
    const old = Math.min(...bodies.map((p) => left(p.index) + p.home[a]));
    const next = Math.min(
      ...bodies.map((p) => left(p.index) + at[a][p.index]!),
    );
    return Math.round(old - next);
  };
  const dx = delta("x"),
    dy = delta("y");
  const placements: PlacementCandidateV2["placements"] = new Map();
  const reservedLabelBoxes = [];
  for (const { index, pose, device } of bodies) {
    const position: Point = {
      x: (at.x[index]! + dx) * ir.grid,
      y: (at.y[index]! + dy) * ir.grid,
    };
    placements.set(device.id, {
      position,
      rotation: pose.rotation,
      mirror: pose.mirror,
    });
    const b = placementLabelBoundsV2(device, pose, position);
    if (b) reservedLabelBoxes.push(b);
  }
  return { ...seed, placements, reservedLabelBoxes, tag: "signal-contacts" };
}

export function alignContacts(
  plan: ContactPlan,
  style: Alignment,
  stop: () => boolean,
) {
  const { ir, bodies, trees } = plan;
  const boxes = bodies.map((b) => clearance(b, ir.grid, style.compact));
  const grid = spacing(bodies, style.scale);
  if (!preservePaths(plan, grid, style, boxes) || stop()) return;
  if (style.perimeter)
    for (const { ends } of trees)
      for (const p of ends) {
        if (!p.body.port) continue;
        const { body, axis, sign } = contact(p, ir.grid);
        const rules: Rule[] = [];
        for (const q of bodies) {
          if (q.port || q.rail) continue;
          const from = sign > 0 ? body : q,
            to = sign > 0 ? q : body;
          rules.push(
            apart(
              axis,
              from,
              to,
              boxes[from.index]![axis][1] - boxes[to.index]![axis][0] + 1.5,
            ),
          );
        }
        grid.accept(rules);
      }
  if (style.keepOrder)
    for (const { rule } of orderRules(plan, boxes)) grid.accept([rule]);
  if (style.taps) alignTaps(plan, grid, boxes, style.gap);
  const paths = trees.map(({ ends, rail }) => {
    const options = spineOptions(
      ends.map((p) => contact(p, ir.grid)),
      style.gap,
      style.vertical,
    );
    return {
      options,
      priority:
        (options[0]?.cost ?? Infinity) + (rail ? (style.vertical ? 1 : -1) : 0),
    };
  });
  for (const { options } of paths.sort((a, b) => a.priority - b.priority)) {
    if (stop()) return;
    for (const path of options) if (grid.accept(path.rules)) break;
  }
  if (!resolveOverlaps(plan, grid, boxes, stop)) return;
  return place(plan, boxes, grid.at);
}
