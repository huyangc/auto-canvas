# T236 review

## Round 1 — accepted

Reviewed: the uncommitted diff on `task/T236-algorithm-b-fallbacks` against
`origin/main` (`c4a51bef`), 2026-12-05. Opus reran the acceptance commands and
the browser checks.

Every changed path is in the owned paths. `plan.md` is unchanged.

The diff matches the steps:

- The limit check measures the same serialized body the adapter sends. It runs
  only when Algorithm B would run.
- A poll answered with 503 shows "Algorithm B is unavailable". The submit 503
  still carries its fallback code.
- The admin PUT is bounded at 10 s. After a failure it re-reads the stored
  setting. Reopening the menu during a save no longer starts a competing read.

No finding.

Acceptance rerun:

```text
pnpm vitest run apps/editor/src/features/auto-layout apps/editor/src/accounts → 0 (133 passed)
pnpm format:check && docs:check && lint && deadcode && typecheck → 0
pnpm test:local → 0 (10636 passed, 7 skipped)
pnpm --filter @icm/editor build → 0
name scan: no Netlist2schematic outside tests
browser regression (built accounts server, lane 2, real Python, RC fixture): all T235 behaviours pass
```
