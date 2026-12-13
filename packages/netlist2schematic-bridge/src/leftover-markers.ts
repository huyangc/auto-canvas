import { auditRouting } from "@icm/auto-layout";
import {
  ConnectionGraph,
  endpointBelongsToNet,
  deriveDocumentContactEvidence,
  endpointKey,
  isMosBulkTerminal,
  resolveEndpointConnection,
  resolveEndpointPoint,
  visibleInstanceBounds,
  type EndpointConnection,
} from "@icm/derived";
import {
  MAX_SCHEMATIC_EDITS_PER_TRANSACTION,
  type EditTransaction,
} from "@icm/edit-engine";
import {
  createRoutePath,
  routeElectricalConnections,
  routeEndpoints,
  snapGridPoint,
  type Instance,
  type Rotation,
  type SchematicDocument,
} from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { movableDraftingGroups } from "./drafting-follow.js";
import { markerClearance } from "./marker-clearance.js";
import type { NativePlan } from "./native-plan.js";
import {
  rejectedTransaction,
  type Action,
  type markerSeats,
  type ReplaySeats,
} from "./marker-seats.js";
import { same, translate, type Terminal } from "./native-geometry.js";
import type { Profile } from "./profile.js";
import { compareText, stableId } from "./python-json.js";
import type { Snapshot } from "./snapshot.js";

export interface MarkerHome {
  marker: Terminal;
  netId: string;
  home: Terminal | null;
}

export function leftoverMarkerHomes(
  doc: SchematicDocument,
  resolver: SymbolResolver,
  pools: ReadonlyMap<string, Profile["markers"]>,
  hosts: ReadonlyMap<string, { endpoint: Terminal }[]>,
  profile: Profile,
  groups: ReadonlyMap<string, Snapshot["logicalNets"][number]>,
): MarkerHome[] {
  const remaining = [...pools.values()].flat().filter((m) => !m.interface);
  if (!remaining.length) return [];
  const graph = new ConnectionGraph();
  const edgesByRoute = new Map(
    doc.routes.map((r) => [r.id, routeElectricalConnections(r)]),
  );
  for (const edges of edgesByRoute.values())
    for (const edge of edges) graph.join(edge.endpoints.map(endpointKey));
  for (const contact of deriveDocumentContactEvidence(doc, resolver).contacts) {
    const keys = contact.endpoints.map(endpointKey);
    for (const incident of contact.incidents) {
      if (incident.kind !== "route") continue;
      // A pin in the middle of a wire has no explicit route endpoint there.
      // A bus route contributes only the conductor on the contact's base net.
      for (const edge of edgesByRoute.get(incident.objectId) ?? [])
        if (edge.netId === contact.netId)
          keys.push(endpointKey(edge.endpoints[0]));
    }
    graph.join(keys);
  }
  return remaining.flatMap((m) => {
    const marker: Terminal = {
      kind: "terminal",
      instanceId: m.instance_id,
      pinName: m.pin,
    };
    const alias = profile.net_names[m.net_id];
    const net = doc.nets.find((n) => n.id === m.net_id);
    const candidates = [...((alias && hosts.get(alias)) || [])];
    // A three-terminal MOS can be the only device on this base net. Its
    // auxiliary body landing is native geometry, even when the engine did
    // not route B. An ordinary lead preserves the cell-default binding.
    if (!candidates.length && net) {
      for (const pin of net.terminals) {
        const endpoint: Terminal = { kind: "terminal", ...pin };
        if (!isMosBulkTerminal(doc, endpoint)) continue;
        const device = doc.instances.find((i) => i.id === pin.instanceId);
        if (
          device &&
          resolver
            .resolve(device.symbolId, device.symbolVariantId)
            ?.variant?.auxiliaryPins?.some((p) => p.name === pin.pinName)
        )
          candidates.push({ endpoint });
      }
    }
    // A separately named piece may consist solely of its naming owner. Joining
    // it across base nets would destroy the authored division.
    if (
      !candidates.length &&
      (groups.get(m.net_id)?.baseNetIds.length ?? 0) > 1 &&
      net?.terminals.every((t) => t.instanceId === m.instance_id)
    )
      return [];
    const origin = resolveEndpointPoint(doc, resolver, marker);
    const root = graph.root(endpointKey(marker));
    const ranked = candidates
      .map(({ endpoint }) => {
        const p = resolveEndpointPoint(doc, resolver, endpoint);
        return {
          endpoint,
          connected: graph.root(endpointKey(endpoint)) === root,
          distance:
            p && origin ? Math.hypot(p.x - origin.x, p.y - origin.y) : Infinity,
        };
      })
      .sort(
        (a, b) =>
          Number(b.connected) - Number(a.connected) ||
          a.distance - b.distance ||
          compareText(endpointKey(a.endpoint), endpointKey(b.endpoint)),
      );
    return [{ marker, netId: m.net_id, home: ranked[0]?.endpoint ?? null }];
  });
}

