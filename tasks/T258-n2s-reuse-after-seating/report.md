# T258 report — round 2

## Summary

When marker seating takes a reused label beyond 80 units, native apply now restores the label and its claim on the Base Net that contains the host endpoint. The editor receives the source Base Net ID for its atomic replay. Two regression cases exercise both paths on a rail that actually partitions.

## Steps

| Step | Status | Notes |
| --- | --- | --- |
| 1. Record reuse | Done | The existing planner supplies the source rail, endpoint and fallback edits. Both regression cases record exactly one reuse. |
| 2. Recheck after seating | Done | The recheck resolves the endpoint on the current document and tests the saved claim against that Base Net. Restoration uses the same net for the annotation, its binding and its claim. |
| 3. Report and replay | Done | The native report retains the restored annotation ID and the original edits for browser replay. The near-label case records no restoration. |
| 4. Test real seating | Done | Both partition cases run through native serialization and the editor's atomic transaction. The original threshold, no-seat and scope tests also pass. |
| 5. Compare gallery | Done | All 661 outcomes matched. Every published project and SVG matched the baseline byte-for-byte, including the editable draft and all seven variance cases. |

## Review findings addressed

**P2-1.** A native fallback could label the sibling that kept the source rail ID. The regression at y=222 reproduced `NATIVE_SUPPLY_CONNECTION_OPEN` on the round 1 code. The repair resolves the host's Base Net with `endpointBelongsToNet` for each reuse. It checks the authored claim from the original candidate set by ID on the current document, then writes the fallback to the host fragment if needed. The editor applies the original fallback edits before its own connectivity rebuild partitions the rail.

The owner rebutted P2-2 in the review. Customized generated-label handling remains a planner-wide question.

## Acceptance results

All commands ran from the task worktree with `AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python"`.

```text
pnpm engines:vendor:check → 0. OK, 659 files and 125 recorded local changes.
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck → 0. Formatting passed, 74 Markdown files checked, 0 lint errors, both Knip passes and TypeScript completed.
pnpm vitest run packages/netlist2schematic-bridge scripts → 0. 443 tests passed in 41 files.
pnpm vitest run --config vitest.config.ts --mode slow --project slow --maxWorkers=1 packages/netlist2schematic-bridge → 1 as expected. 24 passed. Only the known RC golden failed at plan.slow.test.ts:147.
pnpm engines:n2s:test → 0. 2,849 Python tests, with the expected failures=1, errors=1, skipped=15. All 21 adapter tests passed.
AUTO_CANVAS_TEST_DATABASE_URL=postgresql:///auto_canvas_test_2 pnpm test:local → 0. 11,061 passed and 7 skipped.
pnpm n2s:corpus --result-policy editable --layout-budget adaptive --input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json --out-dir tmp/t258-after → 0. Processed 661, skipped 0 in 774.70 seconds.
node tmp/compare-corpus.mjs tmp/t256-main tmp/t258-after → 0. Both runs had 521 valid, 1 editable_draft and 139 failed. regressed=0, differ=0, filesChecked=1042, newlyComplete=0.
```

## Investigation results

The fixture starts with `CL.2` and `VDD.-` routed through a shared junction. The plan replaces that rail with two stubs. `CL.2` retains `separate-ground`. `VDD.-` and its marker land on `net-a3ce3c4424c118a9`. The authored Power Label is anchored to the stationary VDD instance, so its saved claim follows the host onto `net-a3ce3c4424c118a9`. Looking for that saved claim on `separate-ground` would miss a valid reuse.

Real seating moves the ground marker from (188, 142) to (188, 140). With the label at y=222, the gap increases from 79.12 to 81.12 units. Native apply saves the generated annotation, its net-name binding and its claim on the VDD fragment. With the label at y=220, the same move leaves the authored label within 80 units and adds no fallback. The browser completes both drawings. For the restored case, its final two edits still carry `separate-ground` for the editor's pre-partition state.

## Deviations and open questions

The corpus runner resumes from existing results. I preserved the round 1 output in `tmp/t258-after-round1` so the planned command would recompute every drawing.
