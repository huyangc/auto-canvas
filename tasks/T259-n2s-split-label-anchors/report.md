# T259 report — round 1

## Summary

An instance-anchored label now follows its former pin when that pin moves to a new Base Net during partitioning. If several former pins split apart, their contact positions resolve the ambiguity. Both native apply and atomic editor replay keep the generated ground label, its binding, and its claim on VDD’s negative pin.

## Steps

| Step           | Status  | Notes                                                                                                                                                                                                                                                                                  |
| -------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Investigate | Done    | Reproduced both fixture failures and instrumented all 83 gallery refusals before editing product code.                                                                                                                                                                                 |
| 2. Retarget    | Done    | The partition supplies its original terminals, endpoint-to-fragment map, and symbol resolver. The current-net check still runs first.                                                                                                                                                  |
| 3. Bridge      | Done    | Both the ordinary planner edits and the deferred restore work through the shared rule. The bridge needed only test changes.                                                                                                                                                            |
| 4. Tests       | Done    | Transaction tests cut two leads on one host, choose each nearest pin, break a distance tie by net ID, and exercise a host with no former pin. The existing hidden-substrate case passes. Two bridge cases inspect the native serialization and the exact edits returned to the editor. |
| 5. Gallery     | Partial | All 661 cases ran. The raw comparison has one upstream routing regression and one newly complete drawing awaiting the lead’s visual check. All 522 T258 publications reproduced exactly using their original wire plans.                                                               |

## Review findings addressed

Round 1. No review file was present.

## Acceptance results

All commands used the staged interpreter from the repository root.

```text
export AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python"
pnpm engines:vendor:check → 0. OK, 712 files and 189 recorded local changes.
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck → 0. Format clean, 74 Markdown files, 0 lint errors, both Knip passes, TypeScript clean.
pnpm vitest run packages/edit-engine packages/netlist2schematic-bridge scripts → 0. 1,513 passed across 142 files.
pnpm vitest run --config vitest.config.ts --mode slow --project slow --maxWorkers=1 packages/netlist2schematic-bridge → 1 as expected. 24 passed, only the known editable RC project golden failed at plan.slow.test.ts:147.
pnpm engines:n2s:test → 0. 3,005 engine tests with the two allowlisted failures (failures=1, errors=1, skipped=15). All 21 adapter tests passed.
AUTO_CANVAS_TEST_DATABASE_URL=postgresql:///auto_canvas_test_2 pnpm test:local → 0. 11,067 passed and 7 skipped in the full rerun.
pnpm n2s:corpus --result-policy editable --layout-budget adaptive --input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json --out-dir tmp/t259-after → 0. Processed 661, skipped 0 in 937.10 seconds.
node tmp/compare-corpus.mjs tmp/t258-main tmp/t259-after → 0. T258: 521 complete, 1 draft, 139 refused. T259: 521 complete, 2 drafts, 138 refused. regressed=1, differ=46, filesChecked=1040, newlyComplete=1. The numerical regression expectation was missed.
```

## Investigation results

- Baseline product code is the plan's main revision, `92b7205e`. CL keeps `separate-ground`, VDD's negative pin moves to a new fragment, and its positive pin is on `a-positive`, which sorts first. At label y=300 the planner emits the ordinary object-anchored label with the source ID. Native apply rejects it with `NATIVE_TRANSACTION_REJECTED` and “Transaction introduces conflicting Logical Net names”. The normal web flow stops before `browserResult` because it requires successful native validation. To isolate the editor check, I also supplied the fixed native validation and project for this exact input to baseline `browserResult`. Its own atomic transaction failed with `ATOMIC_BROWSER_TRANSACTION_FAILED` and the same name conflict.
- At y=0 the authored label on the marker initially qualifies. Seating moves it out of range. Native apply restores the label on the current host fragment and completes. The baseline `browserResult` rejects the atomic replay with `ATOMIC_BROWSER_TRANSACTION_FAILED` and the same naming conflict.
- **Gallery count: 0 of 83. Drawing IDs: none.** All 83 saved native plans reproduced the baseline electrical refusal. A process-local module hook also observed the planner previews and native apply for the saved engine candidate and each available alternate (159 candidates, 73 partition calls). It recorded every instance-label fallback, compared the selected net with the partition's fragment IDs, and tracked that membership through the final pass. Every fallback for a tracked partition landed within its fragments. Among fallback moves without a tracked partition, every host had just one current net. The probe changed no source or baseline files and was removed from the module loader before exit.

- `partitionNet` retains the original terminal array before replacing the split net’s terminals. At that time `byEndpoint` maps those exact pins to fragments. The final pass iterates current rows after merges and endpoint reassignment. Its source snapshot predates the transaction’s explicit edits, and its current owner lookup has already been rebuilt. Neither records membership immediately before each partition. The split-site retarget runs while that membership is available, and the final pass then keeps the label on its host pin’s current net.
- The distance test uses the resolved object anchor (placement plus local offset) and resolved terminal contact in document coordinates. A tie uses the same net ID ordering as the existing fallback. Pins without resolvable contact geometry remain eligible when no candidate has geometry. If the host had no pin on the original net, the previous fallback still applies.

