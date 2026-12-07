# T246 report — round 1

## Summary

Algorithm B keeps the Document placement grid when a new junction fits its electrical connection grid. The regression places the junction at (122, 100). The saved grid was 2 on `7079e8de` and is 10 with this change.

## Steps

| Step                   | Status | Notes                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Junction grid       | Done   | `planOnGrid` checks both coordinates against `electricalConnectionGrid(grid)` before folding the junction into the grid by GCD. The planner emits `add_junction` and has no `move_junction` producer. Placement and supply-origin folds still use the Document grid. The existing formal-supply replan compares the resulting grid to the grid used to seat the supply.                                                   |
| 2. Engine route points | Done   | Replayed every captured branch wire plan with the alternative route-point fold. Zero gallery drawings would save a coarser grid.                                                                                                                                                                                                                                                                                          |
| 3. Regression          | Done   | A variant of the extended landing moves the peer’s gate off the escape and puts its left edge at x=124. All placements fit grid 10. The authored body has a visible dashed lead from x=120 to the junction at x=122. The peer has an ordinary route from x=162 to that junction and retains its cell-default binding. Native application serializes and parses the project and checks routing and electrical equivalence. |
| 4. Gallery             | Done   | All 661 drawings retained their status. Each bridge reproduced the other run’s files for all three drawings with byte differences.                                                                                                                                                                                                                                                                                        |

## Review findings addressed

Round 1 had no `review.md`.

## Acceptance results

Commands ran in the task worktree with Python 3.13 and NetworkX 3.7. The historical fixture ran against the archived source of `7079e8de`. The temporary source archive was removed after comparison and replay.

| Command                                                                                                                                                                        | Exit | Evidence                                                                                                                                                                                                                                         |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm engines:vendor:check`                                                                                                                                                    |    0 | 594 files checked, 46 recorded local changes.                                                                                                                                                                                                    |
| `pnpm vitest run packages/netlist2schematic-bridge scripts`                                                                                                                    |    0 | 402 tests in 40 files passed. The initial run lacked the built `@icm/agent-adapter` import for three notebook editor build tests. After `pnpm build`, the same command passed.                                                                   |
| `AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python" pnpm vitest run --config vitest.config.ts --mode slow --project slow --maxWorkers=1 packages/netlist2schematic-bridge`  |    0 | All 25 tests in two files passed after the galleries completed. During concurrent runs, the cancellation fixture timed out waiting for its engine PID file and the short-budget 25-cell fixture did not produce a complete first cell.           |
| `pnpm engines:n2s:test`                                                                                                                                                        |    0 | 2,718 vendored tests, with the two recorded exceptions in `test_attachment_sources` and `test_clean_presentation`. All 21 bridge Python tests passed.                                                                                            |
| `pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck`                                                                                         |    0 | Formatting passed, links in 74 files validated, lint reported 0 errors and 4,576 warnings, both Knip checks and TypeScript passed.                                                                                                               |
| `pnpm test:local`                                                                                                                                                              |    0 | 10,705 tests passed and seven skipped. The first run timed out at five seconds in the launcher restart and component catalog revalidation tests during concurrent gallery processing. The complete suite passed on rerun with the same timeouts. |
| `pnpm n2s:corpus --result-policy editable --layout-budget adaptive --input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json --out-dir tmp/t246-after` |    0 | Processed 661, skipped 0 in 1,116.24 seconds. The fresh baseline on `7079e8de` processed 661, skipped 0 in 1,095.23 seconds, also exit 0.                                                                                                        |

The historical `body-landing.test.ts -t subgrid` run reached the saved-grid assertion and failed with “expected 2 to be 10” (exit 1, `tmp/t246-red.log`). On the branch, all 20 tests in `body-landing.test.ts` and `device-geometry.test.ts` passed (exit 0, `tmp/t246-focused.log`).

## Investigation results

### Engine route points

`planOnGrid` copies each signal net’s `wire.routes` segments into `signalRoutes`. In `nativeRoutes`, the graph splits segments at contacts and intersections. An interior turn becomes a manual bend in `set_route_path`, a branch or free end can become an `add_junction`, and redundant collinear vertices disappear. A contact can become a terminal endpoint by instance ID and pin name, or a junction with a separate connection to the terminal. The native route stores endpoint identity and derives the artwork contact from the placed symbol.

The electrical lattice is sufficient for persisted bend and junction coordinates. At a terminal, the point must also coincide with the pin’s resolved landing. In `packages/derived/src/endpoint.ts`, fine-pitch pins use the electrical subgrid, while ordinary pins use the Document pitch and can snap outward. For example, an ordinary east-facing local landing of (10, 0) resolves to (20, 0) on grid 20 even though (10, 0) lies on its electrical lattice. With the same origin and direction, the fine-pitch local landing (12, 0) resolves to (12, 0). Both examples were checked with `resolveEndpointConnection`. The profile gives the engine the source drawing’s resolved landings. A grid change must still allow the saved endpoint to resolve and the drawn routes to cover the engine segments. Formal port and marker origins are instance placements with a separate alignment requirement.

**Zero gallery drawings would keep a coarser grid.** A scratch copy of the built planner changed only the initial fold over `wire.routes` to use the same electrical-lattice guard as the junction fold. With fixed engine results, the experiment rebuilt and applied all 612 available wire plans. All 479 published drawings verified again with the same saved grids (461 on grid 2, 18 on grid 1). Component positions and engine power origins alone already required grid 2 or finer for every publication. The remaining 133 captured plans still failed native verification or planning, and 49 drawings had no engine wire plan to replay. Per-drawing results are in `tmp/t246-route-probe.jsonl` and the counts are in `tmp/t246-route-probe-summary.log`.

### Gallery comparison

Both runs covered the same 661 input IDs with identical settings and produced 475 complete drawings, 4 editable drafts and 182 refusals. No drawing changed status or refusal code. Of 950 baseline-complete project and SVG files, 948 matched byte for byte. Four of the eight draft files matched. All six differing files belonged to the three drawings below. Each kept grid 2.

| Drawing      | Status         | Baseline candidate / wire length | Branch candidate / wire length |
| ------------ | -------------- | -------------------------------- | ------------------------------ |
| `ray97q5c2j` | Complete       | 3 / 1,528                        | 3 / 1,510                      |
| `4fb59zv76m` | Editable draft | 3 / 6,596                        | 2 / 2,444                      |
| `8pvqfhsxqr` | Editable draft | 2 / 4,158                        | 3 / 8,398                      |

For each drawing, each bridge rebuilt the native plan from the other run’s engine wire plan and applied it to the original project bytes. Both directions reproduced the recorded project and SVG exactly. The other listed variance cases (`p7mrh78gjj`, `m7jcwrpkex`, `7aevq3rx4z`) were byte-identical across runs and also passed both replays. The comparisons are in `tmp/t246-comparison.log`, `tmp/t246-after-on-base.jsonl` and `tmp/t246-base-on-after.jsonl`.

`ray97q5c2j` is an additional instance of adaptive-search variance. Two fresh runs of the archived baseline alone reproduced both sets of files in succession. The first produced the 1,528-unit layout with one crossing and 13 bends. The second produced the 1,510-unit layout with two crossings and 14 bends. The direct baseline checks are in `tmp/t246-ray-repeat.log` and `tmp/t246-ray-repeats.log`.

## Deviations and open questions

The production change is limited to junction grid selection. Engine route-point folding is reserved for the owner’s decision.
