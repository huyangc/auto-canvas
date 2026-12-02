import { DOCUMENT_TEXT_FACES } from "@icm/model";
import type { SchematicTextFace } from "@icm/derived";
export function formalSvgTextFace(svg: string): SchematicTextFace {
  const value = /^\s*<svg\b[^>]*\sdata-text-face="([^"]+)"/u.exec(svg)?.[1];
  return DOCUMENT_TEXT_FACES.find((face) => face === value) ?? "metropolis";
}