function unseated(doc: SchematicDocument, marker: Terminal, reason = "") {
  const failure = {
    status: "failed",
    code: "NATIVE_MARKER_UNSEATED",
    documentId: doc.id,
    marker: marker.instanceId,
    message: `Algorithm B could not connect marker ${marker.instanceId} beside a pin of its original net${reason}.`,
  };
  return new Error(failure.code + ": " + failure.message, { cause: failure });
}

// Lengths are in document-grid cells. The last leg always approaches the
// marker along its pin axis. A two-bend lead can start in either direction
// on that axis, including a return around the end of a blocking wire.
function* leadShapes(span: number, stride: number, detour: boolean) {
  if (detour) {
    for (let first = 1; first < span - 1; first++) {
      for (let side = 1; side < span - first; side++) {
        const last = span - first - side;
        for (const initial of [first, -first])
          for (const offset of [side, -side])
            yield { first: initial, side: offset, last };
      }
    }
  } else {
    for (let last = span; last >= stride; last -= stride) {
      const side = span - last;
      for (const offset of side ? [side, -side] : [0])
        yield { first: 0, side: offset, last };
    }
  }
}

function* seats(
  doc: SchematicDocument,
  resolver: SymbolResolver,
  instance: Instance,
  marker: Terminal,
  anchors: EndpointConnection[],
  clearance: ReturnType<typeof markerClearance>,
  remainingEdits: number,
) {
  const grid = doc.presentation.grid;
  const coarse = Math.ceil(8 / grid);
  const radius = 6 * coarse;
  const original = Math.round((instance.placement?.rotation ?? 0) / 90) * 90;
  const mirror = instance.placement?.mirror ?? "none";
  for (const turn of [0, 90, 270, 180]) {
    const rotation = ((original + turn) % 360) as Rotation;
    if (
      instance.placement &&
      instance.placement.rotation !== rotation &&
      remainingEdits < 3
    )
      continue;
    const placement = { rotation, mirror, position: { x: 0, y: 0 } };
    const local = { ...doc, instances: [{ ...instance, placement }] };
    const pin = resolveEndpointConnection(local, resolver, marker);
    const box = visibleInstanceBounds(local, resolver)[0]?.bounds;
    if (!pin?.outward || !box) continue;
    const d = pin.outward;
    for (const pass of ["coarse", "fine", "detour"] as const) {
      if (pass === "fine" && coarse === 1) continue;
      const stride = pass === "coarse" ? coarse : 1;
      // Full atomic replay dominates failed two-bend searches on a fine grid.
      // Keep the shortest clear detours for each orientation, then try the next.
      let replays = 0;
      spans: for (let span = stride; span <= radius; span += stride) {
        for (const anchor of anchors) {
          const start =
            anchor.endpoint.kind === "junction"
              ? anchor.contactPoint
              : anchor.gridLanding;
          for (const { first, side, last } of leadShapes(
            span,
            stride,
            pass === "detour",
          )) {
            if (pass === "fine" && last % coarse === 0 && side % coarse === 0)
              continue;
            const along = first + last;
            const target = {
              x: start.x - (along * d.x + side * d.y) * grid,
              y: start.y - (along * d.y - side * d.x) * grid,
            };
            const position = snapGridPoint(
              translate(target, pin.gridLanding, -1),
              grid,
            );
            const bounds = {
              ...box,
              x: box.x + position.x,
              y: box.y + position.y,
            };
            const end = translate(position, pin.gridLanding);
            const departure = {
              x: start.x - first * d.x * grid,
              y: start.y - first * d.y * grid,
            };
            const approach = d.x
              ? { x: departure.x, y: end.y }
              : { x: end.x, y: departure.y };
            const bends = [];
            if (first) bends.push(departure);
            if (!same(approach, departure) && !same(approach, end))
              bends.push(approach);
            if (
              same(start, end) ||
              !clearance.allowsLead(
                bounds,
                anchor,
                bends,
                translate(position, pin.contactPoint),
              )
            )
              continue;
            yield {
              anchor: anchor.endpoint,
              placement: { ...placement, position },
              bends,
            };
            if (pass === "detour" && ++replays >= 64) break spans;
          }
        }
      }
    }
  }
}

