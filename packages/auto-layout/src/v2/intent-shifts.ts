import { alignedEnds, closeParallels } from "./intent-clearance.js";
import type { CompiledCircuitIR } from "./types.js";
import type { Estimate, Track } from "./topology-cost.js";
import {
  type Anchor,
  type Axis,
  type Graph,
  along,
  axes,
  from,
  marker,
  other,
  same,
  straightGroups,
} from "./topology-graph.js";
import { offset } from "./topology-moves.js";
import { alignedBranches, maxBranchAnchors } from "./intent-tracks.js";
import {
  type BranchPaths,
  branchPins,
  companionRows,
  intervals,
  leadRoom,
  rowPitch,
} from "./intent-spacing.js";

type Shift = { id: string; axis: Axis; distance: number };
const steps = [1, 2, 3, 4, rowPitch];
const maxDisplacement = 4 * rowPitch;

// An offset relative to a pin survives translation of the layout. Try
// moving either branch to the target. Each proposal has one starting
// device and may carry several more as the available space runs out.
function* seats(paths: BranchPaths, g: Graph, grid: number): Generator<Shift> {
  for (const path of paths) {
    if (!path.spans.length) continue;
    const pins = branchPins(g.parts, path);
    if (!pins) continue;
    const { p, q } = pins;
    for (const axis of [other(path.axis), path.axis]) {
      const gap = q[axis] - p[axis];
      for (const span of axis === path.axis ? path.spans : [0]) {
        const distance = gap - Math.sign(gap) * span;
        if (
          !distance ||
          distance % grid ||
          Math.abs(distance) > maxDisplacement * grid
        )
          continue;
        yield { axis, id: p.id, distance };
        yield { axis, id: q.id, distance: -distance };
      }
    }
  }
}

// A control can span multiple stages. Try shortening a long branch
// a few grid steps at a time as well as closing the whole interval.
function* adjust(paths: BranchPaths, g: Graph, grid: number): Generator<Shift> {
  const { bounds } = intervals(grid, paths, g.parts);
  for (const { a, b, axis } of bounds.sort(
    (l, r) => Number(l.axis === "x") - Number(r.axis === "x"),
  )) {
    const size = (b[axis] - a[axis]) / grid;
    const gap = axis === "x" ? rowPitch : leadRoom;
    if (size === gap) continue;
    const widths = new Set([gap, gap + 1, gap + 2]);
    for (const step of [...steps, 8])
      if (size - step >= gap) widths.add(size - step);
    for (const w of widths) {
      const distance = (size - w) * grid;
      if (
        !distance ||
        distance % grid ||
        Math.abs(distance) > maxDisplacement * grid
      )
        continue;
      yield { axis, id: a.id, distance };
      yield { axis, id: b.id, distance: -distance };
    }
  }
}

function* spread(
  id: string | undefined,
  axis: Axis,
  sign: number,
  grid: number,
): Generator<Shift> {
  if (id === undefined) return;
  for (const k of [1, 2, 3, 4]) yield { axis, id, distance: sign * grid * k };
}

