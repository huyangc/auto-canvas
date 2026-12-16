import {
  createLabelClearanceContext,
  objectStyleProfile,
  portLabelCandidates,
  resolveDocumentStyleProfile,
  type InstanceLabelPlacement,
} from "@icm/derived";
import {
  MAX_SCHEMATIC_EDITS_PER_TRANSACTION,
  type SchematicEdit,
} from "@icm/edit-engine";
import type { Annotation, SchematicDocument } from "@icm/model";
import { resolveInstanceSymbol, type SymbolResolver } from "@icm/symbols";
import { integerPoint } from "../geometry.js";
import { createLabelOwnership } from "../label-ownership.js";
import { uprightLabelRotationV2 } from "./energy-envelope.js";
import { preview } from "../transaction.js";
import type { AutoLayoutResult } from "../types.js";

/** Keep labels clear and repair newly introduced object-label ownership flags. */
export function repairObjectNetLabelOwnershipV2(
  presentedSource: SchematicDocument,
  source: SchematicDocument,
  resolver: SymbolResolver,
  result: AutoLayoutResult,
  stubNets: ReadonlySet<string>,
  stopped?: () => boolean,
): AutoLayoutResult {
  // A partial nearest-feature read can otherwise look like a clear label.
  let interrupted = false;
  const stop = stopped && (() => (interrupted ||= stopped()));
  if (stop?.()) return result;
  const replayed = preview(source, resolver, result.edits);
  if (!replayed.ok || stop?.() || !replayed.document.annotations.length)
    return result;
  const beforeOwnership = createLabelOwnership(
    presentedSource,
    resolver,
    "source",
    stop,
  );
  if (!beforeOwnership || stop?.()) return result;
  const ctx = createLabelClearanceContext(replayed.document, resolver);
  if (stop?.()) return result;
  const afterOwnership = createLabelOwnership(
    replayed.document,
    resolver,
    ctx,
    stop,
  );
  if (!afterOwnership || stop?.()) return result;
  const profile = resolveDocumentStyleProfile(replayed.document.presentation);
  const grid = replayed.document.presentation.grid;
  const repairEdits: SchematicEdit[] = [];
  const struck = (a: Annotation) => {
    const bounds = ctx.measure(a).inkBounds;
    return !stop?.() && ctx.struckAt(bounds, a.id).length > 0;
  };

  const visibleIds = new Set(ctx.visible.map((a) => a.id));
  const locked = new Set(
    [...replayed.document.layoutGroups, ...replayed.document.constraints]
      .filter((owner) => owner.locked)
      .flatMap((owner) => owner.objectIds),
  );
  for (const original of replayed.document.annotations) {
    if (stop?.()) return result;
    if (original.locked || locked.has(original.id)) continue;
    const rotation = uprightLabelRotationV2(original);
    const a = rotation === undefined ? original : { ...original, rotation };
    if (
      a.kind === "power-label" &&
      a.anchor.kind === "free" &&
      a.netId &&
      stubNets.has(a.netId) &&
      visibleIds.has(a.id) &&
      !locked.has(a.id) &&
      struck(a)
    ) {
      // The stub retains the label's Net. Move its text away from the
      // conducting lead, within one grid step of the existing seat.
      if (stop?.()) return result;
      const { position } = a.anchor;
      const candidate = [-grid, grid]
        .map((offset): Annotation => ({
          ...a,
          anchor: {
            kind: "free",
            position: integerPoint({ x: position.x, y: position.y + offset }),
          },
        }))
        .find((seat) => !stop?.() && ctx.clearAt(seat));
      if (stop?.()) return result;
      if (candidate) {
        repairEdits.push({
          kind: "upsert_schematic_annotation",
          annotation: candidate,
        });
        ctx.accept(candidate);
        continue;
      }
    }
    if (stop?.()) return result;
    const objectId = a.anchor.kind === "object" ? a.anchor.objectId : undefined;
    const inst =
      objectId !== undefined
        ? replayed.document.instances.find((i) => i.id === objectId)
        : undefined;
    const port =
      inst !== undefined && ["port", "port-filled"].includes(inst.symbolId);
    const visible = visibleIds.has(a.id);
    const blockedPort =
      visible &&
      port &&
      !locked.has(inst.id) &&
      (rotation !== undefined || !ctx.clearAt(a));
    if (stop?.()) return result;
    const reseat =
      blockedPort ||
      (visible &&
        a.kind === "net-label" &&
        inst !== undefined &&
        afterOwnership.flagAt(a));
    if (stop?.()) return result;
    if (!reseat || !inst?.placement) {
      if (a !== original)
        repairEdits.push({
          kind: "upsert_schematic_annotation",
          annotation: a,
        });
      continue;
    }

    const beforeAnn = presentedSource.annotations.find((x) => x.id === a.id);
    if (
      !port &&
      rotation === undefined &&
      beforeAnn &&
      beforeOwnership.flagAt(beforeAnn)
    )
      continue;
    if (stop?.()) return result;
    const resolved = resolveInstanceSymbol(resolver, inst);
    if (!resolved) {
      if (a !== original)
        repairEdits.push({
          kind: "upsert_schematic_annotation",
          annotation: a,
        });
      continue;
    }
    const origin = inst.placement.position;
    const portSlots = port
      ? portLabelCandidates(
          inst,
          resolved,
          objectStyleProfile(profile, inst),
          grid,
        )
      : [];
    const rawSlots: InstanceLabelPlacement[] = [
      ...portSlots,
      ...[1, 2, 3].flatMap((step) =>
        portSlots.flatMap((slot) =>
          [-1, 1].map((sign) => ({
            ...slot,
            position: {
              x: slot.position.x,
              y: slot.position.y + sign * step * grid,
            },
          })),
        ),
      ),
      ...[
        [-5, -12],
        [5, -12],
        [0, -12],
        [-5, 12],
        [5, 12],
        [0, 12],
      ].map(([dx, dy]) => ({
        position: { x: origin.x + dx!, y: origin.y + dy! },
        alignment: "middle" as const,
      })),
    ];
    let chosen: Annotation | undefined;
    for (const allowStruck of port ? [false] : [false, true]) {
      for (const p of rawSlots) {
        if (stop?.()) return result;
        const cand: Annotation = {
          ...a,
          alignment: p.alignment,
          anchor: {
            kind: "object",
            objectId: inst.id,
            localOffset: integerPoint({
              x: p.position.x - origin.x,
              y: p.position.y - origin.y,
            }),
            fallbackPosition: integerPoint(p.position),
          },
        };
        const box = ctx.measure(cand).inkBounds;
        if (stop?.()) return result;
        if (afterOwnership.flagAt(cand, box)) continue;
        if (stop?.()) return result;
        if (port) {
          if (!ctx.clearAt(cand, box)) continue;
        } else {
          const findings = ctx.findingsAt(cand, box, new Set([a.id]));
          if (
            findings.overlapped.length ||
            (!allowStruck && findings.struck.length)
          )
            continue;
        }
        chosen = cand;
        break;
      }
      if (chosen) break;
    }
    if (stop?.()) return result;
    chosen ??= a !== original && (!port || ctx.clearAt(a)) ? a : undefined;
    if (stop?.()) return result;
    if (!chosen) continue;
    repairEdits.push({
      kind: "upsert_schematic_annotation",
      annotation: chosen,
    });
    ctx.accept(chosen);
  }
  if (
    stop?.() ||
    !repairEdits.length ||
    result.edits.length + repairEdits.length >
      MAX_SCHEMATIC_EDITS_PER_TRANSACTION
  ) {
    return result;
  }
  const checked = preview(source, resolver, [...result.edits, ...repairEdits]);
  return checked.ok && !stop?.()
    ? { ...result, edits: [...result.edits, ...repairEdits] }
    : result;
}