### Gallery controls

- The T258 and T259 engine snapshots have different Python source hashes. On the same gallery case, T258 staged 180 source files and T259 staged 190 (16 common files changed and 10 were added). The native fix is downstream of placement and routing. I fed all 521 complete T258 wire plans and its one editable draft through the updated planner, transaction engine, verifier, serializer and SVG renderer. The resulting 1,044 published files match T258 byte-for-byte.
- For `9r4prxnen5`, the current Python plan places a route across P3. Replaying it with the pre-fix Edit Engine reproduces `NATIVE_ROUTE_AUDIT_FAILED`. Rerunning the entire drawing with T258’s staged Python engine and the fixed Edit Engine completes and reproduces both T258 files byte-for-byte.
- For `g37crxfgf7`, the older Python engine's output crosses M4 and overlaps a route on another net. Running that engine with the fix reproduces the refusal. The current Python plan completes under either Edit Engine. The generated drawing at `tmp/t259-after/case-g37crxfgf7/g37crxfgf7-layout.svg` has a VDD caption in the upper-right whitespace and overlapping text near M7. Lead visual acceptance is pending.

- `4fb59zv76m` previously failed the MOS bulk check at `M1.B`. The current engine emitted a different candidate, published as a draft. The baseline Edit Engine reproduces both outcomes.
- The comparison script checks complete project/SVG pairs. Including the common draft, 47 drawings changed both published files. There were three additional publication-status changes. For all 50 drawings I replayed both engine outputs with the pre-fix Edit Engine. It reproduced the exact bytes of all 97 published pairs and all three refusals. The task’s retargeting change accounts for zero of these differences.

Each row below was rerun in its own one-drawing corpus with one worker and the same adaptive budget. “Both files” means the published project and SVG. Placements count instances whose position, rotation or mirror changed in the Python output. Cases from the plan’s variance list are marked. The individual run for `q44rkdkb5b` produced a third routing before native apply (wire length 6,014, versus 6,784 for T258 and 5,800 for the T259 corpus).

