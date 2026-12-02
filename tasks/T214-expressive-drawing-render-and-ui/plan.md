# T214 — Expressive Drawing Render & UI (Body Fill, Layers, Custom Cell Symbol, Along-Pin Names, Arial/LaTeX Fonts, Arc, Same-Net Crossing Dots, Region Drag/Rotation)

- Branch: `task/T214-expressive-drawing-render-and-ui`
- Base: `main` at `b6a2d501a103019bd1d7949bf79304a263d7f6bd`
- Status: approved
- Plan review: self-checked against code and upstream `/Users/huzhifeng/workspace/analog-canvas` (`0ed3fc617`); user waived independent Codex plan review.
- Implementation model: `gpt-6.2-astra` (hard — integrates Body Fill rendering & Objects/Layers panel, custom Cell symbol UI/projection, along-pin rotated pin names, Arial & Latin Modern fonts, circular Arc drafting, same-net crossing dots, and region drag/RC rotation across model, derived, render-svg, exporters, edit-engine, and editor)

## Goal

Wire all expressive drawing, visual rendering, and interactive editing upgrades from `/Users/huzhifeng/workspace/analog-canvas` (`0ed3fc617`) onto `auto-canvas`'s Wave 1 schema-89 foundation:

1. **Symbol Body Fill & Objects/Layers Panel** (`84a7e621b`, `d98833765`, `fac7d7612`):
   - Paint declared fillable symbol bodies before symbol strokes/text in `@icm/render-svg`, compute filled-region occlusion/hits in `@icm/derived`, support `set_body_fill` and `reorder_drawing_objects` edits in `@icm/edit-engine`, add Body Fill controls in Properties and the Objects & Layers panel in the editor.
   - Reconcile explicit `drawingOrder` inside `planProjectCellBodyImport` (closing PR #194 R4 P2 #1).
2. **Custom Cell Symbol Artwork UI & Projection** (`433e7a70d`):
   - Wire `projectMappedSymbol` / `planSetCellSymbolArtwork` in `@icm/edit-engine` and add the Customize Symbol dialog (`cell-symbol-authoring-dialog.tsx`) accessible from Cell properties / Cell instance Properties.
   - Remap `presentation.cellSymbol.artwork.terminals` in `applyCellInterfaceEdit` when a folded Cell Pin's representative ID changes (closing PR #194 R4 P2 #2).
3. **Draw Symbol Pin Names Along Pin (`along-pin`)** (`de340a404`, `0ed3fc617`):
   - Add `packages/derived/src/pin-name-presentation.ts`, draw rotated pin-name + overbar groups in `@icm/render-svg`, and measure pin names in `VISUAL_LABEL_OVERLAP` diagnostics.
4. **Arial (`ICM Sans`) & Latin Modern (`ICM Modern` / LaTeX) Canvas Fonts** (`b98438bef`):
   - Widen `DOCUMENT_TEXT_FACES` / `presentation.textFace` to `"serif" | "sans" | "latin-modern"` under schema gate 79 (`packages/model`, `packages/project-protocol`).
   - Copy `ICMSans` / `ICMModern` font assets and attribution from `/Users/huzhifeng/workspace/analog-canvas/packages/exporters/fonts/`, add metric tables in `packages/derived`, wire multi-face registries in `packages/exporters` (SVG/PNG/PDF + HarfBuzz subsetting), and add the 4-face Canvas font menu (`Metropolis`, `Times New Roman`, `Arial`, `Latin Modern (LaTeX)`) in the editor.
5. **Circular Arc Drafting Object** (`02078bcea`):
   - Add `DraftingArcObject` (`kind: "arc"`) under schema gate 87 (`packages/model`, `packages/project-protocol`), `packages/derived/src/arc-geometry.ts`, SVG rendering in `packages/render-svg/src/drafting-render.ts`, `packages/rnl/src/{drawing-ops,shapes}.ts` arc handling, and Arc creation/manipulation tool in `apps/editor/src/features/drafting/` + `drawing-toolbar.tsx` (NOT `shapes-panel.tsx`, which is owned by `T213`).
6. **Same-Net Crossing Dots** (`29c6e682e` visual/crossing part only):
   - Render solid junction/crossing dots on same-net crossings cleanly in `render-svg` / `derived` / `wiring`.
7. **Region Drag / Ctrl-Detach with Internal Wires, RC/Group Label Rotation, and Rectangle-Anchored Label Preservation** (`147b1ff87`, `1d56347ec`):
   - Port `rotateOrientation` / `RotationDelta` in `packages/model/src/orientation-reflect.ts`, side-seated RC label rotation (`instance-label-rotation.ts`), region drag with internal wires + Ctrl/Cmd detach (`detached-move.ts`, `routing-affected-closure.ts`), and rectangle-anchored label preservation across layer reorder, copy, mirror, and cancel (`1d56347ec`).

## Context

- Upstream reference repository: `/Users/huzhifeng/workspace/analog-canvas` (HEAD `0ed3fc617`).
- All Wave 1 work (T210 schema-89 additive foundation, T211 vector overbars + Metropolis Greek + SVG font embed + CJK PDF, T212 polyline leg slide + drag/ID stability + switch control) is already merged on `main` (`b6a2d501`).
- **Post-T213 integration (Round 2)**:
  - `T213` is now merged into `main` (`0e225ce8`) and this worktree has been rebased onto `origin/main` with all 166 built-in component definitions (including `fillableBody` declarations) available.
  - Keep `packages/exporters/src/svg-font-embed.ts`, `browser-pdf.ts`, and `browser-fonts.ts` preserving all Wave 1 T211 features (ICMGreek, HarfBuzz SVG subsetting, CJK PDF) while adding `"sans"` (`ICM Sans`) and `"latin-modern"` (`ICM Modern`).
  - Preserve all `auto-canvas`-specific UI in `App.tsx` (Silicon Notebook header/menus, auto-layout toolbar/commands, account menus) — do NOT introduce Gallery, Worker, hosted simulation, or PowerPoint UI!
  - Check `apps/editor/src/features/hierarchy/`: in `auto-canvas`, Cell properties is `cell-interface-dialog.tsx` (not upstream's `cell-properties-dialog.tsx`), so wire the "Customize symbol…" entry cleanly into `cell-interface-dialog.tsx` and instance Properties!

## Scope

Owned paths (may be created, edited or deleted):

- `packages/model/src/schema/presentation.ts`
- `packages/model/src/schema/drafting.ts`
- `packages/model/src/schema/index.ts`
- `packages/model/src/drafting-geometry-schema.ts`
- `packages/model/src/drawing-order.ts`
- `packages/model/src/orientation-reflect.ts`
- `packages/model/src/circuit-component.ts`
- `packages/model/src/index.ts`
- `packages/model/src/*.test.ts`
- `packages/project-protocol/src/owned-project-file.ts`
- `packages/project-protocol/src/owned-project-file.test.ts`
- `packages/project-protocol/src/schema-version-gates.ts`
- `packages/project-protocol/src/text-face-persistence.test.ts`
- `packages/project-protocol/src/load.ts`
- `packages/exporters/**`
- `packages/derived/**`
- `packages/render-svg/**`
- `packages/edit-engine/**`
- `packages/symbols/src/hierarchical-block*` (custom Cell symbol artwork projection via `projectCellSymbolArtwork`)
- `packages/netlist/src/extract-subcircuit.ts` (resolve custom Cell artwork property supply mappings on hierarchy calls)
- `packages/agent-adapter/src/service.ts` (classify `set_body_fill` and `reorder_drawing_objects` transactions)
- `packages/rnl/src/drawing-ops.ts`
- `packages/rnl/src/shapes.ts`
- `scripts/generate-schematic-fonts.mjs`
- `scripts/generate-schematic-fonts.test.mjs`
- `scripts/generate-schematic-metrics.py`
- `scripts/rename-font-family.py`
- `scripts/convert-cff-to-truetype.py`
- `apps/editor/src/app/**`
- `apps/editor/src/canvas/**`
- `apps/editor/src/commands/**`
- `apps/editor/src/interaction/**`
- `apps/editor/src/snap/**`
- `apps/editor/src/styles/**`
- `apps/editor/src/features/drafting/**`
- `apps/editor/src/features/clipboard/**`
- `apps/editor/src/features/hierarchy/**`
- `apps/editor/src/features/selection/**`
- `apps/editor/src/features/wiring/**`
- `apps/editor/src/features/text-editing/**`
- `apps/editor/src/features/component-insert/annotation-preview-symbols.ts`
- `apps/editor/src/features/component-insert/component-insert-request.ts`
- `apps/editor/src/features/component-insert/symbol-artwork.*`
- `apps/editor/src/features/editor-shell/canvas-font-section.tsx`
- `apps/editor/src/features/editor-shell/document-font.ts`
- `apps/editor/src/features/editor-shell/document-settings-*`
- `apps/editor/src/features/editor-shell/drawing-toolbar.tsx`
- `apps/editor/src/features/editor-shell/tool-icon.tsx`
- `apps/editor/src/features/editor-shell/use-editor-panels.ts`
- `apps/editor/src/features/properties/annotation-property-code*`
- `apps/editor/src/features/properties/batch-property-apply*`
- `apps/editor/src/features/properties/body-fill-properties*`
- `apps/editor/src/features/properties/component-property-*`
- `apps/editor/src/features/properties/component-structure-properties*`
- `apps/editor/src/features/properties/group-property-*`
- `apps/editor/src/features/properties/property-apply-plan*`
- `apps/editor/src/features/properties/use-properties-editor.ts`
- `apps/editor/src/agent/cell-symbol-artwork.test.ts`
- `apps/editor/src/agent/drawing-presentation-live.test.ts`
- `apps/editor/src/headless/**`
- `docs/specs/editor-interaction.md`
- `docs/specs/visual-language.md`
- `docs/specs/project-file-format.md`
- `docs/specs/schematic-model.md`
- `docs/specs/export.md`
- `docs/specs/connectivity-and-routing.md`

Out of scope (do not change):

- `packages/components/**`, `packages/symbols/**`, `packages/devices/**`, `packages/netlist/**` (owned by Wave 2 `T213`)
- `packages/rnl/src/{symbol-map,inline-symbols,call-symbols,rnl-import,import-*,export-ops,index}*` (owned by Wave 2 `T213`)
- `packages/agent-adapter/**`, `apps/mcp-server/**`, `docs/agent/**`, `fixtures/agent-api/**` (owned by Wave 2 `T213`)
- `apps/editor/src/features/editor-shell/shapes-panel.*`, `apps/editor/src/features/component-insert/symbol-catalog.*` (owned by Wave 2 `T213`)
- `pnpm-lock.yaml`, `package.json`, `apps/editor/package.json`

## Steps

1. **Arial & Latin Modern (LaTeX) canvas fonts (`b98438bef`)**:
   - Widen `DOCUMENT_TEXT_FACES` (`"serif" | "sans" | "latin-modern"`) in `packages/model/src/schema/presentation.ts`, gate `< 79` in `packages/project-protocol/src/schema-version-gates.ts`, copy `ICMSans` / `ICMModern` fonts + licenses from `/Users/huzhifeng/workspace/analog-canvas/packages/exporters/fonts/`, add metric tables (`schematic-sans-text-metrics.generated.ts`, `schematic-latin-modern-text-metrics.generated.ts`, `document-text-faces.ts`) in `packages/derived`, update `packages/exporters` & `packages/render-svg` registries (preserving T211 ICMGreek / HarfBuzz SVG / CJK PDF!), and wire the 4-option font selector in `apps/editor/src/features/editor-shell/`.
2. **Circular Arc drafting object (`02078bcea`)**:
   - Add `DraftingArcObject` (`kind: "arc"`) in `packages/model` + gate `< 87` (`rejectDraftingArcs`) in `packages/project-protocol`, add `packages/derived/src/arc-geometry.ts`, render arcs in `packages/render-svg/src/drafting-render.ts`, handle `"arc"` in `packages/edit-engine/src/drafting-transform.ts` and `packages/rnl/src/{drawing-ops,shapes}.ts`, and add Arc create/drag/edit tool in `apps/editor/src/features/drafting/` + `drawing-toolbar.tsx`.
3. **Body Fill & Objects/Layers Panel (`84a7e621b`, `d98833765`, `fac7d7612`)**:
   - Port filled-region geometry & occlusion (`drawing-scene.ts`, `drawing-occlusion.ts`, `drawing-label-ownership.ts`, `filled-region-evidence.ts`) in `packages/derived`, body-fill + drawing-order rendering (`compose-drawing.ts`, `render.ts`, `symbol-render.ts`) in `packages/render-svg`, `set_body_fill` / `reorder_drawing_objects` (`transaction-drawing-presentation.ts`) & `planProjectCellBodyImport` drawingOrder reconciliation in `packages/edit-engine`, and `body-fill-properties.tsx` + `objects-layers-panel.tsx` in `apps/editor`.
4. **Custom Cell Symbol Artwork UI & Projection (`433e7a70d`)**:
   - Port `projectMappedSymbol`, `planSetCellSymbolArtwork` (`packages/edit-engine/src/cell-symbol-artwork.ts`), artwork representative ID remapping in `applyCellInterfaceEdit` (when folded Cell Pin representative changes), and `cell-symbol-authoring-dialog.tsx` wired into `cell-interface-dialog.tsx` & instance Properties.
5. **Along-Pin Symbol Pin Names (`de340a404`, `0ed3fc617`)**:
   - Port `packages/derived/src/pin-name-presentation.ts`, update `VISUAL_LABEL_OVERLAP` diagnostics, and render rotated pin-name + overbar groups in `packages/render-svg/src/symbol-render.ts`.
6. **Same-Net Crossing Dots (`29c6e682e`) + Region Drag / Ctrl-Detach / RC Label Rotation (`147b1ff87`) + Rectangle-Anchored Label Preservation (`1d56347ec`)**:
   - Port same-net crossing dots rendering/geometry.
   - Port `rotateOrientation` / `RotationDelta`, `instance-label-rotation.ts`, `routing-affected-closure.ts`, `detached-move.ts`, `group-rigid-transform.ts`, and `1d56347ec` anchored-label preservation across layer reorder, copy, mirror, and cancel.
7. **Verify Acceptance**: run every Acceptance command below plus `visual-golden --check` & `export-golden --check`.

## Acceptance

Run from the repository root; all must pass.

```bash
pnpm format:check                          # expected: exit 0
pnpm docs:check                            # expected: exit 0
pnpm typecheck                             # expected: exit 0
pnpm lint                                  # expected: exit 0
pnpm deadcode                              # expected: exit 0 (both knip and knip --production)
pnpm build                                 # expected: exit 0
node scripts/visual-golden.mjs --check     # expected: exit 0
node scripts/export-golden.mjs --check     # expected: exit 0
pnpm test:local packages/model packages/project-protocol packages/exporters packages/derived packages/render-svg packages/edit-engine apps/editor  # expected: all tests pass
pnpm test:local --maxWorkers=3             # expected: full local suite passes
```

Behavioral checks:

- Body fill paints fillable symbol bodies behind strokes/text; Objects & Layers panel reorders layers cleanly and `planProjectCellBodyImport` preserves & reconciles `drawingOrder`.
- Custom Cell symbol artwork projects mapped pins and survives folding-pin representative ID changes during `reorder_cell_terminals`.
- `presentation.nameOrientation: "along-pin"` renders rotated pin names and overbars without upside-down text and participates in `VISUAL_LABEL_OVERLAP`.
- All four Canvas fonts (`Metropolis`, `Times New Roman`, `Arial`, `Latin Modern (LaTeX)`) render and export cleanly to SVG, PNG, and PDF (with ICMGreek & CJK preserved).
- Circular Arcs create, drag, serialize (schema 87+ gated), and render cleanly.
- Region drag with internal wires, Ctrl/Cmd detach, RC/group 90°/360° label rotation, and rectangle-anchored labels across layer reorder/copy/mirror all pass regression tests.

## Notes for the implementer

- Do NOT modify any files owned by parallel Wave 2 lane `T213` (`packages/components`, `packages/symbols`, `packages/devices`, `packages/netlist`, `packages/agent-adapter`, `apps/mcp-server`, `docs/agent`, `fixtures/agent-api`, `shapes-panel.tsx`, `symbol-catalog.ts`).
- Preserve all `auto-canvas`-specific UI in `App.tsx` (Silicon Notebook header/auth/libraries, auto-layout commands/UI). Do NOT introduce Gallery, Worker, hosted simulation, or PowerPoint code.
- Remember to run `pnpm format` before checking `pnpm format:check`.
