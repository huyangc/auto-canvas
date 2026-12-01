# T211 — Vector Overbars, Metropolis Greek Font, SVG Subset Font Embedding, and CJK PDF Export

- Branch: `task/T211-typography-fonts-and-export-upgrade`
- Base: `main` at `7e198c4b9141ac310bf3dba2b83dc2378201461f` (pre-installed dependency commit `cf598cc5` adds `harfbuzzjs@1.6.4` to root `package.json` and `packages/exporters/package.json`)
- Status: approved
- Plan review: self-checked against code and upstream `/Users/huzhifeng/workspace/analog-canvas` (`0ed3fc617`); user waived independent Codex plan review.
- Implementation model: `gpt-6.2-sol` (medium — cleanly bounded typography, font asset, SVG font-embedding, and CJK PDF export port from upstream commits)

## Goal

Port three self-contained typography and export upgrades from `/Users/huzhifeng/workspace/analog-canvas` (`0ed3fc617`) with zero schema changes:

1. **Solid vector overbars + Metropolis-sized Greek font** (`b84c65301` / #2622):
   - Replace faint CSS `overline` on instance/net/power/callout/pin labels with unified solid vector overbar geometry (`packages/derived/src/overbar.ts` + `packages/render-svg`).
   - Add Metropolis-matched Greek font assets (`ICMGreek-*` and updated `ICMSchematic-*` TTFs/WOFF2s, `greek-coverage.generated.ts`, updated `schematic-text-metrics.generated.ts`, and `scripts/generate-schematic-greek.py`) so clock-phase symbols like `φ`/`Φ` and `Φ̄₂` stay crisp at all sizes in Canvas, SVG, PNG, and PDF.
2. **Embed subset fonts in downloaded SVGs** (`b45f63045` / #2427):
   - Use `harfbuzzjs` to subset and inline used glyph faces into exported SVGs (`packages/exporters/src/svg-font-embed.ts`, `browser-svg-fonts.ts`) so downloaded SVGs render identically on machines without local fonts installed.
3. **Vector PDF CJK support & missing-character warnings** (`b0478acff` / #2200 PDF CJK part):
   - Add CJK PDF font faces (`packages/exporters/fonts/cjk/*`, `cjk-pdf-faces.ts`, `cjk-pdf-faces.generated.ts`, `font-coverage.ts`, updated `browser-pdf.ts` & `svg2pdf-compat.ts`, `scripts/generate-cjk-pdf-faces.{mjs,py}`) so Chinese labels export cleanly to vector PDF, and surface warnings if any unsupported glyph is omitted.

## Context

- Upstream reference repository is checked out locally at `/Users/huzhifeng/workspace/analog-canvas` (HEAD `0ed3fc617`). You can inspect the exact commits with `git -C /Users/huzhifeng/workspace/analog-canvas show b84c65301`, `b45f63045`, and `b0478acff`, and copy binary font assets (`ICMGreek-*`, `ICMSchematic-*`, `cjk/*`, license/README files) directly from `/Users/huzhifeng/workspace/analog-canvas/packages/exporters/fonts/`.
- `harfbuzzjs@1.6.4` is ALREADY installed and committed on this branch (`cf598cc5`). Do NOT run `pnpm add` or modify `pnpm-lock.yaml`.
- **Important adaptation to `auto-canvas` on `origin/main`**:
  - `origin/main` still has only `"metropolis"` and `"serif"` text faces (Arial `"sans"` and Latin Modern `"latin-modern"` are wired in Wave 2 `T214` after `T210` lands schema changes). Keep `browser-fonts.ts`, `browser-pdf.ts`, `svg-font-embed.ts`, and `schematic-text-metrics.generated.ts` working cleanly for `"metropolis"` and `"serif"` without referencing `"sans"` or `"latin-modern"` from `@icm/model`!
  - Do NOT touch `packages/agent-adapter/**`, `apps/mcp-server/**`, or `docs/agent/**` (owned by parallel Wave 1 lane `T212`). Keep `browser-agent-file-host.ts` compatible with existing `auto-canvas` agent API types (or adapt the `warnings` handling cleanly within `apps/editor/src/agent/browser-agent-file-host.*` and `apps/editor/src/features/editor-shell/editor-export-commands.ts`).
  - Do NOT port Gallery-only or `@resvg/resvg-wasm` headless CLI code (`scripts/gallery-dataset.mjs` does not exist in `auto-canvas`; check `apps/editor/src/headless/` in this repo before editing it).
  - Verify `packages/exporters/package.json` `exports` field includes `./browser-svg-fonts` if imported by `apps/editor`.

## Scope

Owned paths (may be created, edited or deleted):

- `packages/exporters/package.json` (only `exports` field if needed; do NOT change `dependencies`)
- `packages/exporters/fonts/**`
- `packages/exporters/src/**`
- `packages/derived/src/overbar.ts`
- `packages/derived/src/overbar.test.ts`
- `packages/derived/src/schematic-text-metrics.generated.ts`
- `packages/derived/src/index.ts` (only adding `overbar` exports)
- `packages/render-svg/src/rich-text.ts`
- `packages/render-svg/src/rich-text.test.ts`
- `packages/render-svg/src/positioned-rich-text.ts`
- `packages/render-svg/src/positioned-rich-text.test.ts`
- `packages/render-svg/src/fraction-text.ts`
- `packages/render-svg/src/signal-flow-formula.ts`
- `packages/render-svg/src/annotation-render.ts`
- `packages/render-svg/src/drafting-render.ts`
- `packages/render-svg/src/symbol-render.ts`
- `packages/render-svg/src/render.ts`
- `packages/render-svg/src/current-contract.test.ts`
- `pnpm-lock.yaml` (formatting only via `pnpm format`)
- `scripts/generate-schematic-fonts.mjs`
- `scripts/generate-schematic-fonts.test.mjs`
- `scripts/generate-schematic-greek.py`
- `scripts/generate-schematic-metrics.py`
- `scripts/generate-cjk-pdf-faces.mjs`
- `scripts/generate-cjk-pdf-faces.py`
- `apps/editor/src/features/editor-shell/editor-export-commands.ts`
- `apps/editor/src/agent/browser-agent-file-host.ts`
- `apps/editor/src/agent/browser-agent-file-host.test.ts`
- `apps/editor/src/features/component-insert/symbol-artwork.test.tsx`
- `apps/editor/src/headless/**` (only if SVG font embedding / raster wiring requires updating)
- `docs/specs/export.md`
- `docs/specs/visual-language.md`

Out of scope (do not change):

- `packages/model/**`, `packages/project-protocol/**`, `packages/derived/src/{document-derived-context,endpoint,logical-net,diagnostics/erc}.*` (owned by Wave 1 `T210`)
- `apps/editor/src/features/drafting/**`, `apps/editor/src/app/App.tsx`, `packages/agent-adapter/**`, `apps/mcp-server/**`, `docs/agent/**` (owned by Wave 1 `T212`)
- `packages/components/**`, `packages/symbols/**`, `packages/devices/**` (owned by Wave 2 `T213`)

## Steps

1. **Inspect upstream commits** in `/Users/huzhifeng/workspace/analog-canvas`:
   - `b0478acff` (PDF CJK portion only: `packages/exporters/fonts/cjk/`, `packages/exporters/src/{browser-pdf,cjk-pdf-faces,cjk-pdf-faces.generated,cjk-pdf.test,font-coverage,svg2pdf-compat}.ts`, `scripts/generate-cjk-pdf-faces.{mjs,py}`, `apps/editor/src/features/editor-shell/editor-export-commands.ts`)
   - `b45f63045` (SVG subset font embedding: `packages/exporters/src/{svg-font-embed,svg-font-embed.test,browser-svg-fonts}.ts`, `apps/editor/src/features/editor-shell/editor-export-commands.ts`, `apps/editor/src/agent/browser-agent-file-host.ts`, `apps/editor/src/headless/`)
   - `b84c65301` (Solid vector overbars + Metropolis Greek: `packages/derived/src/{overbar,overbar.test,schematic-text-metrics.generated,index}.ts`, `packages/render-svg/src/*`, `packages/exporters/fonts/ICMGreek-*`, `packages/exporters/fonts/ICMSchematic-*`, `packages/exporters/src/{browser-fonts,browser-pdf,greek-coverage.generated,greek-face.test,svg2pdf-compat,svg2pdf-overbar.test}.ts`, `scripts/generate-schematic-*`)
2. **Copy font binaries & license/README files** from `/Users/huzhifeng/workspace/analog-canvas/packages/exporters/fonts/` into this worktree's `packages/exporters/fonts/` (`ICMGreek-*`, updated `ICMSchematic-*`, `metropolis/README.md`, `cjk/*`). Do NOT copy `ICMSans`/`ICMModern` files yet (deferred to Wave 2 `T214`).
3. **Port CJK PDF export & coverage checks** (`b0478acff` PDF CJK part) adapted for `auto-canvas`'s two active faces (`metropolis`, `serif`), and verify `packages/exporters/src/cjk-pdf.test.ts` passes.
4. **Port SVG subset font embedding** (`b45f63045`) using `harfbuzzjs` and wire it into `editor-export-commands.ts` and `browser-agent-file-host.ts`. Verify `svg-font-embed.test.ts` passes.
5. **Port vector overbars + Metropolis Greek metrics & rendering** (`b84c65301`) across `packages/derived`, `packages/render-svg`, and `packages/exporters`. Update affected unit tests (`overbar.test.ts`, `rich-text.test.ts`, `positioned-rich-text.test.ts`, `greek-face.test.ts`, `svg2pdf-overbar.test.ts`, `symbol-artwork.test.tsx`, `browser-raster.test.ts`, `schematic-fonts.test.ts`, `generate-schematic-fonts.test.mjs`).
6. **Check export/visual goldens if present and run full Acceptance**: check `docs/specs/{export,visual-language}.md` and run every Acceptance command below.

## Acceptance

Run from the repository root; all must pass.

```bash
pnpm format:check                          # expected: exit 0
pnpm docs:check                            # expected: exit 0
pnpm typecheck                             # expected: exit 0
pnpm lint                                  # expected: exit 0
pnpm deadcode                              # expected: exit 0 (both knip and knip --production)
pnpm build                                 # expected: exit 0
pnpm test:local packages/exporters packages/render-svg packages/derived scripts/generate-schematic-fonts.test.mjs  # expected: all tests pass
pnpm test:local                            # expected: full local suite passes
```

Behavioral checks:

- Rich-text labels with overbars (e.g. `Φ̄_2`, `CLK_bar`) render vector overbar lines/rects rather than hairline CSS overlines (`overbar.test.ts`, `rich-text.test.ts`, `svg2pdf-overbar.test.ts`).
- Exported SVGs embed subset WOFF2 `@font-face` rules for used glyphs (`svg-font-embed.test.ts`).
- Vector PDF export preserves CJK characters (`cjk-pdf.test.ts`) and reports any unsupported characters.

## Notes for the implementer

- Do NOT modify `packages/model`, `packages/project-protocol`, `packages/agent-adapter`, `apps/mcp-server`, or `docs/agent`.
- Ensure `pnpm deadcode` passes cleanly (do not leave unused exports or unused scripts that Knip flags).
- Note that `scripts/generate-schematic-fonts.mjs` should remain compatible with `auto-canvas`'s active font faces (`metropolis` + `serif` + `greek`).
- Remember to run `pnpm format` if formatting differs before checking `pnpm format:check`.
