# T215: Core CoW Structural Sharing & Incremental Edit Performance

- Status: approved
- Branch: `task/T215-core-cow-and-incremental-edit-perf`
- Base: `origin/main` (`98422a3d`)
- Worktree: `/Users/huzhifeng/workspace/auto-canvas-T215-core-cow-and-incremental-edit-perf`
- Upstream reference: `/Users/huzhifeng/workspace/analog-canvas` (`0ed3fc617`)

## Goal

Port the core large-schematic editing, validation, and protocol load/save performance improvements from upstream `analog-canvas` (`#2639`, `#2666`, `#2668`, `#2676` core, `#2681`, `#2684`) into `auto-canvas` without altering electrical, routing, or serialization semantics:

1. **CoW structural sharing & zero-clone / zero-stringify hot paths (`#2681`, `#2684`, `#2639`)**:
   - Port `packages/model/src/json-equal.ts` (+ `json-equal.test.ts`), `snapshot-structural-sharing.ts`, `validated-cells.ts`, `project-snapshot.ts`, `schema/document.ts`, `schema/project.ts`, `schema/index.ts`, `identifier-text.ts`, `ids.ts`, `label-typography.ts`, `index.ts`.
   - Eliminate unnecessary deep clones and `JSON.stringify` comparisons in `packages/project-protocol/src/{compact-project-file,project-file-short-fields,load,save,schema-version-gates,source-connectivity}.ts` and `transforms/{adc-body,amplifier-polarity,bound-format-override,supply-pins,symbol-signature,vocm-pin}.ts` while preserving all existing schema 78–89 gates, tests, and canonical byte output.
2. **Validated routing reuse & affected-Net local wire rebuild (`#2666`, `#2668`, `#2639`)**:
   - Port `packages/edit-engine/src/wire-subgraph.ts` (+ `affected-wire-subgraph.test.ts`), `connectivity-phase-read.ts`, `local-scalar-connection.ts`, `transaction-connectivity-rebuild.ts`, `prepared-transaction.ts`, `routing-operation-plan.ts` (+ tests), `local-transaction-draft.ts` (+ tests), `placement-project-draft.ts`, `project-transaction.ts`, `history.ts`, `transaction*.ts`, `cell-symbol-artwork.ts`, `closed-translation-preview.ts`, `hierarchy-planner.ts`, `named-net-planner.ts`, `project-cell-import.ts`.
   - Port `packages/derived/src/{contact,document-derived-context,mos-bulk}.ts` (shared MOS bulk lookups and validated contact reuse; preserve `ed430a5bf` negative supply polarity logic from T213) and `packages/symbols/src/project-components.{ts,test.ts}` (`InMemorySymbolResolver.hasStableDefinitions` / stable symbol resolver cache).
3. **Unrelated Cell isolation & editor controller integration (`#2676` core, `#2639`, `#2681`, `#2684`)**:
   - Retain previously validated Cells by identity across Project validation passes and index external caller references once per Cell pass (`packages/model/src/schema/project.ts`, `packages/edit-engine/src/project-transaction.ts`).
   - Port `apps/editor/src/document/{document-controller,editor-session}.ts` (+ tests), `apps/editor/src/presentation/razavi-presentation*`, and `apps/editor/src/features/wiring/use-wire-interaction.ts` (`gateCanvasWireCommit`).

## Constraints

