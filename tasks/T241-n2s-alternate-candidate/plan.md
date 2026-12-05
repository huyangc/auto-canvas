# T241 — Algorithm B: try the other saved candidate after a native refusal

- Branch: `task/T241-n2s-alternate-candidate`
- Base: `main` at `63a992ac`
- Status: approved. On 2026-12-05 the owner asked to start "the T239 fixes that only change the bridge": "T239 那几个只改桥接层的修复先做起来".
- Plan review: self-checked against the code and the T239 replay

## Goal

The engine often saves two candidate layouts. If the selected candidate fails the bridge's native checks, the bridge now tries the other saved candidate within the same time budget and publishes it if it passes every check. The native checks are: apply, electrical equivalence, pin geometry, round trip, routing audit, visible routing and supplies. A complete result is preferred to a draft. This is bridge-only.

- T239's replay recovered 5 complete drawings (`95z435k8zx`, `esqdqvs3g7`, `q44rkdkb5b`, `sbdmdbt4wt`, `m9knq7tpsz`) and 2 drafts (`hpfcqs6cjr`, `4fb59zv76m`) out of 59 native refusals.
- No drawing that completes today may change.

## Context

- **T239 report.** `tasks/T239-algorithm-b-coverage-causes/report.md`, section "Placement, native validation and overlap", bullet "A second candidate can avoid a native failure", and the "Native port leads overlap" row.
- **Replay data.** The replay used the already-computed payloads in each case's output directory. Its records, `selected.json` and `other.json` per ID, and the instrumentation patch were copied by the lead to `tmp/t239-diagnosis/`. Scheduler timing was not part of the replay. The production change must fit the existing deadline.
- **Code.** All under `packages/netlist2schematic-bridge/src/`:
  - candidate selection is `drafts.ts` (`choosePayloads`, `chooseEditableWire`, `checkCandidate`, `readCandidate`, around L90–L130);
  - the publication path is `run.ts` around L480–L640 (`layoutDocument`, `selected_candidate`, "No time remains for either primary candidate");
  - native apply and the checks are in `apply.ts` (graph gate around L205), `visible-routing.ts`, `visible-supplies.ts` and `marker-seats.ts`.
  - The web job (`web-job.ts`) calls `layoutDocument`. T238 is changing `web-job.ts` in parallel, so do not edit it.
- **Inputs.** The lead stages the gallery in `tmp/inputs/gallery/`, the Python in `tmp/n2s-venv/bin/python`, and the T239 baseline run in `tmp/t239-baseline/`.

## Scope

Owned paths:

- `packages/netlist2schematic-bridge/src/run.ts`, `drafts.ts`, plus `apply.ts` only if the retry needs a hook there; their tests
- the bridge's `python/` sidecar only if candidate payload persistence needs it (`candidate_schedule.py`); say why in the report
- `docs/specs/` if a contract sentence on candidate selection exists
- `tasks/T241-n2s-alternate-candidate/`

Out of scope:

- the vendored engine;
- `profile.ts` and `native-plan.ts` (T240 runs in parallel there);
- `web-job.ts` (T238);
- marker-seat changes (T239 found that the seat probe gained nothing).

## Steps

1. **Investigate:** where a native refusal of the selected candidate is raised in `run.ts`, and whether the other candidate's payload is always on disk at that point. T239 found a second payload for 56 of 59. Record this in the report.
2. **Retry.** On a native refusal, run the other saved candidate through the same native publication path. Bound it by the remaining time of the existing budget. Publish only a candidate that passes every check. Prefer complete over draft. If both fail, keep the original refusal message. Record which candidate was published in the adapter report.
3. **Tests.**
   - A unit or slow test where the selected candidate fails a native check and the other passes, using a fixture or a forced failure.
   - A test where both fail: the original refusal is kept.
4. **Full gallery run** with the web job's settings:
   ```bash
   export AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python"
   gallery=(--input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json)
   pnpm n2s:corpus --result-policy editable --layout-budget adaptive "${gallery[@]}" --out-dir tmp/t241-after
   ```
   Compare with `tmp/t239-baseline/`, and record in the report:
   - the counts;
   - the newly complete IDs and new drafts;
   - every other changed outcome.
   The 328 baseline-complete IDs must stay complete, with a byte-identical project and SVG. Record the change in median and maximum time per case.

## Acceptance

```bash
pnpm vitest run packages/netlist2schematic-bridge   # expected: pass
AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python" pnpm vitest run --config vitest.config.ts --mode slow --project slow --maxWorkers=1 packages/netlist2schematic-bridge   # expected: pass
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck   # expected: 0
pnpm test:local   # expected: 0; run it alone, not during the corpus run
```

- The gallery comparison from step 4 is in the report.

## Notes for the implementer

- Read `AGENTS.md`. Commit nothing. Never commit gallery drawings.
- Do not run `pnpm test:local` while the corpus runs.
- Use test lane 3 (`AUTO_CANVAS_TEST_DATABASE_URL=postgresql:///auto_canvas_test_3`) if a database is needed.
