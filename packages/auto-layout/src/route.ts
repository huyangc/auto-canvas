import { runRule } from "./rule-trace.js";
import {
  decoupledSignalPortClusters,
  isPortSymbol,
} from "./multi-port-nets.js";
import {
  plannedWireChannels,
  planChannelBypass,
} from "./planned-wire-channels.js";
import { parallelWireClearance } from "./parallel-wire-clearance.js";
import { planningMemo, plannedGeometry } from "./planning-reuse.js";
import {
  deriveElectricalTopologyProjection,
  endpointKey,
  isVisibleEndpoint,
  resolveEndpointConnection,
  resolveDocumentLogicalNets,
  visibleInstanceBounds,
} from "@icm/derived";
import {
  MAX_SCHEMATIC_EDITS_PER_TRANSACTION,
  documentObjectIds,
  planRouteNet,
  planWireBatch as planWireBatchOnce,
  type SchematicEdit,
} from "@icm/edit-engine";
import {
  deriveStableId,
  routeEndpoints,
  type SchematicDocument,
} from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import {
  MAX_CHANNEL_TRACKS,
  compareNetSpans,
  crossingNetPairs,
  netSpan,
  discoverChannelTracks,
  protectedObjects,
} from "./global-route-order.js";
import { railCrossingMetrics } from "./readability-rail-crossings.js";
import { markerOffset, pinPoints, integerPoint } from "./geometry.js";
import { channelPins, isMos, type NetRoles } from "./net-roles.js";
import {
  extraHostSeated,
  extraRailHosts,
  powerHosts,
} from "./place-markers.js";
import { isMarker } from "./placement-connectivity.js";
import { railMarkerClaim } from "./rail-marker-identity.js";
import { compareIds, recognizeSubstructures } from "./recognize.js";
import {
  auditRouting,
  auditWithPairs,
  floatingPins,
  crossingsByNet,
  missingConnections,
  unconnectedNets,
} from "./routing-audit.js";
import {
  preview,
  restorePinGroups,
  terminalPartition,
  lostNameClaim,
  type ReplayCheck,
} from "./transaction.js";
import {
  assignRailHosts,
  samePin,
  touchingPins,
  type PinContact,
  type TerminalRef,
} from "./pin-contacts.js";
import type {
  AutoLayoutDiagnostic,
  AutoLayoutResult,
  AutoLayoutOptions,
  RecognizedGroup,
} from "./types.js";

// Stub routes share the same immutable trial snapshots as net routes.
const planWireBatch: typeof planWireBatchOnce = (
  document,
  resolver,
  input,
  limit,
  options,
) =>
  planningMemo(
    document,
    resolver,
    `wire-batch:${JSON.stringify([input, limit, options])}`,
    () => planWireBatchOnce(document, resolver, input, limit, options),
  );

/** Reserve the whole wire-id family before authoring stubs or fallback labels. */
export function freshWirePlan(
  document: SchematicDocument,
  reservedIds: ReadonlySet<string>,
  prefix: string,
  parts: string[],
  plan: (id: string) => ReturnType<typeof planWireBatch>,
):
  | (Exclude<ReturnType<typeof planWireBatch>, string> & { id: string })
  | string {
  const occupied = new Set([...reservedIds, ...documentObjectIds(document)]);
  const maxAttempts = 64;
  let collision: string | undefined;
  for (let salt = 0; salt < maxAttempts; salt++) {
    const id = deriveStableId(
      prefix,
      ...parts,
      ...(salt ? [String(salt)] : []),
    );
    const intent = prefix === "auto-layout-label" ? `${id}-stub` : id;
    collision = [
      id,
      ...["-route", "-net", "-from-junction", "-to-junction"].map(
        (suffix) => `${intent}${suffix}`,
      ),
    ].find((value) => occupied.has(value));
    if (collision) continue;
    const result = plan(id);
    if (typeof result === "string") return result;
    const generated = result.edits.flatMap((edit) =>
      edit.kind === "set_route_path"
        ? [edit.route.id]
        : edit.kind === "attach_endpoint_to_route"
          ? [edit.firstRouteId, edit.secondRouteId]
          : edit.kind === "upsert_schematic_annotation"
            ? [edit.annotation.id]
            : edit.kind === "add_junction"
              ? [
                  edit.junctionId,
                  ...(edit.split
                    ? [edit.split.firstRouteId, edit.split.secondRouteId]
                    : []),
                ]
              : [],
    );
    collision = generated.find((value) => occupied.has(value));
    if (!collision) return { ...result, id };
  }
  throw new Error(
    `${prefix} exhausted ${maxAttempts} id attempts: ${collision}`,
  );
}

interface RoutingTarget {
  pins: TerminalRef[];
  /** An exact contact stub: one wire between exactly these two pins. */
  stub?: true;
  freeEnd?: { x: number; y: number };
  trunk?: { start: { x: number; y: number }; end: { x: number; y: number } };
}

export interface PinGroup {
  netId: string;
  pins: TerminalRef[];
  named: boolean;
  contacts: PinContact[];
  portAssociations?: PinContact[];
  needsPowerStub: boolean;
}

/** Freeze membership before removal, placement or routing can rename Nets. */
export function freezePinGroups(
  document: SchematicDocument,
  resolver: SymbolResolver,
  options: { includeBulk?: boolean; stopped?: () => boolean } = {},
): PinGroup[] {
  const { stopped } = options;
  const projection = deriveElectricalTopologyProjection(document, resolver);
  if (stopped?.()) return [];
  const names = resolveDocumentLogicalNets(document);
  if (stopped?.()) return [];
  const groups = new Map<string, PinGroup>();
  for (const instance of [...document.instances].sort((a, b) =>
    compareIds(a.id, b.id),
  )) {
    for (const pin of resolver.resolve(
      instance.symbolId,
      instance.symbolVariantId,
    )?.definition.pins ?? []) {
      const ref = { instanceId: instance.id, pinName: pin.name };
      if (
        !options.includeBulk &&
        ((isMos(instance.symbolId) && pin.name === "B") ||
          !isVisibleEndpoint(document, resolver, { kind: "terminal", ...ref }))
      )
        continue;
      const netId = projection.endpointToBaseNet.get(
        endpointKey({ kind: "terminal", ...ref }),
      );
      if (!netId) continue;
      const group = groups.get(netId) ?? {
        netId,
        pins: [],
        contacts: [],
        needsPowerStub: false,
        named: Boolean(names.byBaseNetId.get(netId)?.name),
      };
      group.pins.push(ref);
      groups.set(netId, group);
    }
  }
  if (stopped?.()) return [];
  const contacts = touchingPins(document, resolver);
  if (stopped?.()) return [];
  const removed = new Set(
    [...document.routes, ...document.junctions].map((o) => o.id),
  );
  const instances = new Map(document.instances.map((i) => [i.id, i]));
  for (const group of groups.values()) {
    const byComponent = new Map<string, TerminalRef[]>();
    for (const pin of group.pins) {
      const component = projection.endpointToPhysicalComponent.get(
        endpointKey({ kind: "terminal", ...pin }),
      );
      if (component === undefined) continue;
      const members = byComponent.get(component) ?? [];
      members.push(pin);
      byComponent.set(component, members);
    }
    for (const members of byComponent.values()) {
      const ports = members.filter((p) =>
        isPortSymbol(instances.get(p.instanceId)!.symbolId),
      );
      if (ports.length !== 1) continue;
      for (const pin of members) {
        if (!isMarker(instances.get(pin.instanceId)!))
          (group.portAssociations ??= []).push([ports[0]!, pin]);
      }
    }
    group.contacts = contacts.filter((pair) =>
      pair.every((p) => group.pins.some((ref) => samePin(ref, p))),
    );
    group.needsPowerStub =
      group.pins.length === 1 &&
      document.connectivityEvidence.some(
        (e) =>
          e.kind === "name-claim" &&
          e.netId === group.netId &&
          e.owner.kind === "power-marker" &&
          removed.has(e.owner.objectId),
      );
  }
  return [...groups.values()];
}

