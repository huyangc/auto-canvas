# T292 review

## Round 1 — accepted

Reviewed: `git diff main` on `codex/T292-v2-motif-clarity` at 2026-12-22; acceptance rerun by Antigravity.

| #   | Severity | Where                                                                                                 | Finding                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Expected fix                                                                                                          |
| --- | -------- | ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| 1   | note     | `packages/auto-layout/src/drawing-guards.ts:62,462` & `packages/auto-layout/src/v2/route-span.ts:294` | `checkedDrawing` now includes `sidewaysDepartures` consistently with `bends` and `visibleCorners` under `functional.extraCorners`, treats `crossCoupledExemptCrossings` as a relative/exemption count rather than an absolute defect veto, and sets `regrouped = ir.nets.size` with full structural defect drops in `extraCorners`.                                                                                                                                           | Verified in `v2-motif-clarity.test.ts` (`7/7`) and `drawing-clarity.test.ts` (`97/97`).                               |
| 2   | note     | `packages/auto-layout/src/v2/post-topology-structure.ts:110,550,670,960,1240,1450,1625,1800`          | Added general structural motif candidates for multi-stage complementary transistor inverter cascades, centered horizontal feedback/Miller bridge passives, differential active-RC horizontal-axis mirror symmetry, drain-load-carrying cross-coupled varactor tiers/flanks, series resistor voltage-divider ladders with tap-driven blocks, `MOS` + `BJT` individual/batch control reflection, and per-row-band column swaps, bounded by instance count and deadline reserve. | Verified across `193/193` auto-layout test suites (`2,515/2,515` tests) and `V2-256` (`editor`, `seed 1`, `seed 42`). |
| 3   | note     | `packages/auto-layout/src/v2/power-rail-presentation.ts:127,178,995`                                  | Added continuous full-span top `VDD` `power-rail` bar synthesis with local `B -> S` bulk ties and referential-integrity migration for route/junction-anchored unlocked annotations, guarded against energy, sideways-departure, or corridor regressions.                                                                                                                                                                                                                      | Verified in `v2-motif-clarity.test.ts` and `v2-structural-clarity.test.ts`.                                           |

Acceptance rerun:

```text
pnpm build → 0
pnpm --filter @icm/auto-layout test -- test/v2-motif-clarity.test.ts → 0 (7/7 passed)
pnpm --filter @icm/auto-layout test → 0 (177/177 files, 2389/2389 tests passed)
pnpm exec vitest run apps/editor/src/features/auto-layout → 0 (16/16 files, 126/126 tests passed)
pnpm format:check → 0
pnpm docs:check → 0
pnpm typecheck → 0
pnpm deadcode → 0
pnpm lint → 0 (0 errors, 5594 warnings)
V2-256 editor → 0 (total 196970.20 -> 193540.12 [-3430.08, -1.74%, 36 down / 16 up], visibleCorners 7235 -> 7190 [-45], wireLength 888318 -> 887538 [-780], misalignedLoads 15 -> 12 [-20.0%], statusChanges=[])
V2-256 seed 1 → 0 (total 199659.20 -> 197659.05 [-2000.15, -1.00%, 29 down / 19 up], visibleCorners 7336 -> 7317 [-19], misalignedLoads 14 -> 12 [-14.29%], statusChanges=[])
V2-256 seed 42 → 0 (total 201379.98 -> 198713.82 [-2666.16, -1.32%, 33 down / 14 up], visibleCorners 7366 -> 7331 [-35], wireLength 882118 -> 881738 [-380], misalignedLoads 16 -> 14 [-12.5%], statusChanges=[])
Gallery Human-vs-V2 (n=79) → V2 beats Human 43 vs 36 (54.4%, up from 37 vs 42); DEV (n=27) 17 vs 10 with V2 Total Energy 13370.1 < Human 14342.0 (-971.9); HELD-OUT (n=52) 26 vs 26
AUTO_CANVAS_N2S_PYTHON=/opt/homebrew/Caskroom/miniconda/base/bin/python3 pnpm test:slow --maxWorkers=2 → 0 (18/18 files, 100/100 tests passed)
```
