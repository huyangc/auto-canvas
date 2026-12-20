import type { Point, DerivedRect } from "@icm/model";
import { deviceAxis, mirrorComponents } from "../netlist-port-symmetry.js";
import { portRoles } from "../port-convention.js";
import type { SymbolResolver } from "@icm/symbols";
import {
  type Part,
  type Lead,
  type End,
  type Graph,
  marker,
  same,
  length,
} from "./topology-graph.js";
import type { CompiledCircuitIR } from "./types.js";

export function symmetry(ir: CompiledCircuitIR, resolver: SymbolResolver) {
  const groups = mirrorComponents(
    ir.cleaned,
    resolver,
    portRoles(ir.cleaned, resolver).ports,
  );
  const mates = new Map<string, string>();
  const pair = (a: string, b: string) => {
    if (a !== b) {
      mates.set(a, b);
      mates.set(b, a);
    }
  };
  for (const { devices, terminals } of groups) {
    for (const [a, b] of devices) pair(a, b);
    for (const [a, b] of terminals) pair(a.id, b.id);
  }
  for (const stage of ir.stages)
    for (const [a, b] of stage.symmetry?.pairs ?? []) pair(a, b);
  return { groups, mates };
}
export type Symmetry = ReturnType<typeof symmetry>;

// Measure around the electrical reflection axis. Facing poses can
// differ by a pin offset when measured from their placement origins.
export function offsets(parts: Map<string, Part>, sym: Symmetry) {
  const errors: number[] = [];
  if (!sym.groups.length) return errors;
  const centres = new Map<string, Point>();
  for (const [id, { pose, at }] of parts) {
    const b = pose.hitBounds;
    centres.set(id, {
      x: b.x + b.width / 2 + at.position.x,
      y: b.y + b.height / 2 + at.position.y,
    });
  }
  for (const { devices, axisDevices, terminals } of sym.groups) {
    if (devices.some(([a, b]) => !centres.has(a) || !centres.has(b))) continue;
    const { across: x, along: y, twice } = deviceAxis(centres, devices);
    errors.push(Number(x === "x"), Number(x === "y"));
    const measure = (p: Point, q: Point) =>
      errors.push(Math.abs(p[x] + q[x] - twice), Math.abs(p[y] - q[y]));
    for (const [a, b] of devices) {
      const left = centres.get(a),
        right = centres.get(b);
      if (left && right) measure(left, right);
    }
    for (const id of axisDevices) {
      const p = centres.get(id);
      if (p) errors.push(Math.abs(2 * p[x] - twice));
    }
    for (const [a, b] of terminals) {
      const p = parts.get(a.id)?.pins.get("P"),
        q = parts.get(b.id)?.pins.get("P");
      if (!p || !q) continue;
      measure(p, q);
      errors.push(
        Number(p.outward[x] !== -q.outward[x] || p.outward[y] !== q.outward[y]),
      );
    }
  }
  return errors;
}

export function segment(a: Point, b: Point, netId: string, rail: boolean) {
  return {
    a,
    b,
    netId,
    rail,
    vertical: a.x === b.x,
    x: Math.min(a.x, b.x),
    right: Math.max(a.x, b.x),
    y: Math.min(a.y, b.y),
    bottom: Math.max(a.y, b.y),
  };
}
export type Segment = ReturnType<typeof segment>;
export type Track = Segment & { lead: Lead };
// Conservative rectangle checks on the hot path. Most segments and
// devices are too far apart to contribute to contact or clearance.
type Bounds = Pick<Segment, "x" | "y" | "right" | "bottom">;
export function nearby(s: Bounds, t: Bounds, grid: number) {
  const pad = 2.5 * grid;
  return !(
    s.right + pad < t.x ||
    s.x > t.right + pad ||
    s.bottom + pad < t.y ||
    s.y > t.bottom + pad
  );
}
export function nearBody(s: Bounds, b: DerivedRect, pad: number) {
  return !(
    s.right + pad <= b.x ||
    s.x >= b.x + b.width + pad ||
    s.bottom + pad <= b.y ||
    s.y >= b.y + b.height + pad
  );
}
export function gap(s: Segment, b: DerivedRect) {
  return Math.max(
    b.x - s.right,
    s.x - b.x - b.width,
    b.y - s.bottom,
    s.y - b.y - b.height,
  );
}