- **Parallel Wave 3 lane `T216` runs simultaneously**:
  - Do NOT edit `packages/render-svg/**`, `packages/exporters/**`, `apps/editor/src/app/App.tsx`, `apps/editor/src/canvas/**`, `apps/editor/src/features/hierarchy/editor-navigation-controller*`, `apps/editor/src/features/selection/**`, `apps/editor/src/styles/**`, or `apps/editor/e2e/**`.
  - Keep `packages/derived/src/mos-bulk.ts` preserving T213's `SupplyMarker` `polarity` / negative supply separation (`#2592`).
  - Keep `packages/project-protocol/src/schema-version-gates.ts` preserving all Wave 1–2 schema gates (79, 83, 87, 89, `bodyFill`, `drawingOrder`, `cellSymbol.artwork`, `nameOrientation`, `arc`, `sans`/`latin-modern`).
  - Keep `packages/edit-engine/src/transaction.ts` preserving `drawingOrder` reconciliation and all Wave 2 T214 presentation transactions (`set_body_fill`, `reorder_drawing_objects`, `set_cell_symbol_artwork`).
  - Do NOT port `worker/boards.ts` (does not exist in `auto-canvas`).
  - Ensure all new exports in `packages/*` are consumed in production or properly tagged so `pnpm deadcode` (both Knip modes) passes cleanly. Note: `isValidatedCell`, `documentContentSource`, `cachedDocumentConnectivityIndex`, and `InMemorySymbolResolver.hasStableDefinitions` will be consumed by T216 (`#2675`) right after this PR merges; if any of those 4 helpers would otherwise be flagged by Knip before `#2675` lands, check whether they already have internal/package consumers or tag them `@internal` as appropriate so `pnpm deadcode` passes cleanly.

## Scope

Owned paths (may be created, edited or deleted):

- `packages/model/**`
- `packages/project-protocol/**`
- `packages/edit-engine/**`
- `packages/derived/src/contact*`
- `packages/derived/src/document-derived-context*`
- `packages/derived/src/mos-bulk*`
- `packages/derived/src/index.ts`
- `packages/symbols/src/project-components*`
- `packages/symbols/src/resolver*`
- `packages/symbols/src/index.ts`
- `apps/editor/src/document/**`
- `apps/editor/src/presentation/razavi-presentation*`
- `apps/editor/src/features/wiring/use-wire-interaction.ts`
- `packages/render-svg/src/render.ts` (post-T216 `#2675` `buildCommittedCanvasScene` integration)
- `packages/render-svg/src/committed-canvas-scene.test.ts` (post-T216 `#2675` contract tests)
- `apps/editor/src/app/App.tsx` (post-T216 `#2675` committed scene wiring)
- `apps/editor/src/app/editor-snapshot-derived-cache.ts` (post-T216 `#2675` committed connectivity cache)
- `apps/editor/src/app/scene-reuse.test.tsx` (post-T216 `#2675` scene reuse test)
- `docs/specs/connectivity-and-routing.md`

## Steps

1. Inspect upstream commits `ec20ec2c7`, `abd25d064`, `23ebc05e7`, `f9d08c3eb`, `2a45d5fcb`, and `5a30f2f04` in `/Users/huzhifeng/workspace/analog-canvas` and map exact hunks onto `auto-canvas`'s current `main` (`98422a3d`).
2. Port `packages/model` CoW/structural sharing, `json-equal`, `validated-cells`, `project-snapshot`, and `schema/{document,project}` optimizations + tests.
3. Port `packages/derived` (`contact`, `document-derived-context`, `mos-bulk`) and `packages/symbols` (`project-components`, `resolver` stability) optimizations + tests while preserving `SupplyMarker` polarity (`#2592`).
4. Port `packages/project-protocol` zero-clone/zero-stringify load/save, compact file, short fields, source connectivity, schema version gates, and transforms + tests.
5. Port `packages/edit-engine` (`wire-subgraph`, `connectivity-phase-read`, `local-scalar-connection`, `transaction-connectivity-rebuild`, `prepared-transaction`, `routing-operation-plan`, `local-transaction-draft`, `placement-project-draft`, `project-transaction`, `transaction*.ts`, `history.ts`, planners) + tests.
6. Port `apps/editor/src/document/**`, `apps/editor/src/presentation/razavi-presentation*`, and `apps/editor/src/features/wiring/use-wire-interaction.ts` + tests.
7. Run all acceptance commands below and write `tasks/T215-core-cow-and-incremental-edit-perf/report.md`.

## Acceptance

- `pnpm format:check`
- `pnpm docs:check`
- `pnpm typecheck`
- `pnpm lint`
- `pnpm deadcode`
- `pnpm build`
- `pnpm test:local packages/model packages/project-protocol packages/derived packages/symbols packages/edit-engine apps/editor/src/document apps/editor/src/presentation`
- `pnpm test:local --maxWorkers=3`
