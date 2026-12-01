#!/usr/bin/env node
/**
 * Browser subsets and shared metrics for Metropolis and its DejaVu Sans
 * symbol fallback, and for the Times-style serif a Document may choose
 * instead (Liberation Serif, served as ICM Serif; #1725). Also writes the
 * authored round-period face for Node.
 *
 *   node scripts/generate-schematic-fonts.mjs [--check]
 *
 * Metropolis is read through a copy whose underscore nothing kerns
 * (scripts/unkern-metropolis-underscore.py); the committed sources stay as
 * published.
 *
 * Needs Python's fontTools (python3 -m fontTools.subset) with brotli, which
 * WOFF2 is compressed with, and skia-pathops, which thins the Greek (pip
 * install fonttools brotli skia-pathops; the committed faces were written
 * with fontTools 4.60.2, brotli 1.2.0 and skia-pathops 0.9.2). --check rebuilds
 * into a temporary directory and fails when a committed face differs. A
 * local check: the faces change only with this script or the font package.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { format } from "prettier";
import { schematicRoundPeriodFontBase64 } from "../packages/derived/src/schematic-font.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const output = join(root, "packages/exporters/fonts");
const require = createRequire(join(root, "packages/exporters/package.json"));
const ttf = join(
  dirname(require.resolve("dejavu-fonts-ttf/package.json")),
  "ttf",
);

export const SCHEMATIC_FONT_FACES = [
  "Metropolis-Regular",
  "Metropolis-Bold",
  "Metropolis-RegularItalic",
  "Metropolis-BoldItalic",
  "DejaVuSans",
  "DejaVuSans-Bold",
  "DejaVuSans-Oblique",
  "DejaVuSans-BoldOblique",
];

/**
 * The serif choice's browser subsets: Liberation Serif's faces renamed ICM
 * Serif, since the OFL reserves "Liberation" for unmodified copies.
 */
export const SERIF_FONT_FACES = [
  ["LiberationSerif-Regular", "ICMSerif-Regular"],
  ["LiberationSerif-Bold", "ICMSerif-Bold"],
  ["LiberationSerif-Italic", "ICMSerif-Italic"],
  ["LiberationSerif-BoldItalic", "ICMSerif-BoldItalic"],
];
const SERIF_METRIC_FILES = {
  plain: "LiberationSerif-Regular.ttf",
  bold: "LiberationSerif-Bold.ttf",
  italic: "LiberationSerif-Italic.ttf",
  boldItalic: "LiberationSerif-BoldItalic.ttf",
};

const NODE_FONT_FACES = ["Regular", "RegularItalic", "Bold", "BoldItalic"].map(
  (style) => `ICMSchematic-${style}.ttf`,
);

/**
 * Metropolis's Greek, each style a TrueType face for the PDF and a WOFF2
 * subset the browser serves as Metropolis for U+0370-03FF.
 */
const GREEK_FONT_FACES = ["Regular", "Bold", "Italic", "BoldItalic"].map(
  (style) => `ICMGreek-${style}`,
);

/**
 * Latin with its accents and combining marks, Greek, punctuation, scripts,
 * letterlike symbols (Ω, ℃), arrows, mathematical operators and geometric
 * shapes. Keep in step with SCHEMATIC_FONT_UNICODE_RANGE in
 * packages/exporters/src/browser-fonts.ts.
 */
export const SCHEMATIC_FONT_UNICODES = [
  "U+0020-007E",
  "U+00A0-017F",
  "U+0300-036F",
  "U+0370-03FF",
  "U+2010-2027",
  "U+2030-205E",
  "U+2070-209F",
  "U+2100-214F",
  "U+2190-21FF",
  "U+2200-22FF",
  "U+25A0-25FF",
];

/** Metropolis with an unkerned underscore, read in place of the sources. */
function unkernedMetropolis() {
  const directory = mkdtempSync(join(tmpdir(), "metropolis-"));
  const result = spawnSync(
    "python3",
    [
      join(root, "scripts/unkern-metropolis-underscore.py"),
      join(output, "metropolis"),
      directory,
    ],
    { encoding: "utf8" },
  );
  if (result.status !== 0)
    throw new Error(
      `Cannot unkern the Metropolis underscore: ${result.stderr}`,
    );
  return directory;
}

function python(script, args, purpose) {
  const result = spawnSync(
    "python3",
    [join(root, "scripts", script), ...args],
    {
      encoding: "utf8",
    },
  );
  if (result.status !== 0)
    throw new Error(`Cannot ${purpose}: ${result.stderr || result.error}`);
}

