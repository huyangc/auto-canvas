import type { ReplayCheck } from "../transaction.js";
import { type MatchedModuleV2 } from "./placer-module-layout.js";
import { translateDraftingObject, type SchematicEdit } from "@icm/edit-engine";
import { createLabelClearanceContext, pointOnSegment } from "@icm/derived";
import { draftingBounds } from "../geometry.js";
import {
  equalJsonValue,
  type DraftingObject,
  type Point,
  type Rect,
  type SchematicDocument,
} from "@icm/model";
import {
  draftingBoxClear,
  draftingGroups,
  type DraftingGroup,
} from "../drafting-groups.js";

import type { SymbolResolver } from "@icm/symbols";
import {
  applyChannelMove,
  canTranslateChannels,
  channelGeometry,
} from "../channel-compaction.js";
import { alignmentFamily } from "../aligned-moves.js";
import { preservePortSeats } from "../drawing-ports.js";
import type { AutoLayoutOptions, AutoLayoutResult } from "../types.js";
import type { CompiledCircuitIR } from "./types.js";
import { MinHeap } from "./router-grid.js";

type Drawing = { result: AutoLayoutResult; final: SchematicDocument };
type Geometry = NonNullable<ReturnType<typeof channelGeometry>>;
type Site = {
  position: number;
  direction: number;
  shift: number;
  edges: { to: Site; slack: number }[];
};
type Span = {
  lo: number;
  hi: number;
  start: number;
  end: number;
  left: Site;
  right: Site;
  body: boolean;
};

// A move towards the origin satisfies shift[to] <= shift[from] + slack.
// Shortest paths from the page margin give the largest simultaneous
// translation allowed at each site, including in cyclic feedback paths.
function solve(
  sites: Map<string, Site>,
  grid: number,
  stopped: () => boolean,
  inward: boolean,
) {
  // Radial positions are already measured from the reflection axis,
  // even when no pin or junction lies on it.
  const margin = inward
    ? 0
    : Math.min(...Array.from(sites.values(), (s) => s.position));
  const queue = new MinHeap<{ site: Site; f: number }>();
  for (const site of sites.values()) {
    site.shift = Math.min(
      site.shift,
      Math.floor((site.position - margin) / grid),
    );
    queue.push({ site, f: site.shift });
  }
  while (queue.size) {
    if (stopped()) return false;
    const next = queue.pop();
    if (!next || next.f !== next.site.shift) continue;
    for (const { to, slack } of next.site.edges) {
      const f = next.f + slack;
      if (to.shift <= f) continue;
      to.shift = f;
      queue.push({ site: to, f });
    }
  }
  return true;
}

