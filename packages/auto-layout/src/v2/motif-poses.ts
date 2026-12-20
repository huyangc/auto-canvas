import {
  createLabelClearanceContext,
  objectStyleProfile,
  resolveDocumentStyleProfile,
  resolvePinNamePresentations,
  resolveEndpointConnection,
  visibleInstanceBounds,
  visibleSymbolInkBounds,
} from "@icm/derived";
import { deviceDescriptor } from "@icm/devices";
import type { SchematicEdit } from "@icm/edit-engine";
import {
  createEmptyDocument,
  type DerivedRect,
  type Instance,
  type Point,
  type SchematicDocument,
} from "@icm/model";
import { resolveInstanceSymbol, type SymbolResolver } from "@icm/symbols";
import { pinExit, transformPoint } from "../geometry.js";
import { freedAnnotations, preserveLabelClaims } from "../labels.js";
import type { NetRoles } from "../net-roles.js";
import { planningMemo } from "../planning-reuse.js";
import { keepsOrder } from "../polarity-order.js";
import { compareIds } from "../recognize.js";
import { freezePinGroups } from "../route.js";
import { preview, restoreBulkPins, restorePinGroups } from "../transaction.js";
import type { AutoLayoutDiagnostic, Placement } from "../types.js";
import {
  channelPinsV2,
  isMarkerV2,
  isSourceV2,
  polarityV2,
} from "./energy-device-roles.js";
import {
  filterComponentPosesV2,
  isControlledSourceV2,
} from "./component-semantics.js";
import { rectsOverlap } from "./placer-scoring.js";
import { signalFlowGraphV2 } from "./energy-signal-flow.js";
import { isSignalBlock } from "../placement-connectivity.js";
import type { RecognizedGroup } from "../types.js";
import type {
  CompiledCircuitIR,
  CompiledInstanceV2,
  PoseOptionV2,
} from "./types.js";

const ALL_POSES: readonly Pick<Placement, "rotation" | "mirror">[] = (
  [0, 90, 180, 270] as const
).flatMap((rotation) =>
  (["none", "horizontal"] as const).map((mirror) => ({ rotation, mirror })),
);

const DUMMY_DOC = createEmptyDocument("v2-pose-probe", "v2-pose-probe");

function parseStraightPath(data: string): Point[] {
  const tokens = data.match(
    /[A-Za-z]|[-+]?(?:\d*\.\d+|\d+)(?:[eE][-+]?\d+)?/gu,
  );
  if (!tokens) return [];
  const points: Point[] = [];
  let current: Point = { x: 0, y: 0 };
  let index = 0;
  let cmd = "";
  const num = (offset: number) => Number(tokens[index + offset] ?? 0);
  while (index < tokens.length) {
    const token = tokens[index]!;
    if (/^[A-Za-z]$/u.test(token)) {
      cmd = token;
      index++;
      if (cmd === "Z" || cmd === "z") {
        if (points.length) points.push(points[0]!);
      }
      continue;
    }
    const rel = cmd === cmd.toLowerCase();
    switch (cmd.toUpperCase()) {
      case "M":
      case "L":
        current = {
          x: rel ? current.x + num(0) : num(0),
          y: rel ? current.y + num(1) : num(1),
        };
        points.push(current);
        index += 2;
        if (cmd === "M") cmd = "L";
        if (cmd === "m") cmd = "l";
        break;
      case "H":
        current = { x: rel ? current.x + num(0) : num(0), y: current.y };
        points.push(current);
        index += 1;
        break;
      case "V":
        current = { x: current.x, y: rel ? current.y + num(0) : num(0) };
        points.push(current);
        index += 1;
        break;
      default:
        return [];
    }
  }
  return points;
}

export function classifyInstanceKindV2(
  instance: Instance,
  resolver: SymbolResolver,
): CompiledInstanceV2["kind"] {
  if (instance.symbolId === "ground") return "ground";
  if (instance.symbolId === "vdd-port") return "vdd";
  if (instance.symbolId === "port" || instance.symbolId === "port-filled") {
    return "port";
  }
  if (isMarkerV2(instance, resolver)) return "other";
  if (isSourceV2(instance, resolver)) return "source";
  const dc = deviceDescriptor(
    instance.symbolId,
    resolver.projectContext,
  )?.deviceClass;
  if (dc === "mos") return "mos";
  if (dc === "bjt") return "bjt";
  if (isControlledSourceV2(dc)) return "source";
  if (dc === "switch" || instance.symbolId === "crystal") return "passive";
  if (dc === "diode") return "diode";
  if (dc === "resistor" || dc === "capacitor" || dc === "inductor") {
    return "passive";
  }
  if (isSignalBlock(instance, resolver)) {
    return "block";
  }
  return "other";
}