/** R12/R43: preserve marker stubs and draw every remaining rail member. */
function powerTargets(
  document: SchematicDocument,
  resolver: SymbolResolver,
  group: PinGroup,
  role: "supply" | "ground",
  rail: boolean,
): RoutingTarget[] {
  const instances = new Map(document.instances.map((i) => [i.id, i]));
  const symbol = role === "ground" ? "ground" : "vdd-port";
  const markers = group.pins.filter(
    (p) => instances.get(p.instanceId)?.symbolId === symbol,
  );
  const points = pinPoints(document, resolver).filter((p) =>
    group.pins.some(
      (ref) => ref.instanceId === p.instanceId && ref.pinName === p.pinName,
    ),
  );
  const devices = document.instances
    .filter((i) => !isMarker(i))
    .sort((a, b) => compareIds(a.id, b.id));
  if (markers.length) {
    const ground = role === "ground";
    const assigned = assignRailHosts(
      markers,
      powerHosts(points, devices, resolver, ground),
      extraRailHosts(points, devices, resolver, ground),
      points.filter((p) => !isMarker(instances.get(p.instanceId)!)),
      group.contacts,
    );
    const targets: RoutingTarget[] = markers.flatMap((marker, index) => {
      const pair = assigned[index];
      const point = points.find((p) => samePin(p, marker));
      // T127: an extra host joins by stub only while the marker is seated;
      // otherwise the marker shares the last channel host, if any, as R6a.
      const seated =
        pair?.extra &&
        point &&
        extraHostSeated(document, resolver, point, pair.host, ground);
      const host = !pair
        ? undefined
        : !pair.extra || seated
          ? pair.host
          : pair.fallback;
      if (!host) return [];
      const ref = { instanceId: host.instanceId, pinName: host.pinName };
      // An extra host's stub leaves along the pin's exit, then turns to
      // approach the marker vertically: plan it from the host pin.
      return [{ pins: seated ? [ref, marker] : [marker, ref], stub: true }];
    });
    const remaining = group.pins.filter(
      (pin) =>
        !targets.some((target) => target.pins.some((ref) => samePin(pin, ref))),
    );
    const stubHosts = targets
      .map((target) =>
        target.pins.find(
          (pin) => !markers.some((marker) => samePin(marker, pin)),
        ),
      )
      .filter((pin): pin is TerminalRef => pin !== undefined);
    const isMosGate = (pin: { instanceId: string; pinName: string }) => {
      const inst = instances.get(pin.instanceId);
      return !!inst && isMos(inst.symbolId) && pin.pinName === "G";
    };
    const unnamedMultiGateStubs =
      stubHosts.length > 1 &&
      stubHosts.every((host) => isMosGate(host)) &&
      !railMarkerClaim(document, group.netId);
    if (remaining.length || unnamedMultiGateStubs) {
      // Include one stub's host so the trunk shares the marker's drawing, or
      // every gate-hosted stub on an unnamed rail where markers cannot merge by name.
      const hosts = unnamedMultiGateStubs ? stubHosts : stubHosts.slice(0, 1);
      const pins = [...remaining, ...hosts];
      const gateOnly =
        hosts.length > 0 &&
        hosts.every((host) => isMosGate(host)) &&
        remaining.every((pin) => isMosGate(pin));
      if (gateOnly) targets.unshift({ pins });
      else targets.unshift(...railTrunk(document, resolver, pins, role));
    }
    return targets;
  }
  if (group.needsPowerStub) {
    const pin = points[0];
    return pin
      ? [
          {
            pins: group.pins,
            freeEnd: {
              x: pin.point.x,
              y:
                pin.point.y +
                (role === "ground"
                  ? markerOffset(document)
                  : -markerOffset(document)),
            },
          },
        ]
      : [];
  }
  const cell = group.pins.find((p) =>
    ["port", "port-filled"].includes(
      instances.get(p.instanceId)?.symbolId ?? "",
    ),
  );
  const channel = points.filter((p) => {
    const i = instances.get(p.instanceId)!;
    return isMos(i.symbolId) ? ["D", "S"].includes(p.pinName) : !isMarker(i);
  });
  if (group.pins.length < 2) return [];
  // A source driving a passive chain counts as supply in R4 but reads as a
  // signal: only a net feeding several MOS channels is drawn as a trunk.
  const mosChannels = channel.filter((p) =>
    isMos(instances.get(p.instanceId)!.symbolId),
  );
  if (!cell && mosChannels.length < 2)
    return rail
      ? railTrunk(document, resolver, group.pins, role)
      : [{ pins: group.pins }];
  const cellPoint = points.find(
    (p) => p.instanceId === cell?.instanceId,
  )?.point;
  const y =
    cellPoint?.y ??
    (role === "ground"
      ? Math.max(...channel.map((p) => p.point.y)) + markerOffset(document)
      : Math.min(...channel.map((p) => p.point.y)) - markerOffset(document));
  return horizontalTrunk(group.pins, points, y);
}

function railTrunk(
  document: SchematicDocument,
  resolver: SymbolResolver,
  pins: TerminalRef[],
  role: "supply" | "ground",
): RoutingTarget[] {
  const all = pinPoints(document, resolver);
  const devices = new Set(
    document.instances.filter((i) => !isMarker(i)).map((i) => i.id),
  );
  const points = all.filter((p) => pins.some((ref) => samePin(p, ref)));
  const outerPins = points.filter((p) => devices.has(p.instanceId));
  const rowCentres = document.instances
    .filter((i) => devices.has(i.id) && i.placement)
    .map((i) => i.placement!.position.y);
  const level = points[0]!.point.y;
  const outsideRows =
    role === "ground"
      ? level > Math.max(...rowCentres)
      : level < Math.min(...rowCentres);
  // Split a level trunk at its pins. An explicit free trunk cannot pass over
  // intermediate pins, nor reuse a host already incident to a marker stub.
  if (
    outsideRows &&
    points.length > 1 &&
    points.every((p) => p.point.y === points[0]!.point.y)
  ) {
    const ordered = [...points].sort(
      (a, b) => a.point.x - b.point.x || compareIds(a.instanceId, b.instanceId),
    );
    const refs = ordered.map(({ instanceId, pinName }) => ({
      instanceId,
      pinName,
    }));
    return refs
      .slice(1)
      .map((pin, index) => ({ pins: [refs[index]!, pin], stub: true }));
  }
  const rows = all.filter((p) => devices.has(p.instanceId));
  const ys = (rows.length ? rows : outerPins.length ? outerPins : points).map(
    (p) => p.point.y,
  );
  // Keep the trunk between the outer pins and their default marker stubs.
  const y =
    role === "ground"
      ? Math.max(...ys) + markerOffset(document) / 2
      : Math.min(...ys) - markerOffset(document) / 2;
  return horizontalTrunk(pins, points, y);
}

/** A horizontal trunk spans its pins' columns. Pins sharing one column have no
 * span to share: a trunk widened around them would be tapped only at its
 * centre and leave both of its ends open, so join them with the plain tree. */
function horizontalTrunk(
  pins: TerminalRef[],
  points: ReturnType<typeof pinPoints>,
  y: number,
): RoutingTarget[] {
  const left = Math.min(...points.map((p) => p.point.x));
  const right = Math.max(...points.map((p) => p.point.x));
  return left === right
    ? [{ pins }]
    : [{ pins, trunk: { start: { x: left, y }, end: { x: right, y } } }];
}

function signalPriority(
  group: PinGroup,
  structures: RecognizedGroup[],
): number {
  return Math.min(
    2,
    ...structures
      .filter((g) =>
        g.members.some((id) => group.pins.some((p) => p.instanceId === id)),
      )
      .map((g) => (g.kind === "current-mirror" ? 1 : 0)),
  );
}

/** One label on a short outward stub for each physically disconnected group. */
function fallbackLabels(
  document: SchematicDocument,
  resolver: SymbolResolver,
  group: PinGroup,
  reservedIds: ReadonlySet<string>,
): SchematicEdit[] {
  if (!group.named) return [];
  const projection = deriveElectricalTopologyProjection(document, resolver);
  const components = new Map<string, TerminalRef>();
  for (const pin of group.pins) {
    const key = endpointKey({ kind: "terminal", ...pin });
    const component = projection.endpointToPhysicalComponent.get(key) ?? key;
    if (!components.has(component)) components.set(component, pin);
  }
  if (components.size < 2) return [];
  const edits: SchematicEdit[] = [];
  for (const pin of components.values()) {
    const endpoint = { kind: "terminal" as const, ...pin };
    const connection = resolveEndpointConnection(document, resolver, endpoint);
    const netId = projection.endpointToBaseNet.get(endpointKey(endpoint));
    if (!connection || !netId) continue;
    const direction = connection.outward ?? { x: 1, y: 0 };
    const length = document.presentation.grid * 2;
    const point = integerPoint({
      x: connection.gridLanding.x + direction.x * length,
      y: connection.gridLanding.y + direction.y * length,
    });
    const stub = freshWirePlan(
      document,
      reservedIds,
      "auto-layout-label",
      [document.id, endpointKey(endpoint)],
      (id) =>
        planWireBatch(
          document,
          resolver,
          {
            id: `${id}-stub`,
            from: { kind: "endpoint", endpoint },
            to: { kind: "free", point },
          },
          MAX_SCHEMATIC_EDITS_PER_TRANSACTION,
          { keepClear: true, netScope: "base" },
        ),
    );
    // No clear stub: this pin stays an unrouted member, already reported.
    if (typeof stub === "string") continue;
    edits.push(...stub.edits, {
      kind: "upsert_schematic_annotation",
      annotation: {
        id: stub.id,
        kind: "net-label",
        netId,
        binding: { kind: "net-name", netId },
        anchor: { kind: "free", position: point },
        alignment: "start",
        rotation: 0,
        locked: false,
      },
    });
  }
  return edits;
}

