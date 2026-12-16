import {
  createLabelClearanceContext,
  visibleInstanceBounds,
  resolveVisualAnchor,
  resolveDocumentRoutingGeometry,
} from "@icm/derived";
import {
  MAX_SCHEMATIC_EDITS_PER_TRANSACTION,
  type SchematicEdit,
} from "@icm/edit-engine";
import {
  equalJsonValue,
  freezeSnapshot,
  type Point,
  type RouteBranch,
  type SchematicDocument,
} from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import {
  draftingTranslation,
  withDraftingTranslation,
} from "./drafting-search.js";
import { rigidDevices } from "./aligned-moves.js";
import type { PortCheck } from "./drawing-ports.js";
import { checkedDrawing } from "./drawing-guards.js";
import { pinPoints, integerPoint } from "./geometry.js";
import { plannedGeometry } from "./planning-reuse.js";
import { auditWithPairs } from "./routing-audit.js";
import { copyRuleEdits } from "./rule-trace.js";
import { replayEdits, type ReplayCheck } from "./transaction.js";
import type { AutoLayoutResult } from "./types.js";

type Span = { low: number; high: number; wireEnd?: number };
type Move = (point: Point) => Point;
type Drawing = { result: AutoLayoutResult; final: SchematicDocument };

// A wire can span a cut, but no symbol, vertex or group can straddle it.
// Sweep to the right (down), tracking the last live wire and the rightmost
// edge of all rigid spans. Preserve at least two grid steps in each cut.
function compression(spans: Span[], grid: number) {
  spans.sort((a, b) => a.low - b.low);
  const cuts: { start: number; offset: number }[] = [];
  let end = -Infinity,
    wire = -Infinity,
    offset = 0;
  for (const { low, high, wireEnd } of spans) {
    const steps = Math.floor((low - end) / grid) - 2;
    if (steps > 0 && wire >= low) {
      offset += grid * steps;
      cuts.push({ start: low, offset });
    }
    end = Math.max(end, high);
    wire = Math.max(wire, wireEnd ?? -Infinity);
  }
  if (!cuts.length) return;
  return (value: number) => {
    let low = 0,
      high = cuts.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      const cut = cuts[mid];
      if (cut && cut.start <= value) low = mid + 1;
      else high = mid;
    }
    return value - (cuts[low - 1]?.offset ?? 0);
  };
}

function expand(span: Span, low: number, high = low) {
  span.low = Math.min(span.low, low);
  span.high = Math.max(span.high, high);
}

export function channelGeometry(
  { final: doc, result }: Drawing,
  resolver: SymbolResolver,
  stopped: () => boolean,
) {
  const paths = new Map<string, readonly Point[]>();
  for (const wire of doc.routes) {
    if (stopped()) return;
    const path = plannedGeometry(doc, resolver, wire);
    if (
      !path ||
      path.segments.some((s) => s.from.x !== s.to.x && s.from.y !== s.to.y)
    )
      return;
    paths.set(wire.id, path.centerline);
  }
  if (stopped()) return;
  const rigid = rigidDevices(doc, resolver, result.groups);
  if (stopped()) return;
  const boxes = visibleInstanceBounds(doc, resolver);
  if (stopped()) return;
  const pins = pinPoints(doc, resolver);
  if (stopped()) return;
  const labels = doc.annotations.length
    ? createLabelClearanceContext(doc, resolver)
    : undefined;
  if (stopped()) return;
  return { paths, rigid, boxes, pins, labels };
}

