# T266 report — round 3

## Summary

Algorithm B can now move a free net or power label into a seat vacated by an earlier label. The ordinary path verifies all clearance-approved moves in a single replay. If verification rejects the batch, the bridge retries the moves in order and keeps each rejected label's original ink occupied.

## Steps

| Plan step | Status | Evidence |
| --- | --- | --- |
| 1. Detached drafting text | Done in round 1 | The vertical-wire fixture covers all four authored rotations. |
| 2. Free net and power labels | Done | The bridge measures the settled seats and checks them against rendered marker ink, junction dots and occupied label positions. The round 3 fixtures cover both reuse and rejection of a vacated seat. |
| 3. Current arrow shaft | Done in rounds 1–2 | The straight, avoidable-bend and parallel-return fixtures exercise the station search. |
| 4. Gallery comparison | Done | All 531 T264 publications match byte-for-byte. Five drawings differ from lead3, including one restored publication. |

## Review findings addressed

The latest review identified one must-fix in `followFreeLabels`. The bridge now starts with the occupied positions of the source free labels, the labels Algorithm A proposes to move and the seated route markers. Each accepted seat replaces the label's prior ink bounds in the clearance context. A skipped proposal leaves those bounds in place.

If the batch fails verification, the bridge rebuilds clearance from the last verified drawing. It advances each label's position only after its individual replay succeeds. A later move that depends on a rejected move receives the existing overlap warning. The same rule covers chains of dependent moves.

## Acceptance results

Native runs used `AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python"`. The round 3 review specified `tmp/t266-r3` for the fresh corpus.

```text
pnpm engines:vendor:check → 0. OK, 712 files at e19aad88dd342afddd5ed95529fadfbb92878389, 189 recorded local changes.
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck → 0. Formatting passed, 74 documentation files checked, lint reported 0 errors and 5,567 warnings. Both knip passes and tsc completed.
pnpm vitest run packages/netlist2schematic-bridge packages/auto-layout scripts apps/editor/src/features/auto-layout → 0. All 2,371 tests in 207 files passed in 316.70 seconds with the final fixtures.
pnpm vitest run --config vitest.config.ts --mode slow --project slow --maxWorkers=1 packages/netlist2schematic-bridge → 1 on retry. 23/25 passed in 116.23 seconds. The RC drawing JSON golden differed, and the first of 25 RC Cells returned undefined where the test expected complete. Both failures are listed in the plan.
pnpm n2s:corpus --result-policy editable --layout-budget adaptive --input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json --out-dir tmp/t266-r3 → 0. Processed all 661 in 1,291.85 seconds. 529 valid, 2 editable drafts, 130 failed.
node tmp/compare-corpus.mjs tmp/t264-lead4 tmp/t266-r3 → 0. Regressed 0, differ 0, filesChecked 1058, newlyComplete 0.
node tmp/compare-corpus.mjs tmp/t266-lead3 tmp/t266-r3 → 0. Regressed 0, differ 2, filesChecked 1056, newlyComplete 1.
node tmp/t261-render.cjs <svg> → 0 for each available before/after SVG of the five changed drawings. PNGs are linked below.
```

## Investigation results

### Regression evidence

The fixture gives Algorithm A three free labels. OUT's proposed seat covers a voltage sign. REF can move to its wire, and SIG's wire moves into the row REF vacates. The test measures the ink to establish that SIG's seat intersects REF's old ink and clears REF's new ink. In the rejection variant, the verified replay runs the real Edit Engine with REF locked. The test checks both retained anchors and the distinct verification and overlap warnings.

| Behavior | T264 base `30b50b6e` | Pre-fix `852ed51a` | Round 3 |
| --- | --- | --- | --- |
| Two clear seats and one blocked seat | OUT moves onto the voltage sign | SIG stays free at (180, 872) | Only REF and SIG enter the verified batch, both take their wire seats, and OUT keeps its prior position with an overlap warning |
| REF rejected during verification | SIG moves onto REF's retained ink | SIG is dropped before the verifier sees the pair | The verifier receives both proposals. REF stays at its old seat and blocks SIG during isolation |

Both new regression tests fail on the T264 base and on the pre-fix branch. Across the three focused files, T264 passed 2 of 10 (straight wire and tight return), the pre-fix branch passed 8 of 10, and round 3 passed all 10. Logs are in `tmp/t266-r3-label-{base,head,green}.log`.

### Drafting glyph rotation and shaft clearance

Ordinary drafting text renders with `draftTextTurn(object)`, which reads the authored rotation. Multipart polarity notation positions its signs using the composed bearing and draws their glyphs upright. The callout renderer uses the resolved rotation on its SVG text group. The existing detach path therefore keeps the authored rotation for ordinary text and the composed bearing for polarity layouts and callouts.

The current-arrow fixtures check that a straight wire keeps the original station at `t=0.98`, a clear middle station on a bent wire moves the arrow to `t=0.5`, and a tight parallel return keeps the marker on its conductor without warning when every station touches the return leg.

### Fixed-plan gallery controls

