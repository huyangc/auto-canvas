// Supply stubs may be joined by explicit native names, but a label must not
// conceal a missing wire between a real device pin and its local naming owner.
import { conductorGraph, drawnSegments } from "./visible-routing.js";
import { key, type Line, type Segment } from "./native-geometry.js";
import {
  foldNetName,
  type Net,
  type CircuitProject,
  type SchematicDocument,
  type Point,
  type RouteEndpoint,
} from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import {
  assessImportReference,
  endpointBelongsToNet,
  resolveAnnotationName,
  resolveCommittedDocumentLogicalNets,
  resolveDocumentRoutingGeometry,
  resolveDraftingObjectGeometry,
  resolveEndpointConnection,
  resolveNetLabelBinding,
} from "@icm/derived";
import {
  hasOnlyBoundHiddenTerminals,
  visibleNamingLabelBinding,
} from "./split-label.js";
import type { NativePlan } from "./native-plan.js";

export function verifySupplyConductors(
  segments: (Line | Segment)[],
  terminals: Point[],
  owners: Point[],
) {
  const graph = conductorGraph(segments, [...terminals, ...owners]);
  const named = new Set(owners.map((p) => graph.components.get(key(p))));
  if (
    graph.componentCount > 1 &&
    [...graph.components.values()].some((c) => !named.has(c))
  )
    throw new Error(
      "NATIVE_SUPPLY_CONNECTION_OPEN: a supply wire group has no connected naming owner",
    );
  return {
    connected: true,
    physicalComponents: graph.componentCount,
    namingOwners: owners.length,
  };
}

export function verifySupplyPresentation(
  document: SchematicDocument,
  resolver: SymbolResolver,
  plan: Partial<NativePlan>,
  savedSupplies?: ReadonlyMap<string, SavedSupply>,
) {
  if (!plan.powerPresentation)
    return { status: "legacy-plan-without-supply-artwork", checked: false };
  if (plan.powerPresentation.version !== "native-supply-glyph-v1")
    throw new Error("NATIVE_SUPPLY_ARTWORK_VERSION");
  const close = (a: Point | null | undefined, b: Point | null | undefined) =>
    !!a && !!b && Math.abs(a.x - b.x) < 1e-7 && Math.abs(a.y - b.y) < 1e-7;
  const add = (a: Point, b: Point) => ({ x: a.x + b.x, y: a.y + b.y });
  const objects = new Map(
    (document.drafting?.objects ?? []).map((o) => [o.id, o]),
  );
  const expectedIds = new Set<string>();
  const routing = plan.powerPresentation.glyphs.length
    ? resolveDocumentRoutingGeometry(document, resolver)
    : undefined;
  for (const glyph of plan.powerPresentation.glyphs) {
    const owner = glyph.owner;
    const instance =
      owner.kind === "terminal"
        ? document.instances.find((i) => i.id === owner.instanceId)
        : null;
    const junction =
      owner.kind === "junction"
        ? document.junctions.find((j) => j.id === owner.junctionId)
        : null;
    const position = instance?.placement?.position ?? junction?.position;
    if (
      !position ||
      !plan.powerGeometry?.[glyph.netId] ||
      !document.nets.some(
        (net) =>
          (savedSupplies ? savedSupplies.get(net.id)?.sourceNetId : net.id) ===
            glyph.netId && endpointBelongsToNet(document, net, owner),
      )
    )
      throw new Error("NATIVE_SUPPLY_ARTWORK_WRONG_OWNER");
    const connection = resolveEndpointConnection(document, resolver, owner);
    const anchor = add(position, glyph.anchorOffset);
    // Older plans can attach directly at the artwork end of the same escape.
    if (
      !connection ||
      (!close(anchor, connection.gridLanding) &&
        !close(anchor, connection.contactPoint))
    )
      throw new Error("NATIVE_SUPPLY_ARTWORK_DETACHED");
    let attached = false;
    if (!glyph.strokes?.length)
      throw new Error("NATIVE_SUPPLY_ARTWORK_MISSING");
    for (const expected of glyph.strokes) {
      const object = objects.get(expected.objectId);
      if (expectedIds.has(expected.objectId))
        throw new Error("NATIVE_SUPPLY_ARTWORK_DUPLICATE");
      expectedIds.add(expected.objectId);
      const ownerId = instance?.id ?? junction?.id;
      if (
        !object ||
        object.kind !== "arrow" ||
        object.waypoints?.length ||
        object.curveControls?.some(Boolean) ||
        object.from.kind !== "object" ||
        object.to.kind !== "object" ||
        object.from.objectId !== ownerId ||
        object.to.objectId !== ownerId ||
        object.styleOverride?.arrowStart !== "none" ||
        object.styleOverride?.arrowEnd !== "none" ||
        object.styleOverride?.strokeScale !== expected.strokeScale
      )
        throw new Error("NATIVE_SUPPLY_ARTWORK_MISSING_OR_CHANGED");
      const geometry = resolveDraftingObjectGeometry(
        document,
        resolver,
        object,
        routing,
      );
      if (
        geometry.kind !== "arrow" ||
        geometry.diagnostics.length ||
        !close(geometry.from, add(position, expected.fromOffset)) ||
        !close(geometry.to, add(position, expected.toOffset))
      )
        throw new Error("NATIVE_SUPPLY_ARTWORK_DETACHED");
      attached ||= close(geometry.from, anchor) || close(geometry.to, anchor);
    }
    if (!attached) throw new Error("NATIVE_SUPPLY_ARTWORK_DETACHED");
  }
  for (const id of objects.keys())
    if (/^n2s-supply-ink-[0-9a-f]{18}$/u.test(id) && !expectedIds.has(id))
      throw new Error("NATIVE_SUPPLY_ARTWORK_ORPHAN");
  return {
    status: "valid",
    checked: true,
    glyphs: plan.powerPresentation.glyphs.length,
    strokes: expectedIds.size,
  };
}

