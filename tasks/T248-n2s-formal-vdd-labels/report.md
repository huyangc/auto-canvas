# T248 report — round 2

## Summary

Algorithm B now checks the saved conductor of the proposed split label. When both authored Power Labels land on one replacement VDD stub, the other stub receives its own label. When a plain formal Pin is actually redrawn on a local VDD group, the transaction records the group's global name even when all power markers are reused. All acceptance commands passed. All 661 gallery drawings retained their baseline status.

## Steps

| Step                    | Status | Notes                                                                                                                                                                                                                                                                              |
| ----------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Formal VDD scope     | Done   | Kept the actual symbol override as the redraw decision. The redrawn Pin and the other Base Nets joined by the same local name share one global Logical Net after save. Both power geometry entries report the saved scope. The protected and unconsumed plain Pin tests also pass. |
| 2. Power Label owners   | Done   | Device pins, fallback marker terminals and fallback junctions carry their native endpoint into the label-ownership check. The original instance-owned marker check still uses the marker ID. Supply verification continues to require a visible, correctly bound annotation.       |
| 3. Power Label drawings | Done   | Zero of the 208 drawings saved a duplicate split label in either run. The same 15 failed electrical equivalence with identical diagnostics.                                                                                                                                        |
| 4. Gallery              | Done   | Compared all 661 outcomes and all published JSON and SVG files, cross-applied both wire plans for all seven known variable drawings and rendered the two changed drawings.                                                                                                         |

## Review findings addressed

1. **A Power Label on a different stub suppressed the host label.** The planner first picks the host, then compares the host endpoint's physical component with the authored label binding on the transaction preview. The regression test puts two reused VDD markers on one routed source rail. Both authored Power Labels end up on the voltage source's stub, one with a power-marker claim and one with a net-label claim. The resistor's stub receives the only generated split label. The source applies on `b37e9e71`, fails electrical equivalence on `d6d8db06`, and applies with the fix.
2. **An already named group could stay local after the formal Pin was redrawn.** The planner updates the matching local claims of the redrawn group together. Updating only the Pin's claim would disconnect a peer Base Net joined through the old local name. An existing Pin claim retains its ID. A Pin without its own claim gets a global marker claim. These edits participate in scope finalization before preview, so both power geometry records and the reopened document report global VDD. Two tests cover the split-rail fixture, with and without the Pin's own claim. Both apply and reopen with one VDD group containing both Base Nets and the formal terminal.

## Acceptance results

Commands ran from the specified worktree using its staged Python interpreter.

```text
pnpm engines:vendor:check → 0. 594 files checked, 46 recorded local changes.
pnpm vitest run packages/netlist2schematic-bridge scripts → 0. 41 files, 426 tests passed.
AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python" pnpm vitest run --config vitest.config.ts --mode slow --project slow --maxWorkers=1 packages/netlist2schematic-bridge → 0. 2 files, 25 tests passed.
AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python" pnpm engines:n2s:test → 0. 2,718 upstream tests with the two recorded failures/errors and 15 skips. All 21 additional tests passed.
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck → 0. Formatting passed, 74 documents checked, zero lint errors, both Knip runs and typecheck passed.
AUTO_CANVAS_TEST_DATABASE_URL=postgresql:///auto_canvas_test_2 pnpm test:local → 0. 936 files passed, 2 skipped. 10,729 tests passed, 7 skipped.
export AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python"
gallery=(--input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json)
pnpm n2s:corpus --result-policy editable --layout-budget adaptive "${gallery[@]}" --out-dir tmp/t248-after-r2 → 0. Processed 661, skipped 0 in 895.86 seconds.
```

All 23 focused cases pass. On the reviewed `d6d8db06` source, exactly the three round-2 tests fail. The two-stub case and the missing-Pin-claim case fail electrical equivalence. The existing-Pin-claim case applies and reopens with local scope. The other 20 cases pass. The negative-control output is in `tmp/t248-r2/review-control.log`. The two round-1 compatibility guards also pass on `b37e9e71` by design. The plain Pin isolated on one Base Net reproduces the failure of the reverted `6676521b` approach.

## Investigation results

With the 612 baseline wire plans held fixed, the base and final bridge give identical results. Both reproduce the project JSON and SVG byte for byte for all 506 completions and four drafts. Both also produce the same refusal for each of the remaining 102 wire plans. Per-drawing evidence is in `tmp/t248-r2/fixed-replay.json`.

### Full gallery

Both adaptive runs completed 506 drawings, published four editable drafts and refused 151. All 661 retained their status, stage, refusal code and message. Among the 506 baseline completions, 505 project files and 505 SVGs were byte-identical. Three of the four drafts also retained identical JSON and SVGs.

| Drawing      | Result in both runs | Files changed | Baseline → round-2 geometry     |
| ------------ | ------------------- | ------------- | ------------------------------- |
| `9r4prxnen5` | Complete            | JSON and SVG  | `2feefbcf9774` → `df12ceed8d7e` |
| `8pvqfhsxqr` | Editable draft      | JSON and SVG  | `85e488fb43bb` → `8f8da8aa8c2b` |

For each row, both bridge versions reproduced the baseline publication on baseline geometry and the round-2 publication on round-2 geometry, byte for byte. Adaptive search selected different component, route or power geometry in these two drawings. The other five named controls (`p7mrh78gjj`, `m7jcwrpkex`, `7aevq3rx4z`, `4fb59zv76m`, `ray97q5c2j`) had identical geometry across runs and both implementations reproduced their publications. Geometry identifiers are SHA-256 prefixes over the three engine arrays. See `tmp/t248-r2/cross-replay.json` for all 14 cross-applies and `tmp/t248-r2/verified-gallery.json` for the comparison. The two changed drawings each have human, baseline and round-2 SVGs in the [visual comparison](../../tmp/t248-visuals/round-2/index.html).

### Power Label cohort

The 208 source drawings have 220 document-level annotation-owned Power Label claims. In each run, 180 drawings completed and 28 were refused. Reopening the saved projects and resolving visible Power Labels against their claimed Base Nets found **zero** drawings with a generated split label on an already named Base Net, before and after. The cohort results are in `tmp/t248-r2/main-labels.json` and `tmp/t248-r2/after-labels.json`.

The same 15 electrical-equivalence refusals had byte-identical native plans and validation diagnostics. Nine compared two uncheckable graphs, four compared unequal ready graphs, and two changed between ready and uncheckable. Each stopped at the electrical check before visible-supply verification. The only gallery source with a plain formal VDD Pin, `2rmm2vb45f`, stopped at profile compilation in both runs with `Unsupported native device class: None`. The constructed cases exercise the two fixes directly.

## Deviations and open questions

The regression sources were each run through `planDocument` at 2,000 iterations. The two-stub wire plan matches the existing common-source wire fixture, and both formal-Pin wire plans match the existing split-rail fixture. Only search timing and budget telemetry differ, so the tests reuse those checked-in fixtures. The regenerated plans and exact-source controls are available under `tmp/t248-r2/`.

The bridge/script and slow suites required local loopback and process-table access. A slow-suite rerun also overlapped the full test suite and the first of 25 RC cells produced an editable draft under the short layout budget. The full slow-suite retry after the local tests finished passed all 25 tests.
