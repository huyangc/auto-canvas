import type {
  Annotation,
  Point,
  RouteEndpoint,
  SchematicDocument,
} from "@icm/model";
import type { SchematicEdit } from "@icm/edit-engine";
import type { Snapshot } from "./snapshot.js";
import type { WirePlan } from "./run.js";
import { compareText, markFloat, stableId } from "./python-json.js";
import { readPoint, rotate, same, translate } from "./native-geometry.js";
import { fitSupplyInk, type InkLine } from "./supply-ink.js";
import type { Segment } from "./native-geometry.js";

type Stroke = {
  objectId: string;
  fromOffset: Point;
  toOffset: Point;
  strokeScale: number;
};
interface Glyph {
  id: string;
  netId: string;
  owner: RouteEndpoint;
  anchorOffset: Point;
  style: "negative-cap" | "ground" | "positive-cap";
  sourceSymbol: string;
  rotation: number;
  strokes: Stroke[];
}
function round(value: number) {
  const lower = Math.floor(value);
  return value - lower === 0.5 && lower % 2 === 0
    ? lower
    : Math.round(value) || 0;
}
function anchor(objectId: string, origin: Point, position: Point) {
  return {
    kind: "object" as const,
    objectId,
    localOffset: translate(position, origin, -1),
    fallbackPosition: position,
  };
}

export function supplySymbol(snapshot: Snapshot, id: string) {
  const definition = snapshot.markerSymbols[id]?.definition;
  const pin = definition?.pins[0];
  if (!definition || !pin)
    throw new Error("Missing native supply symbol or pin: " + id);
  const contact = snapshot.markerSymbols[id]?.contact;
  return {
    definition,
    pin: contact ? { ...pin, at: contact.at } : pin,
    landing: contact?.landing ?? pin.at,
  };
}