// Only proper crossings are candidates. A touch, shared run or unmarked
// self-intersection must never be mistaken for a cheap crossing.
export const signalCost = 2.8;
const railCost = 4.8;
export function conflict(s: Segment, t: Segment, grid: number) {
  const dx = Math.min(s.right, t.right) - Math.max(s.x, t.x),
    dy = Math.min(s.bottom, t.bottom) - Math.max(s.y, t.y);
  if (dx < 0 || dy < 0) {
    // Two different nets ending on the same track can look connected.
    // Estimate this here. Replay measures the actual visible gap after
    // labels, symbols and junctions have been resolved.
    if (
      s.netId !== t.netId &&
      s.vertical === t.vertical &&
      (s.vertical
        ? dx === 0 && dy >= -2.5 * grid
        : dy === 0 && dx >= -2.5 * grid)
    )
      return 1.2;
    if (
      s.vertical === t.vertical &&
      ((dx > 0 && dy === -grid) || (dy > 0 && dx === -grid))
    )
      return (0.04 * Math.max(dx, dy)) / grid;
    return 0;
  }
  if (s.vertical === t.vertical && (dx > 0 || dy > 0)) return Infinity;
  if (s.netId === t.netId)
    return same(s.a, t.a) || same(s.a, t.b) || same(s.b, t.a) || same(s.b, t.b)
      ? 0
      : Infinity;
  const v = s.vertical ? s : t,
    h = s.vertical ? t : s;
  if (v.x <= h.x || v.x >= h.right || h.y <= v.y || h.y >= v.bottom)
    return Infinity;
  return s.rail || t.rail ? railCost : signalCost;
}

export function turnCost(end: End | undefined, next: Point) {
  if (!end?.outward) return 0;
  const dot =
    (next.x - end.x) * end.outward.x + (next.y - end.y) * end.outward.y;
  return dot < 0 ? Infinity : Number(dot === 0);
}

function ports(graph: Graph, ir: CompiledCircuitIR, tracks: Track[]) {
  let x = Infinity,
    right = -Infinity,
    y = Infinity,
    bottom = -Infinity;
  for (const part of graph.parts.values()) {
    if (marker(part)) continue;
    const b = part.box;
    x = Math.min(x, b.x);
    right = Math.max(right, b.x + b.width);
    y = Math.min(y, b.y);
    bottom = Math.max(bottom, b.y + b.height);
  }
  let closed = 0,
    interior = 0;
  const tolerance = 1.5 * ir.grid;
  for (const [id, part] of graph.parts) {
    if (part.instance.kind !== "port") continue;
    const netId = graph.incident.get(id)?.[0]?.tree.netId,
      pin = part.pins.get("P");
    const net = netId && ir.nets.get(netId);
    if (!pin || !net || net.isRail) continue;
    if (
      (net.role === "input" || net.role === "output") &&
      pin.x > x &&
      pin.x < right &&
      pin.y > y &&
      pin.y < bottom
    )
      interior++;
    const d = pin.outward;
    if (
      tracks.some(
        (s) =>
          s.netId !== netId &&
          (d.x
            ? s.y <= pin.y + tolerance &&
              s.bottom >= pin.y - tolerance &&
              (d.x > 0 ? s.x < pin.x : s.right > pin.x)
            : s.x <= pin.x + tolerance &&
              s.right >= pin.x - tolerance &&
              (d.y > 0 ? s.y < pin.y : s.bottom > pin.y)),
      )
    )
      closed++;
  }
  return { closed, interior };
}