function protectedRoutingNets(
  document: SchematicDocument,
  protectedIds: ReadonlySet<string>,
) {
  return new Set(
    [
      ...document.routes.filter(
        (r) =>
          protectedIds.has(r.id) ||
          r.members ||
          r.legs.some(
            (l) =>
              l.mode === "locked" ||
              protectedIds.has(l.id) ||
              (l.to.kind === "bend" && protectedIds.has(l.to.bendId)),
          ),
      ),
      ...document.junctions.filter((j) => protectedIds.has(j.id) || j.members),
    ].map((o) => o.netId),
  );
}

/** Retry only the physically incomplete base nets of the selected placement. */
export function rescueUnjoinedNets(
  source: SchematicDocument,
  resolver: SymbolResolver,
  result: AutoLayoutResult,
  doc: SchematicDocument,
  stopped: () => boolean,
) {
  const deficits = (d: SchematicDocument) => {
    const split = unconnectedNets(d, resolver);
    const floating = floatingPins(d, resolver);
    return {
      nets: new Set([...split, ...floating].map((p) => p.netId)),
      count: split.reduce((n, g) => n + g.count, floating.length),
    };
  };
  let remaining = deficits(doc);
  if (!remaining.count) return { result, final: doc };
  const partition = terminalPartition(doc, resolver);
  const sourceIds = documentObjectIds(source);
  const protectedIds = protectedObjects(doc);
  const protectedNets = protectedRoutingNets(doc, protectedIds);
  for (const group of freezePinGroups(doc, resolver)) {
    if (stopped() || !remaining.count) break;
    const { netId, pins } = group;
    if (
      !remaining.nets.has(netId) ||
      protectedIds.has(netId) ||
      protectedNets.has(netId) ||
      pins.length < 2
    )
      continue;
    const reservedIds = new Set([...sourceIds, ...documentObjectIds(doc)]);
    const cut: SchematicEdit[] = [];
    // Remove only stubs generated by fallbackLabels in this transaction.
    const labels = doc.annotations.filter(
      (a) =>
        a.kind === "net-label" &&
        a.netId === netId &&
        a.id.startsWith("auto-layout-label-") &&
        !sourceIds.has(a.id),
    );
    if (labels.some((a) => a.locked || protectedIds.has(a.id))) continue;
    for (const a of labels) {
      cut.push({ kind: "remove_schematic_annotation", annotationId: a.id });
      const route = doc.routes.find((r) => r.id === a.id + "-stub-route");
      if (route) cut.push({ kind: "remove_route_geometry", routeId: route.id });
      const dot = doc.junctions.find(
        (j) => j.id === a.id + "-stub-to-junction",
      );
      if (dot) cut.push({ kind: "remove_junction", junctionId: dot.id });
    }
    const removed = preview(doc, resolver, cut);
    if (!removed.ok) continue;
    const restore = restorePinGroups([group], removed.document, resolver);
    const cleared = preview(removed.document, resolver, restore);
    if (!cleared.ok) continue;
    let plan;
    try {
      plan = planRouteNet(
        cleared.document,
        resolver,
        { target: { kind: "pins", pins } },
        MAX_SCHEMATIC_EDITS_PER_TRANSACTION,
        {
          netScope: "base",
          components: "physical",
          pathSearch: "hanan-fallback",
          crossingCost: 100 * doc.presentation.grid,
          reservedIds,
        },
      );
    } catch {
      continue;
    }
    const edits = [...result.edits, ...cut, ...restore, ...plan.edits];
    if (edits.length > MAX_SCHEMATIC_EDITS_PER_TRANSACTION) continue;
    const replay = preview(source, resolver, edits);
    if (!replay.ok) continue;
    const after = replay.document;
    const next = deficits(after);
    if (
      next.count >= remaining.count ||
      auditRouting(after, resolver).unsafeProblems.length ||
      terminalPartition(after, resolver) !== partition ||
      lostNameClaim(doc, after)
    )
      continue;
    remaining = next;
    doc = after;
    result = {
      ...result,
      edits,
      diagnostics: result.diagnostics.filter(
        (d) =>
          remaining.nets.has(netId) ||
          d.code !== "AUTO_LAYOUT_NET_UNROUTED" ||
          !d.message.startsWith(`Net ${netId}: `),
      ),
    };
  }
  return { result, final: doc };
}

/** Stepwise validation normalizes Base Net ids; one replay normalizes only at
 * the end. Translate references to existing Nets back to frozen input ids.
 * Newly created Nets inside a wire batch retain their authored ids. */
function replayEdits(
  document: SchematicDocument,
  frozen: PinGroup[],
  group: PinGroup,
  edits: SchematicEdit[],
): SchematicEdit[] {
  const original = new Map(
    frozen.flatMap((g) =>
      g.pins.map(
        (p) => [endpointKey({ kind: "terminal", ...p }), g.netId] as const,
      ),
    ),
  );
  const ids = new Map(
    document.nets.flatMap((net) => {
      const pin = net.terminals[0];
      const id = pin && original.get(endpointKey({ kind: "terminal", ...pin }));
      return id ? [[net.id, id] as const] : [];
    }),
  );
  const created = new Set(
    edits.flatMap((e) =>
      e.kind === "add_junction" && e.createNet
        ? [e.netId]
        : e.kind === "connect_endpoints" && e.newNetId
          ? [e.newNetId]
          : [],
    ),
  );
  const netId = (id: string) =>
    ids.get(id) ?? (created.has(id) ? id : group.netId);
  return edits.map((edit) => {
    if (edit.kind === "add_junction")
      return { ...edit, netId: netId(edit.netId) };
    if (edit.kind === "set_route_path")
      return {
        ...edit,
        route: { ...edit.route, netId: netId(edit.route.netId) },
      };
    if (edit.kind === "upsert_schematic_annotation") {
      const annotation = edit.annotation;
      return {
        ...edit,
        annotation: {
          ...annotation,
          ...(annotation.netId ? { netId: netId(annotation.netId) } : {}),
          ...(annotation.binding?.kind === "net-name"
            ? {
                binding: {
                  ...annotation.binding,
                  netId: netId(annotation.binding.netId),
                },
              }
            : {}),
        },
      };
    }
    return edit;
  });
}

interface RoutedDocument {
  document: SchematicDocument;
  edits: SchematicEdit[];
  diagnostics: AutoLayoutDiagnostic[];
  problem?: string;
}

interface GroupRouting extends RoutedDocument {
  failed?: boolean;
}

