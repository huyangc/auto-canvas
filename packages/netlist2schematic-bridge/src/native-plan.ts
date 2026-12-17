import {
  ConnectionGraph,
  deriveDocumentContactEvidence,
  endpointKey,
  hasExplicitMosBulkRoute,
  isMosBulkTerminal,
  resolveEndpointConnection,
  resolveAnnotationName,
  visibleInstanceBounds,
  visibleSymbolInkBounds,
} from "@icm/derived";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import {
  electricalConnectionGrid,
  foldNetName,
  routeEndpoints,
  isSupplyPortSymbol,
  scalarCellTerminals,
  transformPoint,
} from "@icm/model";
import type {
  AnnotationTextBinding,
  Instance,
  Mirror,
  Point,
  Rotation,
  SchematicDocument,
} from "@icm/model";
import { executeTransaction, type SchematicEdit } from "@icm/edit-engine";
import type { WirePlan } from "./run.js";
import { leftoverMarkerHomes, type MarkerHome } from "./leftover-markers.js";
import type { Profile } from "./profile.js";
import { directions, type Snapshot } from "./snapshot.js";
import {
  compareText,
  parsePythonJson,
  pythonDict,
  pythonJsonDumps,
  stableId,
} from "./python-json.js";
import {
  integerPoint,
  position,
  readPoint,
  rotate,
  same,
  translate,
  key,
  type Terminal,
  type Segment,
} from "./native-geometry.js";
import {
  conductorHasNamingLabel,
  markerNameClaim,
  powerMarkerClaims,
  type SplitLabelReuse,
  splitLabelFallback,
  type SplitLabelHost,
} from "./split-label.js";
import { NEAR_CAP_LABEL } from "./label-nearness.js";
import {
  SupplyGlyphs,
  supplySymbol,
  matchesSupplyTap,
} from "./supply-glyphs.js";
import {
  clearFormalSeat,
  clearsPowerPorts,
  librarySupplyInk,
  type SupplyObstacle,
} from "./supply-ink.js";
import { signalPortLeaf } from "./signal-port.js";
import {
  continuation,
  extendTree,
  nativeRoutes,
  type Contacts,
  type MosBodyLead,
} from "./native-routes.js";

type Host = {
  endpoint: Terminal;
  component: WirePlan["components"][number];
  pin: WirePlan["components"][number]["pins"][number];
};
type Pin = { endpoint: Terminal; position: Point };
type PowerMarker = {
  instanceId: string;
  pinName: string;
  netId: string;
  style:
    | "formal-power-port"
    | "negative-cap"
    | "positive-cap"
    | "ground"
    | "signal-port";
};
type Override = {
  instanceId: string;
  original: string;
  symbolId: string;
  reason: "native-power-interface";
};
// The apply worker receives both grids only when the junction policies diverge.
// Published plans contain the single set of edits that passed verification.
export interface NativePlanCandidates extends NativePlan {
  junctionGridFallback?: NativePlan;
}

export interface NativePlan {
  protocolVersion: 1;
  reseatedSignalPorts?: true;
  formalLabels?: {
    instanceId: string;
    x: number;
    y: number;
    anchor: "start" | "middle" | "end";
  }[];
  source: Snapshot["source"];
  resultKind: "complete" | "editable_draft";
  draft: unknown | null;
  projectId: string;
  documentId: string;
  expectedRevision: number;
  transactionId: string;
  edits: SchematicEdit[];
  leftoverMarkers?: MarkerHome[];
  labelReuses?: SplitLabelReuse[];
  draftConnections?: Extract<SchematicEdit, { kind: "connect_endpoints" }>[];
  expectedPins: Pin[];
  engineMetrics: WirePlan["metrics"];
  powerMarkers: PowerMarker[];
  symbolOverrides: Override[];
  powerPresentation: ReturnType<SupplyGlyphs["report"]>;
  pinEscapes: Pin[];
  signalGeometry: Record<
    string,
    { coreSegments: Segment[]; terminals: Terminal[] }
  >;
  powerGeometry: Record<
    string,
    { name: string; scope: string; terminals: Terminal[] }
  >;
  nativeGrid: number;
  originalGrid: number;
  nativeModelVersion: number;
}
function labelEdit(
  id: string,
  kind: "net-label" | "instance-label",
  binding: AnnotationTextBinding,
  origin: Point,
  localOffset: Point,
  netId?: string,
  annotationId = stableId("label", [id, kind]),
): Extract<SchematicEdit, { kind: "upsert_schematic_annotation" }> {
  return {
    kind: "upsert_schematic_annotation",
    annotation: {
      id: annotationId,
      kind,
      binding,
      anchor: {
        kind: "object",
        objectId: id,
        localOffset,
        fallbackPosition: translate(origin, localOffset),
      },
      alignment: "start",
      rotation: 0,
      locked: false,
      ...(netId === undefined ? {} : { netId }),
    },
  };
}
function splitLabelEdits(
  netId: string,
  target: SplitLabelReuse["target"],
  anchor: SplitLabelHost,
  pinName: string | undefined,
): SplitLabelReuse["edits"] {
  const { endpoint } = anchor;
  const objectId =
    endpoint.kind === "terminal" ? endpoint.instanceId : endpoint.junctionId;
  const id = stableId("split-label", [
    netId,
    objectId,
    ...(endpoint.kind === "terminal" ? [pinName ?? endpoint.pinName] : []),
  ]);
  return [
    labelEdit(
      objectId,
      "net-label",
      { kind: "net-name", netId },
      anchor.origin,
      translate(anchor.tip, anchor.origin, -1),
      netId,
      id,
    ),
    {
      kind: "upsert_connectivity_evidence",
      evidence: {
        id: stableId("claim", id),
        kind: "name-claim",
        netId,
        owner: { kind: "net-label", annotationId: id },
        name: target.name,
        scope: target.scope,
      },
    },
  ];
}
function append<K, T>(map: Map<K, T[]>, key: K, ...values: T[]) {
  const existing = map.get(key);
  if (existing) existing.push(...values);
  else map.set(key, values);
}
function facing(base: Point, target: Point) {
  const rotation = ([0, 90, 180, 270] as const).find((r) =>
    same(rotate(base, r), target),
  );
  if (rotation === undefined)
    throw new Error("Nonorthogonal marker orientation");
  return rotation;
}
function gcd(a: number, b: number) {
  b = Math.abs(b);
  while (b) [a, b] = [b, a % b];
  return a;
}
const terminal = (instanceId: string, pinName: string): Terminal => ({
  kind: "terminal",
  instanceId,
  pinName,
});

