# T290 review

## Round 1 — accepted

Reviewed: `git diff main` on `codex/T290-v2-planar-junctions` at 2026-12-21; acceptance rerun by Antigravity.

| #   | Severity | Where                                                            | Finding                                                                                                                                                                                                                                                                                                                                                                                             | Expected fix                                                                                                            |
| --- | -------- | ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| 1   | note     | `packages/auto-layout/src/v2/post-topology-steiner.ts:394`       | `buildSettledObstacleModel` previously called `poseOf(compiledInst, inst.placement)`, which silently fell back to `compiledInst.poses[0]` (`rotation: 0`) whenever `polishNonPolarOrientationsV2` had rotated a symmetric passive to `180` or `270`, causing pin/obstacle mismatches in settled Steiner polishing. Now matches exact `(rotation, mirror)` before falling back to `buildPoseOption`. | Verified in `v2-planar-junctions.test.ts` and `V2-256` (`-89..-91` crossings across `editor`, `seed 1`, and `seed 42`). |
| 2   | note     | `packages/auto-layout/src/v2/power-rail-presentation.ts:430,551` | Closed `T289` review follow-ups: migrates route-owned `VDD` `name-claim`s across L/U route splits and rejects overhang extensions that would add crossings (`drawingEnergy(trial).details.crossings <= beforeCrossings`).                                                                                                                                                                           | Verified by unit test 4 in `v2-planar-junctions.test.ts`.                                                               |
| 3   | note     | `packages/auto-layout/src/drawing-guards.ts:475`                 | Restricted `< 6`-instance functional aspect-ratio exemptions strictly to 1D single-row (`ySpan <= 4 * grid`) or single-column (`xSpan <= 6 * grid`) layouts so multi-row `< 6`-instance layouts keep the `3.0` aspect-ratio bound.                                                                                                                                                                  | Verified by unit test 5 in `v2-planar-junctions.test.ts`.                                                               |

Acceptance rerun:

```text
pnpm build → 0
pnpm exec vitest run packages/auto-layout/test/v2-planar-junctions.test.ts → 0 (5/5 passed)
pnpm exec vitest run packages/auto-layout apps/editor/src/features/auto-layout --maxWorkers=2 → 0 (191/191 files, 2502/2502 tests passed)
pnpm format:check → 0
pnpm docs:check → 0 (74 files)
pnpm typecheck → 0
pnpm deadcode → 0
pnpm lint → 0
V2-256 editor → 0 (total -1933.47 [-1.01%, 44 down / 2 up], crossings 1823 -> 1734 [-89, -4.88%, 30 down / 0 up], crowdedCrossings 439 -> 400 [-39, -8.88%, 20 down / 0 up], visibleCorners 7278 -> 7232 [-46], statusChanges=[])
V2-256 seed 1 → 0 (total -2217.18 [-1.14%, 56 down / 3 up], crossings 1900 -> 1809 [-91, -4.79%], crowdedCrossings 474 -> 426 [-48, -10.13%], visibleCorners 7390 -> 7329 [-61], statusChanges=[])
V2-256 seed 42 → 0 (total -2100.31 [-1.07%, 51 down / 4 up], crossings 1903 -> 1813 [-90, -4.73%], crowdedCrossings 470 -> 422 [-48, -10.21%], visibleCorners 7423 -> 7363 [-60], statusChanges=[])
AUTO_CANVAS_N2S_PYTHON=/opt/homebrew/Caskroom/miniconda/base/bin/python3 pnpm test:slow --maxWorkers=2 → 0 (18/18 files, 100/100 tests passed)
```