export function buildPoseOption(
  instance: Instance,
  pose: Pick<Placement, "rotation" | "mirror">,
  resolver: SymbolResolver,
  grid: number,
): PoseOptionV2 | undefined {
  const placed: Instance = {
    ...instance,
    placement: { ...pose, position: { x: 0, y: 0 } },
  };
  const probeDoc: SchematicDocument = {
    ...DUMMY_DOC,
    presentation: { ...DUMMY_DOC.presentation, grid },
    instances: [placed],
  };
  const resolved = resolveInstanceSymbol(resolver, placed);
  if (!resolved) return undefined;
  const hitEntry = visibleInstanceBounds(probeDoc, resolver)[0];
  const hitBounds: DerivedRect = hitEntry?.bounds ?? {
    x: -20,
    y: -20,
    width: 40,
    height: 40,
  };
  const rawInk = visibleSymbolInkBounds(
    resolved,
    instance.signalFlowParameters,
  );
  const c0 = transformPoint(
    { x: rawInk.x, y: rawInk.y },
    { x: 0, y: 0 },
    placed.placement!,
  );
  const c1 = transformPoint(
    { x: rawInk.x + rawInk.width, y: rawInk.y + rawInk.height },
    { x: 0, y: 0 },
    placed.placement!,
  );
  const inkX = Math.min(c0.x, c1.x);
  const inkY = Math.min(c0.y, c1.y);
  const inkBounds: DerivedRect = {
    x: inkX,
    y: inkY,
    width: Math.max(0, Math.max(c0.x, c1.x) - inkX),
    height: Math.max(0, Math.max(c0.y, c1.y) - inkY),
  };

  const hiddenParts = new Set(resolved.variant?.hiddenPrimitiveParts ?? []);
  const strokes = [
    ...resolved.definition.primitives,
    ...(resolved.variant?.additionalPrimitives ?? []),
  ]
    .filter((p) => !p.part || !hiddenParts.has(p.part))
    .flatMap((primitive) => {
      const pts =
        primitive.kind === "line"
          ? [primitive.from, primitive.to]
          : primitive.kind === "polyline"
            ? primitive.points
            : primitive.kind === "polygon"
              ? [...primitive.points, primitive.points[0]!]
              : primitive.kind === "path"
                ? parseStraightPath(primitive.data)
                : [];
      return pts
        .slice(1)
        .map(
          (to, idx) =>
            [
              transformPoint(pts[idx]!, { x: 0, y: 0 }, placed.placement!),
              transformPoint(to, { x: 0, y: 0 }, placed.placement!),
            ] as const,
        );
    });

  const hiddenPins = new Set(resolved.variant?.hiddenPinNames ?? []);
  const pinOffsets = new Map<
    string,
    {
      contact: Point;
      landing: Point;
      outward: Point;
      finePitch: boolean;
      role: string;
      visible: boolean;
    }
  >();
  for (const pin of resolved.definition.pins) {
    const visible =
      !hiddenPins.has(pin.name) && pin.presentation.visibility !== "implicit";
    const conn = resolveEndpointConnection(probeDoc, resolver, {
      kind: "terminal",
      instanceId: instance.id,
      pinName: pin.name,
    });
    if (!conn) continue;
    const outward = pinExit(pin, placed.placement!);
    const localLanding = pin.routing?.preferredLanding ?? pin.at;
    const finePitch = localLanding.x % 10 !== 0 || localLanding.y % 10 !== 0;
    pinOffsets.set(pin.name, {
      contact: conn.contactPoint,
      landing: conn.gridLanding,
      outward,
      finePitch,
      role: pin.role,
      visible,
    });
  }

  return {
    rotation: pose.rotation,
    mirror: pose.mirror,
    pinOffsets,
    inkBounds,
    hitBounds,
    strokes,
  };
}

