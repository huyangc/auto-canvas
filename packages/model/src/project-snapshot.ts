import { SchematicDocumentSchema } from "./schema/document.js";
import {
  CircuitProjectSchema,
  safeParseWithRetainedCells,
} from "./schema/project.js";
import { parseOwnedDocument } from "./schema/document.js";
import { freezeSnapshot, isFrozenSnapshot } from "./immutable-snapshot.js";
import type { CircuitProject, SchematicDocument } from "./schema/types.js";
import {
  detachAndShareProjectStructure,
  shareEqualProjectStructure,
} from "./snapshot-structural-sharing.js";
import {
  hasValidatedCells,
  rememberValidatedCell,
  rememberValidatedCells,
} from "./validated-cells.js";

const validatedSnapshots = new WeakSet<CircuitProject>();
const sharedSnapshots = new WeakMap<CircuitProject, WeakSet<CircuitProject>>();
const restoredContent = new WeakMap<SchematicDocument, SchematicDocument>();

function recordSharedSnapshot(
  snapshot: CircuitProject,
  before: CircuitProject,
): void {
  let sources = sharedSnapshots.get(snapshot);
  if (!sources) {
    sources = new WeakSet();
    sharedSnapshots.set(snapshot, sources);
  }
  sources.add(before);
}

/** The immutable document whose content history restored, apart from revision. */
export function documentContentSource(
  document: SchematicDocument,
): SchematicDocument {
  return restoredContent.get(document) ?? document;
}
const validatedResults = new WeakMap<
  CircuitProject,
  { source: string; snapshot?: CircuitProject }
>();

/** Validate the public, mutable transaction result and retain its provenance. */
export function validateProjectResult(
  input: unknown,
): ReturnType<typeof CircuitProjectSchema.safeParse> {
  const result = CircuitProjectSchema.safeParse(input);
  if (result.success)
    validatedResults.set(result.data, { source: JSON.stringify(result.data) });
  return result;
}

/** Validate an owned Cell once, retaining unchanged immutable rows from its validated predecessor. */
export function prepareOwnedDocument(
  draft: SchematicDocument,
  source: SchematicDocument,
) {
  const result = parseOwnedDocument(draft, source);
  if (!result.success || !isFrozenSnapshot(source)) return result;
  const cell = freezeSnapshot(result.data);
  rememberValidatedCell(cell);
  return { success: true as const, data: cell };
}

/** Validate an owned placement, including all cross-Cell constraints. */
export function validatePlacementProjectSnapshot(
  candidate: CircuitProject,
  previous: CircuitProject,
): ReturnType<typeof CircuitProjectSchema.safeParse> {
  return validateProjectCandidate(candidate, previous);
}

/** Fully validate incoming models; reuse only immutable snapshots owned here. */
export function validateProjectSnapshot(
  input: unknown,
  previous?: CircuitProject,
): ReturnType<typeof CircuitProjectSchema.safeParse> {
  if (
    typeof input === "object" &&
    input !== null &&
    validatedSnapshots.has(input as CircuitProject)
  )
    return { success: true, data: input as CircuitProject };
  const known =
    typeof input === "object" && input !== null
      ? validatedResults.get(input as CircuitProject)
      : undefined;
  if (known && known.source === JSON.stringify(input)) {
    if (!known.snapshot) {
      const share = Boolean(previous && validatedSnapshots.has(previous));
      known.snapshot = freezeSnapshot(
        share
          ? detachAndShareProjectStructure(previous!, input as CircuitProject)
          : structuredClone(input as CircuitProject),
      );
      if (share) recordSharedSnapshot(known.snapshot, previous!);
    }
    const project = known.snapshot;
    validatedSnapshots.add(project);
    return { success: true, data: project };
  }
  return validateProjectCandidate(input, previous);
}

function validateProjectCandidate(
  input: unknown,
  previous?: CircuitProject,
): ReturnType<typeof CircuitProjectSchema.safeParse> {
  const retained =
    previous && hasValidatedCells(previous)
      ? safeParseWithRetainedCells(input, previous)
      : undefined;
  // Reject with the canonical paths and diagnostic order, including schema
  // failures where the retained-Cell alternative appears in a union error.
  const result = retained?.success
    ? retained
    : CircuitProjectSchema.safeParse(input);
  if (!result.success) return result;
  const share = Boolean(
    previous &&
    (validatedSnapshots.has(previous) ||
      (previous === input && isFrozenSnapshot(previous))),
  );
  const project = freezeSnapshot(
    share ? shareEqualProjectStructure(previous!, result.data) : result.data,
  );
  if (share) recordSharedSnapshot(project, previous!);
  validatedSnapshots.add(project);
  rememberValidatedCells(project);
  return { success: true, data: project };
}

/** Reuse equal immutable facts without revalidating the same owned result. */
export function shareProjectSnapshot(
  before: CircuitProject,
  after: CircuitProject,
): CircuitProject {
  const validated = parseProjectSnapshot(after, before);
  if (
    !validatedSnapshots.has(before) ||
    sharedSnapshots.get(validated)?.has(before)
  )
    return validated;
  const project = freezeSnapshot(shareEqualProjectStructure(before, validated));
  validatedSnapshots.add(project);
  recordSharedSnapshot(project, before);
  if (hasValidatedCells(before) && hasValidatedCells(validated)) {
    rememberValidatedCells(project);
  }
  return project;
}

export function restoreProjectSnapshot(
  retained: CircuitProject,
  structureRevision: number,
  documentRevision: (document: SchematicDocument) => number,
): CircuitProject {
  const source = parseProjectSnapshot(retained);
  const documents = source.documents.map((document) => {
    const revision = documentRevision(document);
    if (revision === document.revision) return document;
    const restored = { ...document, revision };
    restoredContent.set(restored, documentContentSource(document));
    return restored;
  });
  const next = { ...source, documents, structureRevision };
  // The source owns every field except the revisions. Delegate invalid values
  // to the full schema so callers receive the original paths and diagnostics.
  if (
    !hasValidatedCells(source) ||
    !CircuitProjectSchema.shape.structureRevision.safeParse(structureRevision)
      .success ||
    documents.some(
      (doc) =>
        !SchematicDocumentSchema.shape.revision.safeParse(doc.revision).success,
    )
  )
    return parseProjectSnapshot(next, source);
  const snapshot = freezeSnapshot(next);

  validatedSnapshots.add(snapshot);
  if (hasValidatedCells(source)) {
    rememberValidatedCells(snapshot);
  }
  return snapshot;
}

export function parseProjectSnapshot(
  input: unknown,
  previous?: CircuitProject,
): CircuitProject {
  const result = validateProjectSnapshot(input, previous);
  if (!result.success) throw result.error;
  return result.data;
}
