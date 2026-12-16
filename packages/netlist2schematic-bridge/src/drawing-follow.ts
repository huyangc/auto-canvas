import {
  boxesIntersect,
  draftingBounds,
  followNetLabels,
} from "@icm/auto-layout";
import {
  MAX_SCHEMATIC_EDITS_PER_TRANSACTION,
  previewPlannerTransaction,
  type SchematicEdit,
} from "@icm/edit-engine";
import {
  endpointKey,
  pointOnSegment,
  resolveVisualAnchor,
  visibleInstanceBounds,
  type ResolvedRouteSegment,
} from "@icm/derived";
import {
  routeEndpoints,
  type Rect,
  type RouteBranch,
  type SchematicDocument,
} from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { annotationClearance } from "./annotation-clearance.js";
import { annotationFollow, drawnGeometry } from "./annotation-follow.js";
import { formalLabelEdits } from "./formal-labels.js";
import {
  draftingFollow,
  outsideDraftingFrame,
  standaloneMarkerFollow,
} from "./drafting-follow.js";
import type { NativePlan } from "./native-plan.js";

/** One annotation (and any duplicate), rigid group of ink, or standalone marker. */
export interface FollowChange {
  ids: string[];
  edits: SchematicEdit[];
  fallback?: SchematicEdit[];
  warning?: string;
}

export interface DrawingWarning {
  objectId: string;
  message: string;
}

const moveVerificationWarning =
  "Algorithm B kept the previous position because the move exceeded the edit budget or failed verification.";

function geometryAnnotations(source: SchematicDocument) {
  const junctions = new Set(source.junctions.map((j) => j.id));
  return source.annotations.filter(
    (a) =>
      a.anchor.kind === "route" ||
      (a.anchor.kind === "object" && junctions.has(a.anchor.objectId)),
  );
}

function markerInkOverlaps(
  document: SchematicDocument,
  resolver: SymbolResolver,
  plan: NativePlan,
) {
  const markers = plan.leftoverMarkers;
  if (
    !markers?.length ||
    !(document.drafting?.objects.length || document.annotations.length)
  )
    return [];
  const ids = new Set(markers.map(({ marker }) => marker.instanceId));
  const terminals = new Set(markers.map(({ marker }) => endpointKey(marker)));
  const bodies = visibleInstanceBounds(document, resolver).filter((b) =>
    ids.has(b.id),
  );
  const endsAtMarker = (route: RouteBranch) =>
    routeEndpoints(route).some((end) => terminals.has(endpointKey(end)));
  // A junction on an accepted lead splits it during replay. Interior and
  // host-side pieces then have no marker endpoint. Recover them from the
  // path the edit drew, and measure the ink on the final, normalized routes.
  const drawn = drawnGeometry(
    document,
    resolver,
    plan.edits.filter(
      (edit) => edit.kind !== "set_route_path" || endsAtMarker(edit.route),
    ),
  );
  const leadSegments = [...drawn.routes.values()].flatMap(
    (route) => route.segments,
  );
  const onLead = (segment: ResolvedRouteSegment) =>
    leadSegments.some(
      ({ from, to }) =>
        pointOnSegment(segment.from, from, to) &&
        pointOnSegment(segment.to, from, to),
    );
  const ink = annotationClearance(document, resolver);
  const leads = new Set(
    document.routes
      .filter(
        (route) =>
          endsAtMarker(route) ||
          ink.routing.routes.get(route.id)?.segments.every(onLead),
      )
      .map((route) => route.id),
  );
  const overlaps = (bounds: Rect, shaft?: string) =>
    bodies.some((body) => boxesIntersect(body.bounds, bounds)) ||
    (leads.size > 0 &&
      ink.wireInkAt(bounds).some((id) => leads.has(id) && id !== shaft));
  return [
    ...draftingBounds(document, resolver).filter((item) =>
      overlaps(item.bounds),
    ),
    ...document.annotations.filter(
      (label) =>
        ink.visibleIds.has(label.id) &&
        ink
          .inkBounds(label)
          .some(({ bounds, shaft }) => overlaps(bounds, shaft)),
    ),
  ].map((item) => item.id);
}

/** A missing authored object is always an error. A placement limitation must
 * have its own diagnostic in both the published file and the editor result. */
export function verifyDrawingFollow(
  source: SchematicDocument,
  saved: SchematicDocument,
  resolver: SymbolResolver,
  plan: NativePlan,
  warnings: DrawingWarning[],
) {
  const warned = new Set(warnings.map((w) => w.objectId));
  const removed = new Set(
    plan.edits.flatMap((e) =>
      e.kind === "remove_schematic_annotation" ? [e.annotationId] : [],
    ),
  );
  for (const original of geometryAnnotations(source)) {
    if (removed.has(original.id) && original.id.startsWith("n2s-label-"))
      continue;
    const actual = saved.annotations.find((a) => a.id === original.id);
    if (
      !actual ||
      (actual.anchor.kind === "free"
        ? !warned.has(original.id)
        : !resolveVisualAnchor(saved, resolver, actual.anchor).resolved)
    )
      throw new Error("NATIVE_ANNOTATION_LOST_ANCHOR: " + original.id);
  }
  const savedInk = new Set(saved.drafting?.objects.map((o) => o.id));
  for (const obj of source.drafting?.objects ?? [])
    if (
      !savedInk.has(obj.id) &&
      !(obj.kind === "arrow" && /^n2s-supply-ink-[0-9a-f]{18}$/u.test(obj.id))
    )
      throw new Error("NATIVE_DRAFTING_OBJECT_MISSING: " + obj.id);
  for (const id of outsideDraftingFrame(source, saved, resolver))
    if (!warned.has(id))
      throw new Error("NATIVE_DRAFTING_OUTSIDE_FRAME: " + id);
}

