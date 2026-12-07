# T245 report — round 3

## Summary

Algorithm B can publish a trunkless MOS body lead when the default-bound peer's escape has room for a junction outside its symbol. The authored body owns the dashed route to the junction, and the peer owns the ordinary route from its artwork contact to the same junction. The saved drawing passes the product routing audit and retains the peer's cell-default bulk binding.

## Steps

| Step                         | Status     | Evidence                                                                                                                                                                                      |
| ---------------------------- | ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Final-grid supply landing | Reverified | The fractional OTA and coarse-grid supply tests pass. The existing planner resolves supply placement against the candidate grid and replans on the smaller divisor if a placement refines it. |
| 2. Trunkless body leads      | Fixed      | The new regression and all five existing body-landing cases pass, including the two-authored-body case and both audit refusals.                                                               |
| 3. Variant artwork           | Reverified | The round and diamond staging tests pass for footprint and family resources.                                                                                                                  |
| 4. Gallery                   | Done       | All 475 baseline-complete drawings remained complete. One refusal became a draft. Cross-application accounted for all publication differences.                                                |

## Review findings addressed

The round 3 P2 concerned an inset body contact whose ordinary outward escape crosses its own symbol boundary. The planner uses the resolved variant's ink bounds in local coordinates, finds a junction strictly between the terminal contacts on or outside the peer's outward face, then applies the component placement to that point. It prefers the Document grid, then the electrical grid, then an integer split if the native plan must refine the grid. The existing native grid calculation includes the junction. When the landing is at the envelope edge, the planner finds no split and the saved-document audit still refuses the layout.

## Acceptance results

All commands ran from the worktree root. Engine commands used the staged Python 3.13.15 environment with NetworkX 3.7.

| Command                                                                                                                                                                           | Exit | Result                                                                                                                                                            |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---: | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm engines:vendor:check`                                                                                                                                                       |    0 | 594 files checked, 46 recorded local changes.                                                                                                                     |
| `pnpm vitest run packages/netlist2schematic-bridge scripts`                                                                                                                       |    0 | 401 tests passed across 40 files. The launcher tests passed with loopback access after the sandbox denied their listeners.                                        |
| `AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python" pnpm vitest run --config vitest.config.ts --mode slow --project slow --maxWorkers=1 packages/netlist2schematic-bridge`     |    0 | Both files and all 25 tests passed. An initial run also discovered the archived historical tests. Removing the temporary archives restored the intended test set. |
| `pnpm engines:n2s:test`                                                                                                                                                           |    0 | 2,718 vendored tests with the two recorded exceptions in `test_attachment_sources` and `test_clean_presentation`. All 21 bridge Python tests passed.              |
| `pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck`                                                                                            |    0 | Formatting passed, 74 documents checked, zero lint errors and 4,576 warnings, both Knip checks and TypeScript passed.                                             |
| `pnpm test:local`                                                                                                                                                                 |    0 | 10,704 tests passed, seven skipped.                                                                                                                               |
| `pnpm n2s:corpus --result-policy editable --layout-budget adaptive --input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json --out-dir tmp/t245-after-r3` |    0 | Processed 661 drawings, skipped zero in 877.37 seconds.                                                                                                           |

## Investigation results

The regression has no engine trunk. M1.B sits at the common landing (120, 100), and M2.B's artwork contact is at (162, 100), two units inside M2's left edge. The gate is clear of the escape. The checks exercise native plan construction, application, serialization and verification on the same fixture.

| Bridge revision | Observed result                                                                                                                                                               |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `3f7a4765`      | Application completed. The saved file passed electrical and visible-signal verification, M1.B was visible and M2 kept its default binding.                                    |
| `b9e2b226`      | Application refused with `NATIVE_ROUTE_AUDIT_FAILED`. The audit identified the junction-ended route crossing M2.                                                              |
| Round 3         | The saved dashed M1.B route spans x=120 to x=130. The ordinary M2.B route spans x=162 to the same junction at x=130. M1.B is visible and M2 retains its cell-default binding. |

The baseline check asserted the historical acceptance, visibility and binding. The new regression also asserts the saved dashed and ordinary segments. The archived-revision logs are `tmp/t245-r3-base-test.log` and `tmp/t245-r3-reviewed-test.log`. The current fixture results are in `tmp/t245-r3-body.log`.

### Gallery comparison

Both runs covered the same 661 drawing IDs with identical adaptive-search settings. The baseline had 475 complete drawings, three drafts and 183 refusals. Round 3 had 475 complete drawings, four drafts and 182 refusals. Every baseline publication retained its status. The only status change was `4fb59zv76m`. The refusal codes matched for every drawing refused in both runs.

Of the 950 baseline-complete project and SVG files, 946 were byte-identical. The four differences belong to the first two drawings below. All six baseline-draft files were byte-identical. The comparison is in `tmp/t245-r3-compare.log`.

For the five known variance cases, each bridge rebuilt and applied a native plan from the other run's engine wire plan and the original project bytes.

| Drawing      | Baseline engine result                   | Round 3 engine result                     | Cross-application                                                                                                        |
| ------------ | ---------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `p7mrh78gjj` | Complete, candidate 3, wire length 6,520 | Complete, candidate 3, length 6,440       | Each bridge reproduced the other run's project and SVG exactly.                                                          |
| `m7jcwrpkex` | Complete, candidate 2, length 5,986      | Complete, candidate 2, length 6,530       | Each bridge reproduced the other run's project and SVG exactly.                                                          |
| `7aevq3rx4z` | Complete, candidate 3, length 1,538      | Same                                      | Both files matched in both directions.                                                                                   |
| `4fb59zv76m` | Refused, candidate 2                     | Editable draft, candidate 3, length 6,596 | Round 3 reproduced the baseline electrical-equivalence refusal. The baseline bridge reproduced both round 3 draft files. |
| `8pvqfhsxqr` | Draft, candidate 3, length 4,758         | Same                                      | Both files matched in both directions.                                                                                   |

Round 3 also replayed all 478 baseline publications and reproduced all 956 project and SVG files byte for byte. The replay results are in `tmp/t245-r3-baseline-replay.jsonl`, `tmp/t245-r3-on-baseline.jsonl` and `tmp/t245-baseline-on-r3.jsonl`.

## Deviations and open questions

The gallery destination is `tmp/t245-after-r3`, as requested in the round 3 review.
