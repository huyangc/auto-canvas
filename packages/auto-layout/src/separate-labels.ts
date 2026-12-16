import { runRule, retainedRule } from "./rule-trace.js";
import { cellPortLabelSeats } from "./cell-port-plan.js";
import { createLabelClearanceContext } from "@icm/derived";
import {
  MAX_SCHEMATIC_EDITS_PER_TRANSACTION,
  type SchematicEdit,
} from "@icm/edit-engine";
import type { Annotation, SchematicDocument } from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { preview } from "./transaction.js";
import type { AutoLayoutOptions, AutoLayoutResult } from "./types.js";
import { refinementMetrics, routedScore } from "./refine.js";
import { emptyChoices } from "./layout-choices.js";
import { integerPoint } from "./geometry.js";

/** Resolve residual collisions on the finished drawing. Two labels sharing an
 * owner may require different seats, including a supply name beside a reference. */
export function separateLabels(
  document: SchematicDocument,
  resolver: SymbolResolver,
  result: AutoLayoutResult,
  options: AutoLayoutOptions & { plannedCellPorts?: ReadonlySet<string> },
  separateRunOns = false,
  clearWires = false,
  stop?: () => boolean,
) {
  if (
    stop?.() ||
    !result.edits.length ||
    !document.annotations.length ||
    result.diagnostics.some((d) => d.severity === "error")
  )
    return result;
  const replay = preview(document, resolver, result.edits);
  if (!replay.ok || stop?.()) return result;
  const d = replay.document;
  const ctx = createLabelClearanceContext(d, resolver);
  if (stop?.()) return result;
  const seatAllowed = cellPortLabelSeats(d, resolver, options.plannedCellPorts);
  if (stop?.()) return result;
  const fixed = new Set(options.fixedInstanceIds);
  for (const owner of [...d.constraints, ...d.layoutGroups])
    if (owner.locked) for (const id of owner.objectIds) fixed.add(id);
  const owners = new Map(d.instances.map((i) => [i.id, i.placement?.position]));
  const queue = ctx.visible
    .filter(
      (a) =>
        !a.locked &&
        a.anchor.kind === "object" &&
        owners.has(a.anchor.objectId) &&
        !fixed.has(a.anchor.objectId),
    )
    .sort(
      (a, b) =>
        Number(a.kind === "instance-label") -
          Number(b.kind === "instance-label") || a.id.localeCompare(b.id, "en"),
    );
  if (!queue.length || !runRule("R73-separate")) return result;
  const edits: SchematicEdit[] = [];
  for (const a of queue) {
    if (stop?.()) return result;
    if (
      result.edits.length + edits.length >=
      MAX_SCHEMATIC_EDITS_PER_TRANSACTION
    )
      break;
    if (a.anchor.kind !== "object") continue;
    const origin = owners.get(a.anchor.objectId);
    if (!origin) continue;
    const old = ctx.measure(a);
    if (stop?.()) return result;
    const hits = ctx.overlapsAt(old.inkBounds, a.id);
    if (stop?.()) return result;
    if (!hits.length && (!seatAllowed || seatAllowed(a, old.inkBounds))) {
      const struck = clearWires && ctx.struckAt(old.inkBounds, a.id).length > 0;
      if (stop?.()) return result;
      const gap =
        clearWires && !struck && ctx.ownerGapAt(a, old.inkBounds) !== undefined;
      if (stop?.()) return result;
      if (
        !struck &&
        !gap &&
        !(separateRunOns && ctx.runsOnAt(a, old.inkBounds).length)
      )
        continue;
    }
    if (stop?.()) return result;
    const step = Math.max(2, d.presentation.grid / 2);
    // Search around the usual seat. Prefer clear ink, then stay close to the
    // device and the original seat. Preserve the binding, alignment and anchor.
    const current = ctx.findingsAt(a);
    let best: Annotation | undefined,
      bestCost = Infinity;
    for (let radius = 1; radius <= 8; radius++) {
      if (stop?.()) return result;
      for (let ix = -radius; ix <= radius; ix++)
        for (let iy = -radius; iy <= radius; iy++) {
          if (Math.max(Math.abs(ix), Math.abs(iy)) !== radius) continue;
          if (stop?.()) return result;
          const { x, y } = integerPoint({
            x: old.position.x + ix * step,
            y: old.position.y + iy * step,
          });
          const candidate: Annotation = {
            ...a,
            anchor: {
              ...a.anchor,
              localOffset: integerPoint({ x: x - origin.x, y: y - origin.y }),
              fallbackPosition: { x, y },
            },
          };
          const box = ctx.measure(candidate).inkBounds;
          if (stop?.()) return result;
          if (
            (seatAllowed && !seatAllowed(candidate, box)) ||
            ctx.overlapsAt(box, a.id).length
          )
            continue;
          if (stop?.()) return result;
          if (separateRunOns && ctx.runsOnAt(candidate, box).length) continue;
          if (stop?.()) return result;
          const struck = ctx.struckAt(box, a.id);
          if (stop?.()) return result;
          if (struck.some((id) => !current.struck.includes(id))) continue;
          const gap = ctx.ownerGapAt(candidate, box) ?? 0;
          const cost =
            1000 * struck.length + 4 * gap + step * Math.hypot(ix, iy);
          if (cost < bestCost) {
            bestCost = cost;
            best = candidate;
          }
        }
      if (bestCost <= step * (radius + 1)) break;
    }
    if (stop?.()) return result;
    if (best) {
      ctx.accept(best);
      edits.push({ kind: "upsert_schematic_annotation", annotation: best });
    }
  }
  if (!edits.length || stop?.()) return result;
  const all = [...result.edits, ...edits],
    final = preview(document, resolver, all);
  if (!final.ok || stop?.()) return result;
  retainedRule("R73-separate", edits);
  result.edits = all;
  const metrics = refinementMetrics(result);
  if (metrics)
    metrics.score = routedScore(
      {
        result,
        final: final.document,
        choices: emptyChoices(),
        ...(options.partition ? { partition: options.partition } : {}),
      },
      resolver,
    );
  return result;
}