function* crowded(
  state: Estimate,
  grid: number,
  stop: () => boolean,
): Generator<Shift> {
  const { graph } = state;
  const lines = {
    x: straightGroups(graph, "x"),
    y: straightGroups(graph, "y"),
  };
  // A tap can anchor a move only through a device on its straight row.
  function device(anchor: Anchor, axis: Axis) {
    for (const id of lines[axis].get(anchor) ?? []) {
      if (typeof id !== "string") continue;
      const part = graph.parts.get(id);
      if (part && !marker(part)) return id;
    }
  }
  function* spreadLine(t: Track, sign: number) {
    const axis: Axis = t.vertical ? "x" : "y";
    for (const p of [t.lead.a, t.lead.b]) {
      if (!same(p, t.a) && !same(p, t.b)) continue;
      if (!p.outward) yield* spread(device(p.id, axis), axis, sign, grid);
      else if (!p.outward[axis]) yield* spread(p.id, axis, sign, grid);
    }
  }

  // Separate parallel exits on different nets with no free track between them.
  for (const { a, b, step, run } of closeParallels(state, grid, stop)) {
    if (!run || a.netId === b.netId || Math.abs(step) !== grid) continue;
    yield* spreadLine(a, Math.sign(step));
    yield* spreadLine(b, -Math.sign(step));
  }
  // Move a branch point apart from the crossing or shorten one
  // of the intersecting branches past the other column.
  for (const [a, b] of state.pairs) {
    if (stop()) return;
    for (const [f, cross] of [
      [a, b],
      [b, a],
    ] as const) {
      const axis = f.vertical ? "y" : "x";
      for (const end of [f.lead.a, f.lead.b]) {
        if (!same(end, f.a) && !same(end, f.b)) continue;
        const delta = cross.a[axis] - end[axis];
        const sign = Math.sign(delta);
        if (
          !delta ||
          Math.abs(delta) > (maxDisplacement - rowPitch) * grid ||
          delta % grid
        )
          continue;
        const id = device(end.id, axis);
        if (
          !end.outward &&
          (graph.incident.get(end.id)?.length ?? 0) >= 3 &&
          Math.abs(delta) <= 2 * grid
        ) {
          yield* spreadLine(cross, sign);
          yield* spread(id, axis, -sign, grid);
        }
        if (id === undefined) continue;
        for (const n of steps)
          yield { axis, id, distance: delta + sign * grid * n };
      }
    }
  }
}

// Reclaim space from the other leads of a control row, supply or
// passive branch. Stay within the span to the next tap or terminal.
function* shorten(
  ids: ReadonlySet<string>,
  graph: Graph,
  grid: number,
): Generator<Shift> {
  for (const id of ids) {
    for (const lead of graph.incident.get(id) ?? []) {
      const { start, end } = from(lead, id);
      for (const axis of axes) {
        const d = end[axis] - start[axis];
        if (Math.abs(d) <= grid || d % grid) continue;
        for (const n of steps) {
          if (n * grid > Math.abs(d)) break;
          yield { axis, id, distance: n * grid * Math.sign(d) };
        }
      }
    }
  }
}

// A straight lead between two terminals can move as a column or row.
// Try these after the more urgent shifts so a wider search for clearance
// cannot displace an earlier opportunity to untangle a signal path.
function* separateColumns(
  state: Estimate,
  grid: number,
  stop: () => boolean,
): Generator<Shift> {
  const tracks = state.tracks.filter(
    ({ lead }) => lead.line.length === 2 && lead.a.outward && lead.b.outward,
  );
  function* move(t: Track, sign: number) {
    const axis: Axis = t.vertical ? "x" : "y";
    for (const p of [t.lead.a, t.lead.b]) {
      if (p.outward && !p.outward[axis]) yield* spread(p.id, axis, sign, grid);
    }
  }
  for (const { a, b, step, run } of closeParallels(
    { tracks },
    2 * grid,
    stop,
  )) {
    if (a.netId === b.netId) continue;
    if (!run && !alignedEnds(state.graph, a, b)) continue;
    yield* move(a, Math.sign(step));
    yield* move(b, -Math.sign(step));
  }
}

function* plans(
  paths: BranchPaths,
  state: Estimate,
  grid: number,
  stop: () => boolean,
) {
  const ids = new Set(paths.flatMap(({ a, b }) => [a.id, b.id]));
  if (!paths.length) {
    // Without a channel pair, start only at the terminals of a
    // crowded connection. Try shifting the whole line or
    // drawing its ends together to reduce the length of overlap.
    for (const shift of separateColumns(state, grid, stop)) {
      ids.add(shift.id);
      yield shift;
    }
    yield* shorten(ids, state.graph, grid);
    return;
  }
  yield* seats(paths, state.graph, grid);
  yield* crowded(state, grid, stop);
  yield* adjust(paths, state.graph, grid);
  for (const [id, p] of state.graph.parts)
    if (["passive", "source", "diode"].includes(p.instance.kind)) ids.add(id);
  yield* shorten(ids, state.graph, grid);
  yield* separateColumns(state, grid, stop);
}

