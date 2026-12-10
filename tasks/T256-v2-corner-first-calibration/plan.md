# T256 — v2 Corner-First Energy Calibration, Router Bend Cost Alignment & Slide Budget

- Branch: `task/T256-v2-corner-first-calibration`
- Base: `main` at `5be0a109`
- Status: approved
- Plan review: self-checked against `packages/auto-layout/src/v2/energy.ts`, `pathfinder-router.ts`, `router-crossings.ts`, `post-route-refine.ts`, and `test/v2-*.test.ts`

## Goal

Align `v2`'s evaluator (`computeEnergyV2`), A* router (`pathfinder-router.ts` + `router-crossings.ts`), and post-route corner-slide pass (`post-route-refine.ts`) with human analog schematic readability where **minimizing unnecessary wire corners / U-shaped detours** is prioritized over avoiding clean orthogonal crossings at the cost of 4+ extra jogs.

## Context

- Visual inspection of `3kdhdapd4a` (40-instance dynamic comparator) showed that `computeEnergyV2` ranked an algorithm layout (`sx=3, rx=1, corners=52`) above the cleaner Human reference (`sx=10, rx=0, corners=39`) because `energy.ts:574-577` weighted `signalCrossings` at `960` vs `geometricBends` at `210` (`4.57 : 1`).
- Simultaneously, `pathfinder-router.ts:211` used `bendCost = (polish ? 210 / 2.5 : isRail ? 9 : 16) * gridSize` while `router-crossings.ts:136-140` used `960 / 2.5` (polish) and `72` (initial), causing A* to prefer 4–6 corner U-detours over a single clean orthogonal crossing.
- In `post-route-refine.ts:515-544`, an unrelated crossing can reserve the entire trial budget and starve `runCornerSlides` of trials.

## Scope

Owned paths (may be created, edited or deleted):

- `packages/auto-layout/src/v2/energy.ts`
- `packages/auto-layout/src/v2/pathfinder-router.ts`
- `packages/auto-layout/src/v2/router-crossings.ts`
- `packages/auto-layout/src/v2/router-local-polish.ts`
- `packages/auto-layout/src/v2/router-pass-selection.ts`
- `packages/auto-layout/src/v2/post-route-refine.ts`
- `packages/auto-layout/test/v2-corner-first-calibration.test.ts` (new)
- Existing `packages/auto-layout/test/v2-*.test.ts` ONLY if a hardcoded numeric weight or old 4.6:1 crossing-vs-4-bend tradeoff expectation requires updating for the planned `840 / 300 / 340` calibration (never weaken Gate 0 or invariant assertions)
- `tasks/T256-v2-corner-first-calibration/plan.md`

Out of scope (do not change):

- Gate 0 rules, Stage 1 motif compilation, or `plan-v2-llm.ts` / `hierarchical-blueprint.ts`
- `pnpm-lock.yaml`

## Steps

1. **Recalibrate corner vs crossing weights in `packages/auto-layout/src/v2/energy.ts`**:
   - Update `route` energy weights:
     - `crossingStats.signalCrossings * 840` (from `960`)
     - `geometricBends * 300` (from `210`)
     - `sidewaysDepartures * 340` (from `245`)
     - Keep `railCrossings * 1_440` and all other structural/symmetry/flow/label weights unchanged.
   - Verify that 1 signal crossing ≈ 2.80 geometric bends (`840 / 300`), so 2-bend bypasses (`600 < 840`) still avoid unnecessary signal crossings while 3+ bend U-detours (`900 > 840`) are strictly penalized, and 4-bend rail bypasses (`1200 < 1440`) still avoid rail crossings.
2. **Align router bend & crossing costs in `packages/auto-layout/src/v2/pathfinder-router.ts` and `packages/auto-layout/src/v2/router-crossings.ts`**:
   - In `pathfinder-router.ts`: update `bendCost` to `(polish ? 300 / 2.5 : isRail ? 14 : 26) * gridSize` (syncing polish to `energy.ts`'s `300` and initial signal routing to `72 / 26 = 2.77` bends per crossing).
   - In `router-crossings.ts`: update polish crossing cost from `(pairHasRail ? 1_440 : 960) / 2.5` to `(pairHasRail ? 1_440 : 840) / 2.5`.
3. **Guarantee corner-slide trial reservation in `packages/auto-layout/src/v2/post-route-refine.ts`**:
   - Ensure `runCornerSlides` receives a bounded minimum reservation (up to `min(8, ...)` trials, reserving at least `min(4, available)` trials when `visibleCorners >= 2` so an unrelated crossing cannot starve Z-jog elimination at normal evaluation budgets), while still strictly honoring `options.search?.deadline`, `signal`, and `evaluations: 0`.
4. **Add focused tests in `packages/auto-layout/test/v2-corner-first-calibration.test.ts`**:
   - Verify `computeEnergyV2` strictly prefers 1 clean signal crossing + 0 extra bends over 0 crossings + 3 extra detour bends.
   - Verify router chooses a clean 1-crossing straight path over a 4-corner U-detour when both are Gate-0 valid.
   - Verify `refineRoutedLayoutV2` still runs corner-eliminating Z-jog slides even when an unrelated crossing is present in the same circuit.
5. **Run all acceptance checks** and verify all 34+ `v2-*.test.ts` files pass.

## Acceptance

Run from the repository root; all must pass.

```bash
pnpm format:check
pnpm typecheck
pnpm lint
pnpm deadcode
pnpm --filter @icm/auto-layout... build
pnpm exec vitest run packages/auto-layout/test/v2-corner-first-calibration.test.ts
pnpm exec vitest run packages/auto-layout/test/v2-*.test.ts
```

## Notes for the implementer

- Keep changes surgical and strictly within owned paths.
- Leave changes uncommitted and write `tasks/T256-v2-corner-first-calibration/report.md`.