function planCuts(
  drawing: Drawing,
  resolver: SymbolResolver,
  stopped: () => boolean,
) {
  const geometry = channelGeometry(drawing, resolver, stopped);
  if (!geometry) return;
  const { paths, rigid, boxes, pins, labels } = geometry;
  const doc = drawing.final;
  function axis(k: "x" | "y", size: "width" | "height") {
    const spans: Span[] = [];
    const bodies = new Map<string, Span>();
    for (const i of doc.instances) {
      if (!i.placement) return;
      const v = i.placement.position[k];
      bodies.set(i.id, { low: v, high: v });
    }
    for (const { id, bounds: b } of boxes) {
      const body = bodies.get(id);
      if (!body) return;
      expand(body, b[k], b[k] + b[size]);
    }
    for (const { instanceId, point } of pins) {
      const body = bodies.get(instanceId);
      if (!body) return;
      expand(body, point[k]);
    }
    if (labels)
      for (const label of labels.visible) {
        if (stopped()) return;
        const b = labels.measure(label).inkBounds;
        if (stopped()) return;
        const anchor = label.anchor;
        const body = anchor.kind === "object" && bodies.get(anchor.objectId);
        if (body) expand(body, b[k], b[k] + b[size]);
        else if (anchor.kind === "route") {
          const path = paths.get(anchor.routeId);
          if (!path) return;
          const span = { low: b[k], high: b[k] + b[size] };
          for (const p of path) expand(span, p[k]);
          spans.push(span);
        } else if (anchor.kind === "free")
          spans.push({
            low: -Infinity,
            high: Math.max(anchor.position[k], b[k] + b[size]),
          });
        else return;
      }
    for (const ids of rigid) {
      const span = { low: Infinity, high: -Infinity };
      for (const id of ids) {
        const body = bodies.get(id);
        if (!body) return;
        expand(span, body.low, body.high);
      }
      spans.push(span);
    }
    for (const path of paths.values()) {
      if (stopped()) return;
      let prev: number | undefined;
      for (const p of path) {
        const value = p[k];
        spans.push({ low: value, high: value });
        if (prev !== undefined && prev !== value) {
          const low = Math.min(prev, value);
          spans.push({ low, high: low, wireEnd: Math.max(prev, value) });
        }
        prev = value;
      }
    }
    for (const { position: p } of doc.junctions)
      spans.push({ low: p[k], high: p[k] });
    return compression([...spans, ...bodies.values()], doc.presentation.grid);
  }
  const x = axis("x", "width");
  if (stopped()) return;
  const y = axis("y", "height");
  if (stopped() || (!x && !y)) return;
  const move: Move = (p) => ({ x: x?.(p.x) ?? p.x, y: y?.(p.y) ?? p.y });
  return { move, paths, labels };
}

// Transform absolute coordinates in place in the edit sequence. Appending
// edits can refer to a junction created only during final normalization.
export function translateRoute(route: RouteBranch, move: Move): RouteBranch {
  return {
    ...route,
    legs: route.legs.map((leg) =>
      leg.to.kind === "bend"
        ? { ...leg, to: { ...leg.to, position: move(leg.to.position) } }
        : leg,
    ),
  };
}
// An annotation in the cleanup prefix is still in the source frame.
// Later, the edit engine carries an existing fallback when the owner
// moves. When a label is written again use the displacement of its own
// most recent placement, even if it is far from the body or across a cut.
export function translatePlan(edits: readonly SchematicEdit[], move: Move) {
  const cleanup = cleanupLength(edits);
  const offsets = new Map<string, Point>();
  function placed(id: string, p: Point) {
    const next = move(p);
    offsets.set(id, { x: next.x - p.x, y: next.y - p.y });
    return next;
  }
  return edits.map((edit, index): SchematicEdit => {
    if (index < cleanup) return edit;

    if (edit.kind === "move_instance")
      return { ...edit, position: placed(edit.instanceId, edit.position) };
    if (edit.kind === "move_junction" || edit.kind === "add_junction")
      return { ...edit, position: placed(edit.junctionId, edit.position) };
    if (edit.kind === "place_instance")
      return {
        ...edit,
        placement: {
          ...edit.placement,
          position: placed(edit.instanceId, edit.placement.position),
        },
      };
    if (edit.kind === "set_route_path")
      return { ...edit, route: translateRoute(edit.route, move) };
    if (edit.kind !== "upsert_schematic_annotation") return edit;
    const { annotation } = edit;
    const { anchor } = annotation;
    if (anchor.kind === "free") return edit;
    const p = anchor.fallbackPosition;
    let fallbackPosition: Point;
    if (anchor.kind === "object") {
      const delta = offsets.get(anchor.objectId);
      if (!delta) return edit;
      fallbackPosition = { x: p.x + delta.x, y: p.y + delta.y };
    } else fallbackPosition = move(p);
    return {
      ...edit,
      annotation: {
        ...annotation,
        anchor: { ...anchor, fallbackPosition },
      },
    };
  });
}

