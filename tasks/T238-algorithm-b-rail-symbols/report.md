# T238 report — round 3

## Summary

Algorithm B retries an editable rail-symbol draft on the original Cell when layout time remains. A verified complete retry replaces the draft and reports that the symbols were dropped. A refused or incomplete retry leaves the verified draft, its symbols and its diagnostics intact.

## Steps

| Step | Status | Notes |
| --- | --- | --- |
| 1. Request | Done | The editor and server retain the round-2 request contract. Admission accounts for a plain retry overlapping a saved draft. |
| 2. Worker | Done | The worker selects the verified result and removes the unused attempt's output before advancing to the next Cell. |
| 3. Measurement | Done | Replayed the 68 paired netlist-only inputs and the four-Cell job with the gallery Cell first. |
| 4. Tests | Done | Added three Python-backed cases for a forced rail draft. The server admission test covers the temporary input and overlapping output peaks. |
| 5. Specs | Done | Updated the editor and server specifications with draft selection and the disk reservation formula. |

## Review findings addressed

The previous worker treated every verified rail result as final. On the four-Cell input at `d7777b4d`, the first Cell returned a draft with two joins left. The worker now tries plain layout when the first result is a draft and the Cell deadline allows another attempt. The native adapter's verification and the browser's atomic replay finish before the worker selects either result.

A forced RC checkpoint exercises all three plain outcomes through the web worker. A complete retry returns its own edits and the `AUTO_LAYOUT_NETLIST_PRESENTATION_DROPPED` warning. An incomplete or refused retry returns the rail edits and the original draft warning. Each test checks the retained browser artifact against the returned result and checks deletion of the unused directory and temporary Project.

## Acceptance results

```text
pnpm vitest run apps/editor/src/features/auto-layout apps/server/src/netlist2schematic-jobs.test.ts packages/netlist2schematic-bridge → 0 (25 files, 215 tests passed)
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck → 0 (format passed, links in 74 files, lint 0 errors and 4567 warnings, both Knip passes and typecheck completed)
AUTO_CANVAS_TEST_DATABASE_URL=postgresql:///auto_canvas_test_2 pnpm test:local → 0 (931 files passed, 2 skipped, 10,638 tests passed, 7 skipped)
pnpm --filter @icm/netlist2schematic-bridge build → 0
pnpm --filter @icm/editor build → 0 (Vite chunk-size warning)
pnpm --filter @icm/server build → 0
AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python" pnpm vitest run --config vitest.config.ts --mode slow --project slow --maxWorkers=1 packages/netlist2schematic-bridge → 0 in isolation (2 files, 19 Python-backed tests passed)
AUTO_CANVAS_API_URL=http://127.0.0.1:4321 node tmp/measure/browser.mjs → 0 (five routes, visible vdd-port and ground, single Undo restored the imported Document)
```

Headless Chrome ran against the built accounts server on lane 2 with Algorithm B selected. The browser imported an RC subcircuit with a VDD Cell Pin and node 0. It verified both visible symbols after Auto Layout and compared the Document after Undo to the imported original, allowing its revision to advance.

## Investigation results

### Paired netlist-only web jobs

Each of the eight single-Cell repository imports and the same 60 sampled gallery imports from rounds 1 and 2 ran in a fresh web worker in both modes. Each input has an import reference and zero routes. The measurements use worker-reported per-Cell wall time, including retries. Up to four pairs ran concurrently, alternating mode order. The driver recorded retry diagnostics and sampled worker progress to detect a retry that kept the presented draft.

| Inputs | Mode | Complete | Editable draft | Refused | Plain retries | Median s/Cell | Max s/Cell |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Repository (8) | Plain | 6 | 0 | 2 | 0 | 1.680 | 22.265 |
| Repository (8) | Rail symbols | 6 | 0 | 2 | 2 | 1.649 | 23.648 |
| Gallery (60) | Plain | 50 | 0 | 10 | 0 | 2.040 | 99.360 |
| Gallery (60) | Rail symbols | 50 | 0 | 10 | 8 | 2.095 | 55.812 |
| All (68) | Plain | 56 | 0 | 12 | 0 | 2.010 | 99.360 |
| All (68) | Rail symbols | 56 | 0 | 12 | 10 | 2.057 | 55.812 |

All 56 baseline completions completed again. The same 12 Cells were refused. The median time ratio was 1.024×. Of the 68 presentation runs, 51 kept symbol layouts, seven had no rail edits and ten retried plain. No temporary presented inputs or unused attempt directories remained. Raw rows are in `tmp/measure/round3/rows.jsonl`.

### Reviewer's four-Cell job

Both modes used the same imported `q44rkdkb5b` gallery Document followed by three distinct imported RC Cells. The web worker used its ordinary shared 300-second deadline. The isolated comparison produced these results.

| Mode | Complete | Editable draft | Refused | Plain retries | Median s/Cell | Max s/Cell |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Plain | 4 | 0 | 0 | 0 | 1.108 | 29.319 |
| Rail symbols | 4 | 0 | 0 | 1 | 1.150 | 45.505 |

The first rail attempt received 33.71 seconds and returned a verified draft with four joins remaining. Its plain retry received the remaining 44.17 seconds and completed. Only that Cell reported the dropped-symbol warning. The job kept the plain output for Cell 1 and the presented outputs for Cells 2–4. The attempt budgets and results are in `tmp/measure/round3/isolated.log`.

In a separate run overlapping the corpus and other validation, the first Cell's plain baseline completed in 33.182 seconds. With presentation enabled the retry did not complete and the worker returned its verified rail draft after 55.819 seconds, with six joins remaining and only the draft warning. The three RC Cells completed in both modes. The worker's remaining-time policy preserves the draft in this case. Raw results are in `tmp/measure/round3/four-{plain,symbols}/`.

### Budgets, verification and storage

The existing 24-second threshold comes from the round-2 RC calibration. Each side of the half-budget split gets a nominal 12 seconds at the threshold. The first attempt gets at most half of the remaining Cell layout budget, and the plain retry uses the time left until the same deadline. The browser verifier prepends the rail edits for a presented result, enforces the transaction size limit and replays the combined transaction against the original Document. Each candidate carries its own verified edits and diagnostics.

The temporary presented Project is removed before the plain retry begins. At peak the worker needs either that temporary input or one additional attempt's outputs alongside a verified draft. Admission adds the larger of those two allowances once per rail-symbol job. One attempt's output allowance is twice the worker request size plus the per-Document staging allowance. The two-Cell admission test checks acceptance at the exact capacity and rejection one byte below it for plain jobs and for both possible rail-job peaks.

## Deviations and open questions

The 12 existing single-Cell refusals remain within T239's coverage work. Time-limited candidate searches can produce different drafts under load.

The first slow-suite run overlapped static and focused checks. The existing 25-Cell short-budget RC assertion expected a complete result and received an editable draft (18 of 19 tests passed). An isolated rerun of the full slow bridge suite passed all 19 tests with the same assertions and budget.