export function filterLegalPosesV2(
  instance: Instance,
  kind: CompiledInstanceV2["kind"],
  resolver: SymbolResolver,
  fixed: ReadonlySet<string>,
  rightFacing: boolean,
  grid: number,
  conductingChannel?: readonly [string, string],
  logicalRoles?: NetRoles,
  rails?: CompiledCircuitIR["effectiveRails"],
  horizontalChannelAllowed = false,
): PoseOptionV2[] {
  if (fixed.has(instance.id)) {
    if (!instance.placement) return [];
    const opt = buildPoseOption(instance, instance.placement, resolver, grid);
    return opt ? [opt] : [];
  }
  const all = ALL_POSES.flatMap(
    (p) => buildPoseOption(instance, p, resolver, grid) ?? [],
  );
  if (!all.length) return [];

  const semantic = filterComponentPosesV2(
    instance,
    resolver,
    all,
    logicalRoles,
    rails,
    conductingChannel,
  );
  let filtered = semantic.length ? semantic : all;
  const channel = channelPinsV2(instance, resolver);
  const drainNet = channel && logicalRoles?.pinNet(instance.id, channel.drain);
  const mosCap =
    kind === "mos" &&
    drainNet !== undefined &&
    channel &&
    drainNet === logicalRoles?.pinNet(instance.id, channel.source);
  if (horizontalChannelAllowed || mosCap) {
    filtered = all;
  } else if (kind === "mos" || kind === "bjt") {
    const pins: readonly [string, string] | undefined =
      conductingChannel ??
      (channel &&
        (polarityV2(instance, resolver) === "p"
          ? [channel.source, channel.drain]
          : [channel.drain, channel.source]));
    filtered = pins
      ? all.filter((pose) => {
          const high = pose.pinOffsets.get(pins[0]);
          const low = pose.pinOffsets.get(pins[1]);
          return high?.outward.y === -1 && low?.outward.y === 1;
        })
      : all.filter(({ rotation }) => rotation === 0 || rotation === 180);
  } else if (kind === "block") {
    const ordered = filtered.filter((p) =>
      keepsOrder(instance, resolver, {
        rotation: p.rotation,
        mirror: p.mirror,
      }),
    );
    if (ordered.length) filtered = ordered;
    const upright = filtered.filter((p) => p.rotation === 0);
    if (upright.length) filtered = upright;
    if (rightFacing) {
      const right = filtered.filter((p) =>
        [...p.pinOffsets.values()].some(
          (pin) => pin.role.includes("output") && pin.outward.x > 0,
        ),
      );
      const natural = filtered.filter(
        (p) => p.rotation === 0 && p.mirror === "none",
      );
      if (right.length) filtered = right;
      else if (natural.length) filtered = natural;
    }
  } else if (kind === "ground" || kind === "vdd") {
    const up = filtered.filter((p) => p.rotation === 0 && p.mirror === "none");
    if (up.length) filtered = up;
  } else if (kind === "source") {
    const kind = deviceDescriptor(
      instance.symbolId,
      resolver.projectContext,
    )?.deviceClass;
    const floating = !["+", "-"].some((pin) =>
      rails?.has(logicalRoles?.pinNet(instance.id, pin) ?? ""),
    );
    const preferred = filtered.filter((p) => {
      const plus = p.pinOffsets.get("+");
      const minus = p.pinOffsets.get("-");
      if (!plus || !minus) return false;
      if (kind === "current-source") return plus.contact.y !== minus.contact.y;
      return (
        kind === "voltage-source" &&
        (plus.contact.y < minus.contact.y ||
          (floating && plus.contact.y === minus.contact.y))
      );
    });
    if (preferred.length) filtered = preferred;
  }

  const unique: PoseOptionV2[] = [];
  const seen = new Set<string>();
  for (const p of filtered) {
    const sig = JSON.stringify([
      Math.round(p.inkBounds.x),
      Math.round(p.inkBounds.y),
      Math.round(p.inkBounds.width),
      Math.round(p.inkBounds.height),
      [...p.pinOffsets.entries()]
        .filter(([, v]) => v.visible)
        .sort(([a], [b]) => compareIds(a, b))
        .map(([k, v]) => [
          k,
          v.contact.x,
          v.contact.y,
          v.outward.x,
          v.outward.y,
        ]),
    ]);
    if (!seen.has(sig)) {
      seen.add(sig);
      unique.push(p);
    }
  }
  return unique;
}

