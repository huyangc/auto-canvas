import type { Point } from "@icm/model";
import { rectsOverlap } from "./placer-scoring.js";
import {
  type SearchMode,
  type Segment,
  type Estimate,
  extraSpan,
  turnAllowance,
  nearBody,
  nearby,
  conflict,
  gap,
  segment,
  spanCost,
  turnCost,
} from "./topology-cost.js";
import {
  type End,
  type Lead,
  type Part,
  type Pin,
  makePart,
  terminals,
  length,
  key,
  same,
} from "./topology-graph.js";
import type { Action } from "./topology-moves.js";
import { paths, trees } from "./topology-trees.js";
import type { CompiledCircuitIR, RoutedNetResultV2 } from "./types.js";

type Tree = RoutedNetResultV2;
type Allowance = {
  wire: number;
  turns: number;
  rails: number;
  signals: number;
};
type Field = {
  ir: CompiledCircuitIR;
  parts: Part[];
  fixed: Segment[];
  stop: () => boolean;
  left: Allowance;
  mode: SearchMode;
};

// The simple paths can extend by one grid outside their endpoints.
// Trees and retained detours can also use the old bends. Clip the
// obstruction lists for this family before costing individual segments.
function obstacles(field: Field, span: Iterable<Point>[]) {
  const { ir, parts, fixed } = field;
  if (fixed.length < 14) return field;
  let x = Infinity,
    y = Infinity,
    right = -Infinity,
    bottom = -Infinity;
  for (const line of span)
    for (const p of line) {
      x = Math.min(x, p.x);
      right = Math.max(right, p.x);
      y = Math.min(y, p.y);
      bottom = Math.max(bottom, p.y);
    }
  const pad = ir.grid;
  const bounds = {
    x: x - pad,
    y: y - pad,
    right: right + pad,
    bottom: bottom + pad,
  };
  return {
    fixed: fixed.filter((s) => nearby(bounds, s, pad)),
    parts: parts.filter((p) => nearBody(bounds, p.box, pad * 0.75)),
  };
}

type Branch = { a: End; b: End; line: Point[] };
type RouteChoices =
  | Branch
  | {
      pins: Map<string, Pin>;
      choices: Iterable<Point[][]>;
      span: Iterable<Point>[];
    };