type SupplyGeometry = NativePlan["powerGeometry"][string];

type SavedSupply = SupplyGeometry & { sourceNetId: string | undefined };

function recordSource(supply: SavedSupply, sourceNetId: string) {
  if (supply.sourceNetId !== undefined && supply.sourceNetId !== sourceNetId)
    throw new Error("NATIVE_SUPPLY_TERMINAL_WRONG_NET");
  supply.sourceNetId = sourceNetId;
}

function pinKey(pin: Net["terminals"][number]) {
  return JSON.stringify([pin.instanceId, pin.pinName]);
}

// partitionNet retains one original ID and allocates new IDs for its fragments.
// Each saved conductor must have a single origin across planned and authored pins.
function suppliesBySavedNet(
  document: SchematicDocument,
  source: SchematicDocument,
  planned: NativePlan["powerGeometry"],
  groups: ReturnType<typeof resolveCommittedDocumentLogicalNets>,
): Map<string, SavedSupply> {
  const before = resolveCommittedDocumentLogicalNets(source);
  const sourceGroups = new Map<string, string>();
  const supplies = new Map<string, SavedSupply>();
  const membership = new Map<string, string | null>();
  for (const net of document.nets) {
    for (const pin of net.terminals) {
      const key = pinKey(pin);
      membership.set(key, membership.has(key) ? null : net.id);
    }
  }
  for (const [originalId, expected] of Object.entries(planned)) {
    const original = before.byBaseNetId.get(originalId);
    const group = groups.byBaseNetId.get(originalId);
    if (
      !group ||
      !original ||
      group.conflicts.length ||
      original.conflicts.length ||
      group.scope !== expected.scope ||
      foldNetName(group.name ?? "") !== foldNetName(expected.name)
    )
      throw new Error("NATIVE_SUPPLY_IDENTITY_CHANGED");
    const prior = sourceGroups.get(group.id);
    if (prior !== undefined && prior !== original.id)
      throw new Error("NATIVE_SUPPLY_IDENTITY_CHANGED");
    sourceGroups.set(group.id, original.id);
    for (const id of group.baseNetIds) {
      const existing = supplies.get(id);
      if (!existing)
        supplies.set(id, {
          ...expected,
          terminals: [],
          sourceNetId: before.byBaseNetId.has(id) ? id : undefined,
        });
      else if (
        existing.name !== expected.name ||
        existing.scope !== expected.scope
      )
        throw new Error("NATIVE_SUPPLY_IDENTITY_CHANGED");
    }
    for (const pin of expected.terminals) {
      const id = membership.get(pinKey(pin));
      if (id == null) throw new Error("NATIVE_SUPPLY_TERMINAL_WRONG_NET");
      const actual = groups.byBaseNetId.get(id);
      if (actual !== group) {
        // A newly partitioned conductor with its original name in another
        // scope has lost its identity, even if the first conductor kept it.
        const previous = before.byBaseNetId.get(id);
        if (
          (!previous || previous === original) &&
          actual &&
          actual.scope !== expected.scope &&
          foldNetName(actual.name ?? "") === foldNetName(expected.name)
        )
          throw new Error("NATIVE_SUPPLY_IDENTITY_CHANGED");
        throw new Error("NATIVE_SUPPLY_TERMINAL_WRONG_NET");
      }
      const supply = supplies.get(id)!;
      recordSource(supply, originalId);
      supply.terminals.push(pin);
    }
  }
  // Generated marker pins take their origin from the plan. Existing pins
  // independently attest to it, including pins omitted from powerGeometry.
  for (const net of source.nets) {
    for (const pin of net.terminals) {
      const savedId = membership.get(pinKey(pin));
      const supply = savedId == null ? undefined : supplies.get(savedId);
      if (supply) recordSource(supply, net.id);
    }
  }
  return supplies;
}

