import type {
  AdaptiveSignalFlowBlockLayout,
  SymbolDefinition,
} from "@icm/symbols";
/** The named outline drives the frame; explicitly marked other bodies keep their artwork. */
export function drawnAdaptiveBodyParts(
  definition: Pick<SymbolDefinition, "primitives">,
  hiddenParts: readonly string[] | undefined,
  additionalPrimitives: readonly SymbolDefinition["primitives"][number][] = [],
) {
  const hidden = new Set(hiddenParts);
  const marked = [...definition.primitives, ...additionalPrimitives].filter(
    (primitive) =>
      "fillableBody" in primitive &&
      primitive.fillableBody &&
      (!primitive.part || !hidden.has(primitive.part)),
  );
  return {
    frameVisible: !hidden.has("body"),
    frameFillable: marked.some((primitive) => primitive.part === "body"),
    extraBodies: marked.filter((primitive) => primitive.part !== "body"),
  };
}

/** The input and output strokes on an adaptive frame, before placement. */
export function adaptiveSignalFlowSignalLeads(
  definition: Pick<SymbolDefinition, "formulaPresentation">,
  layout: AdaptiveSignalFlowBlockLayout,
  hiddenPrimitiveParts: readonly string[] = [],
) {
  const center = definition.formulaPresentation?.center;
  if (!center) return { input: undefined, output: undefined };
  const { body, pinSpan } = layout;
  const y = center.y;
  const lead = (part: string, from: number, to: number) =>
    hiddenPrimitiveParts.includes(part)
      ? undefined
      : { part, from: { x: from, y }, to: { x: to, y } };
  return {
    input: lead("input-a-lead", center.x - pinSpan, body.x),
    output: lead("output-y-lead", body.x + body.width, center.x + pinSpan),
  };
}
