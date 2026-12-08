import { legacyProjectFile } from "../../project-protocol/src/legacy-project.test-support.js";

/** Historical saves predate body markings on catalog symbols and generated Cell frames. */
export function legacyDrawingFile(text: string, version: number) {
  const file = legacyProjectFile(text, version);
  for (const definition of file.componentDefinitions) {
    if (definition.generatedFrom?.presentation?.artwork) continue;
    const symbol = definition.symbol;
    const primitives = [...symbol.primitives];
    for (const variant of symbol.variants)
      primitives.push(...(variant.additionalPrimitives ?? []));
    for (const primitive of primitives)
      if (version < 81 || (version < 82 && primitive.kind === "path"))
        delete primitive.fillableBody;
  }
  return file;
}
