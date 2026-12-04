# T225 report — round 4

## Summary

Removed the R156 local-loop placement finalist. R44 routing alternatives and the R160 symmetric half-order finalist are back at their baseline behavior. R159 still uses the original local-loop detector. The implementation, tests and spec together add 30 lines and remove 740 across 11 files relative to `a8bfb681`. Of 728 cases, one held-out netlist improved and the other 727 kept their baseline plan hash.

## Steps

Line counts show each step's contribution to the final diff from the review base.

| Step | Status | Lines added / removed | Changes and test coverage |
| --- | --- | ---: | --- |
| 1. Restore R44 and R160 | Done | 0 / 0 | Restored route replay in finalist selection, annealing and seat trials, and restored the half-order candidate, ranking and finishing. Reinstated the quality, cross-coupled, port-seat, route-quality and symmetric-half-order tests, both ablation switches and both rules’ spec text. |
| 2. Remove R156 placement and finishing | Done | 24 / 712 | Removed draft construction, admission, ranking, finishing, the positional placement option, its cache-key entry and the dedicated seating helper. Removed R156-only tests for crossing reduction, strategy placement, protected members, collisions, series-unit placement, bank alignment, left-facing seats and rejection of a losing finalist. Preserved detector assertions for feedback paths, BJT pin roles, output loads, direct and series receiver banks and invalid paths. Updated positional callers and finalist order and budget expectations for the surviving candidates. |
| 3. Remove the switch and spec | Done | 6 / 28 | Deleted the R156 registry entry and spec section. Updated references in R157, R159 and R164. The ablation scripts needed no edits. |
| 4. Check for unused code | Done | 0 / 0 | Both Knip passes succeeded. |
| 5. Compare the four corpora | Done | 0 / 0 | See investigation results. |

## Review findings addressed

Restored all R44 and R160 changes from round 3. Seven files changed by that round now match `a8bfb681` byte for byte, including the annealer and the five dedicated test files listed in step 1. In shared files the remaining changes remove R156 or adapt its callers and assertions. Checked the bodies of the shared `finish()`, R44 finalist and seat replay, R160 candidate construction, R173 alternative finishing and the R159 detector against the review base.

## Acceptance results

| Command | Exit | Result |
| --- | ---: | --- |
| `pnpm --filter @icm/auto-layout build` | 0 | Package compilation passed at the five step checkpoints. |
| `pnpm exec vitest run packages/auto-layout` | 0 | All 1,451 tests in 111 files passed at each of the five checkpoints. |
| `pnpm build` | 0 | Workspace build passed, including the editor and headless bundle. |
| `pnpm typecheck` | 0 | Workspace typecheck passed. |
| `pnpm lint && pnpm format:check` | 0 | Oxlint reported 0 errors and 4,557 warnings. Prettier passed. |
| `pnpm deadcode` | 0 | Both development and production Knip checks passed. |
| `pnpm docs:check` | 0 | Validated local Markdown links in 74 files. |
| `pnpm test` | 0 | 10,475 passed and 7 skipped. The suite used the local PostgreSQL test database. |
| `pnpm test:slow` | 1 | 44 passed. The sole failure was the T223 LTC3452 fixture at 12 crossings against a ceiling of 11. The fd-two-stage symmetry and extended_18 and extended_23 editor fixtures passed. |
| `git diff --check` | 0 | No output. |

Corpus commands ran against the round 4 build. The following table records their exit codes.

```bash
node --max-old-space-size=8192 scripts/auto-layout-eval.mjs tmp/t225/inputs/sample-drawing --jobs 8 --out tmp/t225/after/sample-drawing
node --max-old-space-size=8192 scripts/auto-layout-eval.mjs tmp/t225/inputs/sample-netlist --presentation netlist --reference tmp/t225/inputs/sample-drawing --jobs 8 --out tmp/t225/after/sample-netlist
node --max-old-space-size=8192 scripts/auto-layout-eval.mjs tmp/t225/inputs/heldout-drawing --jobs 8 --out tmp/t225/after/heldout-drawing
node --max-old-space-size=8192 scripts/auto-layout-eval.mjs tmp/t225/inputs/heldout-netlist --presentation netlist --reference tmp/t225/inputs/heldout-drawing --jobs 8 --out tmp/t225/after/heldout-netlist
```

## Investigation results

Paired every case by ID and checked each plan hash, status, missing connection count, floating pin count and introduced wiring defect count. All 728 kept their T224 status at `0b6d1450`, and 727 kept the same plan hash.

| Corpus | Eval exit | Cases | Completed / refused / threw | Status changes | Changed hashes | Before better / tie / after better | Defect increases | T224 planning (s) | Round 4 planning (s) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| sample-drawing | 1 | 200 | 193 / 7 / 0 | 0 | 0 | 0 / 0 / 0 | 0 | 1,201.735 | 1,282.488 |
| sample-netlist | 0 | 167 | 167 / 0 / 0 | 0 | 0 | 0 / 0 / 0 | 0 | 1,515.504 | 1,598.801 |
| heldout-drawing | 0 | 200 | 198 / 2 / 0 | 0 | 0 | 0 / 0 / 0 | 0 | 605.006 | 625.157 |
| heldout-netlist | 0 | 161 | 161 / 0 / 0 | 0 | 1 | 0 / 0 / 1 | 0 | 805.543 | 831.447 |
| **Total** | | **728** | **719 / 9 / 0** | **0** | **1** | **0 / 0 / 1** | **0** | **4,127.787** | **4,337.893** |

Verdict columns count changed hashes, using the T224 baseline as the default and round 4 as the trial for the ablation script’s `verdict()`. Planning times sum the per-case `milliseconds` values. The four default-quality runs used eight workers apiece and ran one corpus at a time.

The sample-drawing evaluator exited 1 for `sk29mm2ky6`. Its introduced dangling wiring, status and plan hash match the baseline. All four evaluators wrote complete reports under `tmp/t225/after/`. The comparison results are in `tmp/t225/round4/comparison.jsonl`.

### Changed case

| Corpus | Case | T224 hash (prefix) | Round 4 hash (prefix) | T224 verdict | Crossings | Bends | Wire length |
| --- | --- | --- | --- | --- | ---: | ---: | ---: |
| heldout-netlist | `3cr8ap2k4c` | `dedf67758409` | `dcf085cf6b6f` | ablated better | 3 → 2 | 10 → 8 | 2,220 → 2,000 |

On this input the unmodified T224 planner reproduced the baseline hash with its default settings. Disabling only R156 reproduced the round 4 hash. Both runs completed. Their reports are in `tmp/t225/round4/t224-default/` and `tmp/t225/round4/t224-ablated/`.

## Deviations and open questions

The plan expected zero changed hashes. The one changed held-out netlist improved under the specified verdict. The sample and held-out quality thresholds passed, and no case gained missing connections, floating pins or introduced wiring defects. The slow-suite failure and sample-drawing flag match their documented baselines.
