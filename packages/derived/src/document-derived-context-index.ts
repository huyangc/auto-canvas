import {
  isFrozenSnapshot,
  type CircuitProject,
  type SchematicDocument,
} from "@icm/model";
import { InMemorySymbolResolver, type SymbolResolver } from "@icm/symbols";
import {
  buildProjectConnectivityIndex as buildIndex,
  type DocumentConnectivityIndex,
} from "./connectivity-index.js";
import { registerDocumentCache } from "./document-caches.js";
import { resolveDocumentLogicalNets } from "./logical-net.js";
import {
  indexJunctionsByNet,
  groupedBy,
  contactNetEndpoints,
} from "./contact.js";

import { endpointKey } from "./endpoint.js";

interface CachedIndex {
  resolver: SymbolResolver;
  publicIndex: DocumentConnectivityIndex;
  committed?: DocumentConnectivityIndex;
}
const indexes = registerDocumentCache(
  new WeakMap<SchematicDocument, CachedIndex>(),
);

export function buildProjectConnectivityIndex(
  project: CircuitProject,
  resolver: SymbolResolver,
) {
  const index = buildIndex(project, resolver);
  if (InMemorySymbolResolver.hasStableDefinitions(resolver)) {
    for (const cell of project.documents) {
      if (!isFrozenSnapshot(cell)) continue;
      const publicIndex = index.documents.get(cell.id)!;
      if (indexes.get(cell)?.publicIndex !== publicIndex)
        indexes.set(cell, { resolver, publicIndex });
    }
  }
  return index;
}

/**
 * Committed-ownership Project index for immutable editor snapshots.
 * Returns the cached committed per-Cell connectivity records so scene builders
 * and Wire proofs can verify identity against `cachedDocumentConnectivityIndex`.
 */
export function buildCommittedProjectConnectivityIndex(
  project: CircuitProject,
  resolver: SymbolResolver,
) {
  const index = buildProjectConnectivityIndex(project, resolver);
  if (!InMemorySymbolResolver.hasStableDefinitions(resolver)) return index;
  const documents = new Map(index.documents);
  for (const cell of project.documents) {
    const committed = cachedDocumentConnectivityIndex(
      cell,
      resolver,
      "committed",
    );
    if (committed) documents.set(cell.id, committed);
  }
  return { ...index, documents };
}

/** The committed Wire proof uses its own membership maps. Callers of the public
 * Project index may retain or edit their projections without changing the proof. */
export function cachedDocumentConnectivityIndex(
  cell: SchematicDocument,
  resolver?: SymbolResolver,
  ownership: "public" | "committed" = "public",
): DocumentConnectivityIndex | undefined {
  const entry = indexes.get(cell);
  if (
    !entry ||
    !resolver ||
    entry.resolver !== resolver ||
    !InMemorySymbolResolver.hasStableDefinitions(resolver)
  )
    return undefined;
  if (ownership === "public") return entry.publicIndex;
  if (!entry.committed) {
    const junctionsByNetId = indexJunctionsByNet(cell.junctions);
    const endpointToBaseNetId = new Map<string, string>();
    for (const net of cell.nets)
      for (const endpoint of contactNetEndpoints(
        cell,
        net,
        junctionsByNetId.get(net.id) ?? [],
      ))
        endpointToBaseNetId.set(endpointKey(endpoint), net.id);
    entry.committed = {
      ...entry.publicIndex,
      instancesById: new Map(cell.instances.map((i) => [i.id, i])),
      junctionsById: new Map(cell.junctions.map((j) => [j.id, j])),
      routesById: new Map(cell.routes.map((r) => [r.id, r])),
      netsById: new Map(cell.nets.map((n) => [n.id, n])),
      routesByNetId: groupedBy(
        cell.routes,
        (r) => r.members?.map((m) => m.netId) ?? r.netId,
      ),
      junctionsByNetId,
      endpointToBaseNetId,
      logicalNetResolution: resolveDocumentLogicalNets(cell),
    };
  }
  return entry.committed;
}