// Measure the footprint with the proposed tracks. Shortening the
// narrow side of an elongated drawing can cost an entire batch at replay.
function elongation(parts: Part[], tracks: Track[]) {
  let left = Infinity,
    top = Infinity,
    right = -Infinity,
    bottom = -Infinity;
  for (const { box } of parts) {
    left = Math.min(left, box.x);
    right = Math.max(right, box.x + box.width);
    top = Math.min(top, box.y);
    bottom = Math.max(bottom, box.y + box.height);
  }
  for (const s of tracks) {
    left = Math.min(left, s.x);
    right = Math.max(right, s.right);
    top = Math.min(top, s.y);
    bottom = Math.max(bottom, s.bottom);
  }
  const width = right - left,
    height = bottom - top;
  return Math.max(width / height, height / width);
}

// Project the signal corridor from the terminal span of each physical
// tree. An inward shift can leave an old track outside the new span.
// Use orthogonal runs here. The full energy check also merges wires,
// recognizes feedback and includes the relevant device bounds.
function outsideCorridors(ir: CompiledCircuitIR, graph: Graph) {
  const g = ir.grid;
  let extra = 0;
  for (const [tree, leads] of graph.trees) {
    if (ir.nets.get(tree.netId)?.isRail) continue;
    let left = Infinity,
      top = Infinity,
      right = -Infinity,
      bottom = -Infinity;
    for (const lead of leads) {
      for (const p of [lead.a, lead.b]) {
        if (!p.outward) continue;
        left = Math.min(left, p.x);
        right = Math.max(right, p.x);
        top = Math.min(top, p.y);
        bottom = Math.max(bottom, p.y);
      }
    }
    if (!Number.isFinite(left)) continue;
    const padX = right - left < 2 * g ? 4 * g : 2 * g,
      padY = bottom - top < 2 * g ? 5 * g : 2 * g;
    left -= padX;
    right += padX;
    top -= padY;
    bottom += padY;
    for (const { line } of leads)
      for (let i = 1; i < line.length; i++) {
        const a = line[i - 1],
          b = line[i];
        if (!a || !b) return Infinity;
        extra += length(a, b);
        if (a.x === b.x) {
          if (a.x >= left && a.x <= right)
            extra -= overlap(a.y, b.y, top, bottom);
        } else if (a.y >= top && a.y <= bottom)
          extra -= overlap(a.x, b.x, left, right);
      }
  }
  return extra / g;
}

function overlap(a: number, b: number, lo: number, hi: number) {
  return Math.max(
    0,
    Math.min(hi, Math.max(a, b)) - Math.max(lo, Math.min(a, b)),
  );
}

export const spanCost = 0.012;

// Each trial compares segments in insertion order, including when
// accumulating fractional contact costs. A vertical probe only needs
// prior runs close to its X coordinate. Use Y for horizontal probes.
// Clamp the outer bands so a single long run has bounded storage.
export function trackBands<T extends Bounds>(grid: number, origin: Point) {
  const byX: T[][] = [];
  const byY: T[][] = [];
  const pitch = 8 * grid;
  const band = (x: number, start: number) =>
    Math.max(0, Math.min(63, Math.floor((x - start) / pitch)));
  function add(rows: T[][], track: T, lo: number, hi: number) {
    for (let i = lo; i <= hi; i++) (rows[i] ??= []).push(track);
  }
  // Round the 2.5-step contact window of nearby up to a whole grid.
  // The caller still applies that exact check to every returned run.
  const pad = 3 * grid;
  function insert(s: T) {
    add(byX, s, band(s.x - pad, origin.x), band(s.right + pad, origin.x));
    add(byY, s, band(s.y - pad, origin.y), band(s.bottom + pad, origin.y));
  }
  function query(s: T) {
    const row =
      s.x === s.right ? byX[band(s.x, origin.x)] : byY[band(s.y, origin.y)];
    return row ?? [];
  }
  return { insert, query };
}

function indexForTrials(parts: Part[], grid: number) {
  let x = Infinity,
    y = Infinity;
  for (const { box } of parts) {
    x = Math.min(x, box.x);
    y = Math.min(y, box.y);
  }
  return trackBands<Track>(grid, { x, y });
}

