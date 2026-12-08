# T213 review

## Round 1

Reviewed Round 1 report (`gpt-6.2-astra`, `STATUS: partial`). Outstanding foundation work: all 166 component definitions match upstream byte for byte, all 15 asset generators pass, and 9,938 tests already pass. Every remaining failure comes from narrow cross-package seams that were outside Round 1's owned paths — those exact paths are now authorized in `plan.md`.

### Must-fix (Round 2)

1. **Add `"jfet"` to `NetlistDeviceClassSchema` & SPICE/Spectre JFET import**:
   - Add `"jfet"` in `packages/model/src/schema/instance.ts` (and any JFET-aware check in `packages/model/src/circuit-component.ts` or `packages/spice/src/**`, consulting upstream `e6c3bac75`).
   - Verify `pnpm typecheck`, `pnpm lint`, `pnpm build`, `pnpm agent-api:artifacts:check`, and SPICE/Spectre JFET import tests all pass.
2. **SKY130 2-pin inductor retargeting & Named Ground support**:
   - Update `packages/edit-engine/src/device-model-target-planner.ts` (matching upstream `b8c195b0a`) so retargeting a 2-pin inductor passes the drawn symbol.
   - Port Named Ground (`5a61b0cee`) supply-marker / edit-engine / property / placement behavior across the newly authorized `derived`, `edit-engine`, `render-svg`, and `editor` paths.
3. **Shown-supply & adaptive symbol bounds + VOCM / wide-chopper UI & Agent dispatch**:
   - Port `withShownSupplies` / adaptive bounds in `packages/derived/src/visual.ts`, `packages/render-svg/src/symbol-render.ts`, `apps/editor/src/canvas/instance-geometry.ts`, and `editor-canvas-hit-layer.tsx` (matching upstream `57a1cd5af`).
   - Wire `showVocmPin` and wide-chopper / Named Ground property application in `apps/editor/src/agent/browser-agent-command.ts`, `property-command.ts`, and `apps/editor/src/features/properties/{component-property-code,component-property-fields,property-apply-plan}.ts` so all 6 Knip unused-export errors disappear cleanly (`pnpm deadcode` exits 0).
4. **Protocol supply/VOCM migration tests & legacy RNL alias tests**:
   - Update `packages/project-protocol/src/transforms/{supply-pins,vocm-pin}.ts` and repair tests now that the 166 built-in component definitions are installed.
   - Resolve the 2 legacy RNL controlled-source diamond alias test failures in `apps/editor/src/features/netlist-export/rnl-round-trip.test.ts` (check upstream `57a1cd5af` / `f966cdf94` / `f7112cdbf`).
5. **Re-run all Acceptance commands + goldens**:
   - `pnpm format:check`, `pnpm docs:check`, `pnpm agent-docs:check`, `pnpm agent-api:artifacts:check`, `pnpm components:check`, `pnpm agent-kit:catalog:check`, `pnpm typecheck`, `pnpm lint`, `pnpm deadcode`, `pnpm build`, `node scripts/visual-golden.mjs --check`, `node scripts/export-golden.mjs --check`, targeted package tests, and `pnpm test:local --maxWorkers=3` must ALL exit 0. Write Round 2 in `report.md`.

## Round 2

Reviewed Round 2 report (`gpt-6.2-astra`, `STATUS: partial`). Massive progress: 10,090 tests pass, both Knip modes pass, all 2,132 focused package tests and both goldens pass! Only 6 narrow out-of-scope seams remain (all now authorized in `plan.md`).

### Must-fix (Round 3)

1. **`packages/auto-layout` JFET & hidden supply pins**:
   - Add `"jfet"` (D–S conducting pair) in `packages/auto-layout/src/dc-connectivity.ts` so `pnpm typecheck`, `pnpm lint`, and `pnpm build` exit 0.
   - Update `packages/auto-layout/src/placement-connectivity.ts` so hidden/optional supply pins on inverters/blocks do not break the two-pin layout guard regression.
2. **Named Ground complete wiring (`5a61b0cee`)**:
   - Update `packages/derived/src/supply-marker.ts`, `packages/derived/src/instance-label-placement*`, `packages/model/src/schema/document.ts`, and `packages/edit-engine/src/**` (Cell Pin & rename planners) so all 3 Named Ground placement, mode-switching, and rename tests pass.
3. **Wide-chopper relocated pins (`392339b21`)**:
   - Update `packages/derived/src/endpoint.ts` to resolve relocated variant pin positions and directions so the wide-chopper wire endpoint test passes.
4. **Update the 3 artwork/family assertions & 2 historical schema fixtures**:
   - Align `apps/editor/src/features/component-insert/symbol-artwork.test.tsx`, `packages/render-svg/src/symbol-body-text.test.ts`, and `packages/derived/src/resolved-route-geometry.test.ts` (40 amplifier forms & visible pins).
   - Align `packages/project-protocol/src/controlled-source-persistence.test.ts` and `packages/project-protocol/src/owned-project-file.test.ts` pre-schema-81 legacy fixtures (strip `fillableBody` from pre-81 fixture captures, matching upstream `d98833765`).
5. **Re-run every Acceptance command + goldens**:
   - All 12 acceptance commands (including `pnpm typecheck`, `pnpm lint`, `pnpm deadcode`, `pnpm build`, `pnpm test:local --maxWorkers=3`) plus `visual-golden --check` & `export-golden --check` must exit 0. Write Round 3 in `report.md`.