function packAxis(
  ir: CompiledCircuitIR,
  doc: SchematicDocument,
  geometry: Geometry,
  axis: "x" | "y",
  dir: 1 | -1,
  clearance: 1 | 2,
  stopped: () => boolean,
  module?: MatchedModuleV2,
  maxShift = Infinity,
) {
  const center = axis === "x" ? module?.center : undefined;
  const side = (p: number) =>
    center === undefined ? dir : Math.sign(p - center);
  const other = axis === "x" ? "y" : "x";
  const grid = doc.presentation.grid;
  const sites = new Map<string, Site>();
  const parts = new Map<string, Site>();
  const spans: Span[] = [];
  const key = (p: Point) => p.x + "," + p.y;
  function site(p: Point, owner?: Site): Site {
    const id = key(p);
    const existing = sites.get(id);
    if (existing) return existing;
    // A label or pin may reach across the axis. Its displacement is
    // limited by its owner. An existing shared point must still satisfy
    // every owner through the ordinary tie constraints.
    const v: Site = {
      position:
        center === undefined
          ? dir * p[axis]
          : (owner?.position ?? Math.abs(p[axis] - center)),
      direction: owner?.direction ?? side(p[axis]),
      shift: maxShift,
      edges: [],
    };
    sites.set(id, v);
    return v;
  }
  function edge(from: Site, to: Site, gap = 0) {
    if (from === to) return;
    const slack = Math.max(0, Math.floor(gap / grid));
    if (from.direction === to.direction) {
      if (to.direction === 1) from.edges.push({ to, slack });
      else to.edges.push({ to: from, slack });
    } else if (from.direction < to.direction) {
      // A span that straddles the axis pays for both movements.
      // Share slack conservatively. The reverse edge is always satisfied.
      const limit =
        from.direction && to.direction ? Math.floor(slack / 2) : slack;
      from.shift = Math.min(from.shift, limit);
      to.shift = Math.min(to.shift, limit);
    }
  }
  function tie(a: Site, b: Site) {
    edge(a, b);
    edge(b, a);
  }
  function body(at: Site, b: Rect) {
    spans.push({
      lo: b[axis],
      hi: b[axis] + (axis === "x" ? b.width : b.height),
      start: b[other],
      end: b[other] + (axis === "x" ? b.height : b.width),
      left: at,
      right: at,
      body: true,
    });
  }
  // Keep column axes and matched rows. Each device carries all its pin
  // contacts and object captions even if a long lead spans several columns.
  const aligned = new Map<string, Site>();
  for (const inst of doc.instances) {
    if (!inst.placement) return;
    const at = site(inst.placement.position);
    parts.set(inst.id, at);
    const row =
      alignmentFamily(inst.symbolId) + ":" + inst.placement.position[axis];
    const partner = aligned.get(row);
    if (partner) tie(partner, at);
    aligned.set(row, at);
  }
  for (const { id, bounds } of geometry.boxes) {
    const at = parts.get(id);
    if (!at) return;
    body(at, bounds);
  }
  const feedback = new Set(ir.feedbackDevices);
  for (const module of ir.feedbackModules)
    for (const id of module.memberIds) feedback.add(id);
  const protectedPins = new Set<Site>();
  for (const { instanceId, point } of geometry.pins) {
    const at = parts.get(instanceId);
    if (!at) return;
    const contact = site(point, at);
    tie(at, contact);
    if (feedback.has(instanceId)) protectedPins.add(contact);
  }
  // The compiler identifies conducting columns even when their devices
  // belong to different symbol families. Keep each column intact in X.
  const columns =
    axis === "x"
      ? ir.stages.flatMap((stage) => stage.columns.map((c) => c.members))
      : [];
  // A rigid group extending outside this module remains whole. Only
  // contained groups can use row constraints instead of rigid translation.
  const rigid = module
    ? geometry.rigid.filter((ids) => !ids.every((id) => module.members.has(id)))
    : geometry.rigid;
  for (const ids of [...rigid, ...columns]) {
    let first: Site | undefined;
    for (const id of ids) {
      const at = parts.get(id);
      if (!at) return;
      if (first) tie(first, at);
      else first = at;
    }
  }
  if (module) {
    if (axis === "x") {
      for (const id of module.axis) {
        const anchor = parts.get(id);
        if (anchor) anchor.shift = 0;
      }
    }
    for (const [l, r] of module.pairs) {
      const a = parts.get(l),
        b = parts.get(r);
      if (!a || !b) return;
      // Equal *distances* travelled by opposite branches, not equal
      // translations. On the vertical pass keep matched devices level.
      a.edges.push({ to: b, slack: 0 });
      b.edges.push({ to: a, slack: 0 });
    }
  }
  for (const tap of doc.junctions) parts.set(tap.id, site(tap.position));
  const { labels } = geometry;
  if (labels)
    for (const label of labels.visible) {
      if (stopped() || label.anchor.kind !== "object") return;
      const at = parts.get(label.anchor.objectId);
      if (!at) return;
      const box = labels.measure(label).inkBounds;
      if (stopped()) return;
      tie(at, site(box, at));
      body(at, box);
    }
  // Keep each existing lane straight. A lead can contract but never
  // lengthen or reverse. Keep two tracks for recognized feedback contacts.
  for (const path of geometry.paths.values()) {
    if (stopped()) return;
    for (const [i, p] of path.entries()) {
      const q = path[i + 1];
      if (!q) break;
      const [a, b] = p[axis] <= q[axis] ? [p, q] : [q, p];
      const left = site(a),
        right = site(b);
      const reserve =
        protectedPins.has(left) || protectedPins.has(right) ? 2 : clearance;
      edge(left, right, b[axis] - a[axis] - reserve * grid);
      edge(right, left);
      spans.push({
        lo: a[axis],
        hi: b[axis],
        start: Math.min(a[other], b[other]),
        end: Math.max(a[other], b[other]),
        left,
        right,
        body: false,
      });
    }
  }
  // A distant branch need not block the whole column. Preserve order
  // and spacing only where the two perpendicular projections meet.
  if (
    spans.length > 512 ||
    sites.size > 512 ||
    !spans.some((s) => !s.body && s.hi - s.lo >= (clearance + 1) * grid)
  )
    return;
  for (const a of spans) {
    if (stopped()) return;
    for (const b of spans) {
      if (
        a.hi > b.lo ||
        a.start > b.end + grid * 0.75 ||
        b.start > a.end + grid * 0.75
      )
        continue;
      edge(
        a.right,
        b.left,
        b.lo - a.hi - (a.body && b.body ? clearance : 1) * grid,
      );
    }
  }
  if (!solve(sites, grid, stopped, center !== undefined)) return;
  if (
    module &&
    axis === "x" &&
    !module.pairs.some(([a]) => parts.get(a)?.shift)
  )
    return;
  if (
    !spans.some(
      (s) =>
        !s.body &&
        s.right.shift * s.right.direction !== s.left.shift * s.left.direction,
    )
  )
    return;
  return (p: Point): Point => {
    const at = sites.get(key(p));
    return at ? { ...p, [axis]: p[axis] - at.direction * at.shift * grid } : p;
  };
}

