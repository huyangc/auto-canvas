import {
  createLabelClearanceContext,
  visibleInstanceBounds,
} from "@icm/derived";
import {
  equalJsonValue,
  type DraftingObject,
  type Point,
  type Rect,
  type SchematicDocument,
} from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import {
  draftingGroups,
  draftingDisplacements,
  draftingOwnerReader,
  touchingDraftingBounds,
  type DraftingGroup,
} from "../drafting-groups.js";
import { detachedDraftingInterfaces } from "../drafting-interface.js";
import { draftingBounds } from "../geometry.js";
import { plannedGeometry } from "../planning-reuse.js";
import { auditRouting } from "../routing-audit.js";
import {
  translateDraftingObject,
  MAX_SCHEMATIC_EDITS_PER_TRANSACTION,
} from "@icm/edit-engine";
import { preview } from "../transaction.js";
import { checkGate0Integrity } from "./energy.js";
import type { EmitOutcomeV2 } from "./label-and-emit.js";
import type { CompiledCircuitIR } from "./types.js";

function ownerKey(owner: DraftingGroup["owner"]) {
  return JSON.stringify([
    owner?.kind,
    owner?.kind === "instance"
      ? [owner.id, owner.pinName ?? null]
      : (owner?.net ?? null),
  ]);
}

function contactReader(
  doc: SchematicDocument,
  resolver: SymbolResolver,
  context = createLabelClearanceContext(doc, resolver),
) {
  const bounds = new Map(
    visibleInstanceBounds(doc, resolver).map((b) => [b.id, b.bounds]),
  );
  const wires = new Map(doc.routes.map((w) => [w.id, w]));
  return (id: string, box: Rect, contacts: Map<string, number>) => {
    const dots = context.dotContactsAt(box);
    for (const { netId, point } of dots.points) {
      const dx = Math.round((point.x - box.x) * 1e6);
      const dy = Math.round((point.y - box.y) * 1e6);
      const key = JSON.stringify([id, "dot", netId, dx, dy]);
      contacts.set(key, (contacts.get(key) ?? 0) + 1);
    }
    for (const obstacle of [...context.conflictsAt(box, id), ...dots.ids]) {
      const wire = wires.get(obstacle);
      if (wire) {
        // Branch IDs are regenerated. Compare the actual part of the same
        // net inside the drawing, in the object's own coordinates.
        for (const { from: a, to: b } of plannedGeometry(doc, resolver, wire)
          ?.segments ?? []) {
          const x = Math.max(0, Math.min(a.x, b.x) - box.x);
          const y = Math.max(0, Math.min(a.y, b.y) - box.y);
          const right = Math.min(box.width, Math.max(a.x, b.x) - box.x);
          const bottom = Math.min(box.height, Math.max(a.y, b.y) - box.y);
          if (x <= right && y <= bottom) {
            const relative = [x, y, right, bottom].map((n) =>
              Math.round(n * 1e6),
            );
            contacts.set(JSON.stringify([id, wire.netId, ...relative]), 1);
          }
        }
        const pair = JSON.stringify([id, "wire", wire.netId]);
        contacts.set(pair, (contacts.get(pair) ?? 0) + 1);
        continue;
      }
      const b = bounds.get(obstacle);
      const width = b
        ? Math.max(
            0,
            Math.min(box.x + box.width, b.x + b.width) - Math.max(box.x, b.x),
          )
        : 1;
      const height = b
        ? Math.max(
            0,
            Math.min(box.y + box.height, b.y + b.height) - Math.max(box.y, b.y),
          )
        : 1;
      contacts.set(JSON.stringify([id, obstacle]), width * height);
    }
  };
}

function allowed(contacts: Map<string, number>, prior: Map<string, number>) {
  for (const [pair, area] of contacts)
    if (area > (prior.get(pair) ?? -1) + 1e-6) return false;
  return true;
}

function ink(doc: SchematicDocument, resolver: SymbolResolver) {
  const read = contactReader(doc, resolver);
  const contacts = new Map<string, number>();
  for (const { id, bounds } of draftingBounds(doc, resolver))
    read(id, bounds, contacts);
  const owners = draftingGroups(doc, resolver).map(({ objects, owner }) => [
    objects.map((o) => o.id),
    ownerKey(owner),
  ]);
  return {
    owners,
    contacts,
    problems: auditRouting(doc, resolver).draftingProblems,
  };
}

function free(o: DraftingObject) {
  return (
    !o.locked &&
    o.anchor.kind === "free" &&
    (o.kind !== "arrow" || (o.from.kind === "free" && o.to.kind === "free")) &&
    ["text", "arrow", "rectangle", "construction-line"].includes(o.kind)
  );
}

const translated = (box: Rect, d: Point) => ({
  ...box,
  x: box.x + d.x,
  y: box.y + d.y,
});
const separation = (b: Rect, p: Point) =>
  Math.hypot(
    Math.max(b.x - p.x, p.x - b.x - b.width, 0),
    Math.max(b.y - p.y, p.y - b.y - b.height, 0),
  );