// A singleton signal may already have a short engine stub. Continue from its
// free junction so the marker finishes that wire without a second dangling leg.
function* attachmentPoints(
  doc: SchematicDocument,
  resolver: SymbolResolver,
  pin: EndpointConnection,
  plannedJunctions: ReadonlySet<string>,
): Generator<EndpointConnection> {
  const ends = doc.routes.map(routeEndpoints);
  for (const [index, pair] of ends.entries()) {
    const side = pair.findIndex(
      (e) => endpointKey(e) === endpointKey(pin.endpoint),
    );
    const other = side === -1 ? undefined : pair[1 - side];
    if (
      other?.kind !== "junction" ||
      !plannedJunctions.has(other.junctionId) ||
      doc.routes[index]?.legs.length !== 1
    )
      continue;
    const otherConnection = resolveEndpointConnection(doc, resolver, other);
    const position = otherConnection?.contactPoint;
    if (
      !position ||
      Math.hypot(
        position.x - pin.gridLanding.x,
        position.y - pin.gridLanding.y,
      ) > 24
    )
      continue;
    if (
      ends.some(
        (ends, i) =>
          i !== index &&
          ends.some((e) => endpointKey(e) === endpointKey(other)),
      )
    )
      continue;
    yield otherConnection!;
  }
  yield pin;
}

function placementEdits(
  instance: Instance,
  placement: NonNullable<Instance["placement"]>,
): EditTransaction["edits"] {
  const instanceId = instance.id;
  if (!instance.placement)
    return [{ kind: "place_instance", instanceId, placement }];
  const edits: EditTransaction["edits"] = [];
  if (instance.placement.rotation !== placement.rotation)
    edits.push({
      kind: "rotate_instance",
      instanceId,
      rotation: placement.rotation,
    });
  edits.push({
    kind: "move_instance",
    instanceId,
    position: placement.position,
  });
  return edits;
}

