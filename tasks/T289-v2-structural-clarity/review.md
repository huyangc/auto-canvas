# T289 review

## Round 1 — accepted

Reviewed: `git diff main` on `codex/T289-v2-structural-clarity` at 2026-12-21T16:25+08:00; acceptance rerun by Antigravity.

| #   | Severity | Where                                                                                                                                                                                                                                            | Finding                                                                                                                                                                                                                                                                                                                                                                   | Expected fix     |
| --- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| 1   | note     | `packages/auto-layout/src/v2/power-rail-presentation.ts:35-460`, `packages/auto-layout/src/v2/post-topology-structure.ts:1-665`, `packages/auto-layout/src/clear-struck-labels.ts:253-264`, `packages/auto-layout/src/drawing-guards.ts:148-245` | Verified Gate 0 electrical equivalence, transaction safety, visible-only companion label counting, symmetric channel-column alignment with `>= 4 * grid` half-pitch gate clearance, and geometric pin-landing junction gap invariance (`d >= jGap`). Zero corpus-specific identifiers or hardcoded coordinates; zero new non-null assertions (`oxlint` `5,594` warnings). | None (accepted). |

Acceptance rerun:

```text
pnpm build → 0
pnpm exec vitest run packages/auto-layout/test/v2-structural-clarity.test.ts → 0 (6/6 passed)
pnpm exec vitest run packages/auto-layout apps/editor/src/features/auto-layout --maxWorkers=2 → 0 (190/190 files, 2,497/2,497 passed)
pnpm format:check → 0
pnpm docs:check → 0 (74 files)
pnpm typecheck → 0
pnpm deadcode → 0
pnpm lint → 0 (0 errors, 5,594 warnings)
AUTO_CANVAS_N2S_PYTHON=/opt/homebrew/Caskroom/miniconda/base/bin/python3 pnpm test:slow --maxWorkers=2 → 0 (18/18 files, 100/100 passed)
V2-256 --mode editor --jobs 6 → 0 (250 paired ok, 0 status changes, total -2,778.45 [-1.43%], crossings -17, visibleCorners -74, wireLength -11,320 px; Human-vs-V2 Gallery wins 33:46 → 39:40, DEV Gallery 14:13 V2 ahead by -562.8)
V2-256 --mode 1 --jobs 6 → 0 (249 paired ok, 0 status changes, total -1,764.73 [-0.90%], crossings -5, crowdedCrossings -5, visibleCorners -31, wireLength -5,220 px)
V2-256 --mode 42 --jobs 6 → 0 (250 paired ok, 0 status changes, total -1,492.92 vs T288 / -2,104.70 vs T286, crossings -5 vs T288, visibleCorners -27 vs T288, wireLength -6,190 px vs T288)
```
