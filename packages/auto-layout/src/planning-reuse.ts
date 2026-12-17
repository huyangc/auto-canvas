import {
  deriveDocumentContactEvidence,
  resolveRouteGeometry,
  type EndpointObjectLookup,
  type ResolvedDocumentRoutingGeometry,
} from "@icm/derived";
import { isFrozenSnapshot, type RouteBranch } from "@icm/model";
import type { SchematicDocument } from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";

type Cache = WeakMap<
  SchematicDocument,
  WeakMap<SymbolResolver, Map<string, unknown>>
>;
let active: Cache | undefined;

/** Planner previews are immutable snapshots. Never retain cached observations
 * across public calls: the caller may edit its document or symbol library. */
export function reusePlanning<T>(work: () => T): T {
  const previous = active;
  active = new WeakMap();
  try {
    return work();
  } finally {
    active = previous;
  }
}

export function planningMemo<T>(
  document: SchematicDocument,
  resolver: SymbolResolver,
  key: string,
  work: () => T,
  complete?: (value: T) => boolean,
): T {
  if (!active) return work();
  let resolvers = active.get(document);
  if (!resolvers) active.set(document, (resolvers = new WeakMap()));
  let values = resolvers.get(resolver);
  if (!values) resolvers.set(resolver, (values = new Map()));
  if (values.has(key)) return values.get(key) as T;
  const value = work();
  // Interrupted geometry scans must be retried. Other callers can
  // legitimately cache absence, so let the query decide what is complete.
  if (!complete || complete(value)) values.set(key, value);
  return value;
}

// Reuse only complete, single-document scans within this plan. A trial
// is checked against both the input and the last accepted drawing. The
// comparison itself still depends on both documents.
export function snapshotRead<T>(
  document: SchematicDocument,
  resolver: SymbolResolver,
  key: string,
  read: () => T | undefined,
) {
  return isFrozenSnapshot(document)
    ? planningMemo(
        document,
        resolver,
        key,
        read,
        (value) => value !== undefined,
      )
    : read();
}

// The wire audit can supply the same document's directly resolved
// routes. Energy and contact checks then share its endpoint groups.
export function plannedContacts(
  document: SchematicDocument,
  resolver: SymbolResolver,
  routing?: ResolvedDocumentRoutingGeometry,
) {
  const read = () => deriveDocumentContactEvidence(document, resolver, routing);
  return isFrozenSnapshot(document)
    ? planningMemo(document, resolver, "document-contacts", read)
    : read();
}

// Several passes inspect the same immutable route in one preview. The
// derived route cache still resolves both endpoints on every lookup.
// Route ids alone are not unique across trial replacements.
export function plannedGeometry(
  document: SchematicDocument,
  resolver: SymbolResolver,
  route: RouteBranch,
  lookup?: EndpointObjectLookup,
) {
  if (!active || !isFrozenSnapshot(document) || !isFrozenSnapshot(route))
    return resolveRouteGeometry(document, resolver, route, undefined, lookup);
  const paths = planningMemo(
    document,
    resolver,
    "resolved-route-geometry",
    () => new WeakMap<RouteBranch, ReturnType<typeof resolveRouteGeometry>>(),
  );
  const cached = paths.get(route);
  if (cached !== undefined) return cached;
  const geometry = resolveRouteGeometry(
    document,
    resolver,
    route,
    undefined,
    lookup,
  );
  paths.set(route, geometry);
  return geometry;
}
