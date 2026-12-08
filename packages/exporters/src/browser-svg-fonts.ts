import sansBoldItalic from "../fonts/liberation-sans/LiberationSans-BoldItalic.ttf?url";
import sansItalic from "../fonts/liberation-sans/LiberationSans-Italic.ttf?url";
import sansBold from "../fonts/liberation-sans/LiberationSans-Bold.ttf?url";
import sansRegular from "../fonts/liberation-sans/LiberationSans-Regular.ttf?url";
import modernBoldItalic from "../fonts/ICMModern-BoldItalic.ttf?url";
import modernItalic from "../fonts/ICMModern-Italic.ttf?url";
import modernBold from "../fonts/ICMModern-Bold.ttf?url";
import modernRegular from "../fonts/ICMModern-Regular.ttf?url";
import serifRegular from "../fonts/ICMSerif-Regular.schematic.ttf?url";
import serifBold from "../fonts/ICMSerif-Bold.schematic.ttf?url";
import serifItalic from "../fonts/ICMSerif-Italic.schematic.ttf?url";
import serifBoldItalic from "../fonts/ICMSerif-BoldItalic.schematic.ttf?url";
import symbolsRegular from "dejavu-fonts-ttf/ttf/DejaVuSans.ttf?url";
import symbolsBold from "dejavu-fonts-ttf/ttf/DejaVuSans-Bold.ttf?url";
import symbolsItalic from "dejavu-fonts-ttf/ttf/DejaVuSans-Oblique.ttf?url";
import symbolsBoldItalic from "dejavu-fonts-ttf/ttf/DejaVuSans-BoldOblique.ttf?url";
import subsetWasmUrl from "harfbuzzjs/dist/harfbuzz-subset.wasm?url";
import regularUrl from "../fonts/ICMSchematic-Regular.ttf?url";
import boldUrl from "../fonts/ICMSchematic-Bold.ttf?url";
import italicUrl from "../fonts/ICMSchematic-RegularItalic.ttf?url";
import boldItalicUrl from "../fonts/ICMSchematic-BoldItalic.ttf?url";

import {
  embedSvgFontSubsets,
  type SvgFontEmbedSources,
} from "./svg-font-embed.js";

/**
 * The browser's way to the faces an exported SVG embeds (#2427): the files
 * are fetched only when an SVG is exported, once per page.
 */
const URLS: Readonly<Record<string, string>> = {
  "ICMModern-Regular.ttf": modernRegular,
  "ICMModern-Bold.ttf": modernBold,
  "ICMModern-Italic.ttf": modernItalic,
  "ICMModern-BoldItalic.ttf": modernBoldItalic,
  "liberation-sans/LiberationSans-Regular.ttf": sansRegular,
  "liberation-sans/LiberationSans-Bold.ttf": sansBold,
  "liberation-sans/LiberationSans-Italic.ttf": sansItalic,
  "liberation-sans/LiberationSans-BoldItalic.ttf": sansBoldItalic,
  "ICMSchematic-Regular.ttf": regularUrl,
  "ICMSerif-Regular.schematic.ttf": serifRegular,
  "ICMSerif-Bold.schematic.ttf": serifBold,
  "ICMSerif-Italic.schematic.ttf": serifItalic,
  "ICMSerif-BoldItalic.schematic.ttf": serifBoldItalic,
  "DejaVuSans.ttf": symbolsRegular,
  "DejaVuSans-Bold.ttf": symbolsBold,
  "DejaVuSans-Oblique.ttf": symbolsItalic,
  "DejaVuSans-BoldOblique.ttf": symbolsBoldItalic,
  "ICMSchematic-Bold.ttf": boldUrl,
  "ICMSchematic-RegularItalic.ttf": italicUrl,
  "ICMSchematic-BoldItalic.ttf": boldItalicUrl,
};

async function bytes(
  url: string | undefined,
  what: string,
): Promise<Uint8Array> {
  if (!url) throw new Error(`No font ${what} for SVG export`);
  const response = await fetch(url);
  if (!response.ok)
    throw new Error(`${what} unavailable (HTTP ${response.status})`);
  return new Uint8Array(await response.arrayBuffer());
}

const read = new Map<string, Promise<Uint8Array>>();
const cached = (key: string, url: string | undefined) => {
  let value = read.get(key);
  if (!value) {
    value = bytes(url, key);
    read.set(key, value);
    value.catch(() => read.delete(key));
  }
  return value;
};

const sources: SvgFontEmbedSources = {
  wasm: () => cached("subset", subsetWasmUrl),
  readFont: (file) => cached(file, URLS[file]),
};

/** A formal SVG whose text draws the same on every computer. */
export function embedFormalSvgFontsInBrowser(svg: string): Promise<string> {
  return embedSvgFontSubsets(svg, sources);
}