// A visible caption can still resolve correctly while its fallback has
// stayed behind. Verify both against the actual displacement, preserving
// any original offset. Check hidden labels and normalized route legs too.
export function anchorsFollow(
  before: SchematicDocument,
  after: SchematicDocument,
  resolver: SymbolResolver,
  stopped?: () => boolean,
) {
  if (before.annotations.length !== after.annotations.length || stopped?.())
    return false;
  let oldPaths: ReturnType<typeof resolveDocumentRoutingGeometry> | undefined;
  let newPaths: ReturnType<typeof resolveDocumentRoutingGeometry> | undefined;
  for (const [i, label] of before.annotations.entries()) {
    const { anchor } = label;
    if (stopped?.()) return false;
    let expected = label;
    if (anchor.kind !== "free") {
      if (anchor.kind === "route") {
        oldPaths ??= resolveDocumentRoutingGeometry(before, resolver);
        if (stopped?.()) return false;
        newPaths ??= resolveDocumentRoutingGeometry(after, resolver);
        if (stopped?.()) return false;
      }
      const a = resolveVisualAnchor(before, resolver, anchor, oldPaths);
      if (stopped?.()) return false;
      const b = resolveVisualAnchor(after, resolver, anchor, newPaths);
      if (stopped?.() || !a.resolved || !b.resolved) return false;
      const p = anchor.fallbackPosition;
      const fallbackPosition = integerPoint({
        x: p.x + (b.position.x - a.position.x),
        y: p.y + (b.position.y - a.position.y),
      });
      expected = { ...label, anchor: { ...anchor, fallbackPosition } };
    }
    if (!equalJsonValue(expected, after.annotations[i])) return false;
  }
  return true;
}

// Every vertex, leg identity and label must have followed the same map.
// Reject incomplete sources, moved splits and any different normalization.
function followsCuts(
  doc: SchematicDocument,
  after: SchematicDocument,
  resolver: SymbolResolver,
  plan: NonNullable<ReturnType<typeof planCuts>>,
  stopped: () => boolean,
) {
  const { move, paths, labels } = plan;
  if (
    !equalJsonValue(
      after.instances,
      doc.instances.map((i) => ({
        ...i,
        placement: i.placement && {
          ...i.placement,
          position: move(i.placement.position),
        },
      })),
    ) ||
    stopped() ||
    !equalJsonValue(
      after.junctions,
      doc.junctions.map((j) => ({ ...j, position: move(j.position) })),
    ) ||
    stopped() ||
    !equalJsonValue(
      after.routes,
      doc.routes.map((w) => translateRoute(w, move)),
    ) ||
    !anchorsFollow(doc, after, resolver, stopped)
  )
    return false;
  for (const w of after.routes) {
    if (stopped()) return false;
    const points = paths.get(w.id);
    if (
      !points ||
      !equalJsonValue(
        plannedGeometry(after, resolver, w)?.centerline,
        points.map(move),
      )
    )
      return false;
  }
  if (labels) {
    if (stopped()) return false;
    const next = createLabelClearanceContext(after, resolver);
    if (stopped()) return false;
    if (next.visible.length !== labels.visible.length) return false;
    for (const [i, label] of labels.visible.entries()) {
      if (stopped()) return false;
      const a = labels.measure(label).inkBounds;
      if (stopped()) return false;
      const seat = next.visible[i];
      if (seat?.id !== label.id) return false;
      const b = next.measure(seat).inkBounds;
      if (stopped()) return false;
      const p = move(a);
      if (
        Math.abs(p.x - b.x) > 1e-6 ||
        Math.abs(p.y - b.y) > 1e-6 ||
        Math.abs(a.width - b.width) > 1e-6 ||
        Math.abs(a.height - b.height) > 1e-6
      )
        return false;
    }
  }
  return true;
}

