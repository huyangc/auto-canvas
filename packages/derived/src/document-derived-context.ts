import { groupedBy, indexJunctionsByNet } from "./contact.js";
import { registerDocumentCache } from "./document-caches.js";
import {
  routeEnd,
  isFrozenSnapshot,
  equalJsonKeyOrder,
  junctionElectricalEndpoints,
  routeElectricalConnections,
} from "@icm/model";
import type { RouteEndpoint, SchematicDocument } from "@icm/model";
import { InMemorySymbolResolver, type SymbolResolver } from "@icm/symbols";

import {
  collectDocumentContactEvidence,
  deriveContactEndpointGroups,
  type CoincidentContact,
  type DocumentContactEvidence,
} from "./contact.js";
import type { ResolvedDocumentLogicalNets } from "./logical-net.js";
import {
  resolveNetLabelBinding,
  type ResolvedNetLabelBinding,
} from "./net-label.js";
import {
  resolveDocumentRoutingGeometry,
  type ResolvedDocumentRoutingGeometry,
} from "./resolved-route-geometry.js";
import {
  buildDocumentSpatialIndex,
  type DocumentSpatialIndex,
} from "./spatial-index.js";
import {
  endpointKey,
  buildEndpointObjectLookup,
  resolveEndpointConnection,
  type EndpointConnection,
} from "./endpoint.js";

type Instance = SchematicDocument["instances"][number];
type Net = SchematicDocument["nets"][number];
type Route = SchematicDocument["routes"][number];
type Junction = SchematicDocument["junctions"][number];
type Annotation = SchematicDocument["annotations"][number];

/**
 * One immutable-revision read context for every derived consumer. This is an
 * implementation object only: it is never persisted and never becomes a
 * second electrical protocol.
 */
export interface DocumentDerivedContext {
  readonly documentId: string;
  readonly documentRevision: number;
  readonly instancesById: ReadonlyMap<string, Instance>;
  readonly netsById: ReadonlyMap<string, Net>;
  readonly routesById: ReadonlyMap<string, Route>;
  readonly junctionsById: ReadonlyMap<string, Junction>;
  readonly annotationsById: ReadonlyMap<string, Annotation>;
  readonly routesByNetId: ReadonlyMap<string, readonly Route[]>;
  readonly junctionsByNetId: ReadonlyMap<string, readonly Junction[]>;
  readonly annotationsByNetId: ReadonlyMap<string, readonly Annotation[]>;
  readonly routeDegreeByEndpointKey: ReadonlyMap<string, number>;
  readonly endpointConnections: ReadonlyMap<string, EndpointConnection>;
  readonly routingGeometry: ResolvedDocumentRoutingGeometry;
  readonly directRoutingGeometry: ResolvedDocumentRoutingGeometry;
  readonly contactEvidence: DocumentContactEvidence;
  readonly contactsByNetId: ReadonlyMap<string, readonly CoincidentContact[]>;
  readonly netLabelBindingsByNetId: ReadonlyMap<
    string,
    readonly ResolvedNetLabelBinding[]
  >;
  readonly logicalNetResolution: ResolvedDocumentLogicalNets;
  readonly spatialIndex: DocumentSpatialIndex;
}

interface CachedDocumentDerivedContext {
  readonly revision: number;
  readonly symbols: string | ReturnType<typeof resolvedSymbols>;
  readonly stableResolver?: SymbolResolver;

  readonly context: DocumentDerivedContext;
  readonly contactEndpointGroups?: readonly (readonly RouteEndpoint[])[];
}

const contextCache = registerDocumentCache(
  new WeakMap<SchematicDocument, CachedDocumentDerivedContext>(),
);

/** Canonical coincident endpoints for file writes, keyed by Cell and resolved symbols. */
export function readDocumentContactEndpointGroups(
  document: SchematicDocument,
  resolver: SymbolResolver,
  junctionsByNetId: ReturnType<typeof indexJunctionsByNet>,
) {
  const cached = contextCache.get(document);
  return cached?.contactEndpointGroups &&
    InMemorySymbolResolver.hasStableDefinitions(resolver) &&
    (cached.stableResolver === resolver ||
      equalJsonKeyOrder(cached.symbols, resolvedSymbols(document, resolver)))
    ? cached.contactEndpointGroups
    : deriveContactEndpointGroups(document, resolver, junctionsByNetId);
}