export function estimateLabelRoomV2(
  document: SchematicDocument,
  resolver: SymbolResolver,
): Map<string, { width: number; height: number }> {
  const result = new Map<string, { width: number; height: number }>();
  let ctx: ReturnType<typeof createLabelClearanceContext> | undefined;
  try {
    ctx = createLabelClearanceContext(document, resolver);
  } catch {
    ctx = undefined;
  }
  if (!ctx) return result;
  for (const a of ctx.visible) {
    if (a.anchor.kind !== "object" || a.locked) continue;
    const owner = a.anchor.objectId;
    const measured = ctx.measure(a).bounds;
    const prev = result.get(owner) ?? { width: 0, height: 0 };
    result.set(owner, {
      width: Math.max(prev.width, Math.ceil(measured.width)),
      height: prev.height + Math.ceil(measured.height) + 4,
    });
  }
  return result;
}

export function computeCleanupV2(
  document: SchematicDocument,
  resolver: SymbolResolver,
):
  | {
      edits: SchematicEdit[];
      cleaned: SchematicDocument;
      freed: ReturnType<typeof freedAnnotations>;
      frozen: ReturnType<typeof freezePinGroups>;
    }
  | { error: AutoLayoutDiagnostic } {
  const freed = planningMemo(document, resolver, "freed-annotations", () =>
    freedAnnotations(document),
  );
  const frozen = planningMemo(document, resolver, "original-pin-groups", () =>
    freezePinGroups(document, resolver),
  );
  const lockedLabel = freed.find((a) => a.locked);
  if (lockedLabel) {
    return {
      error: {
        severity: "error",
        code: "AUTO_LAYOUT_RULE_UNSATISFIED",
        rule: "R2",
        message: `R2: annotation ${lockedLabel.id} is locked to a Route`,
      },
    };
  }
  const lockedRoute = document.routes.find((r) =>
    r.legs.some((leg) => leg.mode === "locked"),
  );
  if (lockedRoute) {
    return {
      error: {
        severity: "error",
        code: "AUTO_LAYOUT_RULE_UNSATISFIED",
        rule: "R2",
        message: `R2: Route ${lockedRoute.id} has a locked leg`,
      },
    };
  }

  const edits: SchematicEdit[] = preserveLabelClaims(document, freed);
  const deviceLabels = document.annotations.filter(
    (a) =>
      !a.locked &&
      a.binding?.kind === "net-name" &&
      a.anchor.kind === "object" &&
      document.connectivityEvidence.some(
        (e) =>
          e.kind === "name-claim" &&
          e.owner.kind === "net-label" &&
          e.owner.annotationId === a.id,
      ) &&
      document.instances.some(
        (i) => a.anchor.kind === "object" && i.id === a.anchor.objectId,
      ),
  );
  for (const annotation of [...freed, ...deviceLabels]) {
    if (annotation.anchor.kind !== "free") {
      edits.push({
        kind: "upsert_schematic_annotation",
        annotation: {
          ...annotation,
          anchor: {
            kind: "free",
            position: annotation.anchor.fallbackPosition,
          },
        },
      });
    }
  }
  for (const route of document.routes) {
    edits.push({ kind: "remove_route_geometry", routeId: route.id });
  }
  for (const junction of document.junctions) {
    edits.push({ kind: "remove_junction", junctionId: junction.id });
  }
  const removed = preview(document, resolver, edits);
  if (!removed.ok) {
    return {
      error: {
        severity: "error",
        code: "AUTO_LAYOUT_RULE_UNSATISFIED",
        rule: "R10",
        message: `R10: cleanup rejected: ${JSON.stringify(removed.diagnostics)}`,
      },
    };
  }
  edits.push(...restorePinGroups(frozen, removed.document, resolver));
  edits.push(
    ...restoreBulkPins(
      freezePinGroups(document, resolver, { includeBulk: true }),
      frozen,
      removed.document,
      resolver,
    ),
  );
  for (const annotation of deviceLabels) {
    edits.push({ kind: "upsert_schematic_annotation", annotation });
  }
  const cleaned = preview(document, resolver, edits);
  if (!cleaned.ok) {
    return {
      error: {
        severity: "error",
        code: "AUTO_LAYOUT_RULE_UNSATISFIED",
        rule: "R10",
        message: `R10: cleanup rejected: ${JSON.stringify(cleaned.diagnostics)}`,
      },
    };
  }
  return { edits, cleaned: cleaned.document, freed, frozen };
}

