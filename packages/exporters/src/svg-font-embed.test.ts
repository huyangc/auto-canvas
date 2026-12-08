import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { brotliDecompressSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  embedSvgFontSubsets,
  svgTextCharacters,
  type SvgFontEmbedSources,
} from "./svg-font-embed.js";

const require = createRequire(import.meta.url);
const sources: SvgFontEmbedSources = {
  wasm: async () =>
    readFile(
      fileURLToPath(
        import.meta.resolve("harfbuzzjs/dist/harfbuzz-subset.wasm"),
      ),
    ),
  readFont: async (file) =>
    readFile(
      file.startsWith("DejaVuSans")
        ? require.resolve(`dejavu-fonts-ttf/ttf/${file}`)
        : fileURLToPath(new URL(`../fonts/${file}`, import.meta.url)),
    ),
};

const label = (text: string, style = "font-style:italic;font-weight:700") =>
  `<text x="0" y="0"><tspan style="${style}">${text}</tspan></text>`;
const svg = (body: string, root = "") =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"${root}><style>@font-face{font-family:"ICM Round Period";src:url(data:font/ttf;base64,AA==) format("truetype");font-weight:400;font-style:normal;font-display:block;unicode-range:U+002E}text{font-family:'ICM Round Period','Metropolis',sans-serif}</style>${body}</svg>`;

describe("embedding ICM Schematic subsets", () => {
  it("reads each character in the face it is drawn in", () => {
    const source = svg(
      `<text><tspan style="font-style:italic;font-weight:400"><tspan style="font-weight:700">M</tspan></tspan><tspan font-weight="700">1&amp; </tspan>Ω</text>`,
    );
    const read = Object.fromEntries(
      [...svgTextCharacters(source)].map(([style, set]) => [
        style,
        [...set]
          .map((c) => String.fromCodePoint(c))
          .sort()
          .join(""),
      ]),
    );
    expect(read).toEqual({ boldItalic: "M", bold: " &1", regular: "Ω" });
  });

  it("embeds one small face per style, replacing the round period rules", async () => {
    const source = svg(label("M1") + label("VDD"));
    const embedded = await embedSvgFontSubsets(source, sources);
    expect(embedded).not.toContain('ICM Round Period";');
    // Only the bold italic the labels use.
    expect(embedded.match(/@font-face/gu)).toHaveLength(1);
    expect(embedded).toContain(
      "font-family:'ICM Schematic','ICM Round Period','Metropolis'",
    );
    // Five characters plus the bundled license records.
    expect(embedded.length - source.length).toBeLessThan(20_000);
    // Embedding twice changes nothing.
    expect(await embedSvgFontSubsets(embedded, sources)).toBe(embedded);
  });

  it("leaves an SVG without text alone", async () => {
    const empty = svg("<line/>");
    expect(await embedSvgFontSubsets(empty, sources)).toBe(empty);
  });

  it("embeds serif and any required symbols at their drawn weight and style", async () => {
    const serif = svg(label("R1 ∑ ⌀"), ' data-text-face="serif"').replace(
      "font-family:'ICM Round Period','Metropolis',sans-serif",
      "font-family:'ICM Serif','DejaVu Sans',serif",
    );
    const embedded = await embedSvgFontSubsets(serif, sources);
    expect(embedded).toContain(
      'font-family:"ICM Serif";src:url(data:font/woff2;',
    );
    expect(embedded).toContain(
      'font-family:"DejaVu Sans";src:url(data:font/woff2;',
    );
    expect(embedded).toContain("font-family:'ICM Serif','DejaVu Sans',serif");
    expect(embedded).not.toContain('font-family:"ICM Schematic";');
  });

  it.each([
    ["sans", "ICM Sans"],
    ["latin-modern", "ICM Modern"],
  ])("embeds the chosen %s face", async (id, family) => {
    const embedded = await embedSvgFontSubsets(
      svg(label("R1"), ` data-text-face="${id}"`),
      sources,
    );
    expect(embedded).toContain(
      `font-family:"${family}";src:url(data:font/woff2;`,
    );
  });

  it("sizes text boxes as the editor's Metropolis does", async () => {
    const embedded = await embedSvgFontSubsets(svg(label("M1")), sources);
    const font = Buffer.from(
      /data:font\/woff2;base64,([A-Za-z0-9+/=]+)/u.exec(embedded)![1]!,
      "base64",
    );
    expect(font.toString("ascii", 0, 4)).toBe("wOF2");
    expect(font.readUInt32BE(8)).toBe(font.byteLength);
    let cursor = 48;
    let offset = 0;
    const tables = new Map<string, number>();
    for (let index = 0; index < font.readUInt16BE(12); index++) {
      expect(font[cursor++]! & 0x3f).toBe(63);
      const tag = font.toString("ascii", cursor, cursor + 4);
      cursor += 4;
      let length = 0;
      let byte: number;
      do {
        byte = font[cursor++]!;
        length = length * 128 + (byte & 0x7f);
      } while (byte & 0x80);
      tables.set(tag, offset);
      offset += length;
    }
    const streamEnd = cursor + font.readUInt32BE(20);
    expect(font.length).toBe(Math.ceil(streamEnd / 4) * 4);
    expect(font.subarray(streamEnd).every((byte) => byte === 0)).toBe(true);
    const data = brotliDecompressSync(font.subarray(cursor, streamEnd));
    const hhea = tables.get("hhea")!;
    expect(data.length).toBe(offset);
    expect([data.readInt16BE(hhea + 4), data.readInt16BE(hhea + 6)]).toEqual([
      795, -205,
    ]);
  });
});
