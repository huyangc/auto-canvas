# T210 — Upstream Model & Project Protocol Schema Foundation (78→89) + Core Connectivity/Netlist Fixes

- Branch: `task/T210-upstream-schema-and-core-fixes`
- Base: `main` at `7e198c4b9141ac310bf3dba2b83dc2378201461f` (pre-installed dependency commit `77febcc0` adds `svg-pathdata@8.0.0` to `packages/model/package.json`)
- Status: approved
- Plan review: self-checked against code and upstream `/Users/huzhifeng/workspace/analog-canvas` (`0ed3fc617`); user waived independent Codex plan review.
- Implementation model: `gpt-6.2-astra` (hard — cross-package Project file schema 78→89 gates, closed-body geometry validation, backward-compatible load transforms, and electrical connectivity/netlist fixes without breaking existing tests or knip deadcode checks)

## Goal

Establish the additive model and project-protocol schema foundation needed by Wave 2 (`T213` full 166-component library sync and `T214` expressive drawing render/UI) while shipping three high-value upstream core bug fixes:

1. **Additive Model & Project Protocol schema foundation** from `/Users/huzhifeng/workspace/analog-canvas` (`0ed3fc617`), advancing portable Project file schema cleanly from 78 to 89 via `file-format.json` and `schema-version-gates.ts`:
   - `presentation.cellSymbol.artwork` & `SymbolTerminalMappingSchema` validation (`433e7a70d`, schema 80)
   - `bodyFill` on instances, `drawingOrder` on documents, and `role: "body"` on closed symbol primitives with `svg-pathdata`-backed geometry helpers (`84a7e621b`, `d98833765`, schema 81–82)
   - Compact Project file codec updates (`90ef3ddae`, schema 83)
   - Optional subcircuit/symbol port schema field (`optional?: boolean` from `ef43d7c57`)
   - Pin `presentation.nameOrientation?: "horizontal" | "along-pin"` (`de340a404`, `0ed3fc617`, schema 89)
   - Backward-compatible load transforms & gates (`adc-body.ts`, `symbol-signature.ts`, `supply-pins.ts`, `vocm-pin.ts`, `closed-body-envelope.ts`, `schema-version-gates.ts`)
2. **Core Bug Fix #1 (`16ea74880` / #2046)**: Hidden MOS body reads `logicalNetResolution` instead of `logicalNets` so editing a drawing with a variant-hidden MOS body no longer crashes diagnostics with `resolved.groups is not iterable`.
3. **Core Bug Fix #2 (`22f004180` / #2085)**: Cell Pins of one folded name join one Logical Net regardless of whether drawn as Power marker or Port, and Port direction is never checked as an ERC/netlist conflict.
4. **Core Bug Fix #3 (`332a849ef` / #2005)**: Netlist subcircuit calls preserve `.subckt` port order when a Cell has bus pins between scalar pins.

## Context

- Upstream reference repository is checked out locally at `/Users/huzhifeng/workspace/analog-canvas` (HEAD `0ed3fc617`, branched from `auto-canvas` baseline `3d32c7687`). You may read it via `git -C /Users/huzhifeng/workspace/analog-canvas show <commit>` or read files directly.
- `packages/model/package.json` already has `svg-pathdata@8.0.0` installed and committed on this branch (`77febcc0`). Do NOT run `pnpm add` or modify `pnpm-lock.yaml`.
- `auto-canvas` removed Gallery, Cloudflare Worker, hosted/VACASK simulation, and PowerPoint integration (`T001`–`T007`, `T185`–`T187`). Do NOT port any Gallery, Worker, VACASK, hosted simulation, or PowerPoint code/tests/fixtures.
- **CRITICAL — Union-widening deferral (do NOT widen these two unions in T210)**:
  - Keep `textFace` enum as `["serif"]` in `packages/model/src/schema/presentation.ts` (T214 widens `textFace` to `"serif" | "sans" | "latin-modern"` together with its `derived`/`exporters`/`editor` consumers).
  - Keep `DraftingObject` union without `"arc"` in `packages/model/src/schema/drafting.ts` (T214 adds `DraftingArcObject` together with its `derived`/`render-svg`/`edit-engine`/`editor` consumers).
  - You MAY still keep schema-gate placeholders or version numbers aligned with upstream (so `CURRENT_PROJECT_FILE_VERSION = 89` and `MAX_READABLE_PROJECT_FILE_VERSION = 89` in `file-format.json`), while only enabling gates for schemas actually present in T210 (`80`, `81`, `82`, `83`, `89`).
