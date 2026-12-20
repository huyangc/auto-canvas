# T285 review

## Round 1 — accepted

Reviewed: `git diff codex/T283-v2-fixed-routing` on `codex/T285-v2-post-orient`; acceptance rerun locally.

| #   | Severity | Where                                                       | Finding                                                                                                                                             | Expected fix                                                                            |
| --- | -------- | ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| 1   | note     | `packages/auto-layout/src/v2/joint-routing.ts:64`           | Default `extended = false` keeps pre-topology `topology-trees.ts` trial ordering intact while enabling `±2 * grid` step-out corridors under guard.  | Verified on `V2-256` (`editor`: 15 better / 0 worse; `1`: 22 / 0; `42`: 26 / 0).        |
| 2   | note     | `packages/auto-layout/src/v2/plan-v2.ts:747-840`            | Fixed/locked instances and constrained layouts keep `allowDevicePolish = false` (`["fixed"]` only); unconstrained layouts apply 10-metric guarding. | Covered by `packages/auto-layout/test/v2-post-orient.test.ts` and `held-out.slow.test`. |
| 3   | note     | `packages/auto-layout/src/v2/module-flow.ts` & `congestion` | Zero non-null assertions (`!`) added; `oxlint` stays at `0 errors, 5,600 warnings` (`+0` warnings).                                                 | Verified via `pnpm lint`.                                                               |

Acceptance rerun:

```text
pnpm build → 0
pnpm exec vitest run packages/auto-layout/test/v2-post-orient.test.ts → 0 (5 passed)
pnpm exec vitest run packages/auto-layout apps/editor/src/features/auto-layout → 0 (186 files, 2432 passed)
pnpm format:check → 0
pnpm docs:check → 0 (74 Markdown files)
pnpm typecheck → 0
pnpm lint → 0 (0 errors, 5600 warnings)
pnpm deadcode → 0
git diff --check → 0
pnpm test:slow --maxWorkers=2 → 0 (17/17 files, 99/99 passed)
V2-256 --mode editor → 0 (250 ok, 4 refused, 2 fallback; 15 better, 0 worse, dEnergy -350.91 / -0.1901%, visibleCorners -28, wireLength -470, crowdedCrossings -1)
V2-256 --mode 1 → 0 (249 ok, 4 refused, 3 fallback; 22 better, 0 worse, dEnergy -706.96 / -0.3749%, crossings -1, visibleCorners -48, wireLength -660, crowdedCrossings -3)
V2-256 --mode 42 → 0 (250 ok, 4 refused, 2 fallback; 26 better, 0 worse, dEnergy -927.30 / -0.4861%, crossings -2, visibleCorners -56, wireLength -860, crowdedCrossings -3)
```
