import { cellPortLabelSeats } from "./cell-port-plan.js";
import {
  createLabelClearanceContext,
  INSTANCE_LABEL_SIDES,
  instanceLabelSlotAt,
  objectStyleProfile,
  placeUprightInstanceLabel,
  portLabelCandidates,
  resolveDocumentStyleProfile,
  type InstanceLabelPlacement,
} from "@icm/derived";
import type { SchematicEdit } from "@icm/edit-engine";
import type { Annotation, Point, Rect, SchematicDocument } from "@icm/model";
import { resolveInstanceSymbol, type SymbolResolver } from "@icm/symbols";
import { compareIds } from "./recognize.js";
import { timePhase } from "./timing.js";
import { integerPoint } from "./geometry.js";

/** R73: a bounded greedy arrangement, sharing the editor's ink and slots. */
export function seatLabels(
  document: SchematicDocument,
  resolver: SymbolResolver,
  placed: ReadonlySet<string>,
  plannedCellPorts?: ReadonlySet<string>,
  stop?: () => boolean,
): SchematicEdit[] {
  return timePhase("seating", () =>
    arrange(document, resolver, placed, plannedCellPorts, stop),
  );
}

function arrange(
  document: SchematicDocument,
  resolver: SymbolResolver,
  placed: ReadonlySet<string>,
  plannedCellPorts?: ReadonlySet<string>,
  stop?: () => boolean,
): SchematicEdit[] {
  if (stop?.()) return [];
  const context = createLabelClearanceContext(document, resolver);
  if (stop?.()) return [];
  const profile = resolveDocumentStyleProfile(document.presentation);
  const groups = new Map<string, Annotation[]>();
  for (const a of context.visible) {
    if (stop?.()) return [];
    if (a.anchor.kind !== "object" || !placed.has(a.anchor.objectId)) continue;
    const group = groups.get(a.anchor.objectId) ?? [];
    group.push(a);
    groups.set(a.anchor.objectId, group);
  }
  const current = new Map<string, Annotation>();
  const candidates = new Map<string, Annotation[][]>();
  const at = (a: Annotation, p: InstanceLabelPlacement): Annotation => {
    if (a.anchor.kind !== "object") return a;
    const ownerId = a.anchor.objectId;
    const origin = document.instances.find((i) => i.id === ownerId)!.placement!
      .position;
    return {
      ...a,
      alignment: p.alignment,
      anchor: {
        ...a.anchor,
        localOffset: integerPoint({
          x: p.position.x - origin.x,
          y: p.position.y - origin.y,
        }),
        fallbackPosition: integerPoint(p.position),
      },
    };
  };
  for (const [id, group] of groups) {
    if (stop?.()) return [];
    group.sort((a, b) => compareIds(a.id, b.id));
    const instance = document.instances.find((i) => i.id === id);
    if (!instance?.placement) continue;
    const resolved = resolveInstanceSymbol(resolver, instance);
    if (!resolved) continue;
    const port = ["port", "port-filled"].includes(instance.symbolId);
    const options: Annotation[][] = [];
    if (port) {
      for (const p of portLabelCandidates(
        instance,
        resolved,
        objectStyleProfile(profile, instance),
        document.presentation.grid,
      ))
        options.push(group.map((a) => (a.locked ? a : at(a, p))));
    } else {
      const hasName = group.some((a) => a.kind === "instance-label");
      const hasValue = group.some((a) => a.kind === "instance-value");
      // Several displayed parameters keep their own rows: the group moves
      // rigidly with its name instead of stacking every value on one slot.
      const values = group.filter((a) => a.kind === "instance-value").length;
      const leader = group.find((a) => a.kind === "instance-label");
      if (values > 1 && (!leader || group.some((a) => a.locked))) {
        candidates.set(id, []);
        for (const a of group) current.set(a.id, a);
        continue;
      }
      // All side candidates below use the same unmodified positions.
      const positions: { label: Annotation; position: Point }[] = [];
      let from: Point | undefined;
      for (const a of group) {
        if (!a.locked && values <= 1) continue;
        if (stop?.()) return [];
        const position = context.measure(a).position;
        positions.push({ label: a, position });
        if (a === leader) from = position;
      }
      for (const side of INSTANCE_LABEL_SIDES) {
        if (stop?.()) return [];
        // A locked member pins its whole name/value group to its current side.
        if (
          positions.some(
            ({ label: a, position }) =>
              a.locked &&
              instanceLabelSlotAt(
                instance,
                resolved,
                objectStyleProfile(profile, a),
                document.presentation.grid,
                {
                  position,
                  alignment: a.alignment,
                },
                a.sizeScale,
              )?.side !== side,
          )
        )
          continue;
        if (values > 1 && leader && from) {
          const p = placeUprightInstanceLabel(
            instance,
            resolved,
            objectStyleProfile(profile, leader),
            { x: 0, y: 0 },
            side,
            document.presentation.grid,
            leader.sizeScale,
            "reference",
          );
          if (!p) continue;
          const dx = p.position.x - from.x,
            dy = p.position.y - from.y;
          options.push(
            positions.map(({ label: a, position: q }) => {
              return at(a, {
                position: { x: q.x + dx, y: q.y + dy },
                alignment: a === leader ? p.alignment : a.alignment,
              });
            }),
          );
          continue;
        }
        const candidate = group.map((a) => {
          if (a.locked) return a;
          const p = placeUprightInstanceLabel(
            instance,
            resolved,
            objectStyleProfile(profile, a),
            { x: 0, y: 0 },
            side,
            document.presentation.grid,
            a.sizeScale,
            a.kind === "instance-value" && hasName
              ? "value"
              : a.kind === "instance-label" && hasValue
                ? "reference-over-value"
                : "reference",
          );
          return p ? at(a, p) : a;
        });
        options.push(candidate);
      }
    }
    candidates.set(id, options);
    for (const a of group) current.set(a.id, a);
  }
  if (stop?.()) return [];
  const wires = new Set(document.routes.map((r) => r.id));
  const portSeat = cellPortLabelSeats(document, resolver, plannedCellPorts);
  if (stop?.()) return [];
  const score = (group: Annotation[]): number[] | undefined => {
    const own = new Set(group.map((a) => a.id));
    const result: [number, number, number, number, number] = [0, 0, 0, 0, 0];
    const boxes: Rect[] = [];
    for (const a of group) {
      if (stop?.()) return;
      const { inkBounds: box, position } = context.measure(a);
      boxes.push(box);
      if (stop?.()) return;
      const findings = context.findingsAt(a, box, own);
      if (stop?.()) return;
      if (portSeat && !portSeat(a, box)) result[3]++;
      if (stop?.()) return;
      result[0] += findings.overlapped.length;
      result[1] += findings.struck.filter((id) => wires.has(id)).length;
      result[2] += findings.struck.filter((id) => !wires.has(id)).length;
      if (a.anchor.kind === "object") {
        const ownerId = a.anchor.objectId;
        const origin = document.instances.find((i) => i.id === ownerId)!
          .placement!.position;
        result[4] += Math.hypot(position.x - origin.x, position.y - origin.y);
      }
    }
    // Count candidate members against each other, never their stale index entries.
    for (let i = 0; i < boxes.length; i++) {
      const a = boxes[i]!;
      for (let j = i + 1; j < boxes.length; j++) {
        if (stop?.()) return;
        const b = boxes[j]!;
        if (
          a.x < b.x + b.width &&
          a.x + a.width > b.x &&
          a.y < b.y + b.height &&
          a.y + a.height > b.y
        )
          result[0]++;
      }
    }
    if (!stop?.()) return result;
  };
  const compare = (a: number[], b: number[]) => {
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
    return 0;
  };
  // A previous auto-layout may have chosen different label sides. Start the
  // coupled-label sweep from the same slots on every replay so a name/value
  // group cannot reorder its neighbours using the previous plan's seats.
  // Retain the existing single-label path and above-40 geometry.
  if (
    document.instances.length <= 40 &&
    [...groups.values()].some((group) => group.length > 1)
  )
    for (const options of candidates.values())
      for (const annotation of options[0] ?? []) {
        if (stop?.()) return [];
        current.set(annotation.id, annotation);
        context.accept(annotation);
      }
  for (let pass = 0; pass < 2; pass++) {
    const conflicts = new Map<string, number[]>();
    for (const id of candidates.keys()) {
      if (stop?.()) return [];
      const costs = score(groups.get(id)!.map((a) => current.get(a.id)!));
      if (!costs) return [];
      conflicts.set(id, costs);
    }
    if (stop?.()) return [];
    const order = [...candidates.keys()].sort(
      (a, b) =>
        compare(conflicts.get(b)!.slice(0, 3), conflicts.get(a)!.slice(0, 3)) ||
        compareIds(groups.get(a)![0]!.id, groups.get(b)![0]!.id),
    );
    let changed = false;
    for (const id of order) {
      if (stop?.()) return [];
      const group = groups.get(id)!;
      let best = candidates.get(id)![0] ?? group.map((a) => current.get(a.id)!);
      let bestScore = score(best);
      if (!bestScore) return [];
      for (const candidate of candidates.get(id)!) {
        if (stop?.()) return [];
        const value = score(candidate);
        if (!value) return [];
        if (compare(value, bestScore) < 0) {
          best = candidate;
          bestScore = value;
        }
      }
      for (const a of best) {
        if (stop?.()) return [];
        if (a !== current.get(a.id)) changed = true;
        current.set(a.id, a);
        context.accept(a);
      }
    }
    if (!changed) break;
  }
  if (stop?.()) return [];
  return [...current.values()]
    .filter(
      (a) =>
        !a.locked &&
        a !== document.annotations.find((original) => original.id === a.id),
    )
    .map((annotation) => ({ kind: "upsert_schematic_annotation", annotation }));
}
