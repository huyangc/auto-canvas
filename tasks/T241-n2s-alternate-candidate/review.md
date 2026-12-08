# T241 review

## Round 1 — accepted

Reviewed: the uncommitted diff on `task/T241-n2s-alternate-candidate` against
`origin/main` (`63a992ac`), 2026-12-05. Opus reran the acceptance commands and
compared the gallery runs independently.

Every changed path is in the owned paths: `run.ts`, `drafts.ts` and
`test/plan.slow.test.ts`. `plan.md` is unchanged.

The diff matches the steps:

- These failures now raise `NativeRefusal`:
  - a failure in `buildNativePlan`;
  - a native apply/verify exit of 1 or 124.

  In editable mode, if time remains, the other saved candidate is then sent
  through the same publication path, into `private/alternate`. It is
  published only when every check passes. If it also fails, the original
  error is kept and the alternate directory is removed.
- Not in the plan, accepted: `chooseEditableWire` now prefers a complete saved
  checkpoint over a selected draft. The plan's goal is "prefer complete over
  draft", and every baseline output is unchanged.

Independent gallery comparison (`compare-corpus.mjs`, T239 baseline against
`tmp/t241-after`):

- 661 rows: 333 valid, 3 drafts, 325 failed.
- 0 regressions. 5 newly complete: `95z435k8zx`, `esqdqvs3g7`, `q44rkdkb5b`,
  `sbdmdbt4wt`, `m9knq7tpsz`. 2 new drafts: `hpfcqs6cjr`, `4fb59zv76m`.
- All 656 published files of the 328 baseline-complete cases are
  byte-identical.
- Time per case: the median is +0.034 s and the maximum is +22.2 s.

Acceptance rerun:

```text
pnpm vitest run packages/netlist2schematic-bridge → 0 (85 passed)
slow bridge suite with AUTO_CANVAS_N2S_PYTHON → 0 (15 passed)
pnpm format:check && docs:check && lint && deadcode && typecheck → 0
pnpm test:local → 0 (10638 passed, 7 skipped)
```

## PR review round 1 fix (lead)

Codex PR review on `a55f7066`, P2: the first candidate's failed `native-validation.json` was published before the alternate was tried, so if the alternate passed native verification and a later step failed, the report carried the first candidate's diagnostic. The diagnostic is now published only on the paths that rethrow the first refusal. The two P3s (which attempt produced the final refusal; renaming the alternate plan instead of copying it) do not change the published result and are left as they are. Bridge tests: 85 passed; slow bridge suite: 15 passed; static checks pass.
