import { ProjectFormatError } from "./diagnostics.js";

type RecordValue = Record<string, unknown>;
type Path = (string | number)[];

function record(value: unknown): RecordValue | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as RecordValue)
    : undefined;
}

function entries(value: unknown): [number, RecordValue][] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item, index) => {
    const object = record(item);
    return object ? [[index, object]] : [];
  });
}

function checkPrimitives(value: unknown, parent: Path, version: number): void {
  for (const [index, primitive] of entries(value)) {
    const rectangle = primitive.kind === "rectangle";
    const minVersion = rectangle || primitive.kind === "path" ? 82 : 81;
    const field = rectangle
      ? "kind"
      : Object.hasOwn(primitive, "role")
        ? "role"
        : "fillableBody";
    if (version < minVersion && Object.hasOwn(primitive, field))
      throw new ProjectFormatError([
        {
          code: "INVALID_PROJECT",
          path: [...parent, index, field],
          message: rectangle
            ? "Symbol rectangles require Project schema 82"
            : `Closed Symbol bodies require Project schema ${minVersion}`,
        },
      ]);
  }
}

function checkSymbol(value: unknown, path: Path, version: number): void {
  const symbol = record(value);
  if (!symbol) return;
  checkPrimitives(symbol.primitives, [...path, "primitives"], version);
  for (const [index, variant] of entries(symbol.variants))
    checkPrimitives(
      variant.additionalPrimitives,
      [...path, "variants", index, "additionalPrimitives"],
      version,
    );
}

function checkPresentation(value: unknown, path: Path, version: number): void {
  const artwork = record(record(value)?.artwork);
  checkSymbol(artwork?.symbol, [...path, "artwork", "symbol"], version);
}

function checkDefinition(value: unknown, path: Path, version: number): void {
  const definition = record(value);
  checkSymbol(definition?.symbol, [...path, "symbol"], version);
  checkPresentation(
    record(definition?.generatedFrom)?.presentation,
    [...path, "generatedFrom", "presentation"],
    version,
  );
}

/** Only typed Artwork participates. Unapplied JSON text stays an opaque draft. */
export function rejectClosedBodyGeometry(
  raw: RecordValue,
  version: number,
): void {
  for (const [index, definition] of entries(raw.componentDefinitions))
    checkDefinition(definition, ["componentDefinitions", index], version);
  for (const [index, document] of entries(raw.documents))
    checkPresentation(
      record(document.presentation)?.cellSymbol,
      ["documents", index, "presentation", "cellSymbol"],
      version,
    );
  for (const [index, definition] of entries(raw.externalSubcircuitDefinitions))
    checkPresentation(
      definition.presentation,
      ["externalSubcircuitDefinitions", index, "presentation"],
      version,
    );
  for (const [index, source] of entries(raw.modelSources))
    for (const [item, candidate] of entries(record(source.draft)?.authoring)) {
      const path = ["modelSources", index, "draft", "authoring", item];
      checkDefinition(
        candidate.lastValidArtwork,
        [...path, "lastValidArtwork"],
        version,
      );
      checkDefinition(
        record(candidate.legacyRepair)?.baseline,
        [...path, "legacyRepair", "baseline"],
        version,
      );
      checkPresentation(
        candidate.presentation,
        [...path, "presentation"],
        version,
      );
    }
}
