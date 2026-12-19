import {
  createLabelClearanceContext,
  deriveElectricalTopologyProjection,
  endpointKey,
  resolveDraftingObjectGeometry,
  resolveDocumentRoutingGeometry,
  visibleInstanceBounds,
} from "@icm/derived";
import {
  equalJsonValue,
  junctionElectricalEndpoints,
  type DraftingObject,
  type Point,
  type Rect,
  type SchematicDocument,
} from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import {
  authoredOwnerOverlaps,
  draftingGroups,
  draftingDisplacements,
  draftingOwnerReader,
  touchingDraftingBounds,
  type DraftingGroup,
} from "../drafting-groups.js";
import { detachedDraftingInterfaces } from "../drafting-interface.js";
import { draftingBounds } from "../geometry.js";
import { plannedGeometry, planningMemo } from "../planning-reuse.js";
import { copyRefinementMetrics } from "../refine.js";
import { auditDrafting, draftingDiagnostics } from "../routing-audit.js";
import type { AutoLayoutResult } from "../types.js";
import {
  translateDraftingObject,
  MAX_SCHEMATIC_EDITS_PER_TRANSACTION,
} from "@icm/edit-engine";
import { preview } from "../transaction.js";
import { checkTrialGate0V2 } from "./energy.js";
import { comparable } from "./topology-graph.js";
import type { EmitOutcomeV2 } from "./label-and-emit.js";
import type { CompiledCircuitIR } from "./types.js";

// Rebuilding a branch can change route, junction and component IDs.
// Only use these IDs to look up the actual terminal set on this replay.
// A Base Net may have several separate local ground or supply trees.
function conductorKeys(
  doc: SchematicDocument,
  resolver: SymbolResolver,
  stop?: () => boolean,
) {
  if (stop?.()) return;
  return planningMemo(
    doc,
    resolver,
    "topology-conductors",
    () => {
      const { endpointToPhysicalComponent, routeIncidence } =
        deriveElectricalTopologyProjection(doc, resolver);
      if (stop?.()) return;
      const terminals = new Map<string, string[]>();
      for (const net of doc.nets) {
        if (stop?.()) return;
        for (const pin of net.terminals) {
          if (stop?.()) return;
          const key = endpointKey({ kind: "terminal", ...pin });
          const part = endpointToPhysicalComponent.get(key);
          if (!part) continue;
          const members = terminals.get(part) ?? [];
          members.push(key);
          terminals.set(part, members);
        }
      }
      const byComponent = new Map<string, string>();
      for (const [part, keys] of terminals) {
        if (stop?.()) return;
        byComponent.set(part, JSON.stringify(keys.sort()));
      }
      const tree = (endpoint: string | undefined) => {
        const part = endpoint && endpointToPhysicalComponent.get(endpoint);
        return part && byComponent.get(part);
      };
      const signature = (keys: readonly string[]) => {
        const trees = new Set<string | undefined>();
        for (const key of keys) {
          if (stop?.()) return;
          trees.add(tree(key));
        }
        if (!stop?.()) return JSON.stringify([...trees].sort());
      };
      const route = new Map<string, string>();
      for (const [id, keys] of routeIncidence) {
        if (stop?.()) return;
        const value = signature(keys);
        if (value === undefined) return;
        route.set(id, value);
      }
      const junction = new Map<string, string>();
      for (const node of doc.junctions) {
        if (stop?.()) return;
        const value = signature(
          junctionElectricalEndpoints(node).map(({ endpoint }) =>
            endpointKey(endpoint),
          ),
        );
        if (value === undefined) return;
        junction.set(node.id, value);
      }
      if (!stop?.()) return { route, junction, tree };
    },
    // A stopped index must not look like a tree with missing members.
    (value) => value !== undefined,
  );
}
type Conductors = NonNullable<ReturnType<typeof conductorKeys>>;

function ownerKey(owner: DraftingGroup["owner"], trees: Conductors) {
  return JSON.stringify([
    owner?.kind,
    owner?.kind === "instance"
      ? [owner.id, owner.pinName ?? null]
      : owner
        ? [owner.net, trees[owner.kind].get(owner.id)]
        : null,
  ]);
}

function clipped(box: Rect, ax: number, ay: number, bx: number, by: number) {
  const x = Math.max(0, Math.min(ax, bx) - box.x);
  const y = Math.max(0, Math.min(ay, by) - box.y);
  const right = Math.min(box.width, Math.max(ax, bx) - box.x);
  const bottom = Math.min(box.height, Math.max(ay, by) - box.y);
  if (x <= right && y <= bottom)
    return [x, y, right, bottom].map((n) => Math.round(n * 1e6));
}