// Named markers already connect their conductors electrically. Preserve the
// remaining unrouted memberships without adding wires between those markers.
export function draftMembership(
  doc: SchematicDocument,
  edits: NativePlan["edits"],
  markers: NativePlan["powerMarkers"],
) {
  const graph = new ConnectionGraph();
  for (const edit of edits) {
    if (edit.kind === "set_route_path")
      graph.join(routeEndpoints(edit.route).map(endpointKey));
    else if (edit.kind === "connect_endpoints")
      graph.join([endpointKey(edit.from), endpointKey(edit.to)]);
  }
  const markersByNet = new Map<string, Terminal[]>();
  for (const marker of markers)
    append(
      markersByNet,
      marker.netId,
      terminal(marker.instanceId, marker.pinName),
    );
  // A planned net label on a junction names that junction's conductor too.
  const labelledJunctions = new Map<string, string[]>();
  for (const edit of edits)
    if (
      edit.kind === "upsert_schematic_annotation" &&
      edit.annotation.kind === "net-label" &&
      edit.annotation.netId !== undefined &&
      edit.annotation.anchor.kind === "object"
    )
      append(
        labelledJunctions,
        edit.annotation.netId,
        endpointKey({
          kind: "junction",
          junctionId: edit.annotation.anchor.objectId,
        }),
      );
  const joins: NonNullable<NativePlan["draftConnections"]> = [];
  for (const net of [...doc.nets].sort((a, b) => compareText(a.id, b.id))) {
    const netMarkers = markersByNet.get(net.id) ?? [];
    const pins = [
      ...net.terminals.map((pin): Terminal => ({ kind: "terminal", ...pin })),
      ...netMarkers,
    ].sort(
      (a, b) =>
        compareText(a.instanceId, b.instanceId) ||
        compareText(a.pinName, b.pinName),
    );
    const componentOf = (pin: Terminal) => graph.root(endpointKey(pin));
    const joined = new Set([
      ...netMarkers.map(componentOf),
      ...(labelledJunctions.get(net.id) ?? []).map((key) => graph.root(key)),
    ]);
    const first = pins.find((pin) => joined.has(componentOf(pin))) ?? pins[0];
    if (!first) continue;
    // Marker components keep whatever source membership the edit engine
    // retains, exactly as in complete mode; only marker-less ones need a join.
    joined.add(componentOf(first));
    for (const pin of pins) {
      const component = componentOf(pin);
      if (joined.has(component)) continue;
      joins.push({ kind: "connect_endpoints", from: first, to: pin });
      joined.add(component);
    }
  }
  return { joins };
}

// Both points are symbol-local. A quarter-turn or mirror preserves the
// junction lattice because the planned component origin is grid-aligned.
function insetBodySplit(
  symbol: Snapshot["symbols"][string],
  pin: Snapshot["symbols"][string]["pins"][number],
  grid: number,
): Point | undefined {
  const box = visibleSymbolInkBounds({
    definition: symbol.definition,
    ...(symbol.variant && { variant: symbol.variant }),
  });
  const [dx, dy] = directions[pin.direction];
  const axis = dx ? "x" : "y";
  const across = dx ? "y" : "x";
  const outward = dx || dy;
  const edge = box[axis] + (outward > 0 ? (dx ? box.width : box.height) : 0);
  if (
    pin.at[across] !== pin.landing[across] ||
    pin.at[across] <= box[across] ||
    pin.at[across] >= box[across] + (dx ? box.height : box.width) ||
    outward * (edge - pin.at[axis]) <= 0
  )
    return undefined;

  // Start one lattice point in from the landing. Prefer the Document grid
  // when it leaves room for a nonzero dashed lead outside the peer.
  for (const pitch of [grid, electricalConnectionGrid(grid), 1]) {
    const step = Math.ceil((outward * pin.landing[axis]) / pitch) - 1;
    const coordinate = outward * step * pitch;
    if (pin.landing[across] % pitch === 0 && outward * (coordinate - edge) >= 0)
      return { ...pin.landing, [axis]: coordinate };
  }
  return undefined;
}

export function buildNativePlan(
  snapshot: Snapshot,
  profile: Profile,
  wire: WirePlan,
  { allowDraft = false, reseatSignalPorts = false } = {},
): NativePlanCandidates {
  let needsFallback = false;
  let preferred: NativePlanCandidates;
  const build = (onSubgrid?: () => void) =>
    planOnGrid(
      snapshot,
      profile,
      wire,
      { allowDraft, reseatSignalPorts },
      onSubgrid,
    );
  try {
    preferred = build(() => {
      needsFallback = true;
    });
  } catch (first) {
    // A dependent formal-port replan can itself refuse the coarse grid.
    if (!needsFallback) throw first;
    try {
      return build();
    } catch {
      throw first;
    }
  }
  if (needsFallback) {
    // Rebuild from the same input so formal supply edits and transaction IDs
    // match the placement-grid planner. Either candidate can be unbuildable.
    try {
      preferred.junctionGridFallback = build();
    } catch {
      // The preferred plan can still verify.
    }
  }
  return preferred;
}