export class SupplyGlyphs {
  private readonly glyphs: Glyph[] = [];
  readonly removedLabels = new Set<string>();
  constructor(
    private readonly snapshot: Snapshot,
    private readonly document: SchematicDocument,
    private readonly edits: SchematicEdit[],
    supplyNets: Set<string>,
    private readonly conductors: Segment[],
  ) {
    for (const obj of document.drafting?.objects ?? [])
      if (obj.kind === "arrow" && /^n2s-supply-ink-[0-9a-f]{18}$/u.test(obj.id))
        edits.push({ kind: "remove_drafting_object", objectId: obj.id });
    for (const a of document.annotations)
      if (
        a.kind === "net-label" &&
        a.id.startsWith("n2s-label-") &&
        a.netId &&
        supplyNets.has(a.netId) &&
        a.anchor.kind === "object" &&
        a.anchor.objectId.startsWith("n2s-junction-")
      )
        this.removedLabels.add(a.id);
    for (const id of [...this.removedLabels].sort(compareText))
      edits.push({ kind: "remove_schematic_annotation", annotationId: id });
  }
  add(
    item: WirePlan["power"][number],
    netId: string,
    ground: boolean,
    owner: RouteEndpoint,
    ownerPosition: Point,
  ) {
    const negative =
      !ground &&
      (item.symbol === "vee-port" ||
        ["vss", "vss!"].includes(
          item.net.toLowerCase().replaceAll("ſ", "s").replaceAll("ß", "ss"),
        ));
    const sourceSymbol = ground
        ? "ground"
        : negative
          ? "vdd-port"
          : item.symbol,
      rotation = negative ? 180 : 0;
    const { definition, pin } = supplySymbol(this.snapshot, sourceSymbol);
    const landing = readPoint(item.anchor);
    const origin = translate(landing, rotate(pin.at, rotation), -1);
    const ownerId =
      owner.kind === "terminal" ? owner.instanceId : owner.junctionId;
    const world = (raw: Point) => {
      const p = translate(origin, rotate(raw, rotation));
      return { x: round(p.x), y: round(p.y) };
    };
    const id = stableId("supply-glyph", [netId, item.component_id, item.pin]);
    const strokes: Stroke[] = [];
    const original: InkLine[] = [];
    for (const primitive of definition.primitives) {
      let a: Point,
        b: Point,
        scale = 1;
      if (primitive.kind === "line") {
        a = primitive.from;
        b = primitive.to;
      } else if (primitive.kind === "polygon") {
        const xs = new Set(primitive.points.map((p) => p.x)),
          ys = new Set(primitive.points.map((p) => p.y));
        if (xs.size !== 2 || ys.size !== 2)
          throw new Error("Unsupported native supply cap artwork");
        const y = (Math.min(...ys) + Math.max(...ys)) / 2;
        a = { x: Math.min(...xs), y };
        b = { x: Math.max(...xs), y };
        scale = 2;
      } else
        throw new Error("Unsupported native supply artwork: " + primitive.kind);
      a = world(a);
      b = world(b);
      if (same(a, b))
        throw new Error("Native supply artwork collapsed on the page grid");
      original.push({ a, b, scale });
    }
    const fitted = fitSupplyInk(landing, original, this.conductors);
    for (const { a, b, scale } of fitted) {
      const objectId = stableId("supply-ink", [id, strokes.length]);
      const from = anchor(ownerId, ownerPosition, a),
        to = anchor(ownerId, ownerPosition, b);
      const styleOverride = {
        arrowHead: "none",
        arrowStart: "none",
        arrowEnd: "none",
        strokeScale: scale,
      } as const;
      markFloat(styleOverride, "strokeScale");
      this.edits.push({
        kind: "upsert_drafting_object",
        object: {
          id: objectId,
          kind: "arrow",
          locked: false,
          zIndex: 0,
          anchor: anchor(ownerId, ownerPosition, landing),
          to,
          styleOverride,
          from,
        },
      });
      const stroke = {
        objectId,
        fromOffset: from.localOffset,
        toOffset: to.localOffset,
        strokeScale: scale,
      };
      markFloat(stroke, "strokeScale");
      strokes.push(stroke);
    }
    if (!strokes.length)
      throw new Error("Native supply symbol has no drawable artwork");
    this.glyphs.push({
      id,
      netId,
      owner,
      anchorOffset: translate(landing, ownerPosition, -1),
      style: negative
        ? "negative-cap"
        : sourceSymbol === "ground"
          ? "ground"
          : "positive-cap",
      sourceSymbol,
      rotation,
      strokes,
    });
    return {
      x: round(origin.x + 14),
      y: round(origin.y + (negative || sourceSymbol === "ground" ? 4 : 10)),
    };
  }
  moveFormalLabel(
    instanceId: string,
    netId: string,
    ownerPosition: Point,
    labelPosition: Point,
  ) {
    const terminalId = this.document.netlist?.terminals.find(
      (t) => t.netId === netId && t.interfaceInstanceIds.includes(instanceId),
    )?.id;
    if (!terminalId) throw new Error("Missing formal supply declaration");
    const binding = { kind: "cell-terminal-name", terminalId } as const;
    const existing = this.document.annotations.filter(
      (a) =>
        a.binding?.kind === binding.kind && a.binding.terminalId === terminalId,
    );
    const labels: Pick<Annotation, "id" | "kind" | "binding" | "locked">[] =
      existing.length
        ? existing
        : [
            {
              id: stableId("label", [instanceId, "formal-supply"]),
              kind: "instance-label",
              binding,
              locked: false,
            },
          ];
    for (const original of labels)
      this.edits.push({
        kind: "upsert_schematic_annotation",
        annotation: {
          ...original,
          anchor: anchor(instanceId, ownerPosition, labelPosition),
          alignment: "start",
          rotation: 0,
        },
      });
  }
  report() {
    return { version: "native-supply-glyph-v1", glyphs: this.glyphs };
  }
}
