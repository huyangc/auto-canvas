# T228 review

## Round 1 — accepted

Reviewed: the uncommitted Codex round 1 diff on `task/T228-score-calibration`
(base `fa6c51fb`) on 2026-12-04; acceptance rerun by Opus.

Scope: changed paths are `docs/testing/README.md`,
`fixtures/acceptance-labels/` (the four recovered exports, unchanged),
`scripts/acceptance-calibration.mjs`, its test and `report.md`. Nothing under
`packages/` changed; plan.md is unchanged.

Checks made by the reviewer:

- `splitCases` orders case ids by a SHA-256 of a fixed seed, so a case is in
  one split only; recomputed: 59 calibration ids, 39 held-out ids, overlap 0.
- `fit` sees only the calibration rows; `evaluate` applies the fixed models
  to held-out rows afterwards. Thresholds are calibration data values.
- An independent script (`tmp/t228/spot.mjs`) recomputed the fitted rule's
  confusion counts from `dataset.json`: calibration 60/83 (FA 4, FR 19),
  held-out 35/54 (FA 5, FR 14), matching `result.json`.
- A second CLI run reproduced `result.json` byte for byte.

| # | Severity | Where | Finding | Expected fix |
| --- | --- | --- | --- | --- |
| 1 | note | `report.md` results | `bends ≤ 2` alone agrees on 37/54 held-out (57/83 calibration); the fitted aspect bound gained three calibration labels and lost two held-out ones. Bends carries the signal; the aspect bound is not supported. | None in this task; reported to the owner. |
| 2 | note | `buildDataset` | v1 rows (T087 replay `ac0db38b`) take the first matching run because v1 has no entry in `sources`; harmless while hashes match exactly. | None. |
| 3 | note | `report.md` | Held-out difference from routedScore (35 vs 31 of 54) is inside the bootstrap interval; the report says so. | None. |

Acceptance rerun:

```text
pnpm build -> 0
pnpm typecheck -> 0
pnpm lint -> 0
pnpm format:check -> 0
pnpm deadcode -> 0
pnpm docs:check -> 0
pnpm test -> 0
git diff --check origin/main -> 0 (no output; untracked files checked separately for trailing whitespace: none)
node scripts/acceptance-calibration.mjs --labels fixtures/acceptance-labels --reports tmp/t228/replay --out tmp/t228/result-review -> 0 (145 matched; held-out fitted 35/54)
```
