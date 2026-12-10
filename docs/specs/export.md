# Formal Export

Status: `accepted`

Primary owners: `packages/render-svg`, `packages/exporters`

Every export starts from one validated `SchematicDocument`, one symbol
resolver and the formal SVG scene ([visual language](visual-language.md)),
using resolved route geometry. Overlays, hit targets, selection, flightlines
and diagnostics never enter a formal artifact.

| Format | Derivation                                                | Media type        |
| ------ | --------------------------------------------------------- | ----------------- |
| SVG    | canonical formal scene                                    | `image/svg+xml`   |
| PNG    | white- or transparent-background raster of that SVG at 3x | `image/png`       |
| PDF    | browser: formal SVG converted to vector PDF               | `application/pdf` |

## Rules

- The SVG viewBox is the page bound. All formats share one normalized base
  filename.
- Browser PDF converts the same SVG with `svg2pdf.js` into paths and text,
  working on a temporary clone (text decorations become strokes; legacy
  relative text constructs are expanded); it never embeds the PNG page cover
  or rewrites the downloaded SVG. Conversion failure fails visibly; no silent
  bitmap downgrade (SVG is the vector fallback). Node/headless keeps a
  raster-PDF fallback for release tooling only.
- Fonts use pinned Metropolis, ICM Greek scaled to Metropolis's proportions,
  and DejaVu Sans for other symbols. The round-period face stays first for
  full stops. Advance and ink tables come from
  `scripts/generate-schematic-fonts.mjs`. Browser PNG inlines the font stack
  and falls back to system faces if it cannot read the bundled faces.
  Downloaded SVGs embed WOFF2 subsets for the used weights, styles and
  characters in the bundled faces. Characters outside those faces use the
  viewer's fallback fonts.
- A Document with `presentation.textFace: "serif"` uses Liberation Serif
  (Times New Roman's metrics) with DejaVu Sans fallback and the original
  period. The browser and downloaded SVG serve the renamed ICM Serif
  subsets. The PDF embeds the original Liberation Serif faces.
- Arial uses Liberation Sans (served as ICM Sans). Latin Modern (LaTeX) uses
  Latin Modern Roman (served as ICM Modern). Both use their own period and
  share the DejaVu symbol fallback.
- PDF loads and embeds only the required faces and styles. It uses the
  bundled ICM CJK faces for supported Han characters, kana and CJK
  punctuation in each Document face. CJK text uses the regular style.
  The browser download names unsupported characters and leaves approximate
  blank space for them. Agent downloads return `PDF_CHARACTERS_LEFT_OUT`
  with the omitted characters through the existing error response.
- Canonical SVG resolves scripts to numeric font sizes and explicit baseline
  displacement, and the next visible run restores the parent baseline; never
  `baseline-shift` or percentage `font-size` (Office-class importers mishandle
  them).

## Validation

- SVG viewBox parses to valid bounds; formal SVG has no editor-only layers,
  no `baseline-shift` or percentage `font-size`, and restores baselines after
  scripts.
- PNG signature and dimensions equal viewBox × scale.
- Browser PDF reopens with one page of the right bounds, no page-cover image
  XObject, rich-text runs with nonzero scaled fonts and displaced baselines,
  and a rendered page visually matching the SVG fixture.