Replaying the 531 published T264 native plans with the round 3 bridge reproduced every project and SVG byte-for-byte. These include the two editable drafts and all 497 publications without the affected features. The Common-Source Amplifier's current arrow stayed on the drain conductor at `t=1` with normal offset 56 and zero drawing warnings. Evidence is in `tmp/t266-r3-gallery-analysis-t264-lead4-fixed.json`.

Replaying the 530 published lead3 plans reproduced 529 project/SVG pairs. The remaining editable draft, cascoded FIA `8pvqfhsxqr`, exhibits the reported bug on the same native plan. VCM moves away from (465, 295). Its former ink would overlap the proposed Vo+ seat by 10.63 × 8.94 drawing units. Vo+ moves from open space at (620, 235) to (478, 288), just below S8's left terminal. The new seat clears the seated VCM and junction dots, and the overlap warning disappears. All other annotations, parts and routes match. The T264 plan for this draft routed 7 of 15 nets, while the lead3 plan routed 5 of 15. Measurements are in `tmp/t266-r3-gallery-probe.log`. [Before](../../tmp/t266-png/round-3/fixed-lead3/8pvqfhsxqr-fixed-before.png) · [After](../../tmp/t266-png/round-3/fixed-lead3/8pvqfhsxqr-fixed-after.png)

### Fresh gallery comparison with lead3

All 661 fresh outcomes match T264. The 1,062 project and SVG files, including both editable drafts, are byte-identical, and all 139 drawing warnings match. Against lead3, 526 of 530 drawings published in both runs match byte-for-byte. The comparator covers valid drawings. Checking the drafts and the restored publication brings the total to five differences. All five IDs are in the plan's list of known adaptive-search variance. The underlying comparisons are in `tmp/t266-r3-gallery-analysis-{t264-lead4,t266-lead3}.json`.

| Drawing | Change in the fresh run | Rendered evidence |
| --- | --- | --- |
| Folded-cascode input stage with class-AB output, `4fb59zv76m` | The editable draft matches T264. Adaptive routing changed the wire and junctions on `net-ui-14` from 13 core segments to 5. Draft completion went from 16/30 nets and 40/82 terminals to 15/30 and 35/82. There are no affected annotations or drawing warnings. | [Before](../../tmp/t266-png/round-3/t266-lead3/4fb59zv76m-before.png) · [After](../../tmp/t266-png/round-3/t266-lead3/4fb59zv76m-after.png) |
| Cascoded FIA, `8pvqfhsxqr` | The editable draft matches T264. Adaptive routing changed four signals and increased completion from 5/15 nets and 21/54 terminals to 7/15 and 30/54. Vo+ now sits on its wire and VCM moves along its wire from `t=0.25` to `0.5`. The warning on Vo+ disappears. The fixed-plan comparison above isolates the effect of label clearance. | [Before](../../tmp/t266-png/round-3/t266-lead3/8pvqfhsxqr-before.png) · [After](../../tmp/t266-png/round-3/t266-lead3/8pvqfhsxqr-after.png) |
| Cryo-CMOS voltage reference, `9r4prxnen5` | Candidate 3 restores the valid T264 drawing, including its original drafting warnings on `arrow-3` and `note-4`. Lead3 selected candidate 2, whose wire crosses P3. Replaying candidate 2 with this bridge reproduces the same `NATIVE_ROUTE_AUDIT_FAILED` refusal. Lead3 produced no SVG for this case. | [After](../../tmp/t266-png/round-3/t266-lead3/9r4prxnen5-after.png) |
| Unit Current Cell, `m7jcwrpkex` | The valid drawing matches T264. Only the signal connecting M1.S, M2.G, M3.G, X2_3.A and X2_4.Y changes. Its shorter path reduces the drawing's crossings from 9 to 8, bends from 39 to 38, and total wire length from 6,530 to 5,986. Both versions have zero drawing warnings. | [Before](../../tmp/t266-png/round-3/t266-lead3/m7jcwrpkex-before.png) · [After](../../tmp/t266-png/round-3/t266-lead3/m7jcwrpkex-after.png) |
| Hybrid-Tuned Differential Ring VCO Cell, `q44rkdkb5b` | The valid drawing matches T264. The M3.G–M6.D–R3.2 trace reroutes around the right bank, increasing crossings from 11 to 12 and wire length from 5,800 to 5,928. Both versions have 37 bends, identical annotations and the same warnings. | [Before](../../tmp/t266-png/round-3/t266-lead3/q44rkdkb5b-before.png) · [After](../../tmp/t266-png/round-3/t266-lead3/q44rkdkb5b-after.png) |

## Deviations and open questions

The first slow run passed 22 of 25 tests. In addition to the two known failures, the engine-abort test timed out waiting for its temporary PID file before it could exercise the abort assertion. The complete slow-suite retry passed that test. Fast runs used two workers, and slow runs used the plan's single worker. Detailed logs are in `tmp/t266-r3-{vendor,static-final,fast-final,slow,slow-retry,corpus}.log`.
