import { CircuitProjectSchema, type CircuitProject } from "@icm/model";
import {
  builtInSymbols,
  createSymbolCatalog,
  InMemorySymbolResolver,
  referencedProjectSymbolIds,
  withProjectComponentDefinitions,
} from "@icm/symbols";
import { legacyBjtSymbols } from "./legacy-bjt-symbols.js";

/** The library kept its v1 lock when the schema-53 writer shortened BJT leads. */
export function captureLegacyBjtGeometry(
  project: CircuitProject,
): CircuitProject {
  const lock = project.symbolLibrary;
  if (
    project.componentDefinitions ||
    lock.id !== "razavi-symbols" ||
    lock.version !== "1" ||
    lock.hash !== "razavi-reference-v1"
  )
    return project;
  const ids = referencedProjectSymbolIds(project);
  if (!ids.some((id) => id === "npn" || id === "pnp")) return project;

  const catalog = new InMemorySymbolResolver(
    legacyBjtSymbols,
    createSymbolCatalog(builtInSymbols),
  );
  // A legacy file could rely on a caller-supplied symbol or variant. Only
  // install a complete, valid capture; otherwise retain its original lookup.
  let snapshot: CircuitProject;
  try {
    snapshot = withProjectComponentDefinitions(project, catalog);
  } catch {
    return project;
  }
  const definitions = new Map(
    snapshot.componentDefinitions!.map(({ symbol }) => [symbol.id, symbol]),
  );
  for (const document of project.documents) {
    for (const instance of document.instances) {
      if (
        instance.symbolVariantId &&
        !definitions
          .get(instance.symbolId)
          ?.variants.some((v) => v.id === instance.symbolVariantId)
      )
        return project;
    }
  }
  const validated = CircuitProjectSchema.safeParse(snapshot);
  return validated.success ? validated.data : project;
}