function choose(field: Field, netId: string, family: RouteChoices) {
  const { ir, stop, left } = field;
  // A single branch always starts and ends at the same two contacts.
  // Only a replacement tree has to look up the ends of each line.
  const single = "a" in family;
  const available =
    left.turns + turnAllowance(left.rails + left.signals, field.mode);
  if (
    single &&
    (length(family.a, family.b) > left.wire ||
      (available < 1 && family.a.x !== family.b.x && family.a.y !== family.b.y))
  )
    return;
  const { fixed, parts } = obstacles(
    field,
    single ? [[family.a, family.b], family.line] : family.span,
  );
  const rail = ir.nets.get(netId)?.isRail;
  if (rail === undefined) return;
  let least = Infinity,
    best: ({ lines: Point[][]; runs: Segment[] } & Allowance) | undefined;
  const choices = single
    ? branches(family, ir.grid, () => available >= 2 && least > 2)
    : family.choices;
  // When a terminal is reattached to the same tap from another
  // direction, the two choices differ only in their last line.
  let previous: Point[][] | undefined,
    prefix: ({ runs: Segment[]; cost: number } & Allowance) | undefined;
  trial: for (const lines of choices) {
    if (stop()) return;
    let reuse = false;
    if (
      !single &&
      previous &&
      lines.length > 1 &&
      lines.length === previous.length
    ) {
      let i = 0;
      while (i < lines.length - 1 && lines[i] === previous[i]) i++;
      reuse = i === lines.length - 1;
      // An invalid prefix stays invalid, even if the cost bound fell.
      if (reuse && (!prefix || prefix.cost >= least)) continue;
    }
    previous = lines;
    if (!reuse) prefix = undefined;
    let cost = 0,
      wire = 0,
      turns = 0,
      rails = 0,
      signals = 0;
    let runs: Segment[] = [],
      startAt = 0;
    if (prefix) {
      ({ wire, cost, turns, signals, rails } = prefix);
      runs = prefix.runs.slice();
      startAt = lines.length - 1;
    }
    for (let j = startAt; j < lines.length; j++) {
      if (!single && j === lines.length - 1 && j > 0 && !prefix) {
        prefix = { wire, cost, turns, signals, rails, runs: runs.slice() };
      }
      const line = lines[j];
      if (!line) continue trial;
      const [start, first] = line;
      const end = line.at(-1),
        last = line.at(-2);
      if (!start || !first || !end || !last) continue trial;
      const a = single ? family.a : family.pins.get(key(start)),
        b = single ? family.b : family.pins.get(key(end));
      const count = line.length - 2 + turnCost(a, first) + turnCost(b, last);
      turns += count;
      cost += count;
      // Before scanning obstacles, the remaining line must at least
      // cover its Manhattan span. Crossings can only consume more turns.
      if (
        cost >= least ||
        wire + length(start, end) > left.wire ||
        turns >
          left.turns +
            turnAllowance(
              left.rails - rails + left.signals - signals,
              field.mode,
            )
      )
        continue trial;
      for (let i = 1; i < line.length; i++) {
        const x = line[i - 1],
          y = line[i];
        if (!x || !y || same(x, y) || (x.x !== y.x && x.y !== y.y))
          continue trial;
        const run = length(x, y);
        wire += run;
        cost += (run / ir.grid) * spanCost;
        if (cost >= least || wire > left.wire) continue trial;
        const s = segment(x, y, netId, rail);
        for (const t of fixed) {
          if (!nearby(s, t, ir.grid)) continue;
          const penalty = conflict(s, t, ir.grid);
          // As in savings(), crossing a rail cannot buy an extra signal
          // crossing, or vice versa. Both counts can only grow on this path.
          if (s.vertical !== t.vertical && penalty > 0) {
            if (s.rail || t.rail) {
              if (++rails > left.rails) continue trial;
            } else if (++signals > left.signals) continue trial;
          }
          cost += penalty;
          if (cost >= least) continue trial;
        }
        for (const t of runs)
          if (!Number.isFinite(conflict(s, t, ir.grid))) continue trial;
        for (const part of parts) {
          if (!nearBody(s, part.box, 0.75 * ir.grid)) continue;
          const id = part.instance.id;
          if (
            (id === a?.id && i === 1) ||
            (id === b?.id && i === line.length - 1)
          )
            continue;
          if (gap(s, part.box) <= 0) continue trial;
          cost += 2;
        }
        runs.push(s);
      }
    }
    // A cheaper path that overspends the remaining budget cannot be
    // used as a bound. A longer detour may be the only feasible route.
    if (
      cost < least &&
      wire <= left.wire &&
      turns <=
        left.turns +
          turnAllowance(left.rails - rails + left.signals - signals, field.mode)
    ) {
      best = { lines, runs, wire, turns, rails, signals };
      least = cost;
    }
  }
  if (!best) return;
  left.wire -= best.wire;
  left.rails -= best.rails;
  left.signals -= best.signals;
  left.turns -= best.turns;
  field.fixed.push(...best.runs);
  return best.lines.map((line) => line.map(({ x, y }) => ({ x, y })));
}

