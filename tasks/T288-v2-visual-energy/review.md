# T288 review

## Round 1 — accepted

Reviewed: `git diff codex/T286-v2-steiner-ripup` on `codex/T288-v2-visual-energy` (and rebased onto `main`); acceptance rerun locally plus 5 blind Neon (`Gemini Neon (High)`) visual schematic evaluation panels (`3` diagnostic cohorts = `24` PNGs; `2` blind Before/After cohorts = `24` PNGs).

| #   | Severity | Where                                                             | Finding                                                                                                                                                                | Expected fix                                                                                              |
| --- | -------- | ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| 1   | note     | `packages/auto-layout/src/v2/energy-visual-readability.ts`        | Own-route stroke-edge contact (`wireStrokeScale > 1`) is excluded when `ctx.drawnWiresAt(box)` is empty while any centreline or non-owning wire-ink contact is priced. | Verified by `drawing-clarity.test.ts:2099`, `v2-visual-energy.test.ts`, and `6/6` Cohort-3 Neon verdicts. |
| 2   | note     | `packages/auto-layout/src/v2/plan-v2.ts:594-755`                  | Keeping pre-finish `rankEmittedCandidatesV2` on `drawingEnergy` while promoting the top visual primitive into post-finish `compare` avoids pre-polish crossing churn.  | Verified on `V2-256` (`seed 1`: `-369.37`, `elevatedGroundMarkers -35`; `seed 42`: `-611.78`, `-34`).     |
| 3   | note     | `packages/auto-layout/src/v2/energy-helpers.ts` & `route-span.ts` | Stripping persisted `layoutGroups` before `recognizeStructures` restores topological `motifIntrusions` invariance; zero `!` assertions added (`5,594` warnings).       | Verified via `pnpm lint`, `pnpm deadcode`, `pnpm typecheck`, and `188/188` unit test files (`2,441`).     |

### Neon (`Gemini Neon (High)`) Visual Evaluation Summary

1. **Diagnostic Audit & Pairwise Scorer Calibration (`dev`, 24 rendered 1600 px PNGs, 3 Neon subagents)**:
   - Cohort 1 (false-positive numerically clean schematics) & Cohort 2 (complex multi-stage schematics) identified unpriced mid-air elevated ground markers, interior-buried rail DC sources, shattered differential pairs (`layoutGroups` masking `recognizeStructures`), wire-struck/separated labels, 4-way `+` cross-junctions, tight port-grazing wires, and `> 3.0` extreme horizontal ribbons.
   - Cohort 3 (`P1`–`P6`, 12 blind candidate PNGs): pairwise agreement with Neon's blind Aesthetics + Readability verdicts improved from **`1/6` (`16.7%`)** on baseline `computeEnergyV2` to **`6/6` (`100%`)** on `T288`.
2. **Blind Randomized Before/After Verification (`T286` vs `T288`, 24 rendered 1600 px PNGs, 2 Neon subagents)**:
   - `DEV-1`–`DEV-6` (`dev` fold): **`5` wins for `T288` vs `1` for `T286` (`83.3%` blind win rate)**; mean Aesthetics rose from **`6.67 / 10` to `8.17 / 10` (`+1.50`)** and mean Readability rose from **`7.00 / 10` to `8.17 / 10` (`+1.17`)**, highlighted by `+3` / `+4` structural symmetry & single-row ground-baseline wins on `DEV-4` (`5 -> 8`, 28-device folded-cascode op-amp) and `DEV-6` (`5 -> 9`, telescopic cascode op-amp).
   - `TEST-1`–`TEST-6` (held-out `test`/`tail` folds, intentionally sampling both top improvements and worst positive-delta deadline outliers): `T288` achieved decisive `+3` visual readability & aesthetics wins on the multi-transistor held-out op-amps `TEST-2` (`circuit_0389`, 51 devices: Readability `5 -> 8`, unifying a two-story split VDD rail and dropping `elevatedGroundMarkers` `8 -> 4`) and `TEST-5` (`circuit_0018`: Aesthetics `6 -> 9`, Readability `6 -> 9`, ejecting an interior voltage source and elevated ground marker out of the differential pair core).

### Acceptance Rerun

```text
pnpm build → 0
pnpm exec vitest run packages/auto-layout/test/v2-visual-energy.test.ts → 0 (5 passed)
pnpm exec vitest run packages/auto-layout apps/editor/src/features/auto-layout --maxWorkers=2 → 0 (188 files, 2441 passed)
pnpm format:check → 0
pnpm docs:check → 0 (74 Markdown files)
pnpm typecheck → 0
pnpm lint → 0 (0 errors, 5594 warnings; +0 new warnings)
pnpm deadcode → 0
git diff --check → 0
AUTO_CANVAS_N2S_PYTHON=/opt/homebrew/Caskroom/miniconda/base/bin/python3 pnpm test:slow --maxWorkers=2 → 0 (17/17 files, 99/99 passed)
V2-256 --mode editor → 0 (250 ok, 4 refused, 2 fallback; 0 status changes, total -207.01, elevatedGroundMarkers 270 -> 218 [-52], buriedRailSources 33 -> 28 [-5], wireSeparatedLabels 11 -> 5 [-6], tightGrazedPorts 11 -> 5 [-6], fourWayJunctions 84 -> 74 [-10], wireStruckLabels 3 -> 1 [-2])
V2-256 --mode 1 → 0 (249 ok, 4 refused, 3 fallback; 0 status changes, total -369.37 / -0.1879%, 35 down / 26 up, elevatedGroundMarkers 252 -> 217 [-35], fourWayJunctions 97 -> 92 [-5], buriedRailSources 22 -> 20 [-2], interiorSignalPorts 57 -> 55 [-2], motifIntrusions 2 -> 1 [-1])
V2-256 --mode 42 → 0 (250 ok, 4 refused, 2 fallback; 0 status changes, total -611.78 / -0.3087%, 34 down / 20 up, elevatedGroundMarkers 247 -> 213 [-34], fourWayJunctions 95 -> 90 [-5], buriedRailSources 20 -> 18 [-2], interiorSignalPorts 58 -> 56 [-2], motifIntrusions 2 -> 1 [-1])
```