- **CRITICAL — `pnpm deadcode` (Knip) passes in CI**:
  - `knip.config.js` runs both `knip` and `knip --production` (`includeEntryExports: true` on `packages/*`).
  - Every new exported function/symbol/file in `packages/model` or `packages/project-protocol` MUST either be imported by production code (e.g. model schema validation, `owned-project-file.ts`, `load.ts`, `save.ts`, `schema-version-gates.ts`) OR, if genuinely only consumed by Wave 2 (`T213`/`T214`) and pinned by a contract unit test in T210, tagged with a clear `/** @internal Used by Wave 2 T213/T214 ... */` JSDoc comment — verify `pnpm deadcode` exits 0!
- Parallel Wave 1 lanes `T211` and `T212` run simultaneously on separate worktrees. Stay strictly within Owned Paths below so Wave 1 merges cleanly with zero conflicts.

## Scope

Owned paths (may be created, edited or deleted):

- `packages/model/src/**`
- `packages/project-protocol/src/**`
- `packages/project-protocol/tsconfig.json`
- `packages/spice/src/import-reference.test.ts`
- `packages/derived/src/document-derived-context.ts`
- `packages/derived/src/endpoint.ts`
- `packages/derived/src/connectivity-index.test.ts`
- `packages/derived/src/logical-net.ts`
- `packages/derived/src/logical-net.test.ts`
- `packages/derived/src/diagnostics/erc.ts`
- `packages/derived/src/diagnostics/erc.test.ts`
- `packages/netlist/src/extract.ts`
- `packages/netlist/src/extract-cell.ts`
- `packages/netlist/src/current-contract.test.ts`
- `packages/netlist/src/hierarchy-boundary.test.ts`
- `packages/edit-engine/src/instance-contact-planner.ts`
- `packages/edit-engine/src/bus-netlist.test.ts`
- `apps/editor/src/features/wiring/route-interaction-geometry.ts`
- `apps/editor/src/features/hierarchy/cell-interface-dialog.tsx`
- `apps/editor/src/features/hierarchy/cell-interface-dialog.test.tsx`
- `apps/editor/src/features/project-code/project-code.test.ts`
- `apps/editor/src/styles/editor-hierarchy-dialogs.css`
- `pnpm-lock.yaml` (formatting only via `pnpm format`)
- `fixtures/projects/**`
- `docs/specs/project-file-format.md`
- `docs/specs/schematic-model.md`
- `docs/specs/netlist-export.md`

Out of scope (do not change):

- `packages/components/**`, `packages/symbols/**`, `packages/devices/**` (owned by Wave 2 `T213`)
- `packages/exporters/**`, `packages/render-svg/**`, `packages/derived/src/index.ts`, `packages/derived/src/overbar*` (owned by Wave 1 `T211`)
- `apps/editor/src/features/drafting/**`, `apps/editor/src/app/App.tsx`, `packages/agent-adapter/**`, `apps/mcp-server/**` (owned by Wave 1 `T212`)
- `package.json`

## Steps

