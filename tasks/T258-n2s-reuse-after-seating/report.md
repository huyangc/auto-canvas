# T258 report — round 1

## Summary

Algorithm B keeps the planned annotation and name claim for each split label it reuses. After marker seating, it rechecks the authored name against the current conductor and applies the fallback when needed. The native report records the restored annotation IDs and supplies the transactions the editor replays.

## Steps

| Step | Status | Notes |
| --- | --- | --- |
| 1 | done | Each grid candidate records its own reuse entries. Ordinary and deferred split labels use the same edit constructor. Only emitted edits contribute to the plan transaction ID and generated scope bookkeeping. |
| 2 | done | The post-seating pass uses the original claim set and the latest transaction result for each entry. Each restoration uses the current revision and the adapter actor. |
| 3 | done | The report includes `nativeMarkerSeats.restoredSplitLabels` when a restoration occurred. The editor can replay the restoration immediately after the seat edits. |
| 4 | done | Three helper cases exercise a threshold crossing, a still-near label, and a clean drawing with no seat. The end-to-end case checks the saved project, authored claim and annotation, native report, and editor transaction. |
| 5 | done | All 661 outcomes matched. The complete and draft projects and SVGs were byte-identical to the T256 baseline. |

## Review findings addressed

Round 1 had no prior review findings.

## Acceptance results

Results below use the staged Python interpreter in `tmp/n2s-venv` and PostgreSQL test lane 2.

```text
export AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python"
pnpm engines:vendor:check → 0. OK: 659 files, 125 recorded local changes.
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck → 0. Formatting passed, 74 Markdown files checked, 0 lint errors, both Knip passes and TypeScript completed.
pnpm vitest run packages/netlist2schematic-bridge scripts → 0. 441 tests passed in 41 files.
pnpm vitest run --config vitest.config.ts --mode slow --project slow --maxWorkers=1 packages/netlist2schematic-bridge → 1 as expected. 24 passed. Only the known RC golden failed at plan.slow.test.ts:147.
pnpm engines:n2s:test → 0. Python ran 2,849 tests with the known failures=1, errors=1, skipped=15. The 21 adapter tests passed.
AUTO_CANVAS_TEST_DATABASE_URL=postgresql:///auto_canvas_test_2 pnpm test:local → 0. 11,059 passed and 7 skipped across 970 passing and 2 skipped files.
pnpm n2s:corpus --result-policy editable --layout-budget adaptive --input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json --out-dir tmp/t258-after → 0. Processed 661, skipped 0 in 774.08 seconds.
node tmp/compare-corpus.mjs tmp/t256-main tmp/t258-after → 0. Baseline and after both had 521 valid, 1 editable_draft, 139 failed. regressed: 0, differ: 0, filesChecked: 1042, newlyComplete: 0.
```

## Investigation results

The regression fixture places a ground marker next to the common-source circuit's output wire. To clear the footprint conflict, real seating moves the marker from (188, 142) to (188, 140) and retracts the stub by two units. The gap to the free Power Label increases from approximately 79.12 to 81.12 units. Running this fixture through the main checkout's planner and apply code at `b6d56844` produced `NATIVE_SUPPLY_CONNECTION_OPEN: split supply has no connected naming owner`.

With the fix, native apply restores one split label at the device pin. The serialized drawing retains the authored annotation and claim, passes electrical equivalence and round-trip verification, and the editor accepts its atomic transaction. Moving the label two units closer keeps the existing visible name after the same seat and adds zero edits.

The supplied comparison covers complete drawings. I also compared the draft project and SVG directly. Both matched the baseline. No published gallery plan contained a label reuse entry.

Two listed adaptive-search drawings had different project and SVG bytes during a preliminary run. The final full run and the single-drawing reruns both matched the baseline byte-for-byte. On each preliminary wire plan, main and this branch also produced identical native plans, serialized projects, SVGs, and validation reports.

| Drawing | Isolated result | Elapsed |
| --- | --- | --- |
| `8pvqfhsxqr` | Editable draft, baseline project and SVG | 212.91 s |
| `9r4prxnen5` | Complete, baseline project and SVG | 12.69 s |

## Deviations and open questions

The editor assembles its atomic edit list from `nativeMarkerSeats.transactions`. A replay containing only the marker move and route rewrite reproduced the same open-supply error after native apply had succeeded. The report therefore includes each applied restoration transaction after the seat transactions. This used the approved source and test paths.

The initial corpus command stopped at a dangling input link. I restored all 63 missing link targets from the local case library after matching their bytes to the catalog SHA-256 values.

The launcher tests needed loopback access, and the slow worker-cleanup test needed access to `ps`. The 25-cell budget test returned an incomplete first cell under concurrent workloads and passed when the full slow suite ran in isolation.
