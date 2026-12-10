# T255 — v2 Hierarchical Sub-Block Partitioning & 2D Macro Floorplan for LLM Blueprints

- Branch: `task/T255-v2-hierarchical-subblocks`
- Base: `main` at `511a672b`
- Status: approved
- Plan review: self-checked against `packages/auto-layout/src/v2/plan-v2-llm.ts`, `stage1-blueprint.ts`, `parametric-placer.ts`, and `index.ts`

## Goal

Extend `planAutoLayoutV2WithLlm` with a third complementary blueprint mode — **`"hierarchical-blocks"` (Hierarchical Sub-Block Partitioning + 2D Macro Floorplan)** — designed for large M/L/XL circuits (20–100+ devices, such as 94-device Ring Amplifiers and 50-device multi-stage op-amps). Instead of flattening 50–100 devices into one 1D column strip, the LLM partitions the circuit into 2–6 cohesive functional sub-blocks placed on a **2D macro grid `(gridCol, gridRow)`**; `v2` realizes each sub-block independently as a tight local box (where `v2` already matches/beats Human), packs the sub-block boxes onto the 2D macro grid with clean inter-block routing channels, and runs full `v2` routing, refinement, Gate 0, and zero-regression `compareEnergyV2` Hybrid selection.

## Context

- `packages/auto-layout/src/v2/plan-v2-llm.ts` (landed in T253, PR #246) already runs `styles` concurrently via `Promise.all`, enforces bounded `requestTimeoutMs`, validates blueprints strictly, and selects the strictly lowest `EnergyBreakdownV2` Gate-0-passing layout vs deterministic `planAutoLayoutV2`.
- On large 35–94 instance circuits (e.g., `sm663cbs8b` 94 inst, `4fb59zv76m` 50 inst, `38m8wdesbh` 50 inst), flat 1D column strips create wide, sparse layouts and long cross-chip signal detours because SA cannot jointly search 50–100 devices cleanly in one flat pass.
- Meanwhile, `v2` already excels on 8–20 device circuits. Decomposing a large circuit into 2–6 cohesive sub-blocks, placing each sub-block locally via `v2`, and packing them on a 2D macro grid directly solves the XL scaling bottleneck while staying 100% provider-agnostic and zero-regression via Hybrid selection.

## Scope

Owned paths (may be created, edited or deleted):

- `packages/auto-layout/src/v2/hierarchical-blueprint.ts` (new: 2D sub-block blueprint schema, prompt, strict validator, sub-block local realization & 2D macro grid packer)
- `packages/auto-layout/src/v2/plan-v2-llm.ts` (integrate `"hierarchical-blocks"` style into `planAutoLayoutV2WithLlm` alongside `"hierarchical"` and `"flat"`, automatically enabled when `styles` includes it or when `enableHierarchicalBlocks` triggers above `minHierarchicalBlockDevices`, default `20`)
- `packages/auto-layout/src/index.ts` (export new hierarchical sub-block blueprint helpers & public types)
- `packages/auto-layout/test/v2-hierarchical-subblocks.test.ts` (new)
- `tasks/T255-v2-hierarchical-subblocks/plan.md`

Out of scope (do not change):

- `packages/auto-layout/src/v2/placer-pin-alignment.ts`, `post-route-refine.ts` (owned by parallel task T254)
- Deterministic `planAutoLayoutV2` behavior when no LLM generator is supplied
- `packages/auto-layout/src/v2/energy*.ts` or `pnpm-lock.yaml`

## Steps

1. **Create `packages/auto-layout/src/v2/hierarchical-blueprint.ts`**:
   - Define `HierarchicalBlockV2`:
     - `id: string`
     - `role?: StageNodeV2["role"]`
     - `gridCol: number` (non-negative integer)
     - `gridRow: number` (non-negative integer)
     - `stages: Stage1BlueprintV2["stages"]` (reuse the exact column/symmetric stage schema inside each sub-block!)
     - `preferredAxis?: Record<string, "horizontal" | "vertical">`
   - Define `HierarchicalBlocksBlueprintV2`: `{ blocks: HierarchicalBlockV2[]; rationale?: string }`.
   - Implement `buildHierarchicalBlocksPromptV2(netlist: Stage1NetlistV2)` returning `{ system, user }` instructing the LLM to partition the circuit into `2..6` cohesive functional sub-blocks on a compact 2D `(gridCol, gridRow)` grid (left-to-right signal flow across `gridCol`, complementary/bias/feedback tiers across `gridRow`), with every core device appearing exact-once and every symmetric stage having all left/right columns paired.
   - Implement `parseAndValidateHierarchicalBlocksBlueprintV2(raw, expectedDeviceIds)` enforcing:
     - `blocks.length >= 2` (and non-empty unique `id`s, unique `(gridCol, gridRow)` cells, non-negative integer coordinates)
     - Exact-once coverage of all `expectedDeviceIds` across all `blocks[].stages`
     - Reuse strict stage/symmetry validation (every leftColumn/rightColumn in a symmetric stage paired; valid `preferredAxis`).
   - Implement `realizeHierarchicalBlocksCandidateV2(ir, blueprint, lockedDrafting, tight?)`:
     - For each block `b`, construct a sub-block `CompiledCircuitIR` (scoped to `b.stages` + `b.preferredAxis`), realize its local coordinates via `realizeCoordinatesV2` (respecting `b`'s columns and symmetric stages) to obtain its local device placements and tight bounding box.
     - Compute 2D grid column widths (`maxWidth(col)`) and row heights (`maxHeight(row)`) with clean grid-snapped inter-block routing channels (e.g., `4 * grid` horizontal / vertical clearance, plus extra clearance if inter-block net count is high).
     - Offset each sub-block's placements into its `(gridCol, gridRow)` cell, then run `v2`'s existing passive/port/marker attachment placement (or pass the combined placements + reserved label boxes into a valid `PlacementCandidateV2` that places all remaining passive modules, ports, and rail markers around the assembled 2D macro blocks!).
     - Ensure zero overlaps (`rectsOverlap`), zero `fixed` device moves, and return both tight and `polishPlacementV2` candidates.
2. **Integrate `"hierarchical-blocks"` into `packages/auto-layout/src/v2/plan-v2-llm.ts`**:
   - Extend `Stage1BlueprintStyleV2` (or `AutoLayoutV2LlmStyleV2 = Stage1BlueprintStyleV2 | "hierarchical-blocks"`) and `BlueprintSelectionV2["winner"]` to include `"hierarchical-blocks"`.
   - Add optional `minHierarchicalBlockDevices?: number` (default `20`): when caller omits `styles`, default to `["hierarchical", "flat"]` for `< 20` core devices and `["hierarchical", "flat", "hierarchical-blocks"]` for `>= 20` core devices (if caller explicitly specifies `styles`, honor `styles` verbatim).
   - Run `"hierarchical-blocks"` concurrently in the same single `Promise.all` round (zero extra latency!), validate with `parseAndValidateHierarchicalBlocksBlueprintV2`, evaluate its realized candidates through `routeLayoutV2 -> emitAndPolishLayoutV2 -> refineRoutedLayoutV2` with Gate 0 + drafting clearance checks, and compete in the exact same `compareEnergyV2` Hybrid selector against deterministic `v2`, `"hierarchical"`, and `"flat"`.
3. **Export public APIs and types from `packages/auto-layout/src/index.ts`** (`buildHierarchicalBlocksPromptV2`, `parseAndValidateHierarchicalBlocksBlueprintV2`, `realizeHierarchicalBlocksCandidateV2`, `HierarchicalBlocksBlueprintV2`, `HierarchicalBlockV2`).
4. **Add comprehensive tests in `packages/auto-layout/test/v2-hierarchical-subblocks.test.ts`**:
   - Schema validation: valid 2×2 sub-block blueprint, rejects `< 2` blocks, rejects duplicate `(gridCol, gridRow)` cell, rejects missing/duplicate/unknown devices, rejects unpaired symmetric columns inside a block.
   - Realization: places 2×2 sub-blocks in the requested 2D `(gridCol, gridRow)` quadrants with non-overlapping bounding boxes and valid pin/port/marker placement.
   - Integration with `planAutoLayoutV2WithLlm`:
     - Automatically activates `"hierarchical-blocks"` when core devices >= `minHierarchicalBlockDevices` (and skips it below threshold when `styles` is omitted).
     - Selects `"hierarchical-blocks"` when it passes Gate 0 with strictly lower `EnergyBreakdownV2`, and falls back cleanly with `AUTO_LAYOUT_LLM_BLUEPRINT_SKIPPED` warning on bad blueprint / error / timeout.
5. **Run all acceptance checks**.

## Acceptance

Run from the repository root; all must pass.

```bash
pnpm format:check
pnpm typecheck
pnpm lint
pnpm deadcode
pnpm --filter @icm/auto-layout... build
pnpm exec vitest run packages/auto-layout/test/v2-hierarchical-subblocks.test.ts
pnpm exec vitest run packages/auto-layout/test/v2-stage1-blueprint.test.ts
pnpm exec vitest run packages/auto-layout/test/v2-*.test.ts
```

Behavioral checks:

- Existing `v2-stage1-blueprint.test.ts` (26 tests) and all 32 `v2-*.test.ts` files remain 100% green with zero breaking changes to existing `planAutoLayoutV2WithLlm` callers.
- A bad or failing `"hierarchical-blocks"` blueprint can never degrade layout quality below deterministic `v2`.

## Notes for the implementer

- Do NOT modify `placer-pin-alignment.ts` or `post-route-refine.ts` (reserved for parallel task T254).
- Be careful to place all non-stage devices (bridge/attachment passives, ports, VDD/GND markers) cleanly around the 2D packed sub-blocks so Gate 0 passes reliably on real circuits.
- Reuse `parseStage` / `stageColumns` / `applyStage1BlueprintV2` from `stage1-blueprint.ts` (export internally as needed) rather than duplicating validation logic.
- Leave changes uncommitted and write `tasks/T255-v2-hierarchical-subblocks/report.md`.