function contactReader(
  doc: SchematicDocument,
  resolver: SymbolResolver,
  context: ReturnType<typeof createLabelClearanceContext>,
  trees: Conductors,
  stop?: () => boolean,
) {
  const bounds = new Map(
    visibleInstanceBounds(doc, resolver).map((b) => [b.id, b.bounds]),
  );
  if (stop?.()) return;
  const wires = new Map(doc.routes.map((w) => [w.id, w]));
  const wireKey = (w: SchematicDocument["routes"][number]) => [
    w.netId,
    trees.route.get(w.id),
  ];
  return (id: string, box: Rect, contacts: Map<string, number>) => {
    // A hop or the edge of a stroke may be the only thing touching
    // this caption. Compare each painted patch in caption coordinates
    // so an existing contact cannot mask a new one on the same net.
    if (stop?.()) return false;
    const ink = context.wireInkContactsAt(box);
    if (stop?.()) return false;
    for (const { id: wireId, bounds: b } of ink) {
      if (stop?.()) return false;
      const wire = wires.get(wireId);
      if (!wire) continue;
      const local = clipped(box, b.x, b.y, b.x + b.width, b.y + b.height);
      if (local)
        contacts.set(
          JSON.stringify([id, "stroke", ...wireKey(wire), ...local]),
          1,
        );
    }
    // Processing the previous contacts can consume the reserve too.
    if (stop?.()) return false;
    const dots = context.dotContactsAt(box);
    if (stop?.()) return false;
    for (const { netId, point, endpoint } of dots.points) {
      if (stop?.()) return false;
      const dx = Math.round((point.x - box.x) * 1e6);
      const dy = Math.round((point.y - box.y) * 1e6);
      const key = JSON.stringify([
        id,
        "dot",
        netId,
        trees.tree(endpoint),
        dx,
        dy,
      ]);
      contacts.set(key, (contacts.get(key) ?? 0) + 1);
    }
    // The dot above is one contact however many branches meet there.
    // Count a branch separately only if its centreline touches the ink.
    if (stop?.()) return false;
    for (const obstacle of context.conflictsAt(box, id)) {
      if (stop?.()) return false;
      const wire = wires.get(obstacle);
      if (wire) {
        // Branch IDs are regenerated. Compare the actual part of the same
        // net inside the drawing, in the object's own coordinates.
        for (const { from: a, to: b } of plannedGeometry(doc, resolver, wire)
          ?.segments ?? []) {
          if (stop?.()) return false;
          const relative = clipped(box, a.x, a.y, b.x, b.y);
          if (relative)
            contacts.set(
              JSON.stringify([id, "segment", ...wireKey(wire), ...relative]),
              1,
            );
        }
        const pair = JSON.stringify([id, "wire", ...wireKey(wire)]);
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
    return !stop?.();
  };
}

function allowed(
  contacts: Map<string, number>,
  prior: Map<string, number>,
  stop?: () => boolean,
) {
  for (const [pair, area] of contacts)
    if (stop?.() || area > (prior.get(pair) ?? -1) + 1e-6) return false;
  return !stop?.();
}

function ink(
  doc: SchematicDocument,
  resolver: SymbolResolver,
  stop?: () => boolean,
  preserveWireNotes = false,
) {
  if (stop?.()) return;
  const context = createLabelClearanceContext(doc, resolver);
  if (stop?.()) return;
  const trees = conductorKeys(doc, resolver, stop);
  if (!trees || stop?.()) return;
  const read = contactReader(doc, resolver, context, trees, stop);
  if (!read || stop?.()) return;
  const contacts = new Map<string, number>();
  const boxes = new Map<string, Rect>();
  for (const { id, bounds } of draftingBounds(doc, resolver)) {
    boxes.set(id, bounds);
    if (stop?.()) return;
    if (!read(id, bounds, contacts)) return;
  }
  if (stop?.()) return;
  const groups = draftingGroups(doc, resolver, undefined, stop);
  if (stop?.()) return;
  // Wire identity alone is insufficient. A route leg can move while
  // preserving its ID, including a leader target or one end of an arrow.
  const routing = preserveWireNotes
    ? resolveDocumentRoutingGeometry(doc, resolver)
    : undefined;
  const anchored = (object: DraftingObject) =>
    object.anchor.kind === "route" ||
    (object.kind === "arrow" &&
      (object.from.kind === "route" || object.to.kind === "route")) ||
    ((object.kind === "leader" || object.kind === "callout") &&
      object.target.kind === "route");
  const stationary = groups.flatMap(({ owner, objects }) => {
    if (
      owner &&
      (!routing || (owner.kind === "instance" && !objects.some(anchored)))
    )
      return [];
    return objects.map((object) => ({
      object,
      bounds: boxes.get(object.id),
      ...(routing
        ? {
            geometry: resolveDraftingObjectGeometry(
              doc,
              resolver,
              object,
              routing,
            ),
          }
        : {}),
    }));
  });
  const owners = groups.map(({ objects, owner }) => [
    objects.map((o) => o.id),
    ownerKey(owner, trees),
  ]);
  if (stop?.()) return;
  const problems = auditDrafting(doc, resolver, undefined, stop);
  if (!problems || stop?.()) return;
  return { owners, groups, stationary, contacts, problems, trees };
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
  priorTrees: Conductors,
  nextTrees: Conductors,
  stop: () => boolean,
) {
  const moving = new Set(groups.flatMap((g) => g.objects.map((o) => o.id)));
  const stationary =
    after.drafting?.objects.filter((o) => !moving.has(o.id)) ?? [];
  if (stop()) return;
  const context = createLabelClearanceContext(
    { ...after, drafting: { objects: stationary } },
    resolver,
  );
  if (stop()) return;
  const prior = new Map(
    draftingBounds(before, resolver).map((b) => [b.id, b.bounds]),
  );
  // A nearby object can join the caption's drafting group even without
  // touching its visible ink. Use the replayed geometry for fixed objects.
  if (stop()) return;
  const occupied = draftingBounds(after, resolver)
    .filter(({ id }) => !moving.has(id))
    .map(({ bounds }) => bounds);
  if (stop()) return;
  const read = contactReader(after, resolver, context, nextTrees, stop);
  if (!read || stop()) return;
  const ownerOf = draftingOwnerReader(after, resolver, stop);
  if (!ownerOf || stop()) return;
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
    const key = ownerKey(owner, priorTrees);
    for (const offset of movable ? offsets : [{ x: 0, y: 0 }]) {
      if (stop()) return;
      const d = {
        x: Math.round(preferred.x + offset.x),
        y: Math.round(preferred.y + offset.y),
      };
      const boxes: Rect[] = [];
      for (const item of objects) {
        if (stop()) return;
        const shape = prior.get(item.id);
        if (!shape) return;
        const box = translated(shape, d);
        if (occupied.some((b) => touchingDraftingBounds(box, b))) break;
        // Do the same relative segment check as the final replay here.
        // Even the same net can run through a different part of the ink.
        const hits = new Map<string, number>();
        if (!read(item.id, box, hits)) return;
        if (!allowed(hits, contacts, stop)) break;
        boxes.push(box);
      }
      if (boxes.length !== objects.length) continue;
      const box = translated(bounds, d);
      if (stop()) return;
      const next = ownerOf({ bounds: box, objects });
      if (stop()) return;
      if (key !== ownerKey(next, nextTrees)) continue;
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

/** R10 describes the actual replay. The input determines the R150
 * exception, even when an intermediate drawing has moved the owner.
 * A private repair can stop here. Delivered drawings require a result. */
export function refreshDraftingWarningsV2(
  source: SchematicDocument,
  resolver: SymbolResolver,
  after: SchematicDocument,
  result: AutoLayoutResult,
  stop?: () => boolean,
) {
  if (!after.drafting?.objects.length) return result;
  if (stop?.()) return;
  const overlaps = planningMemo(
    source,
    resolver,
    "v2-authored-owner-overlaps",
    () => {
      const groups = draftingGroups(source, resolver, undefined, stop);
      if (stop?.()) return;
      return authoredOwnerOverlaps(source, resolver, groups, stop);
    },
    (value) => value !== undefined,
  );
  if (!overlaps || stop?.()) return;
  const draftingProblems = auditDrafting(after, resolver, overlaps, stop);
  if (!draftingProblems || stop?.()) return;
  const diagnostics = draftingDiagnostics(result.diagnostics, draftingProblems);
  return diagnostics === result.diagnostics
    ? result
    : copyRefinementMetrics(result, { ...result, diagnostics });
}

export function preserveNotes(
  before: SchematicDocument,
  resolver: SymbolResolver,
  source = before,
  stopped?: () => boolean,
  preserveWireNotes = false,
) {
  const frames = source.drafting?.objects.some((o) => o.kind === "rectangle");
  const prior = before.drafting?.objects.length
    ? ink(before, resolver, stopped, preserveWireNotes)
    : undefined;
  const readable = (after: SchematicDocument, stop = stopped) => {
    if (stop?.()) return false;
    // R161 applies after caption and route repairs as well as during emission.
    // Frame contacts come from the input, not an intermediate placement.
    if (
      frames &&
      detachedDraftingInterfaces(source, after, resolver, stop)?.length !== 0
    )
      return false;
    if (!prior)
      return (
        !before.drafting?.objects.length && !after.drafting?.objects.length
      );
    const next = ink(after, resolver, stop, preserveWireNotes);
    if (!next || stop?.()) return false;
    return (
      equalJsonValue(prior.owners, next.owners) &&
      equalJsonValue(prior.stationary, next.stationary) &&
      next.problems.length <= prior.problems.length &&
      allowed(next.contacts, prior.contacts, stop)
    );
  };

  const follow = (
    ir: CompiledCircuitIR,
    trial: EmitOutcomeV2,
    stop: () => boolean,
  ) => {
    if (stop()) return;
    let after = trial.finalDocument;
    if (!comparable(after)) return;
    if (!prior || !before.drafting?.objects.length)
      return readable(after, stop) ? trial : undefined;
    const originals = new Map(after.drafting?.objects.map((o) => [o.id, o]));
    if (originals.size !== before.drafting.objects.length) return;

    // Ordinary whole-sheet emission follows the circuit edge. A topology
    // alternative instead builds on the incumbent, which can itself have
    // moved from the input. Restore its independent ink before testing
    // clearance or using that ink as an obstacle for a nearby caption.
    const anchored = [...trial.result.edits];
    for (const { object } of prior.stationary) {
      if (stop()) return;
      const current = originals.get(object.id);
      if (current?.kind !== object.kind) return;
      if (!equalJsonValue(current, object))
        anchored.push({ kind: "upsert_drafting_object", object });
    }
    const restored = anchored.length !== trial.result.edits.length;
    if (restored) {
      if (anchored.length > MAX_SCHEMATIC_EDITS_PER_TRANSACTION || stop())
        return;
      const replay = preview(ir.source, resolver, anchored);
      if (!replay.ok || stop() || !comparable(replay.document)) return;
      after = replay.document;
    }
    const checked = (doc: SchematicDocument, edits: typeof anchored) => {
      if (stop()) return;
      const gate0 = checkTrialGate0V2(ir.presentedSource, doc, resolver, stop);
      if (!gate0?.ok || stop()) return;
      const result = refreshDraftingWarningsV2(
        source,
        resolver,
        doc,
        { ...trial.result, edits },
        stop,
      );
      if (result) return { gate0, result, finalDocument: doc };
    };
    if (readable(after, stop))
      return restored ? checked(after, anchored) : trial;
    if (stop()) return;
    const groups = prior.groups.filter(
      (g) =>
        g.owner &&
        g.objects.every((o) => {
          const target = originals.get(o.id);
          return target && target.kind === o.kind && free(o) && free(target);
        }),
    );
    if (!groups.length || stop()) return;
    const nextTrees = conductorKeys(after, resolver, stop);
    if (!nextTrees || stop()) return;
    const deltas = draftingDisplacements(
      before,
      after,
      resolver,
      groups,
      stop,
      (owner, kind, id) =>
        prior.trees[owner.kind].get(owner.id) === nextTrees[kind].get(id),
    );
    if (!deltas || stop()) return;
    const attempt = (seat?: ReturnType<typeof captionSeats>) => {
      const edits = [...anchored];
      for (const group of groups) {
        if (stop()) return;
        const delta = deltas.get(group);
        if (!delta) return;
        const offset = seat ? seat(group, delta) : delta;
        if (!offset) return;
        for (const item of group.objects) {
          if (stop()) return;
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
        edits.length === anchored.length ||
        edits.length > MAX_SCHEMATIC_EDITS_PER_TRANSACTION ||
        stop()
      )
        return;
      const replay = preview(ir.source, resolver, edits);
      if (
        !replay.ok ||
        stop() ||
        !comparable(replay.document) ||
        !readable(replay.document, stop) ||
        stop()
      )
        return;
      return checked(replay.document, edits);
    };
    // Prefer exact displacement. Only search nearby when the original
    // owner or clearance cannot be recovered by following the motion.
    const direct = attempt();
    if (direct || stop()) return direct;
    const seat = captionSeats(
      before,
      after,
      resolver,
      groups,
      prior.contacts,
      prior.trees,
      nextTrees,
      stop,
    );
    return seat && !stop() ? attempt(seat) : undefined;
  };
  return { readable, follow };
}