/** The same R12–R14 procedure is used for the first pass and each R95 retry. */
function routeGroup(
  document: SchematicDocument,
  resolver: SymbolResolver,
  frozen: PinGroup[],
  group: PinGroup,
  roles: NetRoles,
  signalTrunks: boolean,
  reservedIds: ReadonlySet<string>,
  points: ReturnType<typeof pinPoints>,
  reservedKey: string,
  sharedLandings = false,
  chooseRailTrack = false,
  canRescue: () => boolean,
  stopped?: () => boolean,
  channel?: ReturnType<typeof planChannelBypass>,
): GroupRouting {
  let working = document;
  let failed = false;
  const edits: SchematicEdit[] = [];
  const diagnostics: AutoLayoutDiagnostic[] = [];
  const power = (g: PinGroup) =>
    ["supply", "ground"].includes(roles.byNet.get(g.netId) ?? "");
  const clusters = decoupledSignalPortClusters(
    working,
    group.netId,
    group.pins,
    roles,
    group.contacts,
    points,
    group.portAssociations,
    { allowRails: true },
  );
  const targets: RoutingTarget[] = clusters
    ? clusters.map((c) => ({ pins: [c.port, ...c.hosts] }))
    : power(group)
      ? powerTargets(
          working,
          resolver,
          group,
          roles.byNet.get(group.netId) as "supply" | "ground",
          roles.rails.has(group.netId),
        )
      : [{ pins: group.pins }];
  // R38: freeze and wire direct contacts on every Net before the general tree.
  // Whole-list reconciliation then has no missing physical connection to add.
  const contacts = group.contacts.filter((pair) => {
    if (
      clusters?.some(
        (c) =>
          pair.some((p) => samePin(p, c.port)) &&
          pair.some((p) => c.hosts.some((h) => samePin(h, p))),
      )
    )
      return false;
    const [a, b] = pair.map(
      (ref) => points.find((p) => samePin(ref, p))!.point,
    );
    return (
      (a!.x !== b!.x || a!.y !== b!.y) &&
      !targets.some(
        (t) =>
          t.stub && pair.every((p) => t.pins.some((ref) => samePin(p, ref))),
      )
    );
  });
  targets.unshift(
    ...contacts.map((pins): RoutingTarget => ({ pins, stub: true })),
  );
  let failure: string | undefined;
  const unjoinedPins: TerminalRef[] = [];
  // A physical landing shared by two same-net terminals is one routing site.
  // Keep just one representative; never ask the tree for a zero-length edge.
  const sites = sharedLandings
    ? new Map(
        points.map((p) => [
          endpointKey({
            kind: "terminal",
            instanceId: p.instanceId,
            pinName: p.pinName,
          }),
          JSON.stringify(p.point),
        ]),
      )
    : undefined;
  for (const raw of targets) {
    if (stopped?.())
      return {
        document: working,
        edits,
        diagnostics,
        failed: true,
        problem: "aborted",
      };
    const seen = new Set<string>();
    const target = !sites
      ? raw
      : {
          ...raw,
          pins: raw.pins.filter((pin) => {
            const k = endpointKey({ kind: "terminal", ...pin }),
              site = sites.get(k) ?? k;
            if (seen.has(site)) return false;
            seen.add(site);
            return true;
          }),
        };
    if (target.pins.length < 2 && !target.freeEnd) continue;
    let planned: SchematicEdit[];
    let previewed: SchematicDocument | undefined;
    try {
      if (target.stub || target.freeEnd) {
        // Pin-to-pin stubs preserve exact contacts; a singleton claim
        // instead needs a clearance-checked wire to its outward free end.
        const source = target.pins[0]!;
        const host = target.pins[1]!;
        const stub = freshWirePlan(
          working,
          reservedIds,
          "auto-layout-stub",
          [
            working.id,
            target.freeEnd
              ? `${source.instanceId}.${source.pinName}`
              : JSON.stringify([source, host]),
          ],
          (id) =>
            planWireBatch(
              working,
              resolver,
              {
                id,
                from: {
                  kind: "endpoint",
                  endpoint: { kind: "terminal", ...source },
                },
                to: target.freeEnd
                  ? { kind: "free", point: target.freeEnd }
                  : {
                      kind: "endpoint",
                      endpoint: { kind: "terminal", ...host },
                    },
              },
              MAX_SCHEMATIC_EDITS_PER_TRANSACTION,
              { keepClear: true, netScope: "base" },
            ),
        );
        if (typeof stub === "string") throw new Error(stub);
        planned = stub.edits;
      } else {
        const trunks: Array<RoutingTarget["trunk"]> = [target.trunk];
        if (signalTrunks && !power(group) && target.pins.length >= 3) {
          const pins = points.filter((p) =>
            target.pins.some((ref) => samePin(ref, p)),
          );
          const xs = pins.map((p) => p.point.x).sort((a, b) => a - b);
          const ys = pins.map((p) => p.point.y).sort((a, b) => a - b);
          const median = (values: number[]) =>
            Math.round(
              (values[Math.floor((values.length - 1) / 2)]! +
                values[Math.floor(values.length / 2)]!) /
                2,
            );
          const x = median(xs),
            y = median(ys);
          if (xs[0] !== xs.at(-1))
            trunks.push({ start: { x: xs[0]!, y }, end: { x: xs.at(-1)!, y } });
          if (ys[0] !== ys.at(-1))
            trunks.push({ start: { x, y: ys[0]! }, end: { x, y: ys.at(-1)! } });
        }
        if (
          chooseRailTrack &&
          target.trunk &&
          target.trunk.start.y === target.trunk.end.y
        ) {
          const pins = points
            .filter((p) => target.pins.some((ref) => samePin(ref, p)))
            .map((p) => p.point);
          for (const y of discoverChannelTracks(
            working,
            resolver,
            pins,
            "y",
            true,
          )) {
            if (trunks.length >= MAX_CHANNEL_TRACKS) break;
            if (y !== target.trunk.start.y)
              trunks.push({
                start: { ...target.trunk.start, y },
                end: { ...target.trunk.end, y },
              });
          }
        }
        // The primary pass keeps a complete preferred trunk. In the alternate
        // pass the spanning tree competes with the explicit tracks.
        if (target.trunk) trunks.push(undefined);
        let best:
          | {
              plan: ReturnType<typeof planRouteNet>;
              score: number[];
              document?: SchematicDocument;
            }
          | undefined;
        let reason: unknown;
        for (const trial of [...trunks, "rescue" as const]) {
          const rescue = trial === "rescue";
          if (rescue && ((best && !best.plan.unjoined?.length) || !canRescue()))
            break;
          const trunk = trial === "rescue" ? undefined : trial;
          if (stopped?.())
            return {
              document: working,
              edits,
              diagnostics,
              failed: true,
              problem: "aborted",
            };
          try {
            // Routing alternatives and repair trials can revisit the same
            // immutable snapshot. Keep the validated net plan within this
            // public planning call, keyed by every varying routing input.
            const request = {
              target: { kind: "pins" as const, pins: target.pins },
              ...(trunk ? { trunk } : !clusters && channel ? { channel } : {}),
            };
            const routed = planningMemo(
              working,
              resolver,
              `route-net:${rescue}:${reservedKey}:${JSON.stringify(request)}`,
              () => {
                try {
                  return {
                    plan: planRouteNet(
                      working,
                      resolver,
                      request,
                      MAX_SCHEMATIC_EDITS_PER_TRANSACTION,
                      {
                        netScope: "base",
                        components: "physical",
                        partial: true,
                        pathSearch: rescue ? "hanan-fallback" : "pattern",
                        crossingCost: 20 * working.presentation.grid,
                        reservedIds,
                      },
                    ),
                  };
                } catch (error) {
                  return { error };
                }
              },
            );
            if ("error" in routed) throw routed.error;
            const candidate = routed.plan;
            if (
              (!rescue && trunks.length === 1) ||
              (!chooseRailTrack &&
                target.trunk &&
                trunk &&
                !candidate.unjoined?.length)
            ) {
              best = { plan: candidate, score: [] };
              if (candidate.unjoined?.length) continue;
              break;
            }
            const next = preview(working, resolver, candidate.edits);
            if (!next.ok) throw new Error(JSON.stringify(next.diagnostics));
            const audit = auditRouting(next.document, resolver);
            if (rescue) {
              if (
                (!best ||
                  (candidate.unjoined?.length ?? 0) <
                    (best.plan.unjoined?.length ?? 0)) &&
                audit.unsafeProblems.every((problem) =>
                  auditRouting(working, resolver).unsafeProblems.includes(
                    problem,
                  ),
                )
              ) {
                best = { plan: candidate, score: [], document: next.document };
              }
              break;
            }
            const score = [
              candidate.unjoined?.length ?? 0,
              audit.crossings,
              audit.bends,
              audit.wireLength,
            ];
            if (
              !best ||
              score.some(
                (v, i) =>
                  v < best!.score[i]! &&
                  score.slice(0, i).every((p, j) => p === best!.score[j]),
              )
            )
              best = { plan: candidate, score, document: next.document };
          } catch (error) {
            reason = error;
          }
        }
        if (!best) throw reason;
        planned = best.plan.edits;
        previewed = best.document;
        if (best.plan.unjoined?.length) {
          failure ??= best.plan.unjoined[0]!.reason;
          unjoinedPins.push(
            ...best.plan.unjoined.flatMap((component) =>
              component.endpoints.flatMap((endpoint) =>
                endpoint.kind === "terminal"
                  ? [
                      {
                        instanceId: endpoint.instanceId,
                        pinName: endpoint.pinName,
                      },
                    ]
                  : [],
              ),
            ),
          );
        }
      }
    } catch (error) {
      const coveredByTree =
        !target.freeEnd &&
        target.stub &&
        contacts.some((pair) => pair === raw.pins) &&
        targets.some(
          (other) =>
            !other.stub &&
            !other.freeEnd &&
            target.pins.every((pin) =>
              other.pins.some((ref) => samePin(pin, ref)),
            ),
        );
      if (coveredByTree) continue;
      failed = true;
      failure ??= error instanceof Error ? error.message : String(error);
      unjoinedPins.push(...target.pins);
      if (
        target.freeEnd ||
        (target.stub && contacts.some((pair) => pair === raw.pins))
      )
        return {
          document: working,
          edits,
          diagnostics,
          problem: `R10: ${target.freeEnd ? "singleton power stub" : "touching-pin stub"} for ${group.netId}: ${failure}`,
        };
      continue;
    }
    if (!planned.length) continue;
    if (!previewed) {
      const next = preview(working, resolver, planned);
      if (!next.ok)
        return {
          document: working,
          edits,
          diagnostics,
          problem: `R10: routing transaction rejected: ${JSON.stringify(next.diagnostics)}`,
        };
      previewed = next.document;
    }
    edits.push(...replayEdits(working, frozen, group, planned));
    working = previewed;
  }
  if (failure) {
    diagnostics.push({
      severity: "warning",
      code: "AUTO_LAYOUT_NET_UNROUTED",
      rule: "R14",
      message: `Net ${group.netId}: ${failure}; pins: ${[...new Set(unjoinedPins.map((p) => `${p.instanceId}.${p.pinName}`))].join(", ")}`,
    });
    const labels = fallbackLabels(working, resolver, group, reservedIds);
    if (labels.length) {
      const next = preview(working, resolver, labels);
      if (!next.ok)
        return {
          document: working,
          edits,
          diagnostics,
          problem: `R10: fallback transaction rejected: ${JSON.stringify(next.diagnostics)}`,
        };
      edits.push(...replayEdits(working, frozen, group, labels));
      working = next.document;
    }
  }
  return { document: working, edits, diagnostics, failed };
}

