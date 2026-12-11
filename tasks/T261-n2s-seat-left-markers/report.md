# T261 report — round 2

## Summary

Algorithm B can replay an engine-marker repair and an authored-marker seat together when a temporary commit splits the original lead. It also finds the 12-unit lead that the coarse search missed on a two-unit grid. Both regression drawings now pass native verification and the editor's atomic transaction. The captured Common-Source Amplifier publishes with its four authored grounds.

## Steps

| Step | Status | Evidence |
| --- | --- | --- |
| 1 | Done | Replayed the captured worker request in a fresh directory. The original electrical difference and the verified result are recorded below. |
| 2 | Done | The planner retains round 1's ranking by original conductor and proximity, including the lead-approved exception for named marker-only pieces. |
| 3 | Done | The adapter uses the original planned lead for the footprint repair in a combined replay. The authored marker can use every document-grid distance inside the existing search radius. |
| 4 | Done | An enclosed pin still reports the marker ID and `NATIVE_MARKER_UNSEATED`. A free seat blocked by a layout lock reports the edit-engine rejection and the lock owner. |
| 5 | Done | Added three regression tests for the normalized branch, the constrained grid seat and the locked marker. The existing RC and amplifier assertions pass. |
| 6 | Done | Compared all 661 drawings with main and round 1, checked failed diagnostics and draft artifacts, and rendered and inspected all seven newly complete SVGs. |

## Review findings addressed

1. **Post-commit junction in the editor transaction.** The footprint search reads obstacles from the current drawing, but takes the route ID, net hint and endpoints for a combined repair from the plan. Each accepted prefix has already executed atomically from the source. An authored marker extends a stub only when the plan explicitly creates its junction. A failed transaction retains its diagnostic if no trial succeeds. The regression overlaps two routes from C1.2 up to a bend. Normalizing them creates a branch junction there, and a foreign wire forces a ground footprint repair before the copied ground can move. Round 1 reported `NATIVE_MARKER_UNSEATED`. Round 2 publishes both edits with a clean browser audit.
2. **Skipped grid positions.** The adapter first runs the original coarse search across the available anchors. If that fails it tries the remaining grid-cell offsets inside the same Manhattan distance limit, in all four orthogonal orientations. In the constrained RC case an 8-unit lead places the ground against the capacitor and a 16-unit lead reaches the lower wire. Round 1 refused the drawing. Round 2 connects C1.1 at (332, 64) to the marker pin at (332, 76), and the editor publishes it.

## Acceptance results

Commands ran from the worktree root. The fast suite used host loopback access and the slow suite used host process-table access for its cancellation test.

```text
export AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python"
pnpm --filter @icm/netlist2schematic-bridge... build → 0
node packages/netlist2schematic-bridge/dist/web-job.js tmp/t261-r2-job → 0, complete, no diagnostics
pnpm engines:vendor:check → 0, OK, 712 files, 189 recorded local changes
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck → 0
  Prettier passed, 74 Markdown files checked, lint reported 0 errors.
pnpm vitest run packages/netlist2schematic-bridge scripts apps/editor/src/features/auto-layout → 0
  55 files passed, 564 tests passed.
pnpm vitest run --config vitest.config.ts --mode slow --project slow --maxWorkers=1 packages/netlist2schematic-bridge → 1 (expected)
  24 passed. The sole failure is the known serialized RC golden in plan.slow.test.ts:147.
pnpm n2s:corpus --result-policy editable --layout-budget adaptive --input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json --out-dir tmp/t261-r2 → 0
  Processed 661, skipped 0 in 818.58 seconds.
node tmp/compare-corpus.mjs tmp/t261-main tmp/t261-r2 → 0
  Main 521 valid, 2 editable drafts, 138 failed. Round 2 528 valid, 2 editable drafts, 131 failed.
  Regressed 0, differed 6, checked 1042 previously valid files, newly complete 7.
node tmp/compare-corpus.mjs tmp/t261-lead tmp/t261-r2 → 0
  Regressed 0, differed 1, checked 1056 previously valid files, newly complete 0.
pnpm n2s:corpus --result-policy editable --layout-budget adaptive --input-dir tmp/t261-r2-isolated/m7jcwrpkex --catalog tmp/inputs/gallery/catalog.json --out-dir tmp/t261-r2-isolated/run → 0
  Processed the single drawing in 117.33 seconds. Both published files match main byte for byte.
```

### Gallery changes from main