export function measure(ir: CompiledCircuitIR, graph: Graph) {
  const tracks: Track[] = [];
  const pairs: [Track, Track][] = [];
  const parts = [...graph.parts.values()];
  const bands =
    graph.leads.length >= 64 ? indexForTrials(parts, ir.grid) : undefined;
  let bends = 0,
    wire = 0,
    crossings = 0,
    railCrossings = 0,
    contact = 0,
    tight = 0;
  for (const lead of graph.leads) {
    const { a, b, line, tree } = lead;
    const rail = ir.nets.get(tree.netId)?.isRail ?? false;
    bends +=
      line.length -
      2 +
      turnCost(a, lead.firstStep) +
      turnCost(b, lead.lastStep);
    for (let i = 1; i < line.length; i++) {
      const start = line[i - 1],
        end = line[i];
      if (!start || !end) continue;
      const s = { ...segment(start, end, tree.netId, rail), lead };
      wire += length(s.a, s.b);
      const candidates =
        bands && (s.vertical || s.y === s.bottom) ? bands.query(s) : tracks;
      for (const t of candidates) {
        if (!nearby(s, t, ir.grid)) continue;
        const cost = conflict(s, t, ir.grid);
        if (
          s.vertical !== t.vertical &&
          (cost === signalCost || cost === railCost)
        ) {
          crossings++;
          pairs.push([s, t]);
          if (cost === railCost) railCrossings++;
        } else contact += cost;
      }
      for (const part of parts)
        if (
          nearBody(s, part.box, ir.grid * 0.75) &&
          part.instance.id !== a.id &&
          part.instance.id !== b.id
        )
          tight++;
      tracks.push(s);
      bands?.insert(s);
    }
  }
  const { closed, interior } = ports(graph, ir, tracks);
  const excess = outsideCorridors(ir, graph);
  const cost =
    excess * 0.06 +
    (wire / ir.grid) * spanCost +
    bends +
    signalCost * crossings +
    (railCost - signalCost) * railCrossings +
    closed * 2 +
    tight +
    contact;
  return {
    graph,
    cost,
    excess,
    tracks,
    pairs,
    closed,
    interior,
    bends,
    wire,
    crossings,
    railCrossings,
    tight,
    contact,
    aspect: elongation(parts, tracks),
  };
}
export type Estimate = ReturnType<typeof measure>;

export type SearchMode = "align" | "compact" | "explore";

// A lost crossing can pay for up to two extra turns. The compact
// search has to shorten spans without increasing either count.
export const turnAllowance = (crossings: number, mode: SearchMode) =>
  mode === "compact" ? 0 : 2 * crossings;

export function extraSpan(wire: number, grid: number, mode: SearchMode) {
  if (mode === "compact") return 0;
  return mode === "explore"
    ? Math.min(wire * 0.25, 30 * grid)
    : Math.min(wire * 0.08, 10 * grid);
}

export function savings(
  a: Estimate,
  b: Estimate,
  grid: number,
  mode: SearchMode,
) {
  const extra = b.wire - a.wire;
  if (
    !Number.isFinite(b.cost) ||
    extra > extraSpan(a.wire, grid, mode) ||
    b.bends > a.bends + turnAllowance(a.crossings - b.crossings, mode) ||
    b.crossings > a.crossings ||
    b.railCrossings > a.railCrossings ||
    b.crossings - b.railCrossings > a.crossings - a.railCrossings
  )
    return 0;
  // A whole group can cross its old corridor or stretch the outline
  // temporarily. In exploration keep pricing those tracks, but let
  // packing and the exact drawing guards judge the completed batch.
  if (
    mode !== "explore" &&
    (b.closed > a.closed ||
      b.interior > a.interior ||
      b.excess > a.excess ||
      b.tight > a.tight ||
      b.aspect > Math.max(1.9, a.aspect + 1e-6))
  )
    return 0;
  if (mode === "compact") return a.cost - b.cost - (extra / grid) * 0.09;
  if (mode === "align" && b.contact > a.contact + 1e-6) return 0;
  return a.cost - b.cost - (Math.max(0, extra) / grid) * 0.07;
}