/** True when a route segment passes through the interior of a box. */
function segmentCrossesInterior(
  a: { x: number; y: number },
  b: { x: number; y: number },
  box: { x: number; y: number; width: number; height: number },
) {
  const eps = 1e-3;
  const xMin = box.x + eps;
  const xMax = box.x + box.width - eps;
  const yMin = box.y + eps;
  const yMax = box.y + box.height - eps;
  if (xMin >= xMax || yMin >= yMax) return false;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  let t0 = 0;
  let t1 = 1;
  for (const [p, q] of [
    [-dx, a.x - xMin],
    [dx, xMax - a.x],
    [-dy, a.y - yMin],
    [dy, yMax - a.y],
  ] as const) {
    if (Math.abs(p) < 1e-9) {
      if (q < 0) return false;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) return false;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return false;
        if (r < t1) t1 = r;
      }
    }
  }
  return t0 < t1;
}

/** R144 seeds the tree with the drawing convention before orthogonal routing. */
function routeCrossCoupled(
  document: SchematicDocument,
  resolver: SymbolResolver,
  frozen: PinGroup[],
  roles: NetRoles,
  reservedIds: ReadonlySet<string>,
) {
  let working = document;
  const edits: SchematicEdit[] = [];
  const nets = new Set<string>();
  const points = pinPoints(document, resolver);
  const instanceBounds = visibleInstanceBounds(document, resolver);
  const { structures } = recognizeSubstructures(document, roles);
  for (const pair of structures.filter(
    (s) => s.kind === "cross-coupled-pair",
  )) {
    const members = pair.members.flatMap((m) => m.instanceIds);
    if (members.length !== 2) continue;
    const [a, b] = members as [string, string];
    for (const [source, target] of [
      [a, b],
      [b, a],
    ] as const) {
      const sourcePins = channelPins(
        document.instances.find((i) => i.id === source)!.symbolId,
      );
      const targetPins = channelPins(
        document.instances.find((i) => i.id === target)!.symbolId,
      );
      if (!sourcePins || !targetPins) continue;
      const net = roles.pinNet(source, sourcePins.gate);
      if (!net || net !== roles.pinNet(target, targetPins.drain)) continue;
      const from = { instanceId: source, pinName: sourcePins.gate };
      const to = { instanceId: target, pinName: targetPins.drain };
      const g = points.find((p) => samePin(p, from))?.point;
      const d = points.find((p) => samePin(p, to))?.point;
      const group = frozen.find((group) =>
        group.pins.some((p) => samePin(p, from)),
      );
      if (!g || !d || !group?.pins.some((p) => samePin(p, to))) continue;
      const width = Math.abs(d.x - g.x);
      const height = Math.abs(d.y - g.y);
      if (!width || !height || width < height) continue;
      const corner = { x: d.x, y: g.y + Math.sign(d.y - g.y) * width };
      try {
        const wire = freshWirePlan(
          working,
          reservedIds,
          "auto-layout-cross",
          [document.id, source, target],
          (id) =>
            planWireBatch(
              working,
              resolver,
              {
                id,
                from: {
                  kind: "endpoint",
                  endpoint: { kind: "terminal", ...from },
                },
                to: { kind: "endpoint", endpoint: { kind: "terminal", ...to } },
                routingMode: "octilinear",
                waypoints: [corner],
              },
              MAX_SCHEMATIC_EDITS_PER_TRANSACTION,
              { netScope: "base" },
            ),
        );
        if (typeof wire === "string") continue;
        const next = preview(working, resolver, wire.edits);
        if (
          !next.ok ||
          auditRouting(next.document, resolver).problems.length >
            auditRouting(working, resolver).problems.length
        )
          continue;
        const added = next.document.routes.filter(
          (r) => !working.routes.some((o) => o.id === r.id),
        );
        const hitsSymbol = added.some((route) => {
          const geom = plannedGeometry(next.document, resolver, route);
          return geom?.segments.some((seg) =>
            instanceBounds.some(
              (b) =>
                b.id !== source &&
                b.id !== target &&
                segmentCrossesInterior(seg.from, seg.to, b.bounds),
            ),
          );
        });
        if (hitsSymbol) continue;
        edits.push(...replayEdits(working, frozen, group, wire.edits));
        working = next.document;
        nets.add(group.netId);
      } catch {
        // Optional geometry must never prevent the ordinary routing pass.
      }
    }
  }
  return { document: working, edits, nets };
}

interface RouteDocumentOptions {
  ripUp?: boolean;
  negotiated?: boolean;
  crossX?: boolean;
  hananRescue?: boolean;
  sharedLandings?: boolean;
  planWireChannels?: boolean;
}

export function routeDocument(
  document: SchematicDocument,
  resolver: SymbolResolver,
  frozen: PinGroup[],
  roles: NetRoles,
  structures: RecognizedGroup[],
  signalTrunks = true,
  options: RouteDocumentOptions = {},
  reservedIds: ReadonlySet<string> = new Set(),
  search?: AutoLayoutOptions["search"],
): RoutedDocument {
  const stopped = () =>
    !!search?.signal?.aborted ||
    (search?.deadline !== undefined && Date.now() >= search.deadline);
  const run = (incumbent?: RoutedDocument) =>
    routeDocumentOnce(
      document,
      resolver,
      frozen,
      roles,
      structures,
      signalTrunks,
      options,
      reservedIds,
      search,
      stopped,
      incumbent,
    );
  const ordinary = run();
  if (!options.planWireChannels || ordinary.problem === "aborted" || stopped())
    return ordinary;
  if (!runRule("R180-channels")) return ordinary;
  const candidate = run(ordinary);
  if (candidate === ordinary || candidate.problem || stopped()) return ordinary;
  const winner = ordinary.problem
    ? candidate
    : chooseChannelRoute(document, resolver, roles, ordinary, candidate);
  return stopped() ? ordinary : winner;
}