| Drawing                 | T258 → T259             | Engine difference before native apply                          | Individual T259 rerun     |
| ----------------------- | ----------------------- | -------------------------------------------------------------- | ------------------------- |
| `2b6xxwhh59`            | both files differ       | candidate 2, 9 placements, signal routing, power geometry      | matches T259 bytes        |
| `2gyc7hhwm4`            | both files differ       | candidate 3 → 2, 8 placements, signal routing, power geometry  | matches T259 bytes        |
| `38m8wdesbh`            | both files differ       | candidate 2, 22 placements, signal routing, power geometry     | matches T259 bytes        |
| `4fb59zv76m` (variance) | failed → editable_draft | candidate 2 → 3, 35 placements, signal routing, power geometry | draft, different bytes    |
| `59qxym4d4f`            | both files differ       | candidate 3 → 2, 10 placements, signal routing, power geometry | matches T259 bytes        |
| `683wwkngmd`            | both files differ       | candidate 2, signal routing                                    | matches T259 bytes        |
| `7aevq3rx4z` (variance) | both files differ       | candidate 3, signal routing                                    | matches T258 bytes        |
| `7wj4a56a3b`            | both files differ       | candidate 3, 6 placements, signal routing, power geometry      | matches T259 bytes        |
| `8prnjcqxqn`            | both files differ       | candidate 3, 10 placements, signal routing, power geometry     | matches T259 bytes        |
| `8pvqfhsxqr` (variance) | both files differ       | candidate 3, signal routing                                    | draft, different bytes    |
| `9ggfasx38f`            | both files differ       | candidate 3, 2 placements, signal routing, power geometry      | matches T259 bytes        |
| `9r4prxnen5` (variance) | valid → failed          | candidate 2, 21 placements, signal routing, power geometry     | same refusal              |
| `9sc926amjy`            | both files differ       | candidate 3, 5 placements, signal routing, power geometry      | matches T259 bytes        |
| `aqfb9kjcfj`            | both files differ       | candidate 2, 7 placements, signal routing, power geometry      | matches T259 bytes        |
| `d7zhk9xjnn`            | both files differ       | candidate 3, 8 placements, signal routing, power geometry      | matches T259 bytes        |
| `dc4m5429tm`            | both files differ       | candidate 3 → 2, 10 placements, signal routing, power geometry | matches T259 bytes        |
| `dmwa7gqwqr`            | both files differ       | candidate 2, 7 placements, signal routing, power geometry      | matches T259 bytes        |
| `efx8jakksk`            | both files differ       | candidate 3, 6 placements, signal routing, power geometry      | matches T259 bytes        |
| `fv87gdk257`            | both files differ       | candidate 3, 8 placements, signal routing, power geometry      | matches T259 bytes        |
| `fwrdbcwvmd`            | both files differ       | candidate 3, 8 placements, signal routing, power geometry      | matches T259 bytes        |
| `g37crxfgf7`            | failed → valid          | candidate 2 → 3, 9 placements, signal routing, power geometry  | matches T259 bytes        |
| `g9gb6dwm5s`            | both files differ       | candidate 3 → 2, 7 placements, signal routing, power geometry  | matches T259 bytes        |
| `gcerz9tc8w`            | both files differ       | candidate 2 → 3, 5 placements, signal routing, power geometry  | matches T259 bytes        |
| `hdag4x8jrw`            | both files differ       | candidate 2, 7 placements, signal routing, power geometry      | matches T259 bytes        |
| `jfp369kpj5`            | both files differ       | candidate 3, 6 placements, signal routing, power geometry      | matches T259 bytes        |
| `jm6dbdp6sp`            | both files differ       | candidate 3, 5 placements, signal routing, power geometry      | matches T259 bytes        |
| `jvkws955tv`            | both files differ       | candidate 3, 9 placements, signal routing, power geometry      | matches T259 bytes        |
| `k62rb9a48j`            | both files differ       | candidate 3 → 2, 7 placements, signal routing, power geometry  | matches T259 bytes        |
| `m3ek9hty4p`            | both files differ       | candidate 2, 9 placements, signal routing, power geometry      | matches T259 bytes        |
| `m6rez5w83z`            | both files differ       | candidate 3 → 2, 6 placements, signal routing, power geometry  | matches T259 bytes        |
| `m7jcwrpkex` (variance) | both files differ       | candidate 2, signal routing                                    | matches T259 bytes        |
| `mx4xm4j2s6`            | both files differ       | candidate 2, 6 placements, signal routing, power geometry      | matches T259 bytes        |
| `n2axrdxmxn`            | both files differ       | candidate 3 → 2, 9 placements, signal routing, power geometry  | matches T259 bytes        |
| `nqmdjx54je`            | both files differ       | candidate 2, 7 placements, signal routing, power geometry      | matches T259 bytes        |
| `p8mmb4c8xa`            | both files differ       | candidate 3, 5 placements, signal routing, power geometry      | matches T259 bytes        |
| `pd8crnm97d`            | both files differ       | candidate 2, 10 placements, signal routing, power geometry     | matches T259 bytes        |
| `q44rkdkb5b`            | both files differ       | candidate 3, 13 placements, signal routing, power geometry     | complete, different bytes |
| `r462vjaatg`            | both files differ       | candidate 3, 17 placements, signal routing, power geometry     | matches T259 bytes        |
| `s5rbxwx9e9`            | both files differ       | candidate 3, 3 placements, signal routing, power geometry      | matches T259 bytes        |
| `sbdmdbt4wt`            | both files differ       | candidate 2 → 3, 7 placements, signal routing, power geometry  | matches T259 bytes        |
| `sj9frbn3gk`            | both files differ       | candidate 3, 8 placements, signal routing, power geometry      | matches T259 bytes        |
| `t4j5wwx5x4`            | both files differ       | candidate 3, 8 placements, signal routing, power geometry      | matches T259 bytes        |
| `ted9j68az2`            | both files differ       | candidate 3, 5 placements, signal routing, power geometry      | matches T259 bytes        |
| `v9c7fgk7rm`            | both files differ       | candidate 2, 8 placements, signal routing, power geometry      | matches T259 bytes        |
| `wncj74jmhn`            | both files differ       | candidate 2 → 3, 7 placements, signal routing, power geometry  | matches T259 bytes        |
| `x4s7rhndf5`            | both files differ       | candidate 3, 5 placements, signal routing, power geometry      | matches T259 bytes        |
| `x58affkk5b`            | both files differ       | candidate 3, 5 placements, signal routing, power geometry      | matches T259 bytes        |
| `yqt8nafh8t`            | both files differ       | candidate 3, 3 placements, signal routing, power geometry      | matches T259 bytes        |
| `yryphmw2f2`            | both files differ       | candidate 3, 9 placements, signal routing, power geometry      | matches T259 bytes        |
| `zbnecpyqr9`            | both files differ       | candidate 2 → 3, 5 placements, signal routing, power geometry  | matches T259 bytes        |

## Deviations and open questions

- Local socket and process-inspection restrictions required running the focused, slow and local checks with their normal host permissions. A 25-cell slow test initially missed its plain-layout budget while suites overlapped. The full slow-suite rerun passed that test. The first full local run hit the standalone account session-expiry assertion at `apps/server/src/app.test.ts:849`; the full rerun passed.
- The raw zero-regression expectation and the lead’s visual acceptance for the newly complete drawing remain open. The old-engine and fixed-wire controls isolate the routing regression from this Edit Engine change.