export function seatLeftoverMarkers(
  source: SchematicDocument,
  initial: ReturnType<typeof markerSeats>,
  plan: NativePlan,
  resolver: SymbolResolver,
  replay: ReplaySeats,
  baseEditCount: number,
) {
  let { document, audit } = initial;
  let attempts = initial.attempts;
  const transactions = [...initial.transactions];
  const actions: (Action & { home?: Terminal })[] = [...initial.actions];
  const plannedJunctions = new Set(
    plan.edits.flatMap((e) =>
      e.kind === "add_junction" ? [e.junctionId] : [],
    ),
  );
  const textIds = new Set(
    source.drafting?.objects.filter((o) => o.kind === "text").map((o) => o.id),
  );
  let movableTextIds: Set<string> | undefined;
  const blockedByText = new Set<MarkerHome>();
  function seat(entry: MarkerHome, deferDrafting = false) {
    const { marker, home, netId } = entry;
    const instance = document.instances.find((i) => i.id === marker.instanceId);
    const pin = home && resolveEndpointConnection(document, resolver, home);
    if (!home || !instance || !pin) throw unseated(document, marker);
    const id = stableId("marker-route", [marker.instanceId, marker.pinName]);
    const hostNet = document.nets.find((n) =>
      endpointBelongsToNet(document, n, home),
    );
    if (!hostNet) throw unseated(document, marker);
    const clearance = markerClearance(
      document,
      resolver,
      instance,
      marker,
      hostNet.id,
      (id) => {
        if (!textIds.has(id)) return true;
        movableTextIds ??= new Set(
          movableDraftingGroups(source, resolver).flatMap((g) =>
            g.objects.filter((o) => o.kind === "text").map((o) => o.id),
          ),
        );
        if (!movableTextIds.has(id)) return true;
        blockedByText.add(entry);
        return !deferDrafting;
      },
    );
    if (clearance.alreadySeated()) return;
    // Every move of a locked marker is rejected for the same reason, so the
    // position search cannot help.
    const lock = [...document.layoutGroups, ...document.constraints].find(
      (item) => item.locked && item.objectIds.includes(instance.id),
    );
    if (lock)
      return unseated(
        document,
        marker,
        ` because it is locked by layout intent ${lock.id}`,
      );

    const previousEdits = transactions.flatMap((t) => t.edits);
    const remainingEdits =
      MAX_SCHEMATIC_EDITS_PER_TRANSACTION -
      baseEditCount -
      previousEdits.length;
    // Placing or moving the marker and adding its lead always costs two edits.
    if (remainingEdits < 2)
      return new Error(
        `NATIVE_TRANSACTION_REJECTED: Seating marker ${instance.id} requires two edits. The atomic edit budget has ${Math.max(0, remainingEdits)} available.`,
      );
    let rejection: Error | undefined;
    const anchors = [
      ...attachmentPoints(document, resolver, pin, plannedJunctions),
    ];
    for (const { anchor, placement, bends } of seats(
      document,
      resolver,
      instance,
      marker,
      anchors,
      clearance,
      remainingEdits,
    )) {
      const route = createRoutePath({
        id,
        netId,
        start: anchor,
        end: marker,
        bends,
        modes: Array.from({ length: bends.length + 1 }, () => "manual"),
      });
      const transaction: EditTransaction = {
        transactionId: stableId("seat", [
          plan.transactionId,
          marker.instanceId,
        ]),
        expectedRevision: document.revision,
        documentId: document.id,
        actor: { kind: "agent", id: "native-marker-adapter" },
        edits: [
          ...placementEdits(instance, placement),
          { kind: "set_route_path", route },
        ],
      };
      attempts++;
      // Rebuild from the source just as the editor does. Separate commits
      // can partition the original net, resize a contact-follow wire or
      // normalize a two-leg stub differently.
      const trial = replay([...previousEdits, ...transaction.edits]);
      if (!trial.ok) {
        rejection ??= rejectedTransaction(trial);
        continue;
      }
      const next = auditRouting(trial.document, resolver);
      if (next.unsafeProblems.some((p) => !audit.unsafeProblems.includes(p)))
        continue;
      document = trial.document;
      audit = next;
      actions.push({
        instanceId: instance.id,
        pinName: marker.pinName,
        previous: instance.placement?.position ?? null,
        position: placement.position,
        home,
        expectedPin: resolveEndpointPoint(document, resolver, marker),
        reason: "authored-marker",
        removed: [],
      });
      transactions.push(transaction);
      return;
    }
    return rejection ?? unseated(document, marker);
  }
  let pending = plan.leftoverMarkers ?? [];
  while (pending.length) {
    blockedByText.clear();
    const deferred: MarkerHome[] = [];
    let firstFailure: Error | undefined;
    for (const marker of pending) {
      const failure = seat(marker);
      if (failure) {
        firstFailure ??= failure;
        deferred.push(marker);
      }
    }
    if (deferred.length === pending.length) {
      // Moving one marker can free a strict seat for another. Defer movable
      // notes only after that search stalls, then resume it after one success.
      const seated = deferred.findIndex(
        (entry) => blockedByText.has(entry) && !seat(entry, true),
      );
      if (seated === -1) throw firstFailure;
      deferred.splice(seated, 1);
    }
    pending = deferred;
  }
  return { document, actions, transactions, attempts };
}
