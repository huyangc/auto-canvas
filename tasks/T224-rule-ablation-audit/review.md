# T224 review

## Dispatch — task round 1

Codex round 1 (`CODEX_MODEL=gpt-6.2-astra`), dispatched 2026-12-03 on
`task/T224-rule-ablation-audit` at `962461b0`. The owner staged the inputs and
is generating the base reports in `tmp/t224/base-default/{drawing,netlist}/`.
If they are not complete when you need them, wait for `report.json` to
appear; do not regenerate them.

Sampling (answer to the round-1 question): seed `1`. In each size band of
`gallery/by-size`, files are sorted by `sha256("t224:1:" + filename)` and the
first n are taken (0-4: 50, 5-10: 117, 11-20: 19, 21-plus: 14). The planner
search seed is the evaluator default (`--seed 1`).

## Round 1 — stopped by the owner; plan revised (task round 2 next)

The owner judged the full leave-one-out run (62 units × 2 modes, about 8 h) too
slow. Claude stopped Codex round 1 after the switches and the trace were in
place and before the orchestrator existed. The uncommitted diff (24 files, about
190 lines, plus `rule-trace.ts`) is kept; round 2 continues on it.

Evidence that Claude reran after stopping (`pnpm --filter @icm/auto-layout build`,
then the step-acceptance eval commands into `tmp/t224/check-default/`):
- drawing 200/200 and netlist 167/167 have the same `planHash` and status as
  `tmp/t224/base-default/` (default output is byte-identical);
- each case in both reports has a `ruleTrace`.

Plan change: step 5 now uses trace-pruned ablation (a/b/c in plan.md).
Everything else stands.

| # | Severity | Where | Finding | Expected fix |
| --- | --- | --- | --- | --- |
| 1 | must-fix | `scripts/auto-layout-ablation.mjs` | Not written yet | Implement revised step 5, then steps 6–7 |
| 2 | must-fix | `rule-trace.ts` `retainedRule` | Adoption is attributed by edit object identity; re-planned or copied edits can lose provenance, so `adopted: 0` may be a miss | Step 5b's grouped check catches misses; report the miss count per unit; do not treat `adopted: 0` as inert without 5b |
| 3 | note | `rule-trace.ts` | Units with `adopted: null` (R44, R66, R72, R150, R151, R169, R180-channels) | Leave-one-out on every case where they ran (step 5c) |
| 4 | note | report | 11 drawing and 5 netlist units are never eligible in the sample (e.g. R170*, R178*, R180* on drawing input; R67-optimize in both) | Report them as "not exercised by the sample", separately from inert |

## Round 2 — stopped by Claude (bisection did not converge); task round 3 next

Codex round 2 implemented the orchestrator, tests and docs, and ran the audit.
The first 2,923 case-runs and all the leave-one-out runs for adopted and
unknown units finished. 328 of the 367 per-case grouped checks changed the
hash (the planner's losing candidates still change the output, probably
through shared search budget and state, plus at least 3 attribution misses).
Recursive bisection of those groups did not converge: in the last 30 minutes
800 runs finished and the queue only fell from 1,367 to 1,289. Claude stopped
the round and the runner at 6,563 saved results. The uncommitted diff and
every checkpoint under `tmp/t224/runs/` are kept.

Round 3 model: `gpt-6.2-sol` (specified finishing work).

| # | Severity | Where | Finding | Expected fix |
| --- | --- | --- | --- | --- |
| 1 | must-fix | `scripts/auto-layout-ablation.mjs` `run`/`schedule` | Unbounded recursive bisection | Add a `--resolve cached` mode (make it the default): a bisection child is followed only when its `result.json` already exists. A changed group whose children are not all cached is recorded as **unresolved** for that case; list its units in the summary. Do not start any new grouped/bisection runs. |
| 2 | must-fix | same | Zero-adoption units need a bounded direct measurement | For every unit with `eligible > 0` whose leave-one-out set from round 2 covers fewer than 30 of its eligible cases in a mode, add single-unit runs on a seeded sample (seed 1, sha256 ranking as for the corpus sample) of its eligible cases until it has 30 or all of them. Reuse every existing singleton checkpoint. Print the planned count first; the expected total is ≤ 1,500 runs. |
| 3 | must-fix | summary/report | Classification must say what it rests on | Per unit × mode × split, report: cases measured by leave-one-out, changed, verdict counts, and the coverage fraction (measured / eligible). Classify from leave-one-out measurements only, and mark a unit `insufficient` when fewer than 10 eligible cases were measured. Keep the grouped-check statistics (39 unchanged / 328 changed, misses, interactions, unresolved) as a separate section that explains why `adopted: 0` is not evidence of no effect. |
| 4 | must-fix | `report.md` | Round heading and results | Title "round 3"; fill in step 6 with the final summary table (unit, mode, split, eligible, measured, changed, default better / ablated better / tie, classification) and wall time; no drawings. |
| 5 | note | acceptance | Previously passing commands | Rerun the full acceptance list after the script changes; the slow-suite LTC3452 failure must remain the only failure. |