// A projected contact inside a segment has no graph site of its own.
// Use either endpoint if the whole segment translates rigidly. A lead
// that contracts has no unique displacement along its length, so keep
// the original projection and require the usual replay check.
function noteAnchor(
  doc: SchematicDocument,
  paths: Geometry["paths"],
  owner: DraftingGroup["owner"],
  move: (p: Point) => Point,
) {
  if (owner?.kind === "instance")
    return doc.instances.find((i) => i.id === owner.id)?.placement?.position;
  if (owner?.kind !== "route") return owner?.point;
  for (const route of doc.routes) {
    if (route.netId !== owner.netId) continue;
    const path = paths.get(route.id);
    if (!path) continue;
    for (const [i, a] of path.entries()) {
      const b = path[i + 1];
      if (!b || !pointOnSegment(owner.point, a, b, { interior: true }))
        continue;
      const left = move(a),
        right = move(b);
      if (left.x - a.x === right.x - b.x && left.y - a.y === right.y - b.y)
        return a;
    }
  }
  return owner.point;
}

// Only free ink has explicit coordinates that can be translated as a unit.
// Keep the owner, contact and group membership stable after edit replay.
function moveNotes(
  doc: SchematicDocument,
  resolver: SymbolResolver,
  paths: Geometry["paths"],
  move: (p: Point) => Point,
  stop: () => boolean,
) {
  const groups = draftingGroups(doc, resolver, undefined, stop);
  if (stop()) return;
  const edits: SchematicEdit[] = [];
  const expected = new Map<string, DraftingObject>();
  const signature = ({ objects, owner }: DraftingGroup, delta: Point) => ({
    ids: objects.map((o) => o.id),
    owner: owner && identity(owner, delta),
  });
  const owners: ReturnType<typeof signature>[] = [];
  for (const group of groups) {
    if (stop()) return;
    const anchor = noteAnchor(doc, paths, group.owner, move);
    if (stop()) return;
    const target = anchor && move(anchor);
    const delta =
      target && anchor
        ? { x: target.x - anchor.x, y: target.y - anchor.y }
        : { x: 0, y: 0 };
    for (const obj of group.objects) {
      if (stop()) return;
      const object =
        delta.x || delta.y
          ? translateDraftingObject(obj, delta, doc.presentation.grid)
          : obj;
      if (object !== obj)
        edits.push({ kind: "upsert_drafting_object", object });
      expected.set(obj.id, object);
    }
    owners.push(signature(group, delta));
  }
  if (stop()) return;
  return {
    edits,
    matches: (after: SchematicDocument) => {
      const ink = after.drafting?.objects ?? [];
      if (
        ink.length !== expected.size ||
        ink.some((o) => !equalJsonValue(o, expected.get(o.id)))
      )
        return false;
      if (stop()) return false;
      const context = createLabelClearanceContext(after, resolver);
      if (stop()) return false;
      if (
        draftingBounds(after, resolver).some(
          (b) => !draftingBoxClear(context, b.bounds, b.id, stop),
        )
      )
        return false;
      if (stop()) return false;
      const afterGroups = draftingGroups(after, resolver, undefined, stop);
      if (stop()) return false;
      const next = afterGroups.map((group) => signature(group, { x: 0, y: 0 }));
      return !stop() && equalJsonValue(owners, next);
    },
  };
}

