# T256 report — round 1

## Summary

Algorithm B checks the distance from rendered label ink to its bound physical conductor before reusing a label or counting it as a supply naming owner. The cutoff is inclusive at 80 document units. In the Z2 and Z3 regression cases, the saved drawings have a generated split label beside the affected piece and pass the electrical-equivalence check.

## Steps

| Step | Status | Notes                                                                                                                                                                                                         |
| ---- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | done   | `label-nearness.ts` uses the rendered ink box, the topology projection, the drawn route segments and the endpoint contact points.                                                                             |
| 2    | done   | The split-label planner tests nearness on the planned document and retains its host-component and claim-scope checks.                                                                                         |
| 3    | done   | The verifier applies the same rule to net-label claims and annotation-backed power-marker claims. It retains the binding error, the hidden-only exemption and the handling of marker and formal-pin contacts. |
| 4    | done   | All five new cases failed against the original implementation. Both modified test files pass, 46 tests in total.                                                                                              |
| 5    | done   | All 661 statuses match. Two complete drawings and the one editable draft differ in project and SVG bytes. Individual reruns and fixed-wire comparisons are recorded below.                                    |

## Review findings addressed

Round 1 had no review findings.

## Acceptance results

All commands ran from the task worktree with the interpreter below.

```text
export AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python"
pnpm engines:vendor:check → 0, OK: 659 files, 125 recorded local changes
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck → 0, formatting passed, 74 Markdown files checked, 0 lint errors, 5538 warnings
pnpm vitest run packages/netlist2schematic-bridge scripts → 0, 41 files and 437 tests passed
pnpm vitest run --config vitest.config.ts --mode slow --project slow --maxWorkers=1 packages/netlist2schematic-bridge → 1, 24 passed, 1 failed
pnpm engines:n2s:test → 0, 2849 upstream tests, failures=1, errors=1, skipped=15, both failures recognized. All 21 bridge Python tests passed.
AUTO_CANVAS_TEST_DATABASE_URL=postgresql:///auto_canvas_test_2 pnpm test:local → 0, 10991 passed, 7 skipped
pnpm n2s:corpus --result-policy editable --layout-budget adaptive --input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json --out-dir tmp/t254-after → 0, processed 661, skipped 0, 788.80 seconds
node tmp/compare-corpus.mjs tmp/t254-main tmp/t254-after → 0, 521 valid / 1 editable draft / 139 failed in both runs, regressed 0, differ 2, filesChecked 1042, newlyComplete 0
```

The initial bridge/scripts run hit a loopback permission error in the launcher tests and missing workspace build outputs in the editor tests. After `pnpm build`, the full command passed with loopback access. The initial slow run also failed the 25-cell budget check and received `spawnSync ps EPERM` in the shutdown check. Both passed on the full slow-suite retry with process-table access.

## Investigation results

The Z2 object-offset and free-anchor tests each exercise the same label near and far. At the far position, the planner adds a split label on RD. The Z3 test adds a split label on Z3 while preserving the claim scopes. Both verifier owner types pass with an 80-unit ink-to-wire gap on a grid of 1 and raise `NATIVE_SUPPLY_CONNECTION_OPEN` at 81 units.

The gallery verifier counted 178 fewer naming owners across 178 supply pieces in 175 drawings. All 522 published drawings, including the draft, passed electrical equivalence. The supplied comparison checks the 1,042 complete-drawing files. Comparing the draft separately brings the total to 1,044 project and SVG files, of which 1,038 are byte-identical.

| Drawing      | Supply piece       | Authored label     | Ink gap, baseline and round 1 | Difference in the full gallery run                                         | Individual rerun                                             |
| ------------ | ------------------ | ------------------ | ----------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `9r4prxnen5` | `net-ui-10`        | `power-label-vdd1` | 22.294 units                  | Complete. Wire length 7012 → 7196, crossings 14 → 15, bends 46 → 47.       | Both files match baseline.                                   |
| `m7jcwrpkex` | `net-contact-vdd1` | `power-label-vdd1` | 22.294 units                  | Complete. Wire length 5986 → 6530, crossings 8 → 9, bends 38 → 39.         | Complete, both files match the round-1 gallery result.       |
| `8pvqfhsxqr` | `net-ui-7`         | `power-label-vdd1` | 24.945 units                  | Editable draft. Completed nets 5 → 7 of 15, remaining connections 23 → 17. | Editable draft, both files match the round-1 gallery result. |

Each differing drawing was rerun alone with one worker and the same adaptive budget. All three belong to the plan’s known adaptive-search variance list. In each drawing the listed label is the VDD1 caption. The saved supply piece has one naming owner and the caption carries zero name claims. Replaying each saved baseline engine wire plan through the round-1 planner, verifier and renderer produced its baseline project and SVG byte-for-byte. The engine wire plans already differ in the full-gallery runs.

## Deviations and open questions

The existing slow test “writes a verified editable RC drawing and preserves its source” fails the project golden comparison at `plan.slow.test.ts:147`. Repeating the RC run with the planner and verifier modules from base `804fa212` produced the same project and SVG bytes as round 1. The difference is visible in the Python engine wire plan before native planning. For example, it places R1 at (510, 230) with rotation 0°, while the checked-in fixture has (436, 64) with rotation 90°. Both runs verified the drawing. The cause of the engine placement difference is open.