## Round 3 — accepted

Reviewed: the uncommitted diff against `0709fc0f` on `task/T224-rule-ablation-audit`
after Codex round 3 (`gpt-6.2-sol`, exit 0), with acceptance rerun by Claude.

- Scope: all changed paths are owned; plan.md unchanged; no dependency change.
- Default path: the two new early returns (`repairBlockers` without an R14
  diagnostic, `preferPowerFlow` with differential branches) reach the same
  result as the base code. All other gates only act when `ablate` names the
  unit.
- Trace limits are documented: `adopted` is a lower bound (102 isolated
  misses); classifications rest on leave-one-out measurements only.

| # | Severity | Where | Finding | Expected fix |
| --- | --- | --- | --- | --- |
| 1 | note | verdict | The lexicographic verdict (defects, crossings, bends, aspect, area) ignores symmetry, signal direction and rail symbols. Units such as R165 (netlist rail presentation) look "mixed" for that reason | Keep it as a known limit in the PR; a better readability judge is follow-up work |
| 2 | note | classification | With samples of 30 per unit, `inert` (< 1% changed) is rarely reachable, so many near-inert units read `mixed` | Read the changed counts, not only the class; the PR gives a roll-up |

Acceptance rerun:

```text
pnpm build → 0
pnpm typecheck → 0
pnpm lint && pnpm format:check && pnpm deadcode && pnpm docs:check → 0
pnpm exec vitest run packages/auto-layout scripts/auto-layout-ablation.test.mjs → 0 (112 files, 1468 tests)
git diff --check → 0
pnpm test:slow → 1: 44/45 passed; only failure is held-out ltc3452 crossing ceiling, recorded on base in T223's report
default eval, drawing → exit 1 (same refused/dangling-wire cases as base); 200/200 planHash+status equal to base, 0 threw
default eval, netlist → exit 0; 167/167 planHash+status equal to base, 0 threw
```

## Round 4 — changes requested (codex PR review round 1 on #210, head b76e7a9c)

Claude verified all three findings against the code. Round 4 model: `gpt-6.2-sol`.

| # | Severity | Where | Finding | Expected fix |
| --- | --- | --- | --- | --- |
| 1 | must-fix | `scripts/auto-layout-ablation.mjs:19` `compact` and the verdict | Visible wiring defects introduced by layout (`integrity.introduced`: `danglingWires`, `unconnectedPins`, `touchingNotConnected`) are dropped, so on `sk29mm2ky6` disabling R176 removes two dangling wires but loses on bends | Keep the introduced-defect counts in the compact measurement and add them to the first (defect) priority, together with missing connections and floating pins, in both the verdict and the Pareto comparison. Add a synthetic test where fewer introduced dangling wires beat fewer bends. Update plan-consistent wording in the spec/report. |
| 2 | must-fix | `packages/auto-layout/src/auto-layout.ts:~3309` `finishFinalist` / `finish` | With R44 disabled, `alternative = selected.run` still reaches `finish()`, whose R14 path can `repair(alternative, …, false, …)` and select the no-trunk replan | Represent "no alternative" explicitly on that path and finish only the incumbent (no `repair` / compact / cross-coupled of an alternative). Default path stays byte-identical. Add a unit test that R44 ablation does not call the alternative path (or yields the incumbent-only result) on a fixture with an R14 diagnostic, if one exists; otherwise document why not. |
| 3 | must-fix | `scripts/auto-layout-ablation.mjs:79` `readCheckpoint` | Checkpoints are not keyed to the planner/evaluator build, so a fix on an ablated path silently reuses old trials | Store a run-configuration key in each checkpoint: sha256 of the built `packages/auto-layout/dist/**` and `scripts/auto-layout-eval.mjs` plus the ablation script's measurement version. A mismatching checkpoint is not reused (rerun it); grouped evidence from earlier builds is reported as historical in its own section, not mixed into current results. |
| 4 | must-fix | audit results | Results must reflect the fixed code | After 1–3, rerun the leave-one-out audit (all singles; no new grouped runs) and regenerate `tmp/t224/summary.*`, `index.html` and the report tables. Expected about 4,200 single runs, ~1.6 h at `--jobs 8`. Re-verify default byte-identity on all 367 inputs. |
| 5 | must-fix | acceptance | — | Rerun the full acceptance list. |

