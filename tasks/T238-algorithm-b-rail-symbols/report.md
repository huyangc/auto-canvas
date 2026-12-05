# T238 report — round 1

## Summary

Algorithm B now applies R165 Ground and VDD Cell Pin edits together with the verified layout. If the presented layout is refused, the worker retries the original Cell in the same job and returns a warning. Across 68 paired inputs, all 56 baseline completions still completed. One browser Undo restored the original imported Cell, including its ports and empty route list.

## Steps

| Step | Status | Notes |
| --- | --- | --- |
| 1 | done | The editor sends the optional presentation flag through the serializer used for the 8 MiB preflight. The server validates the value and writes it to the worker request. |
| 2 | done | The worker calls the shared R165 implementation, verifies the combined transaction, and retries plain on refusal. Each attempt has its own output directory and shares the Cell deadline. |
| 3 | done | Compared every single-Cell netlist import and 60 randomly selected, convertible gallery cases. Counts and timing appear below. |
| 4 | done | Added coverage for request validation, the exact byte limit, ordered presentation edits, and recovery from a forced refusal. |
| 5 | done | Updated the engine selection and server job contracts. |

## Review findings addressed

Round 1 had no review findings.

## Acceptance results

All acceptance commands and the browser check passed.

```text
pnpm vitest run apps/editor/src/features/auto-layout apps/server/src/netlist2schematic-jobs.test.ts packages/netlist2schematic-bridge → 0 (25 files, 213 tests passed)
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck → 0 (format passed, links in 74 files, lint 0 errors and 4567 warnings, both Knip passes, TypeScript passed)
AUTO_CANVAS_TEST_DATABASE_URL=postgresql:///auto_canvas_test_2 pnpm test:local → 0 (931 files passed, 2 skipped, 10,636 tests passed, 7 skipped)
AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python" pnpm vitest run --config vitest.config.ts --mode slow --project slow packages/netlist2schematic-bridge → 0 (2 files, all 14 Python-backed tests passed)
pnpm --filter @icm/editor build → 0 (Vite built the editor with its chunk-size warning)
pnpm --filter @icm/server build → 0 (built accounts server for the browser check)
AUTO_CANVAS_API_URL=http://127.0.0.1:4321 node tmp/measure/browser.mjs → 0
```

Headless Chrome imported a SPICE RC subcircuit with a VDD Cell Pin and node 0 into the built accounts editor on lane 2. With Algorithm B selected, import launched a job carrying `presentation: "netlist"`. The applied Cell had five routes, one Ground and one VDD supply symbol. Both symbols had visible canvas hit targets. After one Undo the exported Document matched the posted pre-layout Document except for its revision.

## Investigation results

### Paired web worker measurements

| Inputs | Mode | Complete | Editable draft | Refused | Plain retries | Median seconds/Cell | Maximum seconds/Cell |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Repository (8) | Plain | 6 | 0 | 2 | 0 | 1.468 | 17.919 |
| Repository (8) | Netlist presentation | 6 | 0 | 2 | 2 | 1.455 | 17.944 |
| Gallery (60) | Plain | 50 | 0 | 10 | 0 | 1.565 | 97.659 |
| Gallery (60) | Netlist presentation | 50 | 0 | 10 | 8 | 1.558 | 54.559 |
| All (68) | Plain | 56 | 0 | 12 | 0 | 1.555 | 97.659 |
| All (68) | Netlist presentation | 56 | 0 | 12 | 10 | 1.551 | 54.559 |

The paired outcome stayed the same for every Cell. Of the 68 presentation requests, 51 retained R165 edits, seven had no presentation edits, and ten retried plain. All ten retries were also baseline refusals. The forced-refusal regression exercised a successful plain retry on the imported RC fixture. The overall median ratio was 0.998×.

- Repository inputs covered all 15 SPICE, CDL and Spectre entry files, including local model includes. Eight imported as one populated Cell. They were `native-common-source`, `native-rc-filters`, `native-rlc-filter`, `paper3-clqc`, `rlc-broadband-50-to-200-match`, `rlc-rf-bandpass-100mhz`, `rnl-invalid-drawing` and `sky130-ota-5t-gain40-pm60-noise50uv-pvt`. Seven imported as multiple Cells. The .sim files are simulation controls.
- Gallery selection ranked filenames by SHA-256 of `T238:<filename>` and took the first 60 successful conversions from 75 draws. The existing `scripts/netlist-input.mjs` converter exported SPICE with global node 0 and re-imported using the editor import steps. Each measured Document had an import reference and zero routes.
- Each mode used a fresh real worker process per input, one requested Cell, the adaptive editable policy and Python 3.13 with networkx 3.7. Four pairs could run concurrently. The order of the two modes alternated between pairs. Times use the worker's per-Cell elapsed milliseconds, including any retry. The final 136 raw rows are in `tmp/measure/final/rows.jsonl`. The preparation, execution and summary drivers are in `tmp/measure/` in the worktree.

### Budget and verification

The worker keeps the existing equal share of the remaining 300-second job deadline per remaining Cell and its 10% verification reserve capped at 20 seconds. A presented attempt receives half of the remaining layout budget after preparation. The plain retry receives the time still available against that same deadline. A Cell with no presentation edits takes the ordinary single-attempt path.

The native source hash and plan revision refer to the presented project. Draft membership and supply verification use that input. The verification also checks that the presented revision follows the posted browser revision. The worker prepends the R165 edits to the native edits and marker seats, enforces the shared transaction edit limit, and executes the exact combined transaction against the original browser Document and revision. The existing instance, pin, routing, electrical equivalence and save/load checks then verify the result. The retry starts from the original project bytes and returns only its own edits.

## Deviations and open questions

The RC fixture already had an import reference and zero routes, so the worker test uses it directly. The forced-refusal case exercises the real adapter's nonempty-output-directory refusal on the presented attempt. It identifies R165 markers by instance ID because the plain native layout can create its own markers.

The initial sandboxed runs encountered denied process inspection and PostgreSQL access. The Python-backed suite passed with process inspection enabled and an isolated run for its one-second cancellation check. The full suite passed with the lane 2 database selected. Its proxy configuration test requires the default API URL, so the lane API override was scoped to the browser check.
