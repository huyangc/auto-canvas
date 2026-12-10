# T254 — v2 Rigid-Column Pin-Alignment Compaction & Corner-Eliminating Slide

- Branch: `task/T254-v2-pin-align-compaction`
- Base: `main` at `511a672b`
- Status: approved
- Plan review: self-checked against `packages/auto-layout/src/v2/placer-pin-alignment.ts`, `placer-local-polish.ts`, and `post-route-refine.ts`

## Goal

Reduce excess `visibleCorners` (currently 2.5×–5× Human on M/L/XL circuits) and excess `wireLength` (currently 2×–3× Human even when signal crossings match or beat Human) in deterministic `v2` auto-layout by extending pin-alignment and post-route refinement to operate on **rigid vertical columns / DC stacks**, **coupled symmetric pairs**, and **inter-column horizontal whitespace** while strictly preserving Gate 0, stack integrity, mirror symmetry, and determinism.

## Context

- `packages/auto-layout/src/v2/placer-pin-alignment.ts` (`polishPinAlignmentV2`, lines 55–80) currently skips ALL devices in `stackIds` (`ir.columnAlignmentStacks` + `parallelPassiveGroupsV2`) and ALL devices in `symIds` (`stage.symmetry.pairs` + `axis`). On analog M/L/XL circuits, 70%–90% of transistors belong to vertical stacks or symmetric pairs, leaving cross-column signal connections (`M1.D -> M2.G`) misaligned by 1–3 grids and turning straight horizontal wires into 2-corner Z-jogs.
- `packages/auto-layout/src/v2/post-route-refine.ts` already measures per-net `corners` and `crossings` (`measureTrouble`) and re-evaluates candidates with `routeLayoutV2 -> emitAndPolishLayoutV2 -> computeEnergyV2` + `compareEnergyV2`, only accepting strictly improving Gate-0-passing layouts.
- Improving deterministic `v2` geometry compaction automatically benefits BOTH pure `planAutoLayoutV2` and LLM-guided `planAutoLayoutV2WithLlm`.

## Scope

Owned paths (may be created, edited or deleted):

- `packages/auto-layout/src/v2/placer-pin-alignment.ts`
- `packages/auto-layout/src/v2/post-route-refine.ts`
- `packages/auto-layout/test/v2-pin-align-compaction.test.ts` (new)
- `tasks/T254-v2-pin-align-compaction/plan.md`

Out of scope (do not change):

- `packages/auto-layout/src/v2/plan-v2-llm.ts`, `stage1-blueprint.ts`, `index.ts` (owned by parallel task T255)
- `packages/auto-layout/src/v2/energy*.ts` (do not modify evaluator weights or Gate 0 rules)
- `pnpm-lock.yaml` or any files outside `packages/auto-layout/` and `tasks/T254-v2-pin-align-compaction/`

## Steps

1. **Rigid-column & coupled-symmetry Y-alignment in `packages/auto-layout/src/v2/placer-pin-alignment.ts`**:
   - Group devices into rigid vertical units (each `ir.columnAlignmentStacks` connected component, each `parallelPassiveGroupsV2` group, plus their single-host `companionMarkers`) and coupled symmetric units (each `[leftId, rightId]` pair — or paired left/right vertical stack — shifted together by the same `dy` so exact mirror symmetry is preserved).
   - Skip any unit containing a `fixed` instance, `alignedStageRowIds` member, or `hasAlignedBlockFlowV2` block.
   - For each eligible rigid unit, compute candidate `dy` shifts (grid-snapped, bounded e.g. `|dy| <= 6 * grid`) that align one of its visible non-rail signal pins horizontally with a connected peer pin in another column.
   - Verify collision-free body/escape bounds (`rectsOverlap` with existing clearance) and rail/potential monotonicity, and accept the shift only when `scorePlacementProxyV2` strictly improves (deterministic tie-breaking by `compareIds`).
2. **Inter-column horizontal whitespace compaction in `packages/auto-layout/src/v2/placer-pin-alignment.ts`**:
   - Partition non-fixed, non-symmetric-split columns (or whole stages) by X-coordinate bands, and test bounded inward horizontal pulls (`dx` in multiples of `grid`) toward connected neighbor columns when no body/label/escape overlap occurs and `scorePlacementProxyV2` strictly improves (never disturbing symmetric axis mirroring or `fixed` devices).
3. **Post-route corner-eliminating Z-jog slide in `packages/auto-layout/src/v2/post-route-refine.ts`**:
   - From `measureTrouble`, identify the top high-corner non-rail nets (`corners >= 2`) whose terminals sit in adjacent columns with a small vertical offset (`0 < |yA - yB| <= 3 * grid`).
   - Within a tight bounded trial budget (e.g., at most 6 trials, respecting `options.search?.deadline` and `signal`), try shifting the lower-degree movable device (or its rigid vertical stack + companion markers) by `dy = yPeer - ySelf` (if collision-free), re-route & emit, and accept ONLY if `outcome.gate0.ok` and `compareEnergyV2(newEnergy, best.energy) < 0`.
4. **Add focused tests in `packages/auto-layout/test/v2-pin-align-compaction.test.ts`**:
   - Rigid vertical stack aligns its inter-column signal pin without breaking stack X-alignment or companion rail markers.
   - Coupled symmetric pair shifts together by equal `dy` preserving exact mirror symmetry.
   - Fixed instances and `alignedStageRowIds` are never moved.
   - Post-route Z-jog slide eliminates corners on a misaligned multi-column fixture while preserving Gate 0 and strict determinism (fixed seed produces byte-identical output).
5. **Run all acceptance checks**.

## Acceptance

Run from the repository root; all must pass.

```bash
pnpm format:check
pnpm typecheck
pnpm lint
pnpm deadcode
pnpm --filter @icm/auto-layout... build
pnpm exec vitest run packages/auto-layout/test/v2-pin-align-compaction.test.ts
pnpm exec vitest run packages/auto-layout/test/v2-*.test.ts
```

Behavioral checks:

- All existing 32 `v2-*.test.ts` files (275 tests) remain green with zero regressions.
- Determinism tests (`v2-engine.test.ts`, `v2-round25-corners-and-calib.test.ts`) pass identically for fixed seeds.

## Notes for the implementer

- Keep trial budgets tightly bounded so large circuits (50–100 instances) do not slow down noticeably.
- Never violate `fixedInstanceIds`, symmetry mirror pairs, or Gate 0 invariants.
- Include `Test-Impact: tests-updated` if committing (implementer does not commit; leave uncommitted and write `tasks/T254-v2-pin-align-compaction/report.md`).