function chooseChannelRoute(
  document: SchematicDocument,
  resolver: SymbolResolver,
  roles: NetRoles,
  ordinary: RoutedDocument,
  candidate: RoutedDocument,
): RoutedDocument {
  // A later tree may cross a well-spaced channel. Judge complete routings at
  // this placement using the ordinary tree as incumbent, even at zero overlap.
  const audit = auditRouting(candidate.document, resolver);
  const baseline = auditRouting(ordinary.document, resolver);
  if (
    audit.unsafeProblems.some(
      (problem) => !baseline.unsafeProblems.includes(problem),
    )
  )
    return ordinary;
  const partition = terminalPartition(document, resolver);
  const primary = (result: RoutedDocument, unsafe: number) => {
    const [missing, crossings, rail, bends] = routingScore(
      result.document,
      resolver,
      roles,
    );
    return [
      Number(terminalPartition(result.document, resolver) !== partition),
      Number(!!lostNameClaim(document, result.document)),
      unsafe,
      missing,
      floatingPins(result.document, resolver).length,
      result.diagnostics.filter((d) => d.code === "AUTO_LAYOUT_NET_UNROUTED")
        .length,
      crossings,
      rail,
      bends,
    ];
  };
  const previous = primary(ordinary, baseline.unsafeProblems.length);
  const next = primary(candidate, audit.unsafeProblems.length);
  if (betterRoutingScore(previous, next)) return ordinary;
  if (betterRoutingScore(next, previous)) return candidate;
  const before = parallelWireClearance(ordinary.document, resolver);
  const after = parallelWireClearance(candidate.document, resolver);
  if (
    after.closeOverlapGrid > before.closeOverlapGrid ||
    after.shortfallGrid2 > before.shortfallGrid2
  )
    return ordinary;
  if (
    after.closeOverlapGrid < before.closeOverlapGrid ||
    after.shortfallGrid2 < before.shortfallGrid2 ||
    audit.wireLength < baseline.wireLength
  )
    return candidate;
  return ordinary;
}

function routeDocumentOnce(
  document: SchematicDocument,
  resolver: SymbolResolver,
  frozen: PinGroup[],
  roles: NetRoles,
  structures: RecognizedGroup[],
  signalTrunks: boolean,
  options: RouteDocumentOptions,
  reservedIds: ReadonlySet<string>,
  search: AutoLayoutOptions["search"] | undefined,
  stopped: () => boolean,
  incumbent?: RoutedDocument,
): RoutedDocument {
  let working = document;
  const edits: SchematicEdit[] = [];
  const diagnostics: AutoLayoutDiagnostic[] = [];
  const placed = new Set(
    document.instances.filter((i) => i.placement).map((i) => i.id),
  );
  const groups = frozen.map((g) => ({
    ...g,
    pins: g.pins.filter((p) => placed.has(p.instanceId)),
  }));
  const power = (g: PinGroup) =>
    ["supply", "ground"].includes(roles.byNet.get(g.netId) ?? "");
  const ordered = groups.sort(
    (a, b) =>
      Number(!power(a)) - Number(!power(b)) ||
      signalPriority(a, structures) - signalPriority(b, structures) ||
      compareIds(a.pins[0]?.instanceId ?? "", b.pins[0]?.instanceId ?? "") ||
      compareIds(a.netId, b.netId),
  );
  const interruptible = !!incumbent || options.negotiated;
  if (interruptible && stopped())
    return { document: working, edits, diagnostics, problem: "aborted" };
  const protectedIds = protectedObjects(document);
  const protectedNets = protectedRoutingNets(document, protectedIds);
  const channels = incumbent
    ? plannedWireChannels(
        document,
        resolver,
        groups.filter(
          (g) =>
            !power(g) &&
            !roles.rails.has(g.netId) &&
            !protectedIds.has(g.netId) &&
            !protectedNets.has(g.netId),
        ),
      )
    : undefined;
  // Bodies and captions are already in place. If every reserved track is
  // blocked even before the other nets are drawn, the incumbent is final.
  if (
    incumbent &&
    (!channels?.size ||
      ![...channels.values()].some(
        (row) => !stopped() && planChannelBypass(document, resolver, row),
      ))
  )
    return incumbent;
  const cross = options.crossX
    ? routeCrossCoupled(working, resolver, frozen, roles, reservedIds)
    : { document: working, edits: [], nets: new Set<string>() };
  working = cross.document;
  edits.push(...cross.edits);
  const points = planningMemo(document, resolver, "routing-pins", () =>
    pinPoints(document, resolver),
  );
  const reservedKey = JSON.stringify([...reservedIds]);
  const routedGroups = new Map<PinGroup, GroupRouting>();
  const route = (
    base: SchematicDocument,
    group: PinGroup,
    chooseRailTrack = false,
    stop?: () => boolean,
  ) => {
    const row = channels?.get(group.netId);
    const bypass =
      row && !stopped() ? planChannelBypass(base, resolver, row) : undefined;
    return routeGroup(
      base,
      resolver,
      frozen,
      group,
      roles,
      signalTrunks,
      reservedIds,
      points,
      reservedKey,
      options.sharedLandings,
      chooseRailTrack,
      () => options.hananRescue === true && !stopped(),
      stop,
      bypass,
    );
  };
  for (const group of ordered) {
    if (interruptible && stopped())
      return { document: working, edits, diagnostics, problem: "aborted" };
    const routed = route(
      working,
      group,
      false,
      interruptible ? stopped : undefined,
    );
    if (options.ripUp) routedGroups.set(group, routed);
    edits.push(...routed.edits);
    diagnostics.push(...routed.diagnostics);
    working = routed.document;
    if (routed.problem)
      return { document: working, edits, diagnostics, problem: routed.problem };
  }
  let best = { document: working, edits, diagnostics };
  if (!options.ripUp || !auditRouting(working, resolver).crossings) return best;
  const removals = new Map<PinGroup, SchematicEdit[]>();
  let previous = cross.document;
  for (const [group, routed] of routedGroups) {
    removals.set(group, removeGroupRouting(previous, routed.document));
    previous = routed.document;
  }
  // An explicitly negotiated finalist trial exits immediately when its deadline
  // expires instead of falling through into the unguarded ordinary rip-up sweep.
  if (options.negotiated && stopped()) return best;
  // The quick result is the required fallback even for an already aborted search.
  const negotiated = options.negotiated && search?.evaluations !== 0;
  const clearedGroups = (groups: PinGroup[]) => {
    const cut = groups.flatMap((group) => removals.get(group) ?? []);
    if (!cut.length) return;
    const removed = preview(working, resolver, cut);
    if (!removed.ok) return;
    const restored = preview(
      removed.document,
      resolver,
      restorePinGroups(frozen, removed.document, resolver),
    );
    return restored.ok ? restored.document : undefined;
  };
  const groupsByNet = (accept: (group: PinGroup) => boolean) => {
    const topology = deriveElectricalTopologyProjection(
      best.document,
      resolver,
    );
    const groups = new Map<string, PinGroup>();
    for (const group of ordered) {
      const pin = group.pins[0];
      if (!pin || !accept(group)) continue;
      const id = topology.endpointToBaseNet.get(
        endpointKey({ kind: "terminal", ...pin }),
      );
      if (id) groups.set(id, group);
    }
    return groups;
  };
  const crossedGroups = (byNet: ReadonlyMap<string, PinGroup>) => {
    const counts = new Map<PinGroup, number>();
    for (const [net, count] of crossingsByNet(best.document, resolver)) {
      const group = byNet.get(net);
      if (group) counts.set(group, count);
    }
    return ordered
      .filter((g) => counts.has(g))
      .sort((a, b) => counts.get(b)! - counts.get(a)!);
  };
  if (!negotiated) {
    // Placement search uses the original single sweep and incremental score.
    const byNet = groupsByNet((g) => !power(g) && !cross.nets.has(g.netId));
    let score = routingScore(working, resolver);
    for (const group of crossedGroups(byNet)) {
      if (incumbent && stopped()) return { ...best, problem: "aborted" };
      const cleared = clearedGroups([group]);
      if (!cleared) continue;
      const routed = route(
        cleared,
        group,
        false,
        incumbent ? stopped : undefined,
      );
      if (routed.problem || routed.failed) continue;
      const next = routingScore(routed.document, resolver);
      if (!betterRoutingScore(next, score)) continue;
      score = next;
      working = routed.document;
      routedGroups.set(group, routed);
    }
    if (working === best.document) return best;
    const all = [
      ...cross.edits,
      ...[...routedGroups.values()].flatMap((r) => r.edits),
    ];
    if (all.length > MAX_SCHEMATIC_EDITS_PER_TRANSACTION) return best;
    const replay = preview(document, resolver, all);
    return replay.ok
      ? {
          document: replay.document,
          edits: all,
          diagnostics: [...routedGroups.values()].flatMap((r) => r.diagnostics),
        }
      : best;
  }
  let score = routingScore(working, resolver, roles);
  const crossingsRemain = () => score[1] > 0;
  let routes = routedGroups;
  const eligible = (g: PinGroup) =>
    !g.contacts.length &&
    !cross.nets.has(g.netId) &&
    !protectedIds.has(g.netId) &&
    !protectedNets.has(g.netId);
  // Remove only the materialized geometry of the selected trees. Keep the
  // single-net planner's revision sequence and its stable authored object IDs.
  const retry = (
    selected: PinGroup[],
    global = false,
    signalsFirst = false,
  ) => {
    let current = cross.document;
    if (!global) {
      const cleared = clearedGroups(selected);
      if (!cleared) return false;
      current = cleared;
    }
    const trial = new Map(routes);
    if (global) {
      for (const g of selected) trial.delete(g);
      // Preserve seeded Xs, contacts and protected trees in the alternate order.
      if (trial.size) {
        const retained = preview(document, resolver, [
          ...cross.edits,
          ...[...trial.values()].flatMap((r) => r.edits),
        ]);
        if (!retained.ok) return false;
        current = retained.document;
      }
    }
    const replacements = new Map<PinGroup, SchematicEdit[]>();
    for (const group of selected) {
      if (stopped()) return false;
      const routed = route(
        current,
        group,
        signalsFirst && power(group),
        stopped,
      );
      if (routed.failed || routed.problem) return false;
      replacements.set(group, removeGroupRouting(current, routed.document));
      current = routed.document;
      trial.set(group, routed);
    }
    const all = [
      ...cross.edits,
      ...[...trial.values()].flatMap((r) => r.edits),
    ];
    if (all.length > MAX_SCHEMATIC_EDITS_PER_TRANSACTION) return false;
    const replay = preview(document, resolver, all);
    if (!replay.ok) return false;
    const final = replay.document;
    const next = routingScore(final, resolver, roles);
    if (
      !betterRoutingScore(next, score) ||
      next[1] > score[1] ||
      auditRouting(final, resolver).unsafeProblems.some(
        (problem) =>
          !auditRouting(best.document, resolver).unsafeProblems.includes(
            problem,
          ),
      ) ||
      floatingPins(final, resolver).length >
        floatingPins(best.document, resolver).length ||
      terminalPartition(final, resolver) !==
        terminalPartition(best.document, resolver) ||
      lostNameClaim(best.document, final)
    )
      return false;
    working = current;
    for (const [g, cut] of replacements) removals.set(g, cut);
    routes = trial;
    best = {
      document: final,
      edits: all,
      diagnostics: [...trial.values()].flatMap((r) => r.diagnostics),
    };
    score = next;
    return true;
  };
  for (let sweep = 0; sweep < 2; sweep++) {
    let improved = false;
    for (const group of crossedGroups(groupsByNet(eligible))) {
      if (stopped()) return best;
      if (retry([group])) improved = true;
    }
    if (!improved || !crossingsRemain()) break;
  }
  if (!crossingsRemain() || stopped()) return best;
  const byNet = groupsByNet(eligible);
  const pairs = crossingNetPairs(best.document, resolver, stopped)
    .flatMap(({ a, b }) => {
      const first = byNet.get(a),
        second = byNet.get(b);
      return first && second && !power(first) && !power(second)
        ? [[first, second] as const]
        : [];
    })
    .slice(0, 4);
  for (const [a, b] of pairs) {
    if (!crossingsRemain() || stopped()) return best;
    retry(ordered.indexOf(a) < ordered.indexOf(b) ? [b, a] : [a, b]);
  }
  if (crossingsRemain() && !stopped()) {
    const candidates = ordered.filter(eligible);
    if (!candidates.length) return best;
    const pinLocations = new Map(
      points.map((p) => [
        endpointKey({
          kind: "terminal",
          instanceId: p.instanceId,
          pinName: p.pinName,
        }),
        p.point,
      ]),
    );
    const spans = new Map(
      candidates.map((g) => [
        g,
        netSpan(
          g.netId,
          g.pins.flatMap(
            (ref) =>
              pinLocations.get(endpointKey({ kind: "terminal", ...ref })) ?? [],
          ),
        ),
      ]),
    );
    const signalsFirst = score[2] > 0;
    const alternative = candidates.sort(
      (a, b) =>
        (signalsFirst ? 1 : -1) * (Number(power(a)) - Number(power(b))) ||
        compareNetSpans(spans.get(a)!, spans.get(b)!),
    );
    retry(alternative, true, signalsFirst);
  }
  return best;
}

