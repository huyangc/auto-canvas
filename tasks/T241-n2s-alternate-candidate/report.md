# T241 report — round 1

## Summary

The editable bridge tries the other saved candidate when the selected layout fails native planning or verification and time remains. The winning candidate supplies the native plan, project, SVG, validation, metrics and adapter report. The first refusal and its electrical diagnostic, when available, are retained if neither candidate passes.

## Steps

| Step | Status | Notes |
| --- | --- | --- |
| 1. Trace refusal and persistence | Done | Checked the native planning and worker boundaries, the sidecar writer and all 59 T239 replay controls. |
| 2. Retry the alternate | Done | Both attempts use the same plan builder and apply worker. The retry stages its files separately and uses the remaining total budget, including the existing one-second publication reserve and 60-second native worker cap. |
| 3. Test publication and refusal | Done | Three slow RC fixture cases displace a device from its expected pins. They cover a complete alternate, a draft alternate and two distinct native failures. The last case checks the caller's error against the original worker log, the adapter message and the absence of public drawings. |
| 4. Run the full gallery | Done | Compared all 661 IDs with T239 and checked the project and SVG bytes for every previously published drawing. |

## Review findings addressed

Round 1 had no prior review findings.

## Acceptance results

```text
pnpm vitest run packages/netlist2schematic-bridge
→ 0. 11 files, 85 tests passed.

AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python" pnpm vitest run --config vitest.config.ts --mode slow --project slow --maxWorkers=1 packages/netlist2schematic-bridge
→ 0. 2 files, 15 tests passed. The initial sandboxed run passed 14 and failed the SIGTERM test with “spawnSync ps EPERM”. The rerun had permission to inspect the worker process group.

pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck
→ 0. Formatting passed, 74 Markdown files checked, lint reported 0 errors, both Knip checks and TypeScript passed.

AUTO_CANVAS_TEST_DATABASE_URL=postgresql:///auto_canvas_test_3 pnpm test:local
→ 0. 931 files passed, 2 skipped. 10,638 tests passed, 7 skipped. Ran alone between gallery runs.

export AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python"
gallery=(--input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json)
pnpm n2s:corpus --result-policy editable --layout-budget adaptive "${gallery[@]}" --out-dir tmp/t241-after
→ 0. Processed 661, skipped 0 in 365.24 seconds.
```

## Investigation results

The supervisor chooses a wire after the editable sidecar exits. Native refusal can occur synchronously in `buildNativePlan`, or when the native worker exits after an apply or verification failure. The worker calls `applyNativePlan`, which checks the edited project, electrical equivalence, reopened pin geometry, serialization round trip, routing audit, visible routing and supplies. The supervisor verifies the input hash, staged engine files and shared deadline before publishing. [Supervisor](../../packages/netlist2schematic-bridge/src/run.ts) · [Apply worker](../../packages/netlist2schematic-bridge/src/apply-worker.ts) · [Native checks](../../packages/netlist2schematic-bridge/src/apply.ts)

The sidecar atomically saves the best payload reached for each of candidates 2 and 3. A candidate can finish without a usable checkpoint. The T239 replay contained 59 selected records and 56 alternate records. The baseline cohort comprised 11 native-plan refusals, 47 apply/verify refusals and one published draft. Only one payload existed for `3kdhdapd4a`, `69ksgcs72g` and `xtmvvp3efx`. Existing sidecar persistence was sufficient. [Sidecar writer](../../packages/netlist2schematic-bridge/python/engine_runner.py)

### Full gallery comparison

Compared `tmp/t239-baseline/results.jsonl` and `tmp/t241-after/results.jsonl` by gallery ID. Both use editable results, adaptive budgeting, 300 seconds per drawing, 2,000 iterations and three workers. Times below are the per-case adapter `seconds` over all 661 cases. The final gallery ran alone.

| Measure | T239 | T241 | Change |
| --- | ---: | ---: | ---: |
| Complete | 328 | 333 | +5 |
| Editable draft | 1 | 3 | +2 |
| Refused | 332 | 325 | −7 |
| Median seconds | 0.952340 | 0.986562 | +0.034222 |
| Maximum seconds | 183.041571 | 205.204127 | +22.162556 |

| Previously refused ID | Baseline refusal | Final run, engine selection → publication | Published result |
| --- | --- | --- | --- |
| `95z435k8zx` | Routing audit | 3 → 2 | Complete |
| `esqdqvs3g7` | Routing audit | 3 → 2 | Complete |
| `m9knq7tpsz` | Electrical equivalence | 3 → 2 | Complete |
| `q44rkdkb5b` | Routing audit | 2 → 3 | Complete |
| `sbdmdbt4wt` | Routing audit | 3 → 2 | Complete |
| `hpfcqs6cjr` | Routing audit | 2 → 3 | Draft, 10 remaining connections |
| `4fb59zv76m` | Electrical equivalence | 3 → 3 | Draft on the first attempt, 32 remaining connections |

All 328 baseline-complete cases remained complete. Direct binary comparison matched all 328 project files and all 328 SVGs. The original draft `ajwgak3wbv` also matched both files and retained seven remaining connections. Candidate IDs and reported metrics matched for all 329 previously published drawings. The other 325 refusals retained their stage, exact message and any native validation diagnostic.

The slowest case in both runs was `4fb59zv76m`. The final run spent 204.029079 seconds in the engine and 0.805832 seconds in its single native verification. Its sidecar selected candidate 3 directly. A separate replay of its two saved T239 payloads through the final bridge reproduced candidate 2's electrical refusal and published candidate 3 as a verified draft (28 remaining connections). This distinguishes the six live retries that recovered a drawing from the scheduling change on the seventh case.

## Deviations and open questions

The plan describes 59 native refusals. The staged replay contains 58 refusals and one draft control. The first full gallery run also produced 333 complete drawings, 3 drafts and 325 refusals. Its median was 1.180724 seconds and its maximum was 208.851830 seconds while focused checks shared the machine. The comparison above uses the isolated run of the final build.
