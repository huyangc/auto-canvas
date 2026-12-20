# T286 review

## Round 1 — accepted

Reviewed: `git diff codex/T285-v2-post-orient` on `codex/T286-v2-steiner-ripup`; acceptance rerun locally.

| #   | Severity | Where                                                          | Finding                                                                                                                                              | Expected fix                                                                              |
| --- | -------- | -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| 1   | note     | `packages/auto-layout/src/v2/post-topology-steiner.ts`         | Gating `dotNear`, `parallelNear`, `stayInCorridor`, multi-root/spine Steiner, and pairwise 2-tree rip-up to settled layouts preserves 0 regressions. | Verified on `V2-256` (`editor`: 81 better / 0 worse; `1`: 71 / 0; `42`: 73 / 0).          |
| 2   | note     | `packages/auto-layout/src/v2/plan-v2.ts:747-848`               | Aligning `polishFixed` route cap to `routes.length <= 256` matches `comparable(doc)` and covers all 21 large fully-differential op-amp schematics.   | Verified zero `slowOver50` regressions (`p95` `23.5s` on `seed 42`, `23.6s` on `seed 1`). |
| 3   | note     | `packages/auto-layout/src/v2/pathfinder-router.ts` & new files | Zero non-null assertions (`!`) added; `oxlint` warnings decreased from `5,600` to `5,594` (`-6`).                                                    | Verified via `pnpm lint` and `pnpm deadcode`.                                             |

Acceptance rerun:

```text
pnpm build → 0
pnpm exec vitest run packages/auto-layout/test/v2-steiner-ripup.test.ts → 0 (4 passed)
pnpm exec vitest run packages/auto-layout apps/editor/src/features/auto-layout → 0 (187 files, 2436 passed)
pnpm format:check → 0
pnpm docs:check → 0 (74 Markdown files)
pnpm typecheck → 0
pnpm lint → 0 (0 errors, 5594 warnings)
pnpm deadcode → 0
git diff --check → 0
pnpm test:slow --maxWorkers=2 → 0 (17/17 files, 99/99 passed)
V2-256 --mode editor → 0 (250 ok, 4 refused, 2 fallback; 81 better, 0 worse, dEnergy -1607.08 / -0.8724%, crossings -11, crowdedCrossings -34 / -7.17%, visibleCorners -72, wireLength -1980)
V2-256 --mode 1 → 0 (249 ok, 4 refused, 3 fallback; 71 better, 0 worse, dEnergy -1823.60 / -0.9708%, crossings -20, crowdedCrossings -36 / -7.02%, visibleCorners -66, wireLength -1720)
V2-256 --mode 42 → 0 (250 ok, 4 refused, 2 fallback; 73 better, 0 worse, dEnergy -1942.53 / -1.0233%, crossings -20, crowdedCrossings -38 / -7.48%, visibleCorners -67, wireLength -1640)
```