function betterRoutingScore(
  next: readonly number[],
  previous: readonly number[],
) {
  const difference = next.findIndex((v, i) => v !== previous[i]);
  return difference >= 0 && next[difference]! < previous[difference]!;
}

function routingScore(
  document: SchematicDocument,
  resolver: SymbolResolver,
  roles?: NetRoles,
) {
  const audit = auditRouting(document, resolver);
  const rail =
    roles && audit.crossings
      ? railCrossingMetrics(document, resolver, roles.rails).violations
      : 0;
  return [
    missingConnections(document, resolver),
    audit.crossings,
    rail,
    audit.bends,
    audit.wireLength,
  ] as const;
}

/** Reconciliation may merge authored segments into canonical Routes/Junctions.
 * Track the materialized objects, not ids from the unreconciled planner edits. */
function removeGroupRouting(
  before: SchematicDocument,
  after: SchematicDocument,
): SchematicEdit[] {
  const added = (key: "routes" | "junctions" | "annotations") => {
    const existing = new Set(before[key].map((object) => object.id));
    return after[key]
      .map((object) => object.id)
      .filter((id) => !existing.has(id))
      .sort(compareIds);
  };
  return [
    ...added("routes").map((routeId): SchematicEdit => ({
      kind: "remove_route_geometry",
      routeId,
    })),
    ...added("junctions").map((junctionId): SchematicEdit => ({
      kind: "remove_junction",
      junctionId,
    })),
    ...added("annotations").map((annotationId): SchematicEdit => ({
      kind: "remove_schematic_annotation",
      annotationId,
    })),
  ];
}

/** R12: carry naming authority from deleted rails onto the replacement wire. */
export function transferPowerClaims(
  original: SchematicDocument,
  routed: SchematicDocument,
  resolver: SymbolResolver,
  frozen: PinGroup[],
): SchematicEdit[] {
  const removed = new Set(
    [...original.routes, ...original.junctions].map((o) => o.id),
  );
  const projection = deriveElectricalTopologyProjection(routed, resolver);
  return original.connectivityEvidence.flatMap((evidence): SchematicEdit[] => {
    if (
      evidence.kind !== "name-claim" ||
      evidence.owner.kind !== "power-marker" ||
      !removed.has(evidence.owner.objectId)
    )
      return [];
    // Cleanup may have moved a displayed rail name onto its surviving label.
    // Replacing that owner again would invalidate the label's format override.
    const current = routed.connectivityEvidence.find(
      (e) => e.id === evidence.id,
    );
    if (
      current?.kind === "name-claim" &&
      current.owner.kind === "power-marker"
    ) {
      const ownerId = current.owner.objectId;
      if (routed.annotations.some((a) => a.id === ownerId)) return [];
    }
    const group = frozen.find((g) => g.netId === evidence.netId);
    const pin = group?.pins[0];
    const netId =
      pin &&
      projection.endpointToBaseNet.get(
        endpointKey({ kind: "terminal", ...pin }),
      );
    if (!netId) return [];
    const routes = routed.routes
      .filter((r) => r.netId === netId)
      .map((route) => {
        const segments =
          plannedGeometry(routed, resolver, route)?.segments ?? [];
        const end = route.legs.at(-1)?.to;
        return {
          route,
          length: segments.reduce(
            (n, s) => n + Math.hypot(s.to.x - s.from.x, s.to.y - s.from.y),
            0,
          ),
          trunk:
            segments.length > 0 &&
            segments.every((s) => s.from.y === s.to.y) &&
            route.start.kind === "junction" &&
            end?.kind === "endpoint" &&
            end.endpoint.kind === "junction",
        };
      })
      .sort(
        (a, b) =>
          Number(b.trunk) - Number(a.trunk) ||
          b.length - a.length ||
          compareIds(a.route.id, b.route.id),
      );
    const owner = routes[0]?.route;
    return owner
      ? [
          {
            kind: "upsert_connectivity_evidence",
            evidence: {
              ...evidence,
              netId,
              owner: { kind: "power-marker", objectId: owner.id },
            },
          },
        ]
      : [];
  });
}

/** A transform can materialize a formerly coincident bulk contact only during
 * whole-list replay. Replace unsafe implicit wires with checked authored ones. */