## Round 5 — continue round 4 (stopped by Claude before the audit rerun)

Round 4 (`gpt-6.2-sol`) implemented findings 1–3 of round 4, still uncommitted.
Codex PR review round 2 ran on the local head `8223bfd3` plus the working tree
and raised four more P2 findings. Claude verified them and stopped round 4
before the 1.6 h audit rerun, so that the rerun happens once, on the final
code. Round 5 continues on the uncommitted diff (`gpt-6.2-sol`).

| # | Severity | Where | Finding | Expected fix |
| --- | --- | --- | --- | --- |
| 1 | must-fix | `packages/auto-layout/src/auto-layout.ts` `finishPlacement` (~2709) | Seat trials still call `routeSeat(false)` and pass that alternative to `finish` when R44 is disabled | Gate the seat-trial alternative with the same R44 check and pass `undefined` when it is off; default path byte-identical |
| 2 | must-fix | `scripts/auto-layout-ablation.mjs` `sampleCases` (~168) | `check-default` reports are accepted after comparing only plan hashes/status with the staged base, so traces and measured defects may come from another build | Stamp default reports with the same configuration key as the singleton trials and require a match before using their traces and measurements; keep the separate base identity check |
| 3 | must-fix | `scripts/auto-layout-ablation.mjs` configuration key (~36) | The fingerprint omits the evaluator's measurement helpers (e.g. `scripts/visible-integrity.mjs`, `scripts/lib/**` imported by the evaluator) | Include every local module the evaluator imports (transitively under `scripts/`) in the key |
| 4 | must-fix | results | Report tables still show the round-3 verdicts | Do the round-4 item 4 rerun now: regenerate the default reports with the stamped key, rerun all singleton trials, regenerate `tmp/t224/summary.*`, `index.html` and the report tables; re-verify default byte-identity on all 367 inputs |
| 5 | must-fix | acceptance | — | Rerun the full acceptance list |

## Round 5 — accepted

Codex round 5 (`gpt-6.2-sol`, exit 0) fixed all round-4/5 findings. It reran
the default reports and all 4,192 singleton trials (0 exceptions) under the new
configuration key, and regenerated the summary and report.

- Small fix by Claude: `pnpm deadcode` failed on `planAutoLayoutWithLlm`
  (unused in production). It passed on the base and on round 3; the round-4
  `auto-layout-ablation.mjs` rewrite introduced it (found by reverting files one
  at a time). Tagged the declaration in `llm-layout.ts` `@internal` with the
  reason its index re-export already gives. This one comment changes the built
  dist, so the stored audit checkpoints carry the previous configuration key
  and a resumed run will recompute them. The measurements are unaffected
  (comment only).
- Default path: R44 gating now passes `undefined` alternatives only when R44 is
  ablated; `runRule` returns true otherwise.

Acceptance rerun by Claude:

```text
pnpm build → 0; pnpm typecheck → 0
pnpm lint && pnpm format:check && pnpm deadcode && pnpm docs:check → 0
pnpm exec vitest run packages/auto-layout scripts/auto-layout-ablation.test.mjs → 0 (1475 tests)
git diff --check → 0
pnpm test:slow → 1: 44/45; only held-out ltc3452 crossing ceiling (base failure)
default eval drawing → 200/200 planHash+status equal to base, 0 threw (exit 1 as base)
default eval netlist → 167/167 equal, 0 threw (exit 0)
```