export function buildDocumentDerivedContext(
  document: SchematicDocument,
  resolver: SymbolResolver,
): DocumentDerivedContext {
  const frozen = isFrozenSnapshot(document);
  const cached = frozen ? contextCache.get(document) : undefined;
  const stable =
    frozen && InMemorySymbolResolver.hasStableDefinitions(resolver);
  if (
    stable &&
    cached?.revision === document.revision &&
    cached.stableResolver === resolver
  )
    return cached.context;
  // Stable catalogs own their frozen definitions. Retain those references
  // and serialize only when comparing independent catalogs. A mutable
  // resolver still needs an immediate value snapshot for invalidation.
  const resolved = frozen ? resolvedSymbols(document, resolver) : undefined;
  const symbols = resolved && !stable ? JSON.stringify(resolved) : resolved;
  if (
    cached?.revision === document.revision &&
    (typeof cached.symbols === "string"
      ? cached.symbols
      : JSON.stringify(cached.symbols)) ===
      (typeof symbols === "string" ? symbols : JSON.stringify(symbols))
  )
    return cached.context;
  const endpointLookup = buildEndpointObjectLookup(document);
  const { instancesById, junctionsById, logicalNetResolution } = endpointLookup;
  const routesByNetId = groupedBy(
    document.routes,
    (item) => item.members?.map((member) => member.netId) ?? item.netId,
  );
  const routesById = new Map(document.routes.map((route) => [route.id, route]));
  const junctionsByNetId = indexJunctionsByNet(document.junctions);
  const annotationsByNetId = groupedBy(
    document.annotations,
    (item) => item.netId,
  );
  const endpoints = new Map<string, RouteEndpoint>();
  let hasAliasedEndpoints = false;
  const authoredEndpoints: RouteEndpoint[] = [
    ...document.nets.flatMap((net) =>
      net.terminals.map((terminal) => ({
        kind: "terminal" as const,
        ...terminal,
      })),
    ),
    ...document.junctions.map((junction) => ({
      kind: "junction" as const,
      junctionId: junction.id,
    })),
    ...document.junctions
      .flatMap(junctionElectricalEndpoints)
      .map((item) => item.endpoint),
    ...document.routes
      .flatMap(routeElectricalConnections)
      .flatMap((edge) => edge.endpoints),
    ...document.routes.flatMap((route) => [route.start, routeEnd(route)]),
  ];
  for (const endpoint of authoredEndpoints) {
    const key = endpointKey(endpoint);
    const previous = endpoints.get(key);
    if (previous && previous !== endpoint && !hasAliasedEndpoints) {
      hasAliasedEndpoints =
        previous.memberId !== endpoint.memberId ||
        (previous.kind === "junction" &&
          endpoint.kind === "junction" &&
          previous.junctionId !== endpoint.junctionId) ||
        (previous.kind === "terminal" &&
          endpoint.kind === "terminal" &&
          (previous.instanceId !== endpoint.instanceId ||
            previous.pinName !== endpoint.pinName));
    }
    endpoints.set(key, endpoint);
  }
  const endpointConnections = new Map<string, EndpointConnection>();
  for (const [key, endpoint] of endpoints) {
    const connection = resolveEndpointConnection(
      document,
      resolver,
      endpoint,
      endpointLookup,
    );
    if (connection) endpointConnections.set(key, connection);
  }
  const routingGeometry = resolveDocumentRoutingGeometry(
    document,
    resolver,
    endpointConnections,
  );
  const spatialIndex = buildDocumentSpatialIndex(document, routingGeometry);
  const canReuseContacts =
    symbols !== undefined &&
    InMemorySymbolResolver.hasStableDefinitions(resolver);
  const contactEvidence = collectDocumentContactEvidence(
    document,
    resolver,
    routingGeometry,
    {
      junctionsByNetId,
      routesByNetId,
      routesById,
      spatialIndex,
      endpointConnections,
      endpointLookup,
    },
    canReuseContacts,
  );
  const netsById = new Map(document.nets.map((net) => [net.id, net]));
  const netLabelBindingsByNetId = new Map<string, ResolvedNetLabelBinding[]>();
  for (const annotation of document.annotations) {
    const binding = resolveNetLabelBinding(
      document,
      resolver,
      annotation,
      routingGeometry,
    );
    if (!binding) continue;
    const bindings = netLabelBindingsByNetId.get(binding.netId) ?? [];
    bindings.push(binding);
    netLabelBindingsByNetId.set(binding.netId, bindings);
  }
  for (const bindings of netLabelBindingsByNetId.values()) {
    bindings.sort((left, right) =>
      left.annotationId.localeCompare(right.annotationId, "en"),
    );
  }
  const routeDegreeByEndpointKey = new Map<string, number>();
  for (const route of document.routes) {
    for (const endpoint of route.members
      ? [
          ...routeElectricalConnections(route).flatMap(
            (edge) => edge.endpoints,
          ),
          route.start,
          routeEnd(route),
        ]
      : [route.start, routeEnd(route)]) {
      const key = endpointKey(endpoint);
      routeDegreeByEndpointKey.set(
        key,
        (routeDegreeByEndpointKey.get(key) ?? 0) + 1,
      );
    }
  }
  const context: DocumentDerivedContext = {
    documentId: document.id,
    documentRevision: document.revision,
    instancesById,
    netsById,
    routesById,
    junctionsById,
    annotationsById: new Map(
      document.annotations.map((item) => [item.id, item]),
    ),
    routesByNetId,
    junctionsByNetId,
    annotationsByNetId,
    routeDegreeByEndpointKey,
    endpointConnections,
    routingGeometry,
    directRoutingGeometry: hasAliasedEndpoints
      ? resolveDocumentRoutingGeometry(document, resolver)
      : routingGeometry,
    contactEvidence,
    contactsByNetId: groupedBy(contactEvidence.contacts, (item) => item.netId),
    netLabelBindingsByNetId,
    logicalNetResolution,
    spatialIndex,
  };
  if (symbols !== undefined)
    contextCache.set(document, {
      revision: document.revision,
      symbols,
      ...(stable ? { stableResolver: resolver } : {}),
      context,
      // Direct endpoint resolution is the file authority when legacy keys alias.
      ...(canReuseContacts && !hasAliasedEndpoints
        ? {
            contactEndpointGroups: Object.freeze(
              contactEvidence.contacts.flatMap(({ endpoints }) =>
                endpoints.length > 1
                  ? [
                      Object.freeze(
                        endpoints.map((endpoint) =>
                          Object.freeze({ ...endpoint }),
                        ),
                      ),
                    ]
                  : [],
              ),
            ),
          }
        : {}),
    });
  return context;
}

function resolvedSymbols(
  document: SchematicDocument,
  resolver: SymbolResolver,
) {
  const references = new Map<string, readonly [string, string | undefined]>();
  for (const instance of document.instances) {
    const reference = [instance.symbolId, instance.symbolVariantId] as const;
    references.set(JSON.stringify(reference), reference);
  }
  for (const object of document.drafting?.objects ?? []) {
    if (object.kind !== "floating-symbol") continue;
    const reference = [object.symbolId, undefined] as const;
    references.set(JSON.stringify(reference), reference);
  }
  return [...references.values()].map(
    ([id, variant]) => resolver.resolve(id, variant) ?? null,
  );
}

export function scalarEndpointFromKey(key: string): RouteEndpoint | undefined {
  if (key.includes("\u0000")) return undefined;
  const parts = key.split(":");
  if (parts.length === 2 && parts[0] === "junction" && parts[1])
    return { kind: "junction", junctionId: parts[1] };
  if (parts.length === 3 && parts[0] === "terminal" && parts[1] && parts[2])
    return { kind: "terminal", instanceId: parts[1], pinName: parts[2] };
  return undefined;
}