export function verifyVisibleSupplies(
  document: SchematicDocument,
  resolver: SymbolResolver,
  plan: Pick<NativePlan, "powerGeometry" | "powerPresentation">,
  source: SchematicDocument,
  project: CircuitProject,
) {
  if (!plan.powerGeometry)
    return { status: "legacy-plan-without-supply-geometry", checked: false };
  const groups = resolveCommittedDocumentLogicalNets(document);
  const supplies = suppliesBySavedNet(
    document,
    source,
    plan.powerGeometry,
    groups,
  );
  const results = [];
  for (const [netId, expected] of supplies) {
    const net = document.nets.find((n) => n.id === netId)!;
    const resolve = (endpoint: RouteEndpoint) => {
      if (
        endpoint.kind === "terminal" &&
        !net.terminals.some(
          (t) =>
            t.instanceId === endpoint.instanceId &&
            t.pinName === endpoint.pinName,
        )
      )
        throw new Error("NATIVE_SUPPLY_TERMINAL_WRONG_NET");
      if (
        endpoint.kind === "junction" &&
        !document.junctions.some(
          (j) => j.id === endpoint.junctionId && j.netId === netId,
        )
      )
        throw new Error("NATIVE_SUPPLY_OWNER_WRONG_NET");
      const geometry = resolveEndpointConnection(document, resolver, endpoint);
      if (!geometry) throw new Error("NATIVE_SUPPLY_PIN_MISSING");
      return geometry.contactPoint;
    };
    const terminals = expected.terminals.map(resolve),
      owners = [];
    for (const terminal of document.netlist?.terminals ?? []) {
      if (
        terminal.netId !== netId ||
        foldNetName(terminal.name) !== foldNetName(expected.name)
      )
        continue;
      for (const id of terminal.interfaceInstanceIds)
        owners.push(
          resolve({ kind: "terminal", instanceId: id, pinName: "P" }),
        );
    }
    const split = groups.byBaseNetId.get(netId)!.baseNetIds.length > 1;
    const hiddenOnly =
      split &&
      !document.routes.some((r) => r.netId === netId) &&
      !document.junctions.some((j) => j.netId === netId) &&
      hasOnlyBoundHiddenTerminals(project, document, resolver, net);
    // The group identity was checked above. A local claim can still name
    // its own conductor in a group whose effective scope is global.
    for (const claim of document.connectivityEvidence) {
      if (
        claim.kind !== "name-claim" ||
        claim.netId !== netId ||
        foldNetName(claim.name) !== foldNetName(expected.name)
      )
        continue;
      if (claim.owner.kind === "net-label") {
        const { annotationId } = claim.owner;
        const annotation = document.annotations.find(
          (a) => a.id === annotationId,
        );
        if (
          !annotation ||
          annotation.netId !== netId ||
          (annotation.kind !== "net-label" &&
            annotation.kind !== "power-label") ||
          foldNetName(resolveAnnotationName(document, annotation)) !==
            foldNetName(expected.name)
        )
          throw new Error("NATIVE_SUPPLY_LABEL_UNBOUND");
        if (hiddenOnly) continue;
        const binding = resolveNetLabelBinding(document, resolver, annotation);
        if (binding?.netId !== netId)
          throw new Error("NATIVE_SUPPLY_LABEL_UNBOUND");
        // A hidden label does not make the conductor visibly named.
        if (annotation.visible !== false)
          owners.push(resolve(binding.endpoint));
      } else if (claim.owner.kind === "power-marker") {
        const { objectId } = claim.owner;
        const instance = document.instances.find((i) => i.id === objectId);
        if (!instance) {
          const binding = visibleNamingLabelBinding(
            document,
            resolver,
            objectId,
            netId,
            expected.name,
          );
          if (binding) owners.push(resolve(binding.endpoint));
          continue;
        }
        if (!["ground", "vdd-port"].includes(instance.symbolId)) continue;
        for (const pin of net.terminals.filter(
          (t) => t.instanceId === instance.id,
        ))
          owners.push(resolve({ kind: "terminal", ...pin }));
      }
    }
    const segments = drawnSegments(
      document,
      resolver,
      netId,
      "NATIVE_SUPPLY_ROUTE_UNRESOLVED",
    );
    if (split && !hiddenOnly && owners.length === 0)
      throw new Error(
        "NATIVE_SUPPLY_CONNECTION_OPEN: split supply has no connected naming owner",
      );
    results.push({
      netId,
      name: expected.name,
      ...verifySupplyConductors(segments, terminals, owners),
    });
  }
  const reference = assessImportReference(document, resolver);
  const pending = reference.guides.filter((g) =>
    [g.netId, g.fromNetId, g.toNetId].some((n) => n != null && supplies.has(n)),
  );
  if (pending.length) throw new Error("NATIVE_SUPPLY_GUIDANCE_REMAINS");
  return {
    status: "valid",
    checked: true,
    nets: results,
    remainingSupplyGuides: 0,
    presentation: verifySupplyPresentation(document, resolver, plan, supplies),
  };
}