// R2 restores some source object labels before the first placement.
// Their fallbacks still describe the input, even when later copies of
// the same labels have to follow the finished drawing.
export function cleanupLength(edits: readonly SchematicEdit[]) {
  const first = edits.findIndex(
    (e) =>
      e.kind === "move_instance" ||
      e.kind === "place_instance" ||
      e.kind === "mirror_instance" ||
      e.kind === "rotate_instance" ||
      e.kind === "set_route_path" ||
      e.kind === "add_junction" ||
      e.kind === "move_junction",
  );
  return first < 0 ? edits.length : first;
}

// Both channel cuts and compensated slides translate the whole plan.
export function canCompact(drawing: Drawing) {
  return (
    !drawing.final.drafting?.objects.length && canTranslateChannels(drawing)
  );
}
export function canTranslateChannels({ result, final }: Drawing) {
  return !(
    !result.edits.length ||
    result.diagnostics.some((d) => d.severity === "error") ||
    final.constraints.length ||
    final.inductorCouplings?.length ||
    final.noConnects.length ||
    !final.routes.length ||
    final.instances.length > 512 ||
    final.junctions.length > 512 ||
    final.routes.length > 512 ||
    final.instances.some((i) => !i.placement) ||
    final.annotations.some((a) => a.locked) ||
    final.routes.some(
      (w) =>
        w.members ||
        w.styleOverride ||
        w.documentStyle ||
        w.legs.some((l) => l.mode === "locked"),
    )
  );
}

export function closeChannels(
  source: SchematicDocument,
  resolver: SymbolResolver,
  drawing: Drawing,
  stopped: () => boolean,
  gateSource: SchematicDocument,
  checkPorts?: PortCheck,
  acceptReplay?: ReplayCheck,
) {
  if (stopped() || source.layoutGroups.length || !canCompact(drawing))
    return drawing;
  const plan = planCuts(drawing, resolver, stopped);
  if (!plan || stopped()) return drawing;
  return applyChannelMove(
    source,
    resolver,
    drawing,
    stopped,
    gateSource,
    plan,
    checkPorts,
    undefined,
    acceptReplay,
  );
}

export function applyChannelMove(
  source: SchematicDocument,
  resolver: SymbolResolver,
  drawing: Drawing,
  stopped: () => boolean,
  gateSource: SchematicDocument,
  plan: NonNullable<ReturnType<typeof planCuts>>,
  checkPorts?: PortCheck,
  drafting?: {
    edits: SchematicEdit[];
    matches: (after: SchematicDocument) => boolean;
  },
  acceptReplay?: ReplayCheck,
) {
  const { result, final } = drawing;
  if (stopped()) return drawing;
  const edits = translatePlan(result.edits, plan.move);
  if (drafting) {
    if (
      edits.length + drafting.edits.length >
      MAX_SCHEMATIC_EDITS_PER_TRANSACTION
    )
      return drawing;
    edits.push(...drafting.edits);
  }
  if (stopped()) return drawing;
  const tx = replayEdits(source, resolver, edits);
  if (stopped() || !tx.ok || tx.document === source) return drawing;
  if (acceptReplay && !acceptReplay(tx.document)) return drawing;
  const after = freezeSnapshot(tx.document);
  if (
    stopped() ||
    !followsCuts(final, after, resolver, plan, stopped) ||
    stopped() ||
    (drafting && !drafting.matches(after)) ||
    stopped()
  )
    return drawing;
  const before = auditWithPairs(final, resolver, undefined, stopped);
  if (!before || stopped() || before.problems.length) return drawing;
  const audit = auditWithPairs(after, resolver, undefined, stopped);
  if (
    !audit ||
    stopped() ||
    audit.problems.length ||
    audit.bends > before.bends ||
    audit.crossings > before.crossings ||
    audit.crossingPairs > before.crossingPairs ||
    audit.wireLength >= before.wireLength ||
    !checkedDrawing(final, after, gateSource, resolver, stopped, "R183") ||
    stopped() ||
    (checkPorts && !checkPorts(final, after)) ||
    stopped()
  )
    return drawing;
  copyRuleEdits(result.edits, edits);
  return {
    result: withDraftingTranslation(
      { ...result, edits },
      draftingTranslation(result),
    ),
    final: after,
  };
}
