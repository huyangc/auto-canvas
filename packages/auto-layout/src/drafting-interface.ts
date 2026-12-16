import {
  endpointKey,
  resolveDraftingObjectGeometry,
  resolveEndpointPoint,
} from "@icm/derived";
import { routeEndpoints, type Point, type SchematicDocument } from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { preview } from "./transaction.js";
import type { AutoLayoutResult } from "./types.js";

/** Open conductors terminating on a drawn frame carry visual interface intent.
 * They do not authorize electrical connections through that frame. */
function missingInterfaces(
  source: SchematicDocument,
  after: SchematicDocument,
  resolver: SymbolResolver,
  stop?: () => boolean,
) {
  // A heavily segmented source may exceed the optional trial limits.
  // Index only resolved endpoints. Reuse a Net's signature within one
  // drawing and count junction incidence in the same pass.
  const byId = <T extends { id: string }>(items: readonly T[]) => {
    const index = new Map<string, T>();
    for (const item of items) {
      if (stop?.()) return;
      const id = item.id;
      if (!index.has(id)) index.set(id, item);
    }
    if (!stop?.()) return index;
  };
  const endpoints = (d: SchematicDocument) => {
    const records: {
      key: string;
      point: Point;
      net: string;
      junction: boolean;
    }[] = [];
    const count = new Map<string, number>();
    const byNet = new Map<string, Point[]>();
    const signatures = new Map<string, string>();
    if (!d.routes.length) return { records, count, byNet };
    const nets = byId(d.nets);
    if (!nets) return;
    const instancesById = byId(d.instances);
    if (!instancesById) return;
    const junctionsById = byId(d.junctions);
    if (!junctionsById) return;
    const lookup = { instancesById, junctionsById };
    for (const route of d.routes) {
      if (stop?.()) return;
      for (const end of routeEndpoints(route)) {
        if (stop?.()) return;
        const point = resolveEndpointPoint(d, resolver, end, lookup);
        if (stop?.()) return;
        if (!point) continue;
        let net = signatures.get(route.netId);
        if (net === undefined) {
          const pins: string[] = [];
          for (const terminal of nets.get(route.netId)?.terminals ?? []) {
            if (stop?.()) return;
            pins.push(endpointKey({ kind: "terminal", ...terminal }));
          }
          if (stop?.()) return;
          net = JSON.stringify(pins.sort());
          signatures.set(route.netId, net);
        }
        const key = endpointKey(end);
        count.set(key, (count.get(key) ?? 0) + 1);
        records.push({ key, point, net, junction: end.kind === "junction" });
        const points = byNet.get(net) ?? [];
        points.push(point);
        byNet.set(net, points);
      }
    }
    return { records, count, byNet };
  };
  if (stop?.()) return;
  const oldEnds = endpoints(source);
  if (!oldEnds || stop?.()) return;
  const nextEnds = endpoints(after);
  if (!nextEnds || stop?.()) return;
  const lost: { id: string; net: string }[] = [];
  for (const object of source.drafting?.objects ?? []) {
    if (stop?.()) return;
    if (object.kind !== "rectangle") continue;
    const shape = resolveDraftingObjectGeometry(source, resolver, object);
    if (stop?.()) return;
    if (shape.kind !== "rectangle" || !shape.width || !shape.height) continue;
    const local = (p: Point) => {
      const angle = (-shape.rotation * Math.PI) / 180;
      const x = p.x - shape.center.x,
        y = p.y - shape.center.y;
      return {
        x: (x * Math.cos(angle) - y * Math.sin(angle)) / shape.width,
        y: (x * Math.sin(angle) + y * Math.cos(angle)) / shape.height,
      };
    };
    const attached = [];
    for (const e of oldEnds.records) {
      if (stop?.()) return;
      if (!e.junction || e.net === "[]" || oldEnds.count.get(e.key) !== 1)
        continue;
      const p = local(e.point);
      if (
        (Math.abs(Math.abs(p.x) - 0.5) < 1e-6 && Math.abs(p.y) <= 0.5 + 1e-6) ||
        (Math.abs(Math.abs(p.y) - 0.5) < 1e-6 && Math.abs(p.x) <= 0.5 + 1e-6)
      )
        attached.push(e);
    }
    // A lone annotation box beside one wire is not a multi-net functional block.
    if (new Set(attached.map((e) => e.net)).size < 2) continue;
    if (stop?.()) return;
    const nextObject = after.drafting?.objects.find((o) => o.id === object.id);
    const nextShape =
      nextObject && resolveDraftingObjectGeometry(after, resolver, nextObject);
    if (stop?.()) return;
    if (nextShape?.kind !== "rectangle") {
      lost.push({ id: object.id, net: "" });
      continue;
    }
    const angle = (nextShape.rotation * Math.PI) / 180;
    for (const e of attached) {
      if (stop?.()) return;
      const p = local(e.point),
        x = p.x * nextShape.width,
        y = p.y * nextShape.height;
      const point = {
        x: nextShape.center.x + x * Math.cos(angle) - y * Math.sin(angle),
        y: nextShape.center.y + x * Math.sin(angle) + y * Math.cos(angle),
      };
      let matched = false;
      for (const target of nextEnds.byNet.get(e.net) ?? []) {
        if (stop?.()) return;
        if (Math.hypot(target.x - point.x, target.y - point.y) < 1e-6) {
          matched = true;
          break;
        }
      }
      if (!matched) lost.push({ id: object.id, net: e.net });
    }
  }
  if (!stop?.()) return lost;
}

// An interrupted check is distinct from a drawing with no missing contacts.
export function detachedDraftingInterfaces(
  source: SchematicDocument,
  after: SchematicDocument,
  resolver: SymbolResolver,
  stop?: () => boolean,
): string[] | undefined {
  const lost = missingInterfaces(source, after, resolver, stop);
  if (!lost || stop?.()) return;
  return [...new Set(lost.map((m) => m.id))];
}

/** R161: until frames take part in placement, a plan that would detach a
 * functional frame's drawn interfaces is refused and the source kept. */
export function preserveDraftingInterfaces(
  source: SchematicDocument,
  resolver: SymbolResolver,
  candidate: AutoLayoutResult,
  stop?: () => boolean,
): AutoLayoutResult {
  if (stop?.() || !source.drafting?.objects.some((o) => o.kind === "rectangle"))
    return candidate;
  const after = preview(source, resolver, candidate.edits);
  // The caller discards an interrupted trial. Do not start a new R161
  // geometry check if replay exhausted the time reserved for it.
  if (!after.ok || stop?.()) return candidate;
  const lost = detachedDraftingInterfaces(
    source,
    after.document,
    resolver,
    stop,
  );
  if (!lost?.length) return candidate;
  return {
    edits: [],
    groups: [],
    diagnostics: [
      {
        severity: "error",
        code: "AUTO_LAYOUT_DRAFTING_INTERFACE_UNSUPPORTED",
        rule: "drafting-interface",
        message: `Automatic layout does not yet place drawings whose functional frames have drawn interfaces; the drawing is left unchanged. Frames: ${lost.join(", ")}.`,
      },
    ],
  };
}