// Propagate a displacement along a row or column. Keep a straight
// transverse lead level. Along the direction of travel the next
// device only needs to move when the lead would have less than one
// grid step left, or two between taps. Also try moving a whole tier
// and preserving the original lead length at a tight boundary.
export function* branchPlacements(
  ir: CompiledCircuitIR,
  state: Estimate,
  paths: BranchPaths,
  stop: () => boolean,
) {
  if (stop()) return;
  const { graph } = state;
  const held = alignedBranches(ir, graph, true);
  const paired = new Map<string, Set<string>>();
  for (const [a, b] of companionRows(ir, paths, graph.parts)) {
    paired.set(a.id, (paired.get(a.id) ?? new Set()).add(b.id));
    paired.set(b.id, (paired.get(b.id) ?? new Set()).add(a.id));
  }
  function slide(
    { axis, id: root, distance }: Shift,
    mode: "elastic" | "tier" | "rigid",
  ) {
    const moved = new Map<Anchor, number>();
    const todo: Anchor[] = [];
    // Displacements all have the same sign and can only grow toward
    // the original request. Revisiting a loop cannot amplify a shift.
    function shift(id: Anchor, d: number) {
      if (Math.abs(d) <= Math.abs(moved.get(id) ?? 0)) return;
      moved.set(id, d);
      todo.push(id);
    }
    shift(root, distance);
    let clipped = false;
    while (todo.length) {
      if (stop() || moved.size > maxBranchAnchors) return;
      const id = todo.pop();
      if (id === undefined) return;
      const d = moved.get(id);
      if (!d) return;
      if (typeof id === "string") {
        const device = ir.instances.get(id);
        if (
          !device ||
          device.fixed ||
          device.kind === "port" ||
          ir.passSwitches.ids.has(id)
        )
          return;
        if (mode === "tier" && axis === "y")
          for (const other of paired.get(id) ?? []) shift(other, d);
        for (const other of held[axis].get(id) ?? []) shift(other, d);
      }
      for (const lead of graph.incident.get(id) ?? []) {
        if (lead.line.length !== 2) continue;
        const { start, end } = from(lead, id);
        const z = end[axis] - start[axis];
        if (!z) {
          shift(end.id, d);
          continue;
        }
        if (
          typeof end.id === "string" &&
          graph.incident.get(end.id)?.length === 1
        ) {
          const m = ir.instances.get(end.id);
          if (m?.kind === "ground" || m?.kind === "vdd") {
            shift(end.id, d);
            continue;
          }
        }
        if (z * d <= 0) continue;
        const minimum = !start.outward && !end.outward ? leadRoom : 1;
        const room = Math.max(0, Math.abs(z) - minimum * ir.grid);
        if (Math.abs(d) <= room) continue;
        if (room) clipped = true;
        shift(end.id, mode === "rigid" ? d : d - Math.sign(d) * room);
      }
    }
    const move = [...moved].map(([id, d]) => offset(graph, id, along(axis, d)));
    return { move, clipped };
  }

  const seen = new Set<string>();
  for (const plan of plans(paths, state, ir.grid, stop)) {
    if (stop()) return;
    const key = JSON.stringify([plan.axis, plan.id, plan.distance]);
    if (seen.has(key)) continue;
    seen.add(key);
    const partial = slide(plan, "elastic");
    if (plan.axis === "y" && paired.has(plan.id)) {
      const together = slide(plan, "tier");
      if (together) yield together.move;
    }
    if (!partial) continue;
    yield partial.move;
    if (partial.clipped) {
      const rigid = slide(plan, "rigid");
      if (rigid) yield rigid.move;
    }
  }
}
