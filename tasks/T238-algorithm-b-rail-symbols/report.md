# T238 report — round 2

## Summary

Algorithm B runs the plain layout directly when a Cell has less than 24 seconds of layout time left. The worker releases the temporary rail-symbol Project after each attempt and clears a refused attempt's output before retrying. The server reserves space for one temporary copy and the worker checks its size before writing.

## Steps

| Step | Status | Notes |
| --- | --- | --- |
| 1. Request | Done | The editor's 8 MiB check still measures the submitted body. The server computes a private copy allowance from the validated request. |
| 2. Worker | Done | Short-budget Cells skip symbol preparation. A verified symbol layout returns the presentation edits and layout edits in one transaction. A refused attempt releases its files before the plain retry. |
| 3. Measurement | Done | Replayed the 25-Cell RC job in both modes and the same 68 paired inputs used in round 1. See the measurements below. |
| 4. Tests | Done | Added admission checks at the byte boundary, short-budget coverage, successful and refused cleanup checks, and a plain retry with an undersized copy allowance. |
| 5. Specs | Done | Updated the editor's engine selection contract and the server's time and disk reservation formulas. |

## Review findings addressed

1. **Plain retry lost time in many-Cell jobs.** The worker checks the Cell's budget after withholding the verification reserve. If less than 24 seconds remain, it skips the symbol pre-pass and uses the plain layout budget. The resolver is created on the first Cell that can afford presentation. The worker checks the budget again after preparing symbol edits. A skipped attempt reports `AUTO_LAYOUT_NETLIST_PRESENTATION_DROPPED` and explains there was insufficient time. The limit applies per Cell, so later Cells can use symbols when earlier Cells finish quickly.
2. **Temporary Projects and refused output exceeded the reservation.** The worker removes each temporary input after use. On refusal it also removes the attempt's whole output directory, including staged files, before starting the retry. It keeps the verified output of the successful attempt. The server reserves one additional allowance of three times the validated request's UTF-8 byte length. A client cannot set that allowance. The worker encodes the presented Project using the compact portable serializer and checks the actual bytes before writing. An oversized copy takes the plain fallback. The two-Cell admission test checks acceptance at the exact reservation and rejection one byte below it in both modes.

## Acceptance results

```text
pnpm vitest run apps/editor/src/features/auto-layout apps/server/src/netlist2schematic-jobs.test.ts packages/netlist2schematic-bridge → 0 (25 files, 214 tests passed)
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck → 0 (format passed, links in 74 files, lint 0 errors and 4567 warnings, both Knip runs and typecheck passed)
AUTO_CANVAS_TEST_DATABASE_URL=postgresql:///auto_canvas_test_2 pnpm test:local → 0 on isolated rerun (931 files passed, 2 skipped, 10,637 tests passed, 7 skipped)
pnpm --filter @icm/editor build → 0 (Vite chunk-size warning)
pnpm --filter @icm/server build → 0 (built accounts server)
AUTO_CANVAS_API_URL=http://127.0.0.1:4321 node tmp/measure/browser.mjs → 0 (5 routes, Ground and VDD visible, one Undo restored the imported Document)
AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python" pnpm vitest run --config vitest.config.ts --mode slow --project slow --maxWorkers=1 packages/netlist2schematic-bridge → 0 (2 files, 16 Python-backed tests passed)
```

Headless Chrome imported a SPICE RC subcircuit with node 0 and a VDD Cell Pin into the built accounts editor on lane 2. The Algorithm B request carried `presentation: "netlist"`. Both rail symbols were visible on the canvas, five routes were applied, and a single Undo restored the original Document except for its revision.

## Investigation results

### Time threshold

The probe in `tmp/measure/round2-calibration/probe.mjs` ran the production adaptive editable adapter on the first Document of a Project containing 25 copies of the imported RC Cell. It used the same interpreter, Project and Document ID for both inputs. Each attempt wrote to a fresh directory.

| Budget per attempt | Original RC | RC with rail symbols |
| ---: | --- | --- |
| 5.40 s | Refused | Refused |
| 10.38 s | Refused | Refused |
| 10.80 s | Complete | Complete |
| 12.00 s | Complete | Complete |

The budget includes snapshot creation, candidate search and finishing reserves. The 10.38-second plain attempt reported a candidate time-budget failure. Rounding the observed passing budget up to 12 seconds per attempt gives a 24-second threshold for the existing half-budget split. The plain retry still receives all time remaining until the Cell deadline.

### Disk reservation and transaction verification