export function computeFlowPairsV2(
  cleaned: SchematicDocument,
  nonMarkerDevices: readonly Instance[],
  resolver: SymbolResolver,
  logicalRoles: NetRoles,
  effectiveRails: ReadonlyMap<string, "supply" | "ground">,
  groups: readonly RecognizedGroup[],
  substructures: readonly {
    members: readonly { instanceIds: readonly string[] }[];
  }[],
  symComps: readonly {
    pairs: readonly [string, string][];
    axis: readonly string[];
  }[],
) {
  const graph = signalFlowGraphV2(
    cleaned,
    [...nonMarkerDevices],
    resolver,
    logicalRoles,
    effectiveRails,
  );
  const symCompOf = new Map<string, number>();
  symComps.forEach((comp, idx) => {
    for (const [l, r] of comp.pairs) {
      symCompOf.set(l, idx);
      symCompOf.set(r, idx);
    }
    for (const ax of comp.axis) symCompOf.set(ax, idx);
  });
  const motifSets: Set<string>[] = [
    ...groups.map(
      (g) =>
        new Set([
          ...g.members,
          ...(g.extraMemberIds ?? []),
          ...(g.tailInstanceId ? [g.tailInstanceId] : []),
        ]),
    ),
    ...substructures.map(
      (sub) => new Set(sub.members.flatMap((m) => m.instanceIds)),
    ),
  ];
  const shareMotif = (a: string, b: string) =>
    (symCompOf.has(a) && symCompOf.get(a) === symCompOf.get(b)) ||
    motifSets.some((set) => set.has(a) && set.has(b));

  const seen = new Set<string>();
  const pairs = graph.pairs.flatMap(({ aId, bId, sign }) => {
    const key = JSON.stringify([aId, bId]);
    if (shareMotif(aId, bId) || seen.has(key)) return [];
    seen.add(key);
    return [{ aId, bId, sign }];
  });
  return { pairs, feedbackDevices: new Set(graph.sccOf.keys()) };
}

// Moving a cell cannot separate two of its own pin names. During
// recovery only, apply the usual rail preference to the readable
// orientations. Do not change a signal block's polarity constraints.
export function readableCellLayoutV2(
  ir: CompiledCircuitIR,
  resolver: SymbolResolver,
  stopped: () => boolean,
): CompiledCircuitIR | undefined {
  const { presentation } = ir.cleaned;
  const profile = resolveDocumentStyleProfile(presentation);
  const instances = new Map(ir.instances);
  let changed = false;
  for (const instance of ir.cleaned.instances) {
    if (stopped()) return;
    const entry = instances.get(instance.id);
    if (entry?.kind !== "other" || entry.fixed) continue;
    const resolved = resolveInstanceSymbol(resolver, instance);
    if (!resolved?.definition.hierarchicalBlock) continue;
    const cellProfile = objectStyleProfile(profile, instance);
    const clear = ({
      rotation,
      mirror,
    }: Pick<Placement, "rotation" | "mirror">) => {
      if (stopped()) return false;
      const names = resolvePinNamePresentations(
        resolved.definition,
        resolved.variant?.hiddenPinNames ?? [],
        {
          ...instance,
          placement: { rotation, mirror, position: { x: 0, y: 0 } },
        },
        cellProfile,
        presentation,
      );
      return !names.some(
        ({ inkBounds }, i) =>
          stopped() ||
          names.some(
            (other, j) => j < i && rectsOverlap(inkBounds, other.inkBounds),
          ),
      );
    };
    if (entry.poses.every(clear)) continue;
    const alternatives = ALL_POSES.filter(clear).flatMap(
      (p) => buildPoseOption(instance, p, resolver, ir.grid) ?? [],
    );
    if (!alternatives.length || stopped()) return;
    const poses = filterComponentPosesV2(
      instance,
      resolver,
      alternatives,
      ir.logicalRoles,
      ir.effectiveRails,
    );
    if (!poses.length) return;
    instances.set(instance.id, { ...entry, poses });
    changed = true;
  }
  return changed ? { ...ir, instances } : undefined;
}
