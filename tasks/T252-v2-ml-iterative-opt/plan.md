# T252: First-Principles M/L/XL Iterative Optimization & Evaluator Calibration

## Branch & Worktree
- Branch: `task/T252-v2-ml-iterative-opt`
- Worktree: `/Users/huzhifeng/.gemini/antigravity/worktrees/auto-canvas/T252-v2-ml-iterative-opt`
- Base: `origin/main` (`5a8f9451`)

## Goal & Stopping Criteria
- Optimize `v2` auto-layout on **M / L / XL** circuits (`instances >= 16`, N=106 in 661-circuit gallery) using a **2-rounds algorithm optimization → 1-round evaluator objectivity review** cadence.
- Stop when either:
  1. M/L/XL performance beats human (`avgE_v2 < avgE_human` / net wins > 0), OR
  2. Two consecutive algorithm optimization rounds produce no decrease in M/L/XL energy.
- All changes must be 100% first-principles and generalizable (no circuit ID hardcoding, Gate 0 non-regression, OOD/unit tests green).
- Visual inspection of both **v2 >> Human Top 100** and **Human >> v2 Top 100** guides every cycle.

## Allowed Paths
- `packages/auto-layout/src/v2/**`
- `packages/auto-layout/test/v2-*.test.ts` (excluding `v2-p0-tap-rail.test.ts`)
- `tasks/T252-v2-ml-iterative-opt/plan.md`

## Acceptance Commands
- `pnpm format:check`
- `pnpm typecheck`
- `pnpm lint`
- `pnpm deadcode`
- `pnpm --filter @icm/auto-layout... build`
- `pnpm vitest run packages/auto-layout/test/v2-*.test.ts`
- Full 661-circuit gallery benchmark + OOD blind test verification