function identity(owner: NonNullable<DraftingGroup["owner"]>, delta: Point) {
  return [
    owner.kind,
    owner.kind === "instance"
      ? [owner.id, owner.pinName ?? null]
      : [owner.netId, owner.net],
    Math.round((owner.point.x + delta.x) * 1e6),
    Math.round((owner.point.y + delta.y) * 1e6),
  ];
}

export function packBranchesV2(
  ir: CompiledCircuitIR,
  original: Drawing,
  resolver: SymbolResolver,
  options: AutoLayoutOptions,
  stopped: () => boolean,
  module?: MatchedModuleV2,
  acceptReplay?: ReplayCheck,
  onWinner?: (drawing: Drawing) => void,
) {
  const { deadline, evaluations = 24 } = options.search ?? {};
  const stop = () =>
    stopped() || (deadline !== undefined && Date.now() + 40 >= deadline);
  if (
    evaluations < 2 ||
    stop() ||
    ir.source.layoutGroups.length ||
    ir.source.constraints.length ||
    !canTranslateChannels(original)
  )
    return original;
  const ink = original.final.drafting?.objects ?? [];
  if (
    ink.length > 64 ||
    ink.some(
      (o) =>
        o.locked ||
        o.anchor.kind !== "free" ||
        (o.kind !== "text" &&
          (o.kind !== "arrow" ||
            o.from.kind !== "free" ||
            o.to.kind !== "free")),
    )
  )
    return original;
  const ports = preservePortSeats(resolver, stop);
  let best = original;
  for (const axis of ["x", "y"] as const) {
    if (stop()) break;
    const geometry = channelGeometry(best, resolver, stop);
    if (!geometry) break;
    // Try both margins before using the narrower single-track clearance.
    const trials: readonly (readonly [1 | -1, 1 | 2, number?])[] = [
      [1, 2],
      [-1, 2],
      [1, 1],
      [-1, 1],
    ];
    // A maximum shift can crowd a label or a junction. Retry the
    // same constraints with smaller displacements before giving up.
    const limited = [
      [1, 1, 3],
      [-1, 1, 3],
      [1, 1, 1],
      [-1, 1, 1],
    ] as const;
    for (const [dir, clearance, maxShift] of module
      ? [...trials, ...limited]
      : trials) {
      if (stop()) break;
      if (module && axis === "x" && dir === -1) continue;
      const move = packAxis(
        ir,
        best.final,
        geometry,
        axis,
        dir,
        clearance,
        stop,
        module,
        maxShift,
      );
      if (!move || stop()) continue;
      const notes = ink.length
        ? moveNotes(best.final, resolver, geometry.paths, move, stop)
        : undefined;
      if ((ink.length && !notes) || stop()) break;
      const next = applyChannelMove(
        ir.source,
        resolver,
        best,
        stop,
        ir.presentedSource,
        { move, paths: geometry.paths, labels: geometry.labels },
        ports,
        notes,
        acceptReplay,
      );
      if (next !== best) {
        best = next;
        onWinner?.(best);
        break;
      }
    }
  }
  return best;
}
