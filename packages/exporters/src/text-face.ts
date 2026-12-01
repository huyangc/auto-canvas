import type { SchematicTextFace } from "@icm/derived";

/** The face a formal SVG's text is set in, as its root element says. */
export function formalSvgTextFace(svg: string): SchematicTextFace {
  return /^\s*<svg\b[^>]*\sdata-text-face="serif"/u.test(svg)
    ? "serif"
    : "metropolis";
}
