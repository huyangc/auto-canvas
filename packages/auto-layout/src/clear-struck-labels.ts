import {
  deriveElectricalTopologyProjection,
  NET_LABEL_INK_ABOVE_WIRE,
  resolveDocumentStyleProfile,
  resolveRouteAttachment,
  visibleInstanceBounds,
} from "@icm/derived";
import { MAX_SCHEMATIC_EDITS_PER_TRANSACTION } from "@icm/edit-engine";
import {
  equalJsonValue,
  freezeSnapshot,
  type Annotation,
  type Rect,
  type Point,
  type SchematicDocument,
} from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import {
  draftingTranslation,
  withDraftingTranslation,
} from "./drafting-search.js";
import { checkedDrawing } from "./drawing-guards.js";
import {
  CAPTION_TIE,
  captionGuides,
  captionMargin,
  gap,
  separated,
  wiresAtInk,
} from "./drawing-labels.js";
import { integerPoint } from "./geometry.js";
import { createLabelOwnership } from "./label-ownership.js";
import { drawnSeatWriter, pieceOf, terminalsOf } from "./net-label-seat.js";
import { compareIds } from "./recognize.js";
import { replayEdits } from "./transaction.js";
import type { AutoLayoutResult } from "./types.js";

type Ownership = ReturnType<typeof createLabelOwnership>;

// Within four grid steps, try the closest integer offsets first and
// favour lifting text off its wire over sliding it along the conductor.
function offsets(grid: number) {
  const result: Point[] = [];
  const step = Math.max(1, Math.floor(grid / 4));
  const radius = Math.floor((4 * grid) / step);
  for (let i = -radius; i <= radius; i++)
    for (let j = -radius; j <= radius; j++) {
      if ((i || j) && Math.hypot(i, j) * step <= 4 * grid)
        result.push({ x: i * step, y: j * step });
    }
  const squared = ({ x, y }: Point) => x * x + y * y;
  return result.sort(
    (a, b) => squared(a) - squared(b) || Math.abs(a.x) - Math.abs(b.x),
  );
}

// Sweep the four sides using the rendered size of both the caption and
// its owner. Include positions where the text extends past a corner.
function* beside(ink: Rect, body: Rect, grid: number) {
  const offsets: Point[] = [];
  if (body.width || body.height) {
    // Include the perpendicular projection of the current name.
    // Neither the grid sample nor a point along a symbol edge
    // necessarily lands on the existing text column or baseline.
    offsets.push({ x: 0, y: 0 });
    const span = Math.max(body.width + ink.width, body.height + ink.height);
    const steps = Math.min(32, Math.max(4, Math.ceil((3 * span) / grid)));
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      offsets.push({
        x:
          body.x -
          ink.width -
          grid +
          (body.width + ink.width + 2 * grid) * t -
          ink.x,
        y:
          body.y -
          ink.height -
          grid +
          (body.height + ink.height + 2 * grid) * t -
          ink.y,
      });
    }
  }
  for (const t of [0.5, 0, 1])
    offsets.push({
      x: body.x + t * (body.width - ink.width) - ink.x,
      y: body.y + t * (body.height - ink.height) - ink.y,
    });
  for (const gap of [grid / 5, grid / 3, 0.6 * grid, grid, 1.4 * grid]) {
    for (const { x, y } of offsets) {
      yield { x, y: body.y - gap - ink.height - ink.y };
      yield { x, y: body.y + body.height + gap - ink.y };
      yield { x: body.x + body.width + gap - ink.x, y };
      yield { x: body.x - gap - ink.width - ink.x, y };
    }
  }
}

// R15a may have no reproducible route attachment (for example a
// normalized split), or the free text may have a non-standard rotation.
// Fit the measured ink beside points of its Base Net without re-binding.
function* conductorPoints(
  a: Annotation,
  owner: Ownership,
  stopped: () => boolean,
) {
  const net = owner.netOf(a);
  if (!net) return;
  const { context: ctx, grid } = owner;
  const bounds = ctx.measure(a).inkBounds;
  if (stopped()) return;
  const pins = owner.ownPins(net, bounds);
  if (stopped()) return;
  for (const pin of pins) {
    if (stopped()) return;
    yield pin.point;
  }
  if (stopped()) return;
  for (const route of ctx.routing.routes.values()) {
    if (stopped()) return;
    if (route.netId !== net) continue;
    for (const { from, to } of route.segments) {
      const dx = to.x - from.x,
        dy = to.y - from.y;
      const count = Math.min(
        25,
        Math.max(2, Math.ceil(Math.hypot(dx, dy) / grid)),
      );
      for (let i = 1; i < count; i++)
        yield { x: from.x + (dx * i) / count, y: from.y + (dy * i) / count };
    }
  }
}