The largest compact presented Project in the 68-Cell corpus was 2.38 times its validated request size. The server reserves three times the request size for the extra copy once per job. The worker's size check covers Projects whose symbol definitions expand further. Round-2 tests exercised a forced adapter refusal and a copy that exceeded its allowance. Both paths completed the plain RC layout, returned the warning, and released the unused staging directory and input.

A separate ten-Cell RC run padded the SPICE source with a comment to produce a 1,105,924-byte worker request. All ten Cells completed. Directory sampling every 80 ms observed at most one presented Project file, up to 1,101,513 bytes against its 3,317,688-byte allowance. The sampled peak for all job files was 31,825,095 bytes against the server's 229,345,216-byte total reservation on this checkout. Zero presented inputs remained at completion. The samples are observations, while the size gate enforces the individual copy allowance before every write. The driver and result are in `tmp/measure/round2-calibration/disk.py` and `tmp/measure/round2-disk/disk-measurement.json`.

On success, the native plan hash is checked against the bytes used for that attempt. The worker prepends the R165 edits to the verified native layout edits, checks the shared transaction size, and replays the complete transaction against the original browser Document. The slow suite covered that replay and the successful plain retry after a forced symbol refusal.

### Reviewer's 25-Cell RC job

Each mode ran once in a fresh worker on the same 25 netlist-only copies of `native-rc-filters`, with distinct Document IDs and netlist Cell names. The worker shared its ordinary 300-second job deadline among the remaining Cells.

| Mode | Complete | Editable draft | Refused | Skipped for time | Plain retries | Median seconds/Cell | Maximum seconds/Cell |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Plain | 25 | 0 | 0 | 0 | 0 | 1.172 | 1.322 |
| Netlist presentation | 25 | 0 | 0 | 15 | 0 | 1.206 | 1.339 |

The first Cell received 10.789 seconds for the baseline and 10.791 seconds for the direct plain layout with presentation requested. The first 15 Cells reported the time warning. The last ten retained rail edits. The raw results and per-attempt budgets are in `tmp/measure/round2-final-rc25/{plain,symbols}/`.

### Paired single-Cell web jobs

The final worker ran each of the round-1 inputs from `tmp/measure/data/` in a fresh process per mode with Python 3.13 and networkx 3.7. The eight repository inputs are every single-populated-Cell import from the 15 entry netlists. The 60 gallery inputs are the same reproducible SHA-256-ranked sample, exported to SPICE and re-imported. Every input has an import reference and zero routes. Up to four pairs ran concurrently, alternating mode order. Timings are worker-reported elapsed time per Cell, including retries. Retry counts use the retry diagnostic message because the temporary copy is removed.

| Inputs | Mode | Complete | Editable draft | Refused | Plain retries | Median seconds/Cell | Maximum seconds/Cell |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Repository (8) | Plain | 6 | 0 | 2 | 0 | 1.499 | 19.182 |
| Repository (8) | Netlist presentation | 6 | 0 | 2 | 2 | 1.482 | 20.268 |
| Gallery (60) | Plain | 50 | 0 | 10 | 0 | 1.704 | 97.820 |
| Gallery (60) | Netlist presentation | 50 | 0 | 10 | 8 | 1.712 | 53.799 |
| All (68) | Plain | 56 | 0 | 12 | 0 | 1.645 | 97.820 |
| All (68) | Netlist presentation | 56 | 0 | 12 | 10 | 1.637 | 53.799 |

All 56 baseline completions completed with presentation. The same 12 inputs were refused in both modes. Of the 68 presentation requests, 51 retained rail edits, seven produced no R165 edits, and ten retried plain. All ten retries were baseline refusals. The presentation-to-plain median time ratio was 0.995×. After all 136 jobs, the directories contained zero temporary presented inputs and zero refused presented output directories. Raw rows are in `tmp/measure/round2-final/rows.jsonl`. The final run and summary drivers are in `tmp/measure/round2-calibration/`.

## Deviations and open questions

The 24-second threshold is an empirical scheduling guard. The paired runs establish the outcomes for these circuits and this machine. The 12 existing single-Cell refusals remain part of the T239 coverage work.

The first full-suite run, concurrent with other checks, reported a session-revocation assertion and an unhandled rejection in an editor file-command test. An isolated rerun of the entire suite passed. During test development, typecheck caught an explicitly undefined optional field, and the slow suite caught duplicate netlist names in the new 25-Cell fixture. Both fixture issues were corrected and the checks rerun.