function planOnGrid(
  snapshot: Snapshot,
  profile: Profile,
  wire: WirePlan,
  options: { allowDraft: boolean; reseatSignalPorts: boolean },
  onSubgrid?: () => void,
  candidateGrid?: number,
): NativePlan {
  const { allowDraft, reseatSignalPorts } = options;
  const draft = wire.result_kind === "editable_draft";
  const safeDraft =
    draft &&
    allowDraft &&
    wire.validation?.geometry_valid === true &&
    wire.validation.complete === false;
  if (wire.validation?.valid !== true && !safeDraft)
    throw new Error("Cannot export an unverified engine route");
  if (draft && !safeDraft)
    throw new Error(
      "Editable drafts require an explicit geometry-checked export policy",
    );
  const doc = snapshot.project.documents.find(
    (d) => d.id === snapshot.documentId,
  );
  if (!doc) throw new Error("Unknown Document " + snapshot.documentId);
  const instances = new Map(doc.instances.map((i) => [i.id, i]));
  const originalGrid = doc.presentation.grid;
  let grid = candidateGrid ?? originalGrid;
  function include(p: Point) {
    integerPoint(p);
    grid = gcd(gcd(grid, p.x), p.y);
  }
  for (const c of wire.components) include(c.position);
  for (const item of wire.power) include(integerPoint(readPoint(item.origin)));
  for (const segments of Object.values(wire.routes))
    for (const segment of segments)
      for (const p of segment) include(readPoint(p));
  const supplyGrid = grid;
  const edits: SchematicEdit[] =
    grid !== originalGrid ? [{ kind: "set_document_grid", grid }] : [];
  const nativeNets = new Map(
    Object.entries(profile.net_names).map(([id, alias]) => [alias, id]),
  );
  function nativeNet(alias: string) {
    const id = nativeNets.get(alias);
    if (id === undefined) throw new Error("Unknown engine net " + alias);
    return id;
  }
  const signalSegments = Object.values(wire.routes).flat();
  const glyphs = new SupplyGlyphs(
    snapshot,
    doc,
    edits,
    new Set(wire.power.map((p) => nativeNet(p.net))),
  );
  const removed = new Set([...doc.routes, ...doc.junctions].map((o) => o.id));
  for (const a of doc.annotations) {
    if (glyphs.removedLabels.has(a.id)) continue;
    const anchor = a.anchor;
    if (
      anchor.kind === "free" ||
      !removed.has(anchor.kind === "route" ? anchor.routeId : anchor.objectId)
    )
      continue;
    if (!anchor.fallbackPosition)
      throw new Error(
        "An old geometry-anchored annotation has no safe fallback",
      );
    edits.push({
      kind: "upsert_schematic_annotation",
      annotation: {
        ...a,
        anchor: { kind: "free", position: anchor.fallbackPosition },
      },
    });
  }
  for (const r of doc.routes)
    edits.push({ kind: "remove_route_geometry", routeId: r.id });
  for (const j of doc.junctions)
    edits.push({ kind: "remove_junction", junctionId: j.id });
  const expectedPins: Pin[] = [],
    pinEscapes: Pin[] = [],
    powerMarkers: PowerMarker[] = [],
    symbolOverrides: Override[] = [];
  const mosBodyLeads = new Map<string, MosBodyLead>();
  const hosts = new Map<string, Host[]>(),
    contacts = new Map<string, Contacts>();
  const signalRoutes = new Map(
    Object.entries(wire.routes).map(([alias, segments]) => [
      alias,
      [...segments],
    ]),
  );
  const powerRoutes = new Map<string, Segment[]>();
  function netContacts(alias: string) {
    const existing = contacts.get(alias);
    if (existing) return existing;
    const points: Contacts = new Map();
    contacts.set(alias, points);
    return points;
  }
  function recordPin(
    alias: string,
    point: Point,
    endpoint: Terminal,
    artwork: Point,
  ) {
    const member = { endpoint, position: artwork };
    expectedPins.push(member);
    if (!nativeNets.has(alias)) return;
    const points = netContacts(alias),
      k = key(point);
    const existing = points.get(k);
    if (existing) existing.members.push(member);
    else points.set(k, { point, members: [member] });
  }
  const placed = new Map<string, NonNullable<Instance["placement"]>>();
  function place(
    instanceId: string,
    origin: Point,
    rotation: Rotation,
    mirror: Mirror,
    symbolId?: string,
  ) {
    const position = integerPoint(origin),
      placement = { position, rotation, mirror },
      old = instances.get(instanceId);
    placed.set(instanceId, placement);
    if (!old) {
      if (!symbolId)
        throw new Error("A new native marker needs a canonical symbol");
      edits.push({
        kind: "add_instance",
        instance: { id: instanceId, symbolId, placement },
      });
    } else if (!old.placement)
      edits.push({ kind: "place_instance", instanceId, placement });
    else {
      if (old.placement.rotation !== rotation)
        edits.push({ kind: "rotate_instance", instanceId, rotation });
      if (old.placement.mirror !== mirror)
        edits.push({ kind: "mirror_instance", instanceId, mirror });
      if (!same(old.placement.position, position))
        edits.push({ kind: "move_instance", instanceId, position });
    }
  }
  const formalLabels = wire.components.flatMap(({ instance_id, label }) =>
    label ? [{ instanceId: instance_id, ...label }] : [],
  );
  const formal = formalLabels.length > 0;
  for (const component of wire.components) {
    const id = component.instance_id;
    place(id, component.position, component.rotation, component.mirror);
    if (
      !doc.annotations.some(
        (a) =>
          a.binding?.kind === "instance-reference" &&
          a.binding.instanceId === id,
      )
    ) {
      const seat = component.label;
      const label = labelEdit(
        id,
        "instance-label",
        { kind: "instance-reference", instanceId: id },
        component.position,
        seat
          ? {
              x: Math.round(seat.x - component.position.x),
              y: Math.round(seat.y - component.position.y),
            }
          : { x: 24, y: -8 },
      );
      if (seat) label.annotation.alignment = seat.anchor;
      edits.push(label);
    }
    const nativePinNames =
      profile.components[component.engine_id]?.native_pin_names;
    for (const pin of component.pins) {
      const endpoint = terminal(id, nativePinNames?.[pin.name] ?? pin.name),
        p = integerPoint(readPoint(pin.at));
      const symbol = snapshot.symbols[id];
      const local = symbol?.pins.find(
        (contact) => contact.name === endpoint.pinName,
      );
      let artwork = p;
      if (local && !same(local.at, local.landing)) {
        if (
          !same(p, transformPoint(local.landing, component.position, component))
        )
          throw new Error(
            `Engine pin misses the native landing: ${id}.${endpoint.pinName}`,
          );
        artwork = transformPoint(local.at, component.position, component);
      }
      // Route endpoints carry the native escape path from artwork to landing.
      recordPin(pin.net, p, endpoint, artwork);
      if (pin.escape)
        pinEscapes.push({
          endpoint,
          position: integerPoint(readPoint(pin.escape)),
        });
      if (nativeNets.has(pin.net)) {
        if (isMosBulkTerminal(doc, endpoint)) {
          const authored = hasExplicitMosBulkRoute(doc, id);
          const split =
            !authored && symbol && local && !same(artwork, p)
              ? insetBodySplit(symbol, local, grid)
              : undefined;
          mosBodyLeads.set(id, {
            authored,
            ...(split && {
              split: transformPoint(split, component.position, component),
            }),
          });
        }
        append(hosts, pin.net, { component, pin, endpoint });
      }
    }
  }
  const pools = new Map<string, Profile["markers"]>();
  for (const marker of profile.markers) append(pools, marker.net_id, marker);
  const groups = new Map(
    snapshot.logicalNets.flatMap((g) =>
      g.baseNetIds.map((id) => [id, g] as const),
    ),
  );
  const protectedFormals = new Set(
    (doc.netlist?.terminals ?? [])
      .filter((t) => groups.get(t.netId)?.powerDomain !== "vdd")
      .map((t) => t.netId),
  );
  const deferred: SchematicEdit[] = [];
  // These owners follow the new conductor when the edit engine rebuilds it.
  const namedNets = new Set(
    (doc.netlist?.terminals ?? [])
      .filter(
        (t) =>
          foldNetName(t.name) === foldNetName(groups.get(t.netId)?.name ?? ""),
      )
      .map((t) => t.netId),
  );
  // When a routed supply splits, the edit engine keeps its ID on the first
  // source terminal. Seat the existing marker there to retain the body default.
  const power = [...wire.power];
  for (const netId of new Set(
    doc.instances.flatMap((i) => i.mosBulkBinding?.netId ?? []),
  )) {
    if (!pools.has(netId) || !doc.routes.some((r) => r.netId === netId))
      continue;
    const primary = doc.nets.find((n) => n.id === netId)?.terminals[0];
    if (!primary) continue;
    const alias = profile.net_names[netId];
    const seat = power.findIndex(
      (item) =>
        item.net === alias &&
        matchesSupplyTap(
          item,
          profile.components,
          (id, pin) => id === primary.instanceId && pin === primary.pinName,
        ),
    );
    const first = power.findIndex((item) => item.net === alias);
    if (seat > first && first >= 0)
      [power[first], power[seat]] = [power[seat]!, power[first]!];
  }
  const resolver = createProjectSymbolResolver(
    snapshot.project,
    builtInSymbols,
  );
  // Moving a marker away from a direct contact makes the editor restore
  // that connection with a wire. Reserve its own device exit before
  // assigning any unbound markers, so that wire is already in the plan.
  const reserved = new Map<
    WirePlan["power"][number],
    Profile["markers"][number]
  >();
  if (pools.size) {
    for (const { netId, endpoints } of deriveDocumentContactEvidence(
      doc,
      resolver,
    ).contacts) {
      const pool = pools.get(netId);
      if (!pool?.length) continue;
      const touches = (id: string, pin: string) =>
        endpoints.some(
          (e) =>
            e.kind === "terminal" && e.instanceId === id && e.pinName === pin,
        );
      const item = power.find(
        (p) =>
          !reserved.has(p) &&
          p.net === profile.net_names[netId] &&
          matchesSupplyTap(p, profile.components, touches),
      );
      if (!item) continue;
      const i = pool.findIndex((m) => touches(m.instance_id, m.pin));
      if (i === -1) continue;
      const [match] = pool.splice(i, 1);
      if (match) reserved.set(item, match);
    }
  }
  // Directly attached markers and authored routing (including MOS body
  // defaults) keep their seats. Only a free port may choose a roomier tap.
  for (const netId of protectedFormals) {
    const pool = pools.get(netId);
    const marker = pool?.[0];
    if (
      !pool ||
      pool.length !== 1 ||
      !marker?.interface ||
      doc.routes.some((r) => r.netId === netId)
    )
      continue;
    const symbol = snapshot.symbols[marker.instance_id]?.definition;
    if (symbol?.id !== "port") continue;
    const circle = symbol.primitives.find((p) => p.kind === "circle");
    if (!circle || circle.kind !== "circle") continue;
    const taps = power.filter(
      (item) => item.net === profile.net_names[netId] && !reserved.has(item),
    );
    const seat = clearFormalSeat(
      taps,
      signalSegments,
      Math.abs(circle.center.x) + circle.radius,
    );
    if (seat) {
      reserved.set(seat, marker);
      pool.shift();
    }
  }
  const reusedMarkerNets = new Set<string>();
  const powerInk: SupplyObstacle[] = [];
  for (const item of power) {
    const netId = nativeNet(item.net),
      p = integerPoint(readPoint(item.anchor)),
      group = groups.get(netId);
    // A separate conductor of native ground can reach the engine as VSS.
    // Unsplit nets keep the upstream alias-based artwork.
    const ground =
      group && group.baseNetIds.length > 1
        ? group.name === "0" || group.powerDomain === "ground"
        : item.symbol === "ground" && item.net === "0";
    const marker = reserved.get(item) ?? pools.get(netId)?.shift();
    append(powerRoutes, item.net, ...item.segments);
    if (protectedFormals.has(netId)) {
      if (marker) {
        if (!marker.interface)
          throw new Error(
            "An unclassified existing power marker needs explicit native power evidence",
          );
        const id = marker.instance_id,
          pin = snapshot.symbols[id]?.pins[0];
        if (!pin) throw new Error("Missing formal supply pin: " + id);
        const segment = item.segments.find(
          ([a, b]) => same(position(a), p) || same(position(b), p),
        );
        const toward =
          segment &&
          position(same(position(segment[0]), p) ? segment[1] : segment[0]);
        const direction = toward
          ? { x: Math.sign(toward.x - p.x), y: Math.sign(toward.y - p.y) }
          : { x: 0, y: 1 };
        const rotation = facing(position(directions[pin.direction]), direction);
        const endpoint = terminal(id, pin.name);
        const instance = instances.get(id)!;
        const connection = resolveEndpointConnection(
          {
            ...doc,
            presentation: { ...doc.presentation, grid: supplyGrid },
            instances: [
              {
                ...instance,
                placement: {
                  position: { x: 0, y: 0 },
                  rotation,
                  mirror: "none",
                },
              },
            ],
          },
          resolver,
          endpoint,
        );
        if (!connection)
          throw new Error("Cannot resolve formal supply pin: " + id);
        const origin = translate(p, connection.gridLanding, -1);
        for (const shape of snapshot.symbols[id]!.definition.primitives) {
          if (shape.kind === "circle") {
            powerInk.push({
              center: transformPoint(shape.center, origin, {
                rotation,
                mirror: "none",
              }),
              radius: shape.radius,
            });
          }
        }
        include(p);
        include(origin);
        place(id, origin, rotation, "none");
        const artwork = transformPoint(pin.at, origin, {
          rotation,
          mirror: "none",
        });
        recordPin(item.net, p, endpoint, artwork);
        powerMarkers.push({
          instanceId: id,
          pinName: pin.name,
          netId,
          style: "formal-power-port",
        });
        glyphs.moveFormalLabel(
          id,
          netId,
          origin,
          glyphs.add(item, netId, ground, endpoint, origin),
        );
      } else {
        const junctionId = stableId("junction", [netId, [p.x, p.y]]),
          id = stableId("label", [junctionId, "net-label"]);
        const fallbackPosition = glyphs.add(
          item,
          netId,
          ground,
          { kind: "junction", junctionId },
          p,
        );
        deferred.push({
          kind: "upsert_schematic_annotation",
          annotation: {
            id,
            kind: "net-label",
            netId,
            binding: { kind: "net-name", netId },
            anchor: {
              kind: "object",
              objectId: junctionId,
              localOffset: translate(fallbackPosition, p, -1),
              fallbackPosition,
            },
            alignment: "start",
            rotation: 0,
            locked: false,
          },
        });
        const name =
          group?.name ||
          doc.netlist?.terminals.find((t) => t.netId === netId)?.name;
        if (name === undefined) throw new Error("Missing formal supply name");
        namedNets.add(netId);
        deferred.push({
          kind: "upsert_connectivity_evidence",
          evidence: {
            id: stableId("claim", id),
            kind: "name-claim",
            netId,
            name,
            owner: { kind: "net-label", annotationId: id },
            scope: group?.scope ?? "local",
          },
        });
      }
      continue;
    }
    const negative =
      !ground && (item.symbol === "vee-port" || item.symbol === "ground");
    const {
      definition: supplyDefinition,
      pin: defaultPin,
      landing: defaultLanding,
    } = supplySymbol(
      snapshot,
      ground ? "ground" : negative ? "vdd-port" : item.symbol,
    );
    const symbolId = supplyDefinition.id;
    let id: string;
    let pin = {
      name: defaultPin.name,
      at: defaultPin.at,
      landing: defaultLanding,
    };
    if (marker) {
      if (marker.symbol_id !== symbolId || marker.pin !== pin.name)
        throw new Error(
          "Existing native supply marker geometry differs from the selected profile",
        );
      id = marker.instance_id;
      reusedMarkerNets.add(netId);
      if (markerNameClaim(doc, netId, group?.name ?? "", id))
        namedNets.add(netId);
      else if (
        ground &&
        group?.powerDomain === "ground" &&
        group.name === "0" &&
        group.baseNetIds.length === 1 &&
        group.scope === "global"
      ) {
        // An imported global declaration alone owns no physical endpoint.
        // Give each reused ground its existing net's name, just like a new cap.
        namedNets.add(netId);
        edits.push({
          kind: "upsert_connectivity_evidence",
          evidence: {
            id: stableId("claim", id),
            kind: "name-claim",
            netId,
            name: group.name,
            owner: { kind: "power-marker", objectId: id },
            scope: group.scope ?? "global",
            powerDomain: "ground",
          },
        });
      }
      if (instances.get(id)?.symbolId === symbolId) {
        const selected = snapshot.symbols[id]?.pins.find(
          (p) => p.name === marker.pin,
        );
        if (!selected)
          throw new Error("Missing native supply marker pin: " + id);
        pin = selected;
      }
      if (marker.original_symbol_id && marker.original_symbol_id !== symbolId) {
        edits.push({ kind: "set_instance_symbol", instanceId: id, symbolId });
        symbolOverrides.push({
          instanceId: id,
          original: marker.original_symbol_id,
          symbolId,
          reason: "native-power-interface",
        });
      }
    } else {
      namedNets.add(netId);
      id = stableId("power", [netId, item.component_id, item.pin]);
      const hint = doc.connectivityEvidence.find(
        (e) => e.kind === "net-name-hint" && e.netId === netId,
      );
      const name =
        group?.name ||
        (hint?.kind === "net-name-hint" ? hint.sourceName : item.net);
      edits.push({
        kind: "upsert_connectivity_evidence",
        evidence: {
          id: stableId("claim", id),
          kind: "name-claim",
          name,
          netId,
          owner: { kind: "power-marker", objectId: id },
          scope: group?.scope ?? "local",
          powerDomain: ground ? "ground" : "vdd",
        },
      });
    }
    // A split ground may be exported with a rotated VSS cap's origin.
    // Seat the actual native ground pin at the verified rail contact.
    const splitGround = ground && item.net !== "0";
    const origin =
      !splitGround &&
      symbolId === item.symbol &&
      same(pin.landing, defaultLanding)
        ? readPoint(item.origin)
        : translate(readPoint(item.anchor), pin.landing, negative ? 1 : -1);
    place(id, origin, negative ? 180 : 0, "none", symbolId);
    const definition = snapshot.symbols[id]?.definition;
    powerInk.push(
      ...librarySupplyInk(
        definition?.id === symbolId ? definition : supplyDefinition,
        origin,
        negative ? 180 : 0,
      ),
    );
    const capLabelOffset = { x: 14, y: negative ? 4 : -4 };
    if (formal && !ground) {
      formalLabels.push({
        instanceId: id,
        x: origin.x + capLabelOffset.x,
        y: origin.y + capLabelOffset.y,
        anchor: "start",
      });
    }
    // Imported Cell Pins can already carry a rich-text supply caption.
    // A separate cap on the same logical net still needs its own label.
    const captionOwner =
      formal && marker && !ground
        ? scalarCellTerminals(doc.netlist).find(
            (t) =>
              t.netId === netId &&
              t.interfaceInstanceIds.includes(id) &&
              foldNetName(t.name) === foldNetName(group?.name ?? item.net),
          )
        : undefined;
    if (
      !ground &&
      !doc.annotations.some(
        (a) =>
          a.anchor.kind === "object" &&
          a.anchor.objectId === id &&
          (a.binding?.kind === "net-name" ||
            (captionOwner &&
              a.visible !== false &&
              !a.locked &&
              a.binding?.kind === "cell-terminal-name" &&
              a.binding.terminalId === captionOwner.id) ||
            // A previous run may have seated a literal or Cell Pin name beside
            // this generated cap in place of its automatic supply label.
            (/^n2s-power-[0-9a-f]{18}$/u.test(id) &&
              a.visible !== false &&
              (a.kind === "power-label" || a.kind === "net-label") &&
              a.netId === netId &&
              Math.hypot(
                a.anchor.localOffset.x - capLabelOffset.x,
                a.anchor.localOffset.y - capLabelOffset.y,
              ) <= NEAR_CAP_LABEL &&
              foldNetName(resolveAnnotationName(doc, a)) ===
                foldNetName(group?.name ?? item.net))),
      )
    )
      edits.push(
        labelEdit(
          id,
          "net-label",
          { kind: "net-name", netId },
          origin,
          capLabelOffset,
          netId,
        ),
      );
    const endpoint = terminal(id, pin.name);
    const artwork = same(pin.at, pin.landing)
      ? p
      : transformPoint(pin.at, origin, {
          rotation: negative ? 180 : 0,
          mirror: "none",
        });
    recordPin(item.net, p, endpoint, artwork);
    powerMarkers.push({
      instanceId: id,
      pinName: pin.name,
      netId,
      style: ground ? "ground" : negative ? "negative-cap" : "positive-cap",
    });
  }

  const leftoverMarkers = leftoverMarkerHomes(
    doc,
    resolver,
    pools,
    hosts,
    profile,
    groups,
  );

  const savedSymbols = new Map(
    symbolOverrides.map((o) => [o.instanceId, o.symbolId]),
  );
  // A formal Pin on a supply symbol or power label groups globally even
  // when the group's only authored claims are local.
  const formalSupplies = new Set<string>();
  const redrawnGroups = new Set<string>();
  for (const pin of scalarCellTerminals(doc.netlist)) {
    const group = groups.get(pin.netId);
    if (!group?.name || foldNetName(group.name) !== foldNetName(pin.name))
      continue;
    if (
      doc.annotations.some(
        (a) => a.id === pin.interfaceAnnotationId && a.kind === "power-label",
      )
    )
      formalSupplies.add(group.id);
    for (const id of pin.interfaceInstanceIds) {
      const saved = savedSymbols.get(id);
      if (!isSupplyPortSymbol(saved ?? instances.get(id)?.symbolId ?? ""))
        continue;
      formalSupplies.add(group.id);
      if (!saved || group.scope === "global") continue;
      redrawnGroups.add(group.id);
      if (!markerNameClaim(doc, pin.netId, pin.name, id))
        edits.push({
          kind: "upsert_connectivity_evidence",
          evidence: {
            id: stableId("claim", id),
            kind: "name-claim",
            netId: pin.netId,
            name: group.name,
            scope: "global",
            powerDomain: "vdd",
            owner: { kind: "power-marker", objectId: id },
          },
        });
    }
  }
  // Local names may be the only connection between separate Base Nets.
  // Move those owners together when the redraw changes their scoped name.
  const removedOwners = new Set([...removed, ...glyphs.removedLabels]);
  for (const claim of doc.connectivityEvidence) {
    if (claim.kind !== "name-claim" || claim.scope !== "local") continue;
    const owner = claim.owner;
    if (
      (owner.kind === "net-label" &&
        glyphs.removedLabels.has(owner.annotationId)) ||
      (owner.kind === "power-marker" && removedOwners.has(owner.objectId))
    )
      continue;
    const group = groups.get(claim.netId);
    if (
      group &&
      redrawnGroups.has(group.id) &&
      foldNetName(group.name ?? "") === foldNetName(claim.name)
    )
      edits.push({
        kind: "upsert_connectivity_evidence",
        evidence: { ...claim, scope: "global" },
      });
  }
  function effectiveScope(group: Snapshot["logicalNets"][number] | undefined) {
    return group && formalSupplies.has(group.id)
      ? "global"
      : (group?.scope ?? "local");
  }
  // A group with no claim edits retains its reported scope on save.
  const generatedScopes = new Map<string, "local" | "global">();
  function claimScope(group: Snapshot["logicalNets"][number] | undefined) {
    const scope = effectiveScope(group);
    if (group) generatedScopes.set(group.id, scope);
    return scope;
  }
  // Finalize marker and label scopes once all redraws are known, before preview.
  for (const edit of [...edits, ...deferred]) {
    if (
      edit.kind === "upsert_connectivity_evidence" &&
      edit.evidence.kind === "name-claim"
    )
      edit.evidence.scope = claimScope(groups.get(edit.evidence.netId));
  }

  const counts = new Map<string, number>();
  powerInk.push(...glyphs.guards(() => [...signalRoutes.values()].flat()));
  const footprints = reseatSignalPorts
    ? visibleInstanceBounds(
        {
          ...doc,
          instances: [
            ...doc.instances.flatMap((i) => {
              const placement = placed.get(i.id);
              return placement ? [{ ...i, placement }] : [];
            }),
            ...edits.flatMap((edit) =>
              edit.kind === "add_instance" ? [edit.instance] : [],
            ),
          ],
        },
        resolver,
      )
    : undefined;
  const bodies = footprints?.map((item) => item.bounds);
  for (const port of profile.ports) {
    const alias = profile.net_names[port.net_id];
    if (alias === undefined)
      throw new Error("Missing formal port net " + port.net_id);
    const choices = hosts.get(alias);
    if (!choices?.length) continue;
    const wanted =
      port.direction === "output"
        ? ["D", "C", "OUT"]
        : ["G", "B", "IN+", "IN-"];
    const preferred = ({ pin, component }: Host) =>
      wanted.includes(pin.name) &&
      !(pin.name === "B" && component.engine_id.startsWith("M"));
    const { pin, component } = choices.reduce((a, b) => {
      const order =
        Number(preferred(a)) - Number(preferred(b)) ||
        compareText(b.component.instance_id, a.component.instance_id) ||
        compareText(b.pin.name, a.pin.name);
      return order < 0 ? b : a;
    });
    const initialDirection = position(directions[pin.direction]),
      raw = port.symbol.pins[0],
      source = integerPoint(readPoint(pin.at));
    if (!raw) throw new Error("Missing formal signal pin: " + port.instance_id);
    const initialRotation = facing(position(directions[raw.direction]), {
      x: -initialDirection.x,
      y: -initialDirection.y,
    });
    const box = port.symbol.definition.viewBox,
      span = Math.max(48, Math.trunc(Math.max(box.width, box.height)) + 24);
    const segments = signalRoutes.get(alias) ?? [];
    const leaf =
      bodies &&
      signalPortLeaf({
        source,
        direction: initialDirection,
        lines: segments,
        others: [...signalRoutes, ...powerRoutes].flatMap(([other, paths]) =>
          other === alias ? [] : paths,
        ),
        bodies,
        host: footprints?.find((item) => item.id === component.instance_id)
          ?.bounds,
        box,
        landing: raw.landing,
        rotation: initialRotation,
        pitch: grid,
        powerInk,
      });
    if (leaf) bodies?.push(leaf.bounds);
    const direction = leaf?.direction ?? initialDirection,
      rotation = leaf?.rotation ?? initialRotation,
      local = rotate(raw.landing, rotation);
    const number = counts.get(alias) ?? 0;
    counts.set(alias, number + 1);
    const offset =
      number === 0
        ? 0
        : Math.floor((number + 1) / 2) * span * (number % 2 ? 1 : -1);
    const step = Math.max(24, Math.trunc(Math.min(box.width, box.height)) + 12);
    const corners = [box.x, box.x + box.width].flatMap((x) =>
      [box.y, box.y + box.height].map((y) => rotate({ x, y }, rotation)),
    );
    function seat(offset: number) {
      return {
        x: source.x + direction.x * span - direction.y * offset,
        y: source.y + direction.y * span + direction.x * offset,
      };
    }
    function blocked(candidate: Point) {
      const origin = translate(candidate, local, -1),
        xs = corners.map((p) => p.x + origin.x),
        ys = corners.map((p) => p.y + origin.y);
      const x0 = Math.min(...xs),
        x1 = Math.max(...xs),
        y0 = Math.min(...ys),
        y1 = Math.max(...ys);
      return [...signalRoutes.values(), ...powerRoutes.values()].some(
        (segments) =>
          segments.some(
            ([[ax, ay], [bx, by]]) =>
              (ax === bx &&
                x0 <= ax &&
                ax <= x1 &&
                Math.max(Math.min(ay, by), y0) <=
                  Math.min(Math.max(ay, by), y1)) ||
              (ay === by &&
                y0 <= ay &&
                ay <= y1 &&
                Math.max(Math.min(ax, bx), x0) <=
                  Math.min(Math.max(ax, bx), x1)),
          ),
      );
    }
    function extension(chosen: number) {
      const anchor = leaf?.anchor ?? seat(chosen);
      const path: Point[] = [];
      if (chosen) {
        const exit = pin.escape
          ? integerPoint(readPoint(pin.escape))
          : continuation(source, direction, segments);
        path.push(
          exit,
          direction.x ? { x: exit.x, y: anchor.y } : { x: anchor.x, y: exit.y },
        );
      }
      const trial = [...segments];
      extendTree(leaf?.tap ?? source, [...path, anchor], trial);
      return clearsPowerPorts(powerInk, trial.slice(segments.length))
        ? { anchor, trial }
        : undefined;
    }
    // The fallback route bypasses the full port-body search. Check its actual
    // new conductor against placed supply ink before committing a port seat.
    const offsets = leaf
      ? [0]
      : [0, 1, -1, 2, -2, 3, -3].map((d) => offset + d * step);
    let chosen;
    for (const value of offsets) {
      if (!leaf && blocked(seat(value))) continue;
      chosen = extension(value);
      if (chosen) break;
    }
    if (!chosen && !leaf) chosen = extension(offset);
    if (!chosen) {
      if (!reseatSignalPorts)
        return planOnGrid(
          snapshot,
          profile,
          wire,
          { ...options, reseatSignalPorts: true },
          onSubgrid,
          candidateGrid,
        );
      throw new Error("Signal port extension obstructs an authored power port");
    }
    const { anchor, trial } = chosen;
    const origin = translate(anchor, local, -1),
      id = port.instance_id;
    place(id, origin, rotation, "none");
    const terminalName = scalarCellTerminals(doc.netlist).find(
      (t) => t.id === port.terminal_id,
    )?.name;
    if (formal)
      formalLabels.push({
        instanceId: id,
        x: anchor.x + direction.x * 10,
        y: anchor.y + (direction.y < 0 ? -9 : direction.y > 0 ? 18 : 5),
        anchor: direction.x < 0 ? "end" : direction.x > 0 ? "start" : "middle",
      });
    if (
      !doc.annotations.some(
        (a) =>
          (a.binding?.kind === "cell-terminal-name" &&
            a.binding.terminalId === port.terminal_id) ||
          (formal &&
            terminalName &&
            a.visible !== false &&
            a.anchor.kind === "object" &&
            a.anchor.objectId === id &&
            a.binding?.kind === "net-name" &&
            a.binding.netId === port.net_id &&
            foldNetName(resolveAnnotationName(doc, a)) ===
              foldNetName(terminalName)),
      )
    )
      edits.push(
        labelEdit(
          id,
          "instance-label",
          { kind: "cell-terminal-name", terminalId: port.terminal_id },
          origin,
          { x: 0, y: -18 },
        ),
      );
    const endpoint = terminal(id, port.pin);
    const artwork = transformPoint(raw.at, origin, {
      rotation,
      mirror: "none",
    });
    recordPin(alias, anchor, endpoint, artwork);
    signalRoutes.set(alias, trial);
    powerMarkers.push({
      instanceId: id,
      pinName: port.pin,
      netId: port.net_id,
      style: "signal-port",
    });
  }
  glyphs.draw([...signalRoutes.values()].flat());
  for (const [alias, segments] of new Map([...signalRoutes, ...powerRoutes])) {
    const netId = nativeNets.get(alias);
    if (netId !== undefined)
      edits.push(
        ...nativeRoutes(netId, segments, netContacts(alias), {
          mosBodyLeads,
          allowIsolated: draft && !powerRoutes.has(alias),
        }),
      );
  }
  edits.push(...deferred);
  for (const edit of edits) {
    if (edit.kind === "add_junction") {
      const pitch = onSubgrid ? electricalConnectionGrid(grid) : grid;
      if (edit.position.x % pitch !== 0 || edit.position.y % pitch !== 0)
        include(edit.position);
    } else if (edit.kind === "move_instance") include(edit.position);
    else if (edit.kind === "place_instance") include(edit.placement.position);
    else if (edit.kind === "add_instance" && edit.instance.placement)
      include(edit.instance.placement.position);
  }
  if (
    onSubgrid &&
    edits.some(
      (edit) =>
        edit.kind === "add_junction" &&
        (edit.position.x % grid !== 0 || edit.position.y % grid !== 0),
    )
  )
    onSubgrid();
  // Ports and junctions can require a finer lattice than the engine geometry.
  // Recompute the dependent port, glyph and route edits together on that grid.
  if (
    grid !== supplyGrid &&
    powerMarkers.some((marker) => marker.style === "formal-power-port")
  )
    return planOnGrid(snapshot, profile, wire, options, onSubgrid, grid);
  if (grid !== originalGrid) {
    if (edits[0]?.kind === "set_document_grid") edits[0].grid = grid;
    else edits.unshift({ kind: "set_document_grid", grid });
  }
  // Resolve authored labels against the same moved objects, replacement
  // wires and detached anchors that the edit engine will save.
  let preview: ReturnType<typeof executeTransaction> | undefined;
  const plannedDocument = () => {
    preview ??= executeTransaction(
      doc,
      {
        transactionId: "split-label-placement",
        documentId: snapshot.documentId,
        expectedRevision: doc.revision,
        actor: { kind: "agent", id: "netlist2schematic-adapter" },
        edits: draft
          ? [...edits, ...draftMembership(doc, edits, powerMarkers).joins]
          : edits,
      },
      {
        symbolResolver: resolver,
        externalSubcircuitDefinitions:
          snapshot.project.externalSubcircuitDefinitions,
      },
    );
    return preview.ok ? preview.document : undefined;
  };
  const powerClaims = powerMarkerClaims(doc);
  const labelReuses: SplitLabelReuse[] = [];
  for (const group of snapshot.logicalNets) {
    if (group.baseNetIds.length < 2) continue;
    const name = group.name;
    if (!name) throw new Error("Separate Base Nets require a Logical Net name");
    for (const netId of group.baseNetIds) {
      if (namedNets.has(netId)) continue;
      const host = hosts.get(profile.net_names[netId]!)?.[0];
      const anchor: SplitLabelHost | undefined = host
        ? {
            endpoint: host.endpoint,
            origin: host.component.position,
            tip: integerPoint(readPoint(host.pin.at)),
          }
        : splitLabelFallback(
            snapshot.project,
            doc,
            profile,
            resolver,
            netId,
            name,
            edits,
            placed,
          );
      if (!anchor) continue;
      const target = { name, scope: effectiveScope(group) };
      const fallback = splitLabelEdits(netId, target, anchor, host?.pin.name);
      // Replacing a source rail can put reused markers on different stubs.
      // Resolve annotation owners on the conductor selected for this label.
      if (
        (!host || reusedMarkerNets.has(netId)) &&
        conductorHasNamingLabel(
          doc,
          resolver,
          netId,
          target,
          anchor.endpoint,
          plannedDocument,
          host ? powerClaims : doc.connectivityEvidence,
        )
      ) {
        labelReuses.push({
          netId,
          target,
          endpoint: anchor.endpoint,
          claims: host ? "power-markers" : "all",
          edits: fallback,
        });
        continue;
      }
      claimScope(group);
      edits.push(...fallback);
      preview = undefined;
    }
  }
  const { joins } = draft
    ? draftMembership(doc, edits, powerMarkers)
    : { joins: [] };
  if (edits.length + joins.length > 1024)
    throw new Error("Native transaction edit limit exceeded");
  const terminals = (alias: string) =>
    [...netContacts(alias).values()].flatMap((c) =>
      c.members.map((m) => m.endpoint),
    );
  const signalGeometry = pythonDict(
    Object.entries(wire.routes)
      .filter(([alias]) => nativeNets.has(alias))
      .map(
        ([alias, coreSegments]) =>
          [
            nativeNet(alias),
            { coreSegments, terminals: terminals(alias) },
          ] as const,
      ),
  );
  const powerGeometry = pythonDict(
    [...powerRoutes.keys()].map((alias) => {
      const id = nativeNet(alias),
        group = groups.get(id);
      return [
        id,
        {
          name: group?.name || alias,
          scope:
            (group && generatedScopes.get(group.id)) ?? group?.scope ?? "local",
          terminals: terminals(alias),
        },
      ] as const;
    }),
  );
  return {
    protocolVersion: 1,
    ...(reseatSignalPorts && { reseatedSignalPorts: true as const }),
    source: { ...profile.source },
    resultKind: draft ? "editable_draft" : "complete",
    ...(formal ? { formalLabels } : {}),
    draft: draft ? parsePythonJson(pythonJsonDumps(wire.draft ?? null)) : null,
    projectId: profile.project_id,
    documentId: doc.id,
    expectedRevision: doc.revision,
    transactionId: stableId("transaction", [profile.source.sha256, edits]),
    edits,
    ...(leftoverMarkers.length && { leftoverMarkers }),
    ...(labelReuses.length && { labelReuses }),
    ...(draft ? { draftConnections: joins } : {}),
    expectedPins,
    engineMetrics: wire.metrics,
    powerMarkers,
    symbolOverrides,
    powerPresentation: glyphs.report(),
    pinEscapes,
    signalGeometry,
    powerGeometry,
    nativeGrid: grid,
    originalGrid,
    nativeModelVersion: snapshot.nativeModelVersion,
  };
}