export function movedParts(
  ir: CompiledCircuitIR,
  state: Estimate,
  move: Action,
  regroup = false,
) {
  const { graph } = state;
  if (!Array.isArray(move)) {
    const leads = [...graph.trees.values()][move.treeIndex];
    if (!leads?.length) return;
    // Keep the contacts fixed. Compete sliding the existing runs
    // against the same tree construction used after a placement change.
    const affected = new Map<Lead, [End, End]>();
    for (const lead of leads) affected.set(lead, [lead.a, lead.b]);
    return {
      parts: graph.parts,
      affected,
      changed: new Set<string>(),
      joints: new Map<Point, Point>(),
    };
  }
  const edits = new Map<string, Part>(),
    joints = new Map<Point, Point>();
  for (const c of move) {
    if ("tap" in c) {
      const current = graph.taps.get(key(c.tap));
      if (!current) return;
      joints.set(current, c.at);
    } else {
      const base = edits.get(c.id) ?? graph.parts.get(c.id);
      if (
        !base ||
        base.instance.fixed ||
        c.at.position.x % ir.grid ||
        c.at.position.y % ir.grid
      )
        return;
      if (
        same(c.at.position, base.at.position) &&
        c.at.rotation === base.at.rotation &&
        c.at.mirror === base.at.mirror
      )
        continue;
      const next = makePart(base.instance, c.at);
      if (!next) return;
      edits.set(c.id, next);
    }
  }
  if (!edits.size && !joints.size) return;
  // Allow a slightly tighter provisional lane for a group. The final
  // drawing still has to retain the previous clearances and tight gaps.
  const margin = (regroup ? 0.75 : 0.85) * ir.grid;

  // Reject collisions before copying the complete placement map. A
  // vacated box does not block another member of the same joint move.
  for (const [id, next] of edits) {
    for (const placed of graph.parts.values()) {
      if (
        rectsOverlap(next.box, placed.box, margin) &&
        !edits.has(placed.instance.id)
      )
        return;
    }
    for (const [other, moved] of edits) {
      if (id !== other && rectsOverlap(next.box, moved.box, margin)) return;
    }
  }
  const changed = new Set(edits.keys());
  const endpoint = (p: End): End | undefined => {
    if (p.outward)
      return edits.has(p.id) ? edits.get(p.id)?.pins.get(p.name) : p;
    const to = joints.get(p.id);
    return to ? { ...to, id: to } : p;
  };
  const affected = new Map<Lead, [End, End]>();
  const unchanged = (a: End, b: End) =>
    a === b ||
    (same(a, b) && a.outward && b.outward && same(a.outward, b.outward));
  for (const id of [...changed, ...joints.keys()]) {
    for (const lead of graph.incident.get(id) ?? []) {
      const a = endpoint(lead.a),
        b = endpoint(lead.b);
      if (!a || !b) return;
      // A pin may land on an old junction during alignment. Its zero
      // length branch cannot survive, but a new tree can use the pin
      // itself as the branch point. Two pins still cannot coincide.
      if (same(a, b) && (!regroup || !!a.outward === !!b.outward)) return;
      if (unchanged(a, lead.a) && unchanged(b, lead.b)) continue;
      affected.set(lead, [a, b]);
    }
  }
  if (!affected.size) return;
  const parts = edits.size ? new Map(graph.parts) : graph.parts;
  for (const [id, part] of edits) parts.set(id, part);
  return { parts, changed, joints, affected, regroup };
}

function* branches(
  { a, b, line }: Branch,
  grid: number,
  detours: () => boolean,
) {
  for (const path of paths(a, b, line, grid, detours)) yield [path];
}

