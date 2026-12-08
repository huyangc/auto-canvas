# T216: Large-Canvas Viewport Culling, Local Picking & Symbol `<use>` Reuse

- Status: approved
- Branch: `task/T216-canvas-viewport-culling-and-symbol-reuse`
- Base: `origin/main` (`98422a3d`)
- Worktree: `/Users/huzhifeng/workspace/auto-canvas-T216-canvas-viewport-culling-and-symbol-reuse`
- Upstream reference: `/Users/huzhifeng/workspace/analog-canvas` (`0ed3fc617`)

## Goal

Port the large-Canvas viewport rendering, local picking, repeated symbol `<use>` sharing, and single-pass navigation Fit improvements from upstream `analog-canvas` (`#2392`, `#2397`, plus `#2676` navigation `requestFitAfterLayout`) into `auto-canvas`:

1. **Large-Canvas viewport culling & local picking (`#2392`, upstream `0ba57c231`)**:
   - Port `apps/editor/src/canvas/canvas-visible-objects.ts` and `canvas-object-retention.ts` (+ unit tests if appropriate), plus updates to `camera-runtime.ts`, `canvas-drag-visual.ts`, `canvas-hit-controller.ts`, `editor-canvas-hit-layer.tsx`, `editor-canvas-surface.tsx`, `editor-drafting-hit-targets.tsx`, `apps/editor/src/features/selection/use-selection-interaction.ts`, `packages/exporters/src/browser-fonts.ts`, `packages/render-svg/src/{compose-drawing,render}.ts`, and `apps/editor/src/app/App.tsx`.
   - Port browser e2e fixtures/specs (`apps/editor/e2e/canvas-fixtures.ts`, `runtime-crash-safety.spec.ts`, `wheel-behavior.spec.ts`) adapted cleanly to `auto-canvas`.
2. **Repeated symbol artwork `<use>` sharing on large Canvas views (`#2397`, upstream `d22e33f1a`)**:
   - Port `packages/render-svg/src/{compose-drawing,render,symbol-render}.ts` and `instance-style-render.test.ts` (`<defs>` / `<use>` sharing for repeated symbols on large Canvas views while preserving body fills, custom Cell symbols, adaptive blocks, and standalone SVG export).
   - Port `apps/editor/src/styles/editor-canvas.css`, `apps/editor/src/canvas/editor-canvas-surface.tsx`, `apps/editor/src/app/App.tsx`, and `apps/editor/src/features/hierarchy/editor-navigation-controller.{ts,test.ts}`.
3. **Single-pass navigation Fit before paint (`#2676` UI navigation hunk, upstream `f9d08c3eb`)**:
   - Port the `requestFitAfterLayout` refactor in `apps/editor/src/features/hierarchy/editor-navigation-controller.{ts,test.ts}` and `apps/editor/src/app/App.tsx` so navigating into a large Cell fits once from its committed scene before paint instead of building a second scene.

## Constraints

- **Parallel Wave 3 lane `T215` runs simultaneously**:
  - Do NOT edit `packages/model/**`, `packages/project-protocol/**`, `packages/edit-engine/**`, `packages/derived/**`, `packages/symbols/**`, `apps/editor/src/document/**`, `apps/editor/src/presentation/**`, or `apps/editor/src/features/wiring/**`.
  - Do NOT port `#2675` (`buildCommittedCanvasScene`) in Round 1 because it depends on `isValidatedCell` / `cachedDocumentConnectivityIndex` / `InMemorySymbolResolver.hasStableDefinitions` being added in parallel lane `T215` (it will be integrated cleanly after `T215` merges).
  - Preserve all `auto-canvas`-specific UI in `App.tsx` (Silicon Notebook header/menus, `AutoNewProjectDialog`, auto-layout toolbar/commands, account menus) and all Wave 2 T214 features (Body Fill, Objects & Layers, custom Cell symbols, 3-point Arc, along-pin names, same-net crossing dots).
  - Preserve `packages/render-svg/src/render.ts` and `compose-drawing.ts` visual and export golden outputs (`visual-golden --check` and `export-golden --check` must pass).
  - Remove unused internal exports only when safe (`pnpm deadcode` in both Knip modes must pass cleanly).

## Scope

Owned paths (may be created, edited or deleted):

- `packages/render-svg/**`
- `packages/exporters/src/browser-fonts.ts`
- `apps/editor/src/app/App.tsx`
- `apps/editor/src/app/scene-reuse.test.tsx`
- `apps/editor/src/canvas/**`
- `apps/editor/src/features/hierarchy/editor-navigation-controller*`
- `apps/editor/src/features/selection/use-selection-interaction.ts`
- `apps/editor/src/styles/editor-canvas.css`
- `apps/editor/e2e/canvas-fixtures.ts`
- `apps/editor/e2e/runtime-crash-safety.spec.ts`
- `apps/editor/e2e/wheel-behavior.spec.ts`

## Steps

1. Inspect upstream commits `0ba57c231` (`#2392`), `d22e33f1a` (`#2397`), and the `App.tsx` + `editor-navigation-controller` hunks of `f9d08c3eb` (`#2676`) in `/Users/huzhifeng/workspace/analog-canvas`.
2. Port `packages/render-svg/src/{compose-drawing,render,symbol-render}.ts` and `packages/exporters/src/browser-fonts.ts` (+ `instance-style-render.test.ts` and any viewport/symbol-reuse unit tests) while preserving T214's drawing-order, body-fill, arc, and crossing-dot features.
3. Port `apps/editor/src/canvas/{canvas-visible-objects,canvas-object-retention,camera-runtime,canvas-drag-visual,canvas-hit-controller,editor-canvas-hit-layer,editor-canvas-surface,editor-drafting-hit-targets}.*` (+ unit tests), `apps/editor/src/features/selection/use-selection-interaction.ts`, and `apps/editor/src/styles/editor-canvas.css`.
4. Wire viewport culling, symbol reuse, and `requestFitAfterLayout` into `apps/editor/src/app/App.tsx` and `apps/editor/src/features/hierarchy/editor-navigation-controller.{ts,test.ts}`.
5. Update `apps/editor/e2e/{canvas-fixtures.ts,runtime-crash-safety.spec.ts,wheel-behavior.spec.ts}` (keep Playwright specs typechecking and linting cleanly).
6. Run all acceptance commands below (including both golden checks after `pnpm build`) and write `tasks/T216-canvas-viewport-culling-and-symbol-reuse/report.md`.

## Acceptance

- `pnpm format:check`
- `pnpm docs:check`
- `pnpm typecheck`
- `pnpm lint`
- `pnpm deadcode`
- `pnpm build`
- `node scripts/visual-golden.mjs --check`
- `node scripts/export-golden.mjs --check`
- `pnpm test:local packages/render-svg apps/editor/src/canvas apps/editor/src/app apps/editor/src/features/hierarchy apps/editor/src/features/selection`
- `pnpm test:local --maxWorkers=3`