export function followDrawing(
  source: SchematicDocument,
  seated: SchematicDocument,
  resolver: SymbolResolver,
  plan: NativePlan,
  reservedEdits: number,
  verifiedReplay: (extra: SchematicEdit[]) => SchematicDocument,
) {
  let current = seated;
  const accepted: SchematicEdit[] = [];
  const warnings = new Map<string, string>();
  function accept(edits: SchematicEdit[]) {
    if (!edits.length) return true;
    if (
      plan.edits.length + reservedEdits + accepted.length + edits.length >
      MAX_SCHEMATIC_EDITS_PER_TRANSACTION
    )
      return false;
    try {
      current = verifiedReplay([...accepted, ...edits]);
    } catch {
      // The exact edit transaction and the publication checks both have to
      // succeed. Isolate a rejected move before trying its pure displacement.
      return false;
    }
    accepted.push(...edits);
    return true;
  }
  function apply(changes: FollowChange[]) {
    const together = accept(changes.flatMap((c) => c.edits));
    for (const change of changes) {
      let reason = change.warning;
      if (!together && !accept(change.edits)) {
        const displaced = change.fallback?.length && accept(change.fallback);
        reason = displaced
          ? "Algorithm B kept the owner displacement because the proposed seat failed verification."
          : moveVerificationWarning;
      }
      if (reason) for (const id of change.ids) warnings.set(id, reason);
    }
  }
  function followFreeLabels(free: Set<string>) {
    const edits = [...plan.edits, ...accepted];
    const result = followNetLabels(
      source,
      resolver,
      { edits, groups: [], diagnostics: [] },
      {},
    );
    const proposals = result.edits
      .slice(edits.length)
      .filter((e) => e.kind === "upsert_schematic_annotation");
    const freeProposals = proposals.filter((e) => free.has(e.annotation.id));
    if (!freeProposals.length) return;

    // A writes route anchors against the pre-normalization legs. Measure the
    // settled annotations from the same transaction that produced its seats.
    const preview = previewPlannerTransaction(
      source,
      {
        transactionId: plan.transactionId,
        expectedRevision: source.revision,
        documentId: source.id,
        actor: { kind: "agent", id: "netlist2schematic" },
        dryRun: true,
        edits: result.edits,
      },
      { symbolResolver: resolver },
    );
    const seats = new Map(
      preview.ok ? preview.document.annotations.map((a) => [a.id, a]) : [],
    );
    const obstacles = new Set([
      ...free,
      ...proposals.map((e) => e.annotation.id),
      ...current.annotations
        .filter((a) => a.kind === "route-marker")
        .map((a) => a.id),
    ]);
    function placeLabels(
      candidates: typeof freeProposals,
      verifyEach: boolean,
    ) {
      const clearance = annotationClearance(current, resolver);
      const clear: typeof candidates = [];
      for (const edit of candidates) {
        const id = edit.annotation.id;
        const seat = seats.get(id);
        if (!seat) {
          warnings.set(id, moveVerificationWarning);
          continue;
        }
        const box = clearance.measure(seat).inkBounds;
        if (
          clearance.dotsAt(box).length ||
          clearance.conflictsAt(box, id).some((hit) => obstacles.has(hit))
        ) {
          warnings.set(
            id,
            "The label kept its previous position because the proposed seat overlaps another annotation or a junction dot.",
          );
        } else if (verifyEach && !accept([edit])) {
          warnings.set(id, moveVerificationWarning);
        } else {
          clearance.accept(seat);
          clear.push(edit);
        }
      }
      return clear;
    }
    const clear = placeLabels(freeProposals, false);
    // A failed batch leaves every old seat occupied. During isolation only
    // a verified move frees its seat for the next label.
    if (!accept(clear)) placeLabels(clear, true);
  }
  apply(standaloneMarkerFollow(source, current, resolver, plan));
  apply(
    annotationFollow(
      source,
      current,
      resolver,
      accepted.length ? { ...plan, edits: [...plan.edits, ...accepted] } : plan,
    ),
  );
  // Drawings outside this follow pass keep their original published bytes.
  if (source.drafting?.objects.length || geometryAnnotations(source).length) {
    const free = new Set(
      source.annotations
        .filter(
          (a) =>
            a.anchor.kind === "free" &&
            (a.kind === "net-label" || a.kind === "power-label"),
        )
        .map((a) => a.id),
    );
    if (free.size) followFreeLabels(free);
  }
  apply(draftingFollow(source, current, resolver));
  apply(formalLabelEdits(source, current, resolver, plan));
  // Even a strict seat may meet a stroke. Measure the final ink once all
  // accepted moves and fallbacks have been replayed, including zero-edit seats.
  for (const id of markerInkOverlaps(current, resolver, plan)) {
    const overlap =
      "This object's clearance bounds overlap a seated marker or its lead.";
    const previous = warnings.get(id);
    warnings.set(id, previous ? previous + " " + overlap : overlap);
  }
  for (const id of outsideDraftingFrame(source, current, resolver))
    if (!warnings.has(id))
      warnings.set(id, "The object extends outside the new circuit frame.");
  return {
    document: current,
    edits: accepted,
    warnings: [...warnings].map(([objectId, message]) => ({
      objectId,
      message,
    })),
  };
}