| Drawing | Main → round 2 | Layout change or SVG inspection |
| --- | --- | --- |
| `2sdassf7em` | failed → valid | The two grounds terminate the separate vertical leads below I3 and I4. |
| `eafrm5c3q9` | failed → valid | VDD1 sits beside R1.1 at the upper right of the parallel RLC load. |
| `ec4pqk2sbd` | failed → valid | The copied VDD joins the top of R1-copy-1 on a short branch, clear of the resistor. |
| `f1a0b46a-180f-47cc-9bb2-815554aa7575` | failed → valid | Four grounds appear at the input, capacitor, source and drain. The existing current arrow remains away from the circuit. |
| `faf6sbq7bc` | failed → valid | The grounds at the switch, capacitor and load resistor each finish a visible branch. |
| `hrya6nrqet` | failed → valid | The two grounds are next to R1.2 and V4.− on opposite sides of the drawing. |
| `tgz65cq5kt` | failed → valid | The copied VDD bar meets a short branch above the resistor at the upper right. |
| `ced3zr4rr6` | valid → valid | Four copied grounds follow two switch pins, C2.2 and R3.2. |
| `gn3g4kzvjv` | valid → valid | GND1 follows the bulk pin of M1. |
| `j8ap3bv7d6` | valid → valid | GND follows MN2.S. |
| `sbdmdbt4wt` | valid → valid | VDD1 follows the auxiliary body landing of M2 on its original base net. |
| `m7jcwrpkex` | valid → valid | The adaptive engine selected a different wire plan with 8 crossings instead of 9. This drawing has no leftover markers. |
| `z9mewmgkst` | valid → valid | Three grounds follow the emitter pins of QREF1, QM and Q1. |
| `xtqkr89xy3` | failed → failed | The refusal changed from the routing audit on main to `NATIVE_MARKER_UNSEATED`. The isolated GND1-copy-2 has no same-base home pin. |
| `g47e465db5` | failed → failed | A different adaptive candidate reached the route audit. Main's candidate failed electrical equivalence. The drawing has no leftover markers. |

### Gallery changes from round 1

All 661 publication statuses match. Both editable drafts and 527 of 528 valid project/SVG pairs are byte-identical. Comparing publication artifacts and failure codes/messages yields exactly three differences.

| Drawing | Round 1 → round 2 | Check |
| --- | --- | --- |
| `zsgcm4w69n` | Marker-seat refusal → electrical-equivalence refusal | Both leftover grounds are now seated. The full run returns the same electrical refusal as main. See the conductor comparison below. |
| `g47e465db5` | Electrical-equivalence refusal → route-audit refusal | The timed engine search selected a different candidate. Both bridge versions give the same electrical refusal for round 1's captured plan and the same route-audit problems for round 2's captured plan. |
| `m7jcwrpkex` | Valid → valid, project and SVG changed | Replaying either captured plan through both bridge versions yields identical bytes for that plan. The isolated round 2 run reproduced main's project and SVG exactly. The project/SVG SHA-256 prefixes are `6ef57bdcbceb43` / `59ff24d5e8570c` for the main and round 1 plans, and `86bbe6d53d20e6` / `c3c96bd2b1411f` for the round 2 plan. |

## Investigation results

**Captured amplifier.** The pre-T261 worker rejected the layout after removal of `route-ui-25` separated GND5 from the grounded drain net. M1.D, RD.2 and CGD.1 changed from VSS to net1. In the round 2 worker run the electrical graphs agree. GND5 is seated at (238, 62) by M2.D, GND5-copy-2 stays on M2.S, GND5-copy-2-copy-3 is seated at (150, 196) by C1.2, and GND5-copy-2-copy-3-copy-4 at (−34, 82) by V6.−. The amplifier test verifies physical conductors and exact marker IDs on the editor's committed drawing.

**Gallery drawing `zsgcm4w69n`.** Replaying round 1's captured plan moved P2 to (172, 130) using its planned lead, and seated GND1-copy-3 at (76, 246) beside I2.− and GND1-copy-4 at (198, 372) beside M4.S. Both pairs retain their original base nets. The resulting electrical graph still differs from the source. For example, the candidate puts C1.1, C1.2 and P2.P on one base net while the source places them on three different nets. The existing electrical verifier refuses the candidate.

## Deviations and open questions

The round 2 review specifies `tmp/t261-r2` as the gallery destination and `tmp/t261-lead` as the additional comparison. Drawings without authored markers to seat retain the existing engine-only seating path. The previously approved exception for separately named marker-only base nets and the annotation placement work assigned to T262 remain in effect.