1. **Inspect upstream reference commits** in `/Users/huzhifeng/workspace/analog-canvas`:
   - `16ea74880` (#2046 MOS body `logicalNetResolution`)
   - `22f004180` (#2085 Cell Pin merge & Port direction removal)
   - `332a849ef` (#2005 bus pin order in `packages/netlist/src/extract.ts` & `packages/edit-engine/src/bus-netlist.test.ts` ONLY)
   - `433e7a70d` (schema 80 `cellSymbol.artwork` & `SymbolTerminalMappingSchema` in `packages/model` and `packages/project-protocol`)
   - `84a7e621b` & `d98833765` (schema 81–82 `bodyFill`, `drawingOrder`, closed symbol `role: "body"`, `closed-symbol-path.ts`, `closed-symbol-curves.ts`, `closed-body-envelope.ts`, `transforms/adc-body.ts`, `transforms/symbol-signature.ts`)
   - `90ef3ddae` (schema 83 compact project file codec updates in `packages/project-protocol`)
   - `ef43d7c57` (optional port schema field `optional?: boolean` & `transforms/vocm-pin.ts` + `57a1cd5af` `transforms/supply-pins.ts` — ONLY the model/protocol schema & transforms, NOT component JSONs yet)
   - `de340a404` & `0ed3fc617` (schema 89 pin `presentation.nameOrientation` & `file-format.json` / `schema-version-gates.ts`)
2. **Port the 3 core bug fixes first** (`#2046`, `#2085`, `#2005`) with their unit/regression tests across `packages/derived`, `packages/model`, `packages/netlist`, `packages/edit-engine`, and `apps/editor/src/features/{wiring,hierarchy}/`. Run vitest on those packages to verify green.
3. **Port additive Model schema & validation changes** in `packages/model/src/`:
   - `SymbolTerminalMappingSchema`, `presentation.cellSymbol.artwork`, `cellSymbolArtworkIssues` / `symbolTerminalMappingIssues`
   - `bodyFill`, `drawingOrder`, `role: "body"` on closed symbol primitives, `closed-symbol-path.ts` (using `svg-pathdata`), `closed-symbol-curves.ts`
   - `optional?: boolean` on symbol/subcircuit port schema
   - `presentation.nameOrientation?: "horizontal" | "along-pin"` on symbol pin schema
   - Keep `textFace` at `["serif"]` and `DraftingObject` without `"arc"` (deferred to `T214`).
4. **Port Project Protocol schema 78→89 & backward-compatible transforms** in `packages/project-protocol/src/`:
   - Add `file-format.json` (`read: 89, write: 89`), `schema-version-gates.ts`, `closed-body-envelope.ts`, updated `owned-project-file.ts`, `owned-project-v59.ts`, `compact-project-file.ts`, `project-file-short-fields.ts`, `load.ts`, `save.ts`.
   - Port transforms needed by Wave 2 (`transforms/symbol-signature.ts`, `transforms/adc-body.ts`, `transforms/supply-pins.ts`, `transforms/vocm-pin.ts`) and ensure existing legacy compatibility corpus and schema 24..78 upgrade tests stay 100% green.
   - Update `fixtures/projects/` minimal fixtures if schema version assertions expect the current written schema version.
   - Update relevant sections of `docs/specs/{project-file-format,schematic-model,netlist-export}.md` (keep all markdown links valid).
5. **Verify deadcode, formatting, build, and full local tests**: run every Acceptance command below and fix any failures. Make sure `pnpm deadcode` passes cleanly without leaving unused exports.

## Acceptance

Run from the repository root; all must pass.

```bash
pnpm format:check                          # expected: exit 0
pnpm docs:check                            # expected: exit 0
pnpm typecheck                             # expected: exit 0
pnpm lint                                  # expected: exit 0
pnpm deadcode                              # expected: exit 0 (both knip and knip --production)
pnpm build                                 # expected: exit 0
pnpm test:local packages/model packages/project-protocol packages/derived packages/netlist packages/edit-engine  # expected: all tests pass
pnpm test:local                            # expected: full local suite passes
```

Behavioral checks:

- Opening legacy schema 24..78 `.icproj.json` fixtures succeeds and migrates cleanly to schema 89; envelopes `< 80`/`< 81`/`< 82`/`< 89` carrying newer features are rejected with structured `ProjectFormatError`.
- Editing a document with a variant-hidden MOS body does not throw in connectivity/diagnostics (`connectivity-index.test.ts`).
- A Cell with a `VDD` Power marker and a `VDD` Port merges into one Logical Net and exports without direction-conflict errors (`logical-net.test.ts`, `current-contract.test.ts`).
- A Cell call with bus pins between scalar pins prints nodes in `.subckt` port order (`bus-netlist.test.ts`).

## Notes for the implementer

- Do NOT modify `packages/components`, `packages/symbols`, `packages/devices`, `packages/exporters`, `packages/render-svg`, or `packages/derived/src/index.ts`.
- Do NOT introduce VACASK/simulation or Gallery/Worker code from upstream commits.
- If a helper in `packages/model` or `packages/project-protocol` is only called by Wave 2 (`T213`/`T214`) and tests, either wire it through production validation/codec or tag it `@internal` with a comment naming `T213`/`T214` so `pnpm deadcode` stays green.
- Remember `pnpm format` can auto-format edited files before running `pnpm format:check`.