function subset(face, directory, metropolis, source, extension = "woff2") {
  const result = spawnSync(
    "python3",
    [
      "-m",
      "fontTools.subset",
      source ??
        join(face.startsWith("Metropolis-") ? metropolis : ttf, `${face}.ttf`),
      `--unicodes=${SCHEMATIC_FONT_UNICODES.join(",")}`,
      // WOFF2 is about a quarter smaller than WOFF, and every browser the
      // editor supports reads it (#1673).
      ...(extension === "woff2" ? ["--flavor=woff2"] : []),
      // Hinting is most of each face; browsers that use it draw well
      // without, and the advances label measurement reads are unchanged.
      "--no-hinting",
      // Every name record, the copyright and licence with them, as the
      // licence asks of a copy.
      "--name-IDs=*",
      `--output-file=${join(directory, `${face}.schematic.${extension}`)}`,
    ],
    { encoding: "utf8" },
  );
  if (result.status !== 0)
    throw new Error(
      `fontTools could not subset ${face}: ${result.stderr || result.error}`,
    );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes("--check");
  const directory = check
    ? mkdtempSync(join(tmpdir(), "schematic-fonts-"))
    : output;
  const metropolis = unkernedMetropolis();
  try {
    const stale = [];
    const period = Buffer.from(schematicRoundPeriodFontBase64, "base64");
    const periodPath = join(output, "ICMRoundPeriod.ttf");
    writeFileSync(join(directory, "ICMRoundPeriod.ttf"), period);
    if (check) {
      if (!readFileSync(periodPath).equals(period)) stale.push(periodPath);
    }
    python(
      "generate-schematic-greek.py",
      [metropolis, ttf, directory],
      "draw Metropolis's Greek",
    );
    for (const face of GREEK_FONT_FACES) {
      subset(face, directory, metropolis, join(directory, `${face}.ttf`));
      if (!check) continue;
      for (const name of [`${face}.ttf`, `${face}.schematic.woff2`])
        if (
          !readFileSync(join(directory, name)).equals(
            readFileSync(join(output, name)),
          )
        )
          stale.push(name);
    }
    for (const face of SCHEMATIC_FONT_FACES) {
      subset(face, directory, metropolis);
      if (!check) continue;
      const name = `${face}.schematic.woff2`;
      if (
        !readFileSync(join(directory, name)).equals(
          readFileSync(join(output, name)),
        )
      )
        stale.push(name);
    }
    for (const [source, face] of SERIF_FONT_FACES) {
      const original = join(output, "liberation-serif", `${source}.ttf`);
      for (const extension of ["woff2", "ttf"]) {
        subset(face, directory, metropolis, original, extension);
        const name = `${face}.schematic.${extension}`;
        python(
          "rename-font-family.py",
          [join(directory, name), "Liberation Serif", "ICM Serif"],
          `rename ${name}`,
        );
        if (
          check &&
          !readFileSync(join(directory, name)).equals(
            readFileSync(join(output, name)),
          )
        )
          stale.push(name);
      }
    }
    const headlessPrimary = join(metropolis, "with-greek");
    python(
      "generate-schematic-greek.py",
      ["--stage-headless", metropolis, directory, headlessPrimary],
      "stage Metropolis and Greek for headless fonts",
    );
    python(
      "generate-headless-fonts.py",
      [headlessPrimary, ttf, join(directory, "ICMRoundPeriod.ttf"), directory],
      "compose headless fonts",
    );
    if (check)
      for (const name of NODE_FONT_FACES)
        if (
          !readFileSync(join(directory, name)).equals(
            readFileSync(join(output, name)),
          )
        )
          stale.push(name);
    const tables = spawnSync(
      "python3",
      [
        join(root, "scripts/generate-schematic-metrics.py"),
        metropolis,
        ttf,
        JSON.stringify(SCHEMATIC_FONT_UNICODES),
        "null",
        directory,
      ],
      { encoding: "utf8" },
    );
    if (tables.status !== 0)
      throw new Error(`Cannot read schematic metrics: ${tables.stderr}`);
    const { metrics, primaryGlyphs, greekGlyphs } = JSON.parse(tables.stdout);
    const serifTables = spawnSync(
      "python3",
      [
        join(root, "scripts/generate-schematic-metrics.py"),
        join(output, "liberation-serif"),
        ttf,
        JSON.stringify(SCHEMATIC_FONT_UNICODES),
        JSON.stringify(SERIF_METRIC_FILES),
      ],
      { encoding: "utf8" },
    );
    if (serifTables.status !== 0)
      throw new Error(`Cannot read serif metrics: ${serifTables.stderr}`);
    const serif = JSON.parse(serifTables.stdout);
    for (const [path, declaration] of [
      [
        "packages/derived/src/schematic-text-metrics.generated.ts",
        `export const schematicTextMetrics = ${JSON.stringify(metrics)};`,
      ],
      [
        "packages/exporters/src/metropolis-coverage.generated.ts",
        `export const metropolisGlyphs = ${JSON.stringify(primaryGlyphs)};`,
      ],
      [
        "packages/exporters/src/greek-coverage.generated.ts",
        `export const greekGlyphs = ${JSON.stringify(greekGlyphs)};`,
      ],
      [
        "packages/derived/src/schematic-serif-text-metrics.generated.ts",
        `export const schematicSerifTextMetrics = ${JSON.stringify(serif.metrics)};`,
      ],
      [
        "packages/exporters/src/serif-coverage.generated.ts",
        `export const serifGlyphs = ${JSON.stringify(serif.primaryGlyphs)};`,
      ],
    ]) {
      const content = await format(
        `// Generated by scripts/generate-schematic-fonts.mjs. Do not edit.\n${declaration}\n`,
        { parser: "typescript" },
      );
      const destination = join(root, path);
      if (check) {
        if (readFileSync(destination, "utf8") !== content) stale.push(path);
      } else writeFileSync(destination, content);
    }
    if (stale.length) {
      console.error(
        `Schematic fonts differ from their source: ${stale.join(", ")}. Run node scripts/generate-schematic-fonts.mjs`,
      );
      process.exitCode = 1;
    } else
      console.log(
        `Schematic fonts: ${SCHEMATIC_FONT_FACES.length + GREEK_FONT_FACES.length + SERIF_FONT_FACES.length} faces ${check ? "current" : "written"}`,
      );
  } finally {
    if (check) rmSync(directory, { recursive: true, force: true });
    rmSync(metropolis, { recursive: true, force: true });
  }
}