function* neighbours(
  a: Annotation,
  owner: Ownership,
  local: readonly Point[],
  repair: boolean,
  turned: boolean,
  stopped: () => boolean,
  body?: Rect,
): Generator<Annotation> {
  // Rotation changes the ink without needing to reproject the anchor.
  if (turned) yield a;
  if (stopped()) return;
  const anchor = a.anchor;
  const { context: ctx, grid } = owner;
  if (anchor.kind === "route") {
    const route = ctx.routing.routes.get(anchor.routeId);
    const leg = route?.segments.find((s) => s.address.legId === anchor.legId);
    if (!route || !leg) return;
    const length = Math.hypot(leg.to.x - leg.from.x, leg.to.y - leg.from.y);
    if (!length) return;
    for (const { x, y } of local) {
      // Project once in page units, as the transaction does when
      // rejoining a leg. Summing two fractions can change the last bit.
      const t = (anchor.t * length + x) / length,
        normalOffset = anchor.normalOffset + y;
      if (t <= 0 || t >= 1 || Math.abs(normalOffset) > 2 * grid) continue;
      const next = { ...anchor, t, normalOffset };
      const point = resolveRouteAttachment(route, next)?.labelPoint;
      if (point)
        yield {
          ...a,
          anchor: { ...next, fallbackPosition: integerPoint(point) },
        };
    }
  } else if (anchor.kind === "object") {
    const { position, inkBounds } = ctx.measure(a);
    const shifts = [...local];
    if (body && a.kind !== "power-label")
      shifts.push(...beside(inkBounds, body, grid));
    for (const { x, y } of shifts)
      yield {
        ...a,
        anchor: {
          ...anchor,
          localOffset: integerPoint({
            x: anchor.localOffset.x + x,
            y: anchor.localOffset.y + y,
          }),
          fallbackPosition: integerPoint({
            x: position.x + x,
            y: position.y + y,
          }),
        },
      };
  } else if (anchor.kind === "free") {
    const shifts = [...local];
    if (repair) {
      const box = ctx.measure(a).inkBounds;
      let points = 128;
      if (stopped()) return;
      for (const point of conductorPoints(a, owner, stopped)) {
        if (stopped()) return;
        if (points-- <= 0) break;
        shifts.push(...beside(box, { ...point, width: 0, height: 0 }, grid));
      }
    }
    for (const { x, y } of shifts)
      yield {
        ...a,
        anchor: {
          ...anchor,
          position: integerPoint({
            x: anchor.position.x + x,
            y: anchor.position.y + y,
          }),
        },
      };
  }
}

function sameInk(a: Rect, b: Rect, remapped: boolean) {
  if (!remapped) return equalJsonValue(a, b);
  return (["x", "y", "width", "height"] as const).every(
    (k) => Math.abs(a[k] - b[k]) <= 1e-7,
  );
}