export function repairBulkContactRoutes(
  original: SchematicDocument,
  replayed: SchematicDocument,
  routed: SchematicDocument,
  resolver: SymbolResolver,
): SchematicEdit[] {
  const implicit = replayed.routes.filter(
    (route) =>
      route.presentation === "bulk-dashed" &&
      !routed.routes.some((r) => r.id === route.id) &&
      auditRouting({ ...replayed, routes: [route] }, resolver).unsafeProblems
        .length > 0,
  );
  if (!implicit.length) return [];
  const removed = preview(
    replayed,
    resolver,
    implicit.map((route): SchematicEdit => ({
      kind: "remove_route_geometry",
      routeId: route.id,
    })),
  );
  if (!removed.ok) return [];
  let working = removed.document;
  const frozen = freezePinGroups(original, resolver, { includeBulk: true });
  const edits: SchematicEdit[] = [];
  for (const route of implicit) {
    const [from, to] = routeEndpoints(route);
    if (from?.kind !== "terminal" || to?.kind !== "terminal") return [];
    const group = frozen.find((g) => g.pins.some((p) => samePin(p, from)));
    if (!group) return [];
    const wire = freshWirePlan(
      working,
      documentObjectIds(original),
      "auto-layout-bulk-contact",
      [original.id, JSON.stringify([from, to])],
      (id) =>
        planWireBatch(
          working,
          resolver,
          {
            id,
            from: { kind: "endpoint", endpoint: from },
            to: { kind: "endpoint", endpoint: to },
          },
          MAX_SCHEMATIC_EDITS_PER_TRANSACTION,
          { keepClear: true, netScope: "base" },
        ),
    );
    if (typeof wire === "string") return [];
    const next = preview(working, resolver, wire.edits);
    if (!next.ok) return [];
    edits.push(...replayEdits(working, frozen, group, wire.edits));
    working = next.document;
  }
  return edits;
}

type BodyLeads = {
  document: SchematicDocument;
  edits: SchematicEdit[];
  routed: { pin: TerminalRef; netId: string }[];
  unrouted: { pin: TerminalRef; netId: string }[];
};

/** R162: wire each listed MOS body (instance ids whose B lead the source
 * draws) again on the given layout, after ordinary routing. Each body not
 * already joined to its frozen group gets one clearance-checked wire to the
 * best of at most four same-group ordinary terminals (own source first, then
 * nearest; other bodies of the group only when every ordinary target fails),
 * by crossings, bends and length. Wired bodies are listed in `routed`; one
 * with no safe wire is listed in `unrouted` and left without a lead. */
export function routeVisibleBulkConnections(
  original: SchematicDocument,
  document: SchematicDocument,
  resolver: SymbolResolver,
  bodies: ReadonlySet<string>,
): BodyLeads;
export function routeVisibleBulkConnections(
  original: SchematicDocument,
  document: SchematicDocument,
  resolver: SymbolResolver,
  bodies: ReadonlySet<string>,
  stopped: (() => boolean) | undefined,
  acceptReplay?: ReplayCheck,
): BodyLeads | undefined;
export function routeVisibleBulkConnections(
  original: SchematicDocument,
  document: SchematicDocument,
  resolver: SymbolResolver,
  bodies: ReadonlySet<string>,
  stopped?: () => boolean,
  acceptReplay?: ReplayCheck,
): BodyLeads | undefined {
  // Discard the entire private repair if interrupted, including any leads
  // already restored. Never report unvisited bodies as routed or missing.
  let interrupted = false;
  const stop = () => (interrupted ||= stopped?.() === true);
  if (stop()) return;
  let working = document;
  const edits: SchematicEdit[] = [];
  const routed: { pin: TerminalRef; netId: string }[] = [];
  const unrouted: { pin: TerminalRef; netId: string }[] = [];
  const frozen = freezePinGroups(original, resolver, {
    includeBulk: true,
    stopped: stop,
  });
  if (stop()) return;
  const required = original.instances.filter(
    (i) => isMos(i.symbolId) && bodies.has(i.id),
  );
  for (const instance of required) {
    if (stop()) return;
    const from = {
      kind: "terminal" as const,
      instanceId: instance.id,
      pinName: "B",
    };
    const group = frozen.find((g) => g.pins.some((p) => samePin(p, from)));
    if (!group) continue;
    const topology = deriveElectricalTopologyProjection(working, resolver);
    if (stop()) return;
    const physical = (pin: TerminalRef) =>
      topology.endpointToPhysicalComponent.get(
        endpointKey({ kind: "terminal", ...pin }),
      );
    const peers = group.pins.filter(
      (p) =>
        !samePin(p, from) &&
        ((p.pinName === "B" && bodies.has(p.instanceId)) ||
          isVisibleEndpoint(working, resolver, { kind: "terminal", ...p })),
    );
    const ordinary = peers.filter(
      (p) =>
        p.pinName !== "B" ||
        !isMos(original.instances.find((i) => i.id === p.instanceId)!.symbolId),
    );
    const others = ordinary.length ? ordinary : peers;
    if (!others.length || others.some((p) => physical(p) === physical(from)))
      continue;
    if (stop()) return;
    const points = pinPoints(working, resolver);
    if (stop()) return;
    const point = (p: TerminalRef) => points.find((q) => samePin(p, q))?.point;
    const start = point(from);
    if (!start) {
      unrouted.push({ pin: from, netId: group.netId });
      continue;
    }
    // Preserve local B-S ties rather than drawing a remote same-Net detour.
    const ownSource = (p: TerminalRef) =>
      p.instanceId === instance.id && p.pinName === "S";
    const distance = (p: TerminalRef) =>
      Math.abs(point(p)!.x - start.x) + Math.abs(point(p)!.y - start.y);
    // Another body of the group is a fallback target when every ordinary
    // terminal is blocked on the fixed layout. A body this one is already
    // joined to (it took this body as its own fallback) is no target: a
    // second lead between the two would only draw a loop.
    const tiers = [
      others,
      peers.filter(
        (p) =>
          !others.some((q) => samePin(p, q)) && physical(p) !== physical(from),
      ),
    ];
    let best:
      | { document: SchematicDocument; edits: SchematicEdit[]; cost: number[] }
      | undefined;
    for (const tier of tiers) {
      if (stop()) return;
      if (best) break;
      const targets = tier
        .filter((p) => point(p))
        .sort(
          (a, b) =>
            Number(ownSource(b)) - Number(ownSource(a)) ||
            distance(a) - distance(b) ||
            compareIds(
              endpointKey({ kind: "terminal", ...a }),
              endpointKey({ kind: "terminal", ...b }),
            ),
        );
      for (const target of targets.slice(0, 4)) {
        if (stop()) return;
        const wire = freshWirePlan(
          working,
          documentObjectIds(original),
          "auto-layout-visible-bulk",
          [
            original.id,
            instance.id,
            endpointKey({ kind: "terminal", ...target }),
          ],
          (id) =>
            stop()
              ? "Body routing interrupted"
              : planWireBatch(
                  working,
                  resolver,
                  {
                    id,
                    from: { kind: "endpoint", endpoint: from },
                    to: {
                      kind: "endpoint",
                      endpoint: { kind: "terminal", ...target },
                    },
                  },
                  MAX_SCHEMATIC_EDITS_PER_TRANSACTION,
                  { keepClear: true, netScope: "base" },
                ),
        );
        if (stop()) return;
        if (typeof wire === "string") continue;
        const next = preview(working, resolver, wire.edits);
        if (stop()) return;
        if (!next.ok) continue;
        if (acceptReplay && !acceptReplay(next.document)) return;
        const audit = auditWithPairs(next.document, resolver, undefined, stop);
        if (!audit || stop()) return;
        if (audit.unsafeProblems.length) continue;
        const projection = deriveElectricalTopologyProjection(
          next.document,
          resolver,
        );
        if (stop()) return;
        if (
          projection.endpointToPhysicalComponent.get(endpointKey(from)) !==
          projection.endpointToPhysicalComponent.get(
            endpointKey({ kind: "terminal", ...target }),
          )
        )
          continue;
        const cost = [audit.crossings, audit.bends, audit.wireLength];
        const different = best
          ? cost.findIndex((v, i) => v !== best!.cost[i])
          : -1;
        if (
          !best ||
          (different >= 0 && cost[different]! < best.cost[different]!)
        )
          best = {
            document: next.document,
            edits: replayEdits(working, frozen, group, wire.edits),
            cost,
          };
        if (ownSource(target)) break;
      }
    }
    if (stop()) return;
    if (!best) {
      unrouted.push({ pin: from, netId: group.netId });
      continue;
    }
    edits.push(...best.edits);
    working = best.document;
    routed.push({ pin: from, netId: group.netId });
  }
  if (stop()) return;
  return { document: working, edits, routed, unrouted };
}