// Keep a group rigid and near the same electrical object. Explore only
// the neighbourhood of its predicted displacement. An arrow can slide
// along its conductor only if the tip keeps its relative position.
function captionSeats(
  before: SchematicDocument,
  after: SchematicDocument,
  resolver: SymbolResolver,
  groups: DraftingGroup[],
  contacts: Map<string, number>,
  stop: () => boolean,
) {
  const moving = new Set(groups.flatMap((g) => g.objects.map((o) => o.id)));
  const stationary =
    after.drafting?.objects.filter((o) => !moving.has(o.id)) ?? [];
  const context = createLabelClearanceContext(
    { ...after, drafting: { objects: stationary } },
    resolver,
  );
  const prior = new Map(
    draftingBounds(before, resolver).map((b) => [b.id, b.bounds]),
  );
  // A nearby object can join the caption's drafting group even without
  // touching its visible ink. Use the replayed geometry for fixed objects.
  const occupied = draftingBounds(after, resolver)
    .filter(({ id }) => !moving.has(id))
    .map(({ bounds }) => bounds);
  const read = contactReader(after, resolver, context);
  const ownerOf = draftingOwnerReader(after, resolver);
  const grid = before.presentation.grid;
  const offsets: Point[] = [];
  for (let i = -8; i <= 8; i++)
    for (let j = -8; j <= 8; j++)
      offsets.push({ x: (i * grid) / 2, y: (j * grid) / 2 });
  offsets.sort((a, b) => Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y));
  return (group: DraftingGroup, preferred: Point) => {
    const { owner, objects, bounds } = group;
    const keepPoint =
      objects.some((o) => o.kind === "arrow") ||
      (owner?.kind !== "instance" && objects.some((o) => o.kind !== "text"));
    const movable = owner && !(owner.kind === "instance" && owner.pinName);
    const key = ownerKey(owner);
    for (const offset of movable ? offsets : [{ x: 0, y: 0 }]) {
      if (stop()) return;
      const d = {
        x: Math.round(preferred.x + offset.x),
        y: Math.round(preferred.y + offset.y),
      };
      const boxes: Rect[] = [];
      for (const item of objects) {
        const shape = prior.get(item.id);
        if (!shape) return;
        const box = translated(shape, d);
        if (occupied.some((b) => touchingDraftingBounds(box, b))) break;
        // Do the same relative segment check as the final replay here.
        // Even the same net can run through a different part of the ink.
        const hits = new Map<string, number>();
        read(item.id, box, hits);
        if (!allowed(hits, contacts)) break;
        boxes.push(box);
      }
      if (boxes.length !== objects.length) continue;
      const box = translated(bounds, d);
      const next = ownerOf({ bounds: box, objects });
      if (key !== ownerKey(next)) continue;
      if (owner && next) {
        if (
          keepPoint &&
          Math.hypot(
            next.point.x - owner.point.x - d.x,
            next.point.y - owner.point.y - d.y,
          ) > 1
        )
          continue;
        if (
          separation(box, next.point) >
          separation(bounds, owner.point) + grid
        )
          continue;
      }
      occupied.push(...boxes);
      return d;
    }
  };
}

export function preserveNotes(
  before: SchematicDocument,
  resolver: SymbolResolver,
  source = before,
) {
  const frames = source.drafting?.objects.some((o) => o.kind === "rectangle");
  const prior = before.drafting?.objects.length
    ? ink(before, resolver)
    : undefined;
  const readable = (after: SchematicDocument) => {
    // R161 applies after caption and route repairs as well as during emission.
    // Frame contacts come from the input, not an intermediate placement.
    if (frames && detachedDraftingInterfaces(source, after, resolver).length)
      return false;
    if (!prior) return !after.drafting?.objects.length;
    const next = ink(after, resolver);
    return (
      equalJsonValue(prior.owners, next.owners) &&
      next.problems.length <= prior.problems.length &&
      allowed(next.contacts, prior.contacts)
    );
  };

  const follow = (
    ir: CompiledCircuitIR,
    trial: EmitOutcomeV2,
    stop: () => boolean,
  ) => {
    if (stop()) return;
    const after = trial.finalDocument;
    if (readable(after)) return trial;
    if (!prior || !before.drafting?.objects.length || stop()) return;
    const originals = new Map(after.drafting?.objects.map((o) => [o.id, o]));
    if (originals.size !== before.drafting.objects.length) return;
    // Whole-layout translation also moves unowned ink with the sheet edge.
    // A local caption repair must instead leave it in the obstacle set.
    const groups = draftingGroups(before, resolver).filter(
      (g) =>
        g.owner &&
        g.objects.every((o) => {
          const target = originals.get(o.id);
          return target && target.kind === o.kind && free(o) && free(target);
        }),
    );
    if (!groups.length || stop()) return;
    const deltas = draftingDisplacements(before, after, resolver, groups);
    if (!deltas || stop()) return;
    const attempt = (seat?: ReturnType<typeof captionSeats>) => {
      const edits = [...trial.result.edits];
      for (const group of groups) {
        const delta = deltas.get(group);
        if (!delta) return;
        const offset = seat ? seat(group, delta) : delta;
        if (!offset) return;
        for (const item of group.objects) {
          const object = translateDraftingObject(
            item,
            offset,
            before.presentation.grid,
          );
          if (!equalJsonValue(object, originals.get(item.id)))
            edits.push({ kind: "upsert_drafting_object", object });
        }
      }
      if (
        edits.length === trial.result.edits.length ||
        edits.length > MAX_SCHEMATIC_EDITS_PER_TRANSACTION ||
        stop()
      )
        return;
      const replay = preview(ir.source, resolver, edits);
      if (!replay.ok || stop() || !readable(replay.document) || stop()) return;
      const gate0 = checkGate0Integrity(
        ir.presentedSource,
        replay.document,
        resolver,
      );
      if (gate0.ok)
        return {
          gate0,
          result: { ...trial.result, edits },
          finalDocument: replay.document,
        };
    };
    // Prefer exact displacement. Only search nearby when the original
    // owner or clearance cannot be recovered by following the motion.
    const direct = attempt();
    if (direct || stop()) return direct;
    return attempt(
      captionSeats(before, after, resolver, groups, prior.contacts, stop),
    );
  };
  return { readable, follow };
}