export function* routes(
  ir: CompiledCircuitIR,
  state: Estimate,
  change: NonNullable<ReturnType<typeof movedParts>>,
  stop: () => boolean,
  mode: SearchMode,
  joint = false,
) {
  const { changed, joints, parts } = change;
  const affected = joint ? new Map(change.affected) : change.affected;
  const { graph, tracks } = state;
  if (joint) {
    // Moving both sides of a return can require routing a third wire
    // around the new device position. Charge that wire to this same
    // trial, with the same endpoints, turn limits and crossing limits.
    const limit = affected.size + 4;
    for (const id of changed) {
      const body = parts.get(id);
      if (!body || stop()) return;
      for (const s of tracks) {
        const lead = s.lead;
        if (
          lead.a.id === id ||
          lead.b.id === id ||
          affected.has(lead) ||
          gap(s, body.box) >= 0.75 * ir.grid
        )
          continue;
        if (affected.size >= limit) return;
        affected.set(lead, [lead.a, lead.b]);
      }
    }
  }
  const active = new Set([...affected.keys()].map((e) => e.tree));
  const field = (whole: boolean, renew?: Tree): Field | undefined => {
    const touched = (l: Lead) =>
      whole ? active.has(l.tree) : l.tree === renew || affected.has(l);
    const fixed = tracks.filter((t) => !touched(t.lead));
    // The joint scan above already transferred every obstructed
    // lead into the affected set, including for a partial rebuild.
    if (!joint)
      for (const id of changed) {
        const body = parts.get(id);
        if (
          !body ||
          fixed.some(
            (s) =>
              s.lead.a.id !== id &&
              s.lead.b.id !== id &&
              gap(s, body.box) < 0.75 * ir.grid,
          )
        )
          return;
      }
    // Only crossings incident to the removed tracks can disappear. Stop
    // as soon as the replacement exceeds the same limits as savings().
    const left = {
      rails: 0,
      signals: 0,
      turns: 0,
      wire: extraSpan(state.wire, ir.grid, mode),
    };
    for (const [a, b] of state.pairs) {
      if (!touched(a.lead) && !touched(b.lead)) continue;
      if (a.rail || b.rail) left.rails++;
      else left.signals++;
    }
    const count = (lead: Lead) => {
      left.turns +=
        lead.line.length -
        2 +
        turnCost(lead.a, lead.firstStep) +
        turnCost(lead.b, lead.lastStep);
      for (let i = 1; i < lead.line.length; i++) {
        const a = lead.line[i - 1],
          b = lead.line[i];
        if (a && b) left.wire += length(a, b);
      }
    };
    if (whole) {
      for (const t of active)
        for (const l of graph.trees.get(t) ?? []) count(l);
    } else {
      for (const l of affected.keys()) count(l);
      if (renew)
        for (const l of graph.trees.get(renew) ?? [])
          if (!affected.has(l)) count(l);
    }
    return { ir, parts: [...parts.values()], stop, fixed, left, mode };
  };

  // Compete two models for the same placement. First slide existing
  // branches and preserve all connectivity, then solve the affected trees
  // afresh with their new pin locations. Never combine distinct rail trees.
  let failed: Tree | undefined;
  function retain(world: Field, renew?: Tree) {
    const lines = new Map<Point[], Point[]>();
    for (const [lead, [a, b]] of affected) {
      if (lead.tree === renew) continue;
      // A collapsed arm needs a new tree, not a zero-length wire.
      if (same(a, b)) {
        failed = lead.tree;
        return;
      }
      const line = choose(world, lead.tree.netId, {
        a,
        b,
        line: lead.line,
      })?.[0];
      if (!line) {
        failed = lead.tree;
        return;
      }
      lines.set(lead.line, line);
    }
    return [...graph.trees.keys()].map((tree) =>
      active.has(tree)
        ? {
            ...tree,
            polylines: tree.polylines.map((l) => lines.get(l) ?? l),
            junctions: tree.junctions.map((p) => joints.get(p) ?? p),
          }
        : tree,
    );
  }
  function replace(world: Field, only?: Tree) {
    const rebuilt = new Map<Tree, Tree>();
    for (const tree of active) {
      if (only && tree !== only) continue;
      const leads = graph.trees.get(tree);
      if (!leads) return;
      const anchors = terminals(leads);
      if (anchors.length < 2 || anchors.length > 14) return;
      const contacts = new Map<string, Pin>();
      for (const pin of anchors) {
        const next = parts.get(pin.id)?.pins.get(pin.name);
        if (!next || contacts.has(key(next))) return;
        contacts.set(key(next), next);
      }
      const [a, b] = contacts.values();
      const polylines = choose(
        world,
        tree.netId,
        contacts.size === 2 && a && b
          ? { a, b, line: [] }
          : {
              pins: contacts,
              choices: trees(leads, anchors, contacts, ir.grid, change.regroup),
              span: [contacts.values(), ...tree.polylines],
            },
      );
      if (!polylines) return;
      const taps = new Map<string, Point>();
      for (const line of polylines) {
        for (const p of [line[0], line.at(-1)]) {
          if (p && !contacts.has(key(p))) taps.set(key(p), p);
        }
      }
      rebuilt.set(tree, { ...tree, polylines, junctions: [...taps.values()] });
    }
    return [...graph.trees.keys()].map((tree) => rebuilt.get(tree) ?? tree);
  }
  const initial = field(false);
  const kept = initial && retain(initial);
  if (kept) yield { parts, trees: kept };
  // A changed pose can invalidate just one tap on a multi-terminal
  // tree. Try retaining the other branches and rebuilding only that
  // physical tree. Never share wire or crossing allowance across trials.
  const renew = failed;
  if (
    joint &&
    renew &&
    active.size > 1 &&
    renew.polylines.length > 1 &&
    renew.polylines.length <= 10 &&
    !stop()
  ) {
    const world = field(false, renew);
    const kept = world && retain(world, renew);
    const fresh = kept && world && !stop() && replace(world, renew);
    if (kept && fresh && !stop()) {
      const index = [...graph.trees.keys()].indexOf(renew);
      const tree = fresh[index];
      if (tree) {
        kept[index] = tree;
        yield { parts, trees: kept };
      }
    }
  }
  if (joints.size || active.size > 5 || stop()) return;
  // A straight two-terminal lead has the very same paths in both models.
  if (
    [...active].every(
      (t) => t.polylines.length === 1 && t.polylines[0]?.length === 2,
    )
  )
    return;
  const fresh = field(true);
  const result = fresh && replace(fresh);
  if (result) yield { parts, trees: result };
}