// Moving text must not move a conductor or reassign its name to another
// physical piece of a split Net. Compare the normalized replay to the exact
// ink and anchor judged in the clearance context.
export function clearStruckLabels(
  source: SchematicDocument,
  resolver: SymbolResolver,
  drawing: { result: AutoLayoutResult; final: SchematicDocument },
  stopped: () => boolean,
  gateSource: SchematicDocument,
  reserved: number,
) {
  const { result, final } = drawing;
  const limit =
    MAX_SCHEMATIC_EDITS_PER_TRANSACTION - reserved - result.edits.length;
  if (
    stopped() ||
    limit <= 0 ||
    !result.edits.length ||
    !final.annotations.length ||
    result.diagnostics.some((d) => d.severity === "error")
  )
    return drawing;
  const held = new Set(
    [...source.layoutGroups, ...source.constraints].flatMap((g) => g.objectIds),
  );
  const owner = createLabelOwnership(final, resolver, undefined, stopped);
  if (!owner || stopped()) return drawing;
  const ctx = owner.context;
  // A locked companion or a visible name/value group must keep its shared seat.
  const rows = new Map<string, number>();
  const visibleIds = new Set(ctx.visible.map((a) => a.id));
  for (const annotation of final.annotations)
    if (
      annotation.anchor.kind === "object" &&
      (visibleIds.has(annotation.id) || annotation.locked)
    )
      rows.set(
        annotation.anchor.objectId,
        (rows.get(annotation.anchor.objectId) ?? 0) + 1,
      );
  const strokes = wiresAtInk(ctx, stopped);
  const eligible = ctx.visible
    .filter(
      (a) =>
        !a.locked &&
        !held.has(a.id) &&
        (a.anchor.kind === "object"
          ? (a.kind === "instance-label" ||
              a.kind === "instance-value" ||
              (a.kind === "power-label" && !owner.reads(a))) &&
            !held.has(a.anchor.objectId) &&
            rows.get(a.anchor.objectId) === 1
          : owner.reads(a)) &&
        !(
          a.binding?.kind === "net-name" &&
          (a.binding.memberEndpoint || a.binding.memberEndpoints)
        ),
    )
    .sort((a, b) => compareIds(a.id, b.id));
  if (!eligible.length || stopped()) return drawing;
  const boxes = visibleInstanceBounds(final, resolver);
  const owners = new Map(boxes.map((b) => [b.id, b]));
  const bounds = boxes.map((b) => b.bounds);
  const pending = eligible.flatMap((a) => {
    if (stopped()) return [];
    const body =
      a.anchor.kind === "object" ? owners.get(a.anchor.objectId) : undefined;
    if (a.anchor.kind === "object" && !body) return [];
    const box = ctx.measure(a).inkBounds;
    if (stopped()) return [];
    const strikes = ctx.findingsAt(a).struck;
    if (stopped()) return [];
    const struck = strikes.length > 0;
    const across = body ? separated(ctx, box, body.bounds) : false;
    if (stopped()) return [];
    const touching = strokes(box).length > 0;
    if (stopped()) return [];
    const directHit = touching || strikes.some((id) => owners.has(id));
    const captionOnly = !struck && !owner.flagAt(a) && !touching;
    if (stopped()) return [];
    const ambiguous =
      body && captionMargin(box, body.bounds, bounds) <= CAPTION_TIE;
    return !captionOnly || across || ambiguous
      ? [{ a, body, struck, touching, directHit, across, captionOnly }]
      : [];
  });
  // Keep the probe budget available for struck and orphaned labels
  // before moving other captions closer to their owners.
  pending.sort((a, b) => Number(a.captionOnly) - Number(b.captionOnly));
  if (!pending.length || stopped()) return drawing;
  const brokenGuides = captionGuides(final, ctx, stopped);
  if (!brokenGuides || stopped()) return drawing;
  const before = createLabelOwnership(gateSource, resolver, "source", stopped);
  if (!before || stopped()) return drawing;
  const topology = deriveElectricalTopologyProjection(final, resolver);
  if (stopped()) return drawing;
  const originalTopology = deriveElectricalTopologyProjection(
    gateSource,
    resolver,
  );
  if (stopped()) return drawing;
  const piece = (a: Annotation) =>
    pieceOf(final, resolver, topology, a, ctx.routing);
  const originals = new Map(gateSource.annotations.map((a) => [a.id, a]));
  const seats = new Map<string, Annotation>();
  const grid = final.presentation.grid;
  const local = offsets(grid);
  // The clearance diagnostic tests centrelines. Also keep the actual
  // stroke off the glyphs and prefer the usual net-label gap when it fits.
  const stroke = resolveDocumentStyleProfile(final.presentation).strokes.wire;
  const wirePenalty = (box: Rect) => {
    if (!strokes(box, Math.max(stroke, NET_LABEL_INK_ABOVE_WIRE)).length)
      return 0;
    if (stopped()) return Infinity;
    if (!strokes(box, stroke).length) return 2 * grid;
    if (stopped()) return Infinity;
    return strokes(box).length ? Infinity : 4 * grid;
  };
  let probes = 32768;
  for (const {
    a,
    body,
    struck,
    touching,
    directHit,
    across,
    captionOnly,
  } of pending.slice(0, 64)) {
    if (stopped()) return drawing;
    if (seats.size >= limit || probes <= 0) break;
    const original = originals.get(a.id);
    if (original && (original.locked || before.flagAt(original))) continue;
    if (stopped()) return drawing;
    const misread = owner.flagAt(a) !== undefined;
    if (stopped()) return drawing;
    // R15 leaves a freed power name at the nearest pin when its
    // replacement stub has no horizontal leg. Keep that attachment
    // unless the result actually misidentifies the named supply.
    if (
      !misread &&
      a.kind === "power-label" &&
      a.anchor.kind === "free" &&
      original &&
      original.anchor.kind !== "free"
    )
      continue;
    const repair = a.anchor.kind === "free" && misread;
    const shortLeg =
      a.anchor.kind === "route" && (struck || touching || misread);
    const current = body ? undefined : piece(a);
    if (stopped()) return drawing;
    if (!body && !current) continue;
    if (!body && original) {
      const named = pieceOf(
        gateSource,
        resolver,
        originalTopology,
        original,
        before.context.routing,
      );
      if (stopped()) return drawing;
      if (!named) continue;
      const terminals = terminalsOf(originalTopology, named, stopped);
      if (!terminals || stopped()) return drawing;
      if (
        !terminals.some(
          (pin) => topology.endpointToPhysicalComponent.get(pin) === current,
        )
      )
        continue;
    }
    if (stopped()) return drawing;
    const old = ctx.measure(a).inkBounds;
    if (stopped()) return drawing;
    let best: Annotation | undefined,
      cost = Infinity;
    // Captions on power markers stay local. A reference may cross
    // its own body but must stay adjacent and nearest to that body.
    // On a route the four-grid limit applies to the attachment,
    // not the corner of the ink box which can swing around it.
    const range =
      repair || shortLeg
        ? Infinity
        : body && a.kind !== "power-label"
          ? 2 * grid +
            Math.max(old.width, old.height) +
            Math.max(body.bounds.width, body.bounds.height)
          : body
            ? 2 * grid
            : 4 * grid;
    // A name between two symbols may fit only above or below the leg.
    // Exhaust horizontal seats before trying to turn a long name.
    const choices: Annotation[] = [a];
    if (
      (repair || shortLeg) &&
      original?.rotation === 0 &&
      a.kind === "net-label" &&
      a.rotation === 0 &&
      old.width > old.height
    ) {
      choices.push({ ...a, rotation: 270 });
      if (shortLeg)
        for (const alignment of ["start", "end"] as const)
          if (alignment !== a.alignment)
            choices.push({ ...a, rotation: 270, alignment });
    }
    for (const choice of choices) {
      if (stopped()) return drawing;
      if (best || probes <= 0) break;
      // Rank translations in the chosen orientation. Measuring from the
      // old corner would charge an in-place turn for the change of shape.
      const turned = choice.rotation !== a.rotation;
      const origin = turned ? ctx.measure(choice).inkBounds : old;
      if (stopped()) return drawing;
      for (const seat of neighbours(
        choice,
        owner,
        local,
        repair,
        turned,
        stopped,
        body?.bounds,
      )) {
        if (probes-- <= 0) break;
        if (stopped()) return drawing;
        // Translating an object caption leaves its ink shape unchanged.
        // Discard distant seats before laying out the rich text again.
        if (a.anchor.kind === "object" && seat.anchor.kind === "object") {
          const from = a.anchor.localOffset,
            to = seat.anchor.localOffset;
          if (
            Math.hypot(to.x - from.x, to.y - from.y) >
            Math.min(cost, range) + 1e-6
          )
            continue;
        }
        const box = ctx.measure(seat).inkBounds;
        const distance = Math.hypot(box.x - origin.x, box.y - origin.y);
        if (
          distance > range + 1e-6 ||
          distance >= cost ||
          stopped() ||
          !ctx.clearAt(seat, box) ||
          stopped() ||
          owner.flagAt(seat, box) ||
          stopped() ||
          (!body && piece(seat) !== current)
        )
          continue;
        if (stopped()) return drawing;
        // The owner's ink must remain the closest symbol, and within a
        // short reach unless the existing anchor was already more distant.
        const reach = body ? gap(box, body.bounds) : 0;
        const margin = body
          ? captionMargin(box, body.bounds, bounds)
          : Infinity;
        if (
          body &&
          (reach > Math.max(1.5 * grid, gap(old, body.bounds)) ||
            margin <= CAPTION_TIE ||
            (!directHit && margin < grid / 5))
        )
          continue;
        const broken = body ? brokenGuides(a, seat, body.bounds, old, box) : 0;
        if (captionOnly && broken) continue;
        if (stopped()) return drawing;
        const screened = body && separated(ctx, box, body.bounds);
        if (screened && (captionOnly || (!across && !directHit))) continue;
        if (stopped()) return drawing;
        const enclosed = body && ctx.enclosedAt(box);
        if (stopped()) return drawing;
        const pad = NET_LABEL_INK_ABOVE_WIRE / 2;
        const crowded =
          ctx.struckAt(
            {
              x: box.x - pad,
              y: box.y - pad,
              width: box.width + 2 * pad,
              height: box.height + 2 * pad,
            },
            a.id,
          ).length > 0;
        if (stopped()) return drawing;
        const nearbyLabels = ctx.labelsWithin(box, a.id, grid / 2).length;
        if (stopped()) return drawing;
        if (captionOnly && (enclosed || crowded || nearbyLabels)) continue;
        const score =
          distance +
          reach +
          wirePenalty(box) +
          grid *
            ((screened ? 12 : 0) +
              3 * broken +
              Number(!!enclosed) +
              5 * Number(margin < grid / 5) +
              Number(crowded) +
              2 * nearbyLabels);
        if (score < cost) {
          cost = score;
          best = seat;
        }
      }
    }
    if (stopped()) return drawing;
    if (best) {
      seats.set(a.id, best);
      ctx.accept(best);
    }
  }
  if (!seats.size || stopped()) return drawing;
  // The transaction sees each annotation before it joins the routes.
  // Translate the anchor to the drawn leg and verify the normalized seat below.
  const write = drawnSeatWriter(
    source,
    resolver,
    result.edits,
    final,
    ctx,
    stopped,
  );
  const edits = [...result.edits];
  const remapped = new Set<string>();
  for (const seat of seats.values()) {
    if (stopped()) return drawing;
    const annotation = write(seat);
    if (!annotation || stopped()) return drawing;
    if (annotation !== seat) remapped.add(seat.id);
    edits.push({ kind: "upsert_schematic_annotation", annotation });
  }
  if (stopped()) return drawing;
  const tx = replayEdits(source, resolver, edits);
  if (!tx.ok || stopped() || tx.document === source) return drawing;
  const after = freezeSnapshot(tx.document);
  if (
    !equalJsonValue(final.instances, after.instances) ||
    !equalJsonValue(final.junctions, after.junctions) ||
    !equalJsonValue(final.nets, after.nets) ||
    !equalJsonValue(final.connectivityEvidence, after.connectivityEvidence) ||
    !equalJsonValue(final.netlist, after.netlist) ||
    !equalJsonValue(final.routes, after.routes) ||
    !equalJsonValue(
      final.annotations.map((a, i) => {
        const seat = seats.get(a.id);
        if (!seat || !remapped.has(a.id)) return seat ?? a;
        // Joining a split leg projects the point back onto the final leg.
        // Only t can round. Compare all IDs, offsets and other fields exactly.
        const actual = after.annotations[i]?.anchor;
        if (
          seat.anchor.kind !== "route" ||
          actual?.kind !== "route" ||
          Math.abs(actual.t - seat.anchor.t) > 32 * Number.EPSILON
        )
          return seat;
        return { ...seat, anchor: { ...seat.anchor, t: actual.t } };
      }),
      after.annotations,
    )
  )
    return drawing;
  if (stopped()) return drawing;
  const replayed = createLabelOwnership(after, resolver, undefined, stopped);
  if (!replayed || stopped()) return drawing;
  const labels = replayed.context;
  const actual = deriveElectricalTopologyProjection(after, resolver);
  if (stopped()) return drawing;
  const wireHits = wiresAtInk(labels, stopped);
  for (const seat of seats.values()) {
    if (stopped()) return drawing;
    const at = labels.visible.find((a) => a.id === seat.id);
    if (!at || stopped() || !labels.clearAt(at) || stopped()) return drawing;
    const box = labels.measure(at).inkBounds;
    if (
      stopped() ||
      wireHits(box).length > 0 ||
      stopped() ||
      replayed.flagAt(at) ||
      stopped()
    )
      return drawing;
    if (at.anchor.kind !== "object") {
      const actualPiece = pieceOf(after, resolver, actual, at, labels.routing);
      if (stopped() || actualPiece !== piece(seat) || stopped()) return drawing;
    }
    const expected = ctx.measure(seat).inkBounds;
    if (stopped() || !sameInk(expected, box, remapped.has(seat.id)))
      return drawing;
  }
  if (!checkedDrawing(final, after, gateSource, resolver, stopped, "R184"))
    return drawing;
  return {
    result: withDraftingTranslation(
      { ...result, edits },
      draftingTranslation(result),
    ),
    final: after,
  };
}
