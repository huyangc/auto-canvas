# T261 report — round 3

## Summary

Algorithm B keeps an authored marker upright when a fine-grid seat fits, retries a marker whose seat another marker vacates, and can draw a short two-bend lead around a wire. All three regression drawings publish through the editor's atomic replay with a clean routing audit. The captured Common-Source Amplifier publishes with its four authored grounds.

## Steps

| Step | Status | Evidence |
| --- | --- | --- |
| 1 | Done | Replayed the captured amplifier request. The electrical comparison and individual grounds are recorded below. |
| 2 | Done | The planner finds the original conductor for routed markers and pin contacts. The retry test checks plan order and the home pin recorded for each accepted seat. |
| 3 | Done | Each orientation gets a coarse pass, a fine pass and bounded two-bend detours. Deferred markers are retried in plan order against the updated drawing. The editor replays each accepted seat. |
| 4 | Done | The enclosed-pin test checks the marker ID and `NATIVE_MARKER_UNSEATED`. The locked-marker test checks that the edit engine's transaction rejection reaches the caller. |
| 5 | Done | The ten marker tests cover routed and contact-only copies, the amplifier, refusals, normalized routes and the three round 3 regressions. |
| 6 | Done | Compared all 661 drawings with main and round 2, including draft artifacts and refusal diagnostics. Rendered and inspected all seven newly complete SVGs. |

## Review findings addressed

1. **Preserve the authored orientation.** In the RC fixture a sideways coarse seat and an upright 12-unit lead both fit. Round 2 rotated the ground to 270 degrees. Round 3 searches all anchors and distances for the authored orientation before rotating. The editor publishes the upright ground with its pin at (332, 76).
2. **Retry a blocked marker.** The plan lists `copy` before `z-copy`. The latter starts at (330, 90), occupying the only free seat beside C1.1. Round 2 refused `copy`. Round 3 seats `z-copy` beside R1.2, then seats `copy` beside C1.1. Only markers with failed trials carry over to the next pass. A pass that seats none returns its first diagnostic.
3. **Route around a short obstruction.** A foreign wire below C1.1 and an enclosing wire prevent a straight or one-bend connection. Round 2 refused the ground. Round 3 tries two-bend leads in increasing total grid length within the existing search radius. The published lead runs from (332, 64) through (332, 66) and (346, 66) to (346, 68). Its three orthogonal legs total 18 units. The same clearance, transaction and routing checks apply to these trials.

## Acceptance results

Commands ran from the worktree root with the staged interpreter.

```text
export AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python"
pnpm --filter @icm/netlist2schematic-bridge... build → 0
node packages/netlist2schematic-bridge/dist/web-job.js tmp/t261-r3-worker → 0, complete, zero diagnostics
pnpm engines:vendor:check → 0, OK, 712 files and 189 recorded local changes
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck → 0
  Prettier passed, 74 Markdown files checked, lint reported 0 errors.
pnpm vitest run packages/netlist2schematic-bridge scripts apps/editor/src/features/auto-layout → 0
  55 files and 567 tests passed with host loopback access.
pnpm vitest run --config vitest.config.ts --mode slow --project slow --maxWorkers=1 packages/netlist2schematic-bridge → 1 (expected)
  24 passed. The sole failure was the known serialized RC golden at plan.slow.test.ts:147.
pnpm n2s:corpus --result-policy editable --layout-budget adaptive --input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json --out-dir tmp/t261-r3 → 0
  Processed 661, skipped 0 in 845.77 seconds. 528 valid, 2 editable drafts, 131 failed.
node tmp/compare-corpus.mjs tmp/t261-main tmp/t261-r3 → 0
  Regressed 0, differed 6, checked 1042 previously valid files, newly complete 7.
node tmp/compare-corpus.mjs tmp/t261-lead2 tmp/t261-r3 → 0
  Regressed 0, differed 2, checked 1056 previously valid files, newly complete 0.
Single-drawing reruns of the same adaptive corpus command → 0 each
  4fb59zv76m in 172.10 seconds and m7jcwrpkex in 128.08 seconds.
  Both reproduced the project and SVG from main byte for byte.
```

The sandboxed fast run hit a loopback bind restriction in the launcher tests. The sandboxed slow run also failed its first-of-25-cells budget test and could not inspect the cancellation worker with `ps`. The host reruns above exercised the same commands, including those tests.

### Gallery changes from round 2

All 661 publication statuses match round 2. Published bytes differ for the three drawings below. All 131 failed drawings have the same refusal stage, code and message.

Replaying the 518 round 2 published plans without leftover markers produced byte-identical project/SVG pairs in round 3, including both editable drafts. Of the 18 captured round 2 plans with leftover markers, 16 reproduced their project/SVG bytes or their refusal. The two changed pairs are the upright grounds below.

| Drawing | Change | Verification |
| --- | --- | --- |
| `ced3zr4rr6` | Valid in both runs. The ground at pin 2 of X1-copy-1-copy-1-3 now stands upright at (262, 76). Round 2 rotated it 90 degrees at (274, 72). | The three other authored ground seats match round 2. Replaying its captured plan reproduces the orientation change. |
| `gn3g4kzvjv` | Valid in both runs. GND1, on M1.B, now stands upright at (44, 86). Round 2 rotated it 90 degrees at (14, 64). | Replaying round 2's captured plan reproduces the change. |
| `4fb59zv76m` | Editable draft in both runs. The adaptive run completed 15 of 30 nets. Main and round 2 completed 16. | There are zero leftover markers. Both bridge versions produce identical bytes on each captured plan. The single-drawing round 3 rerun reproduced main's and round 2's project and SVG exactly. |

### Gallery changes from main

| Drawing | Main → round 3 | Change or SVG inspection |
| --- | --- | --- |
| `2sdassf7em` | Failed → valid | Separate vertical leads end in grounds below I3 and I4. |
| `eafrm5c3q9` | Failed → valid | The VDD bar branches from R1.1, above and to the right of the parallel load. |
| `ec4pqk2sbd` | Failed → valid | The copied VDD connects by a short branch above R1-copy-1. |
| `f1a0b46a-180f-47cc-9bb2-815554aa7575` | Failed → valid | The four grounds are visible at the input, capacitor, source and drain. The separate current-arrow annotation remains at the lower right. |
| `faf6sbq7bc` | Failed → valid | Distinct ground branches terminate at the switch, capacitor and resistor. |
| `hrya6nrqet` | Failed → valid | Two grounds are adjacent to V4.− and R1.2 on opposite sides of the circuit. |
| `tgz65cq5kt` | Failed → valid | The copied VDD connects above R1-copy-1-copy-1. |
| `ced3zr4rr6` | Valid → valid | Four copied grounds follow two switch pins, C2.2 and R3.2. |
| `gn3g4kzvjv` | Valid → valid | GND1 follows M1.B. |
| `j8ap3bv7d6` | Valid → valid | GND follows MN2.S. |
| `sbdmdbt4wt` | Valid → valid | VDD1 follows M2's auxiliary body pin. |
| `z9mewmgkst` | Valid → valid | The three grounds follow the emitter pins of QREF1, QM and Q1. |
| `m7jcwrpkex` | Valid → valid | The adaptive run selected the round 2 plan with eight crossings. A single-drawing run reproduced main's nine-crossing project and SVG byte for byte. Both bridge versions replay each captured plan identically. |
| `4fb59zv76m` | Draft → draft | The full run selected a different engine checkpoint. The single-drawing rerun reproduced main, as detailed above. |
| `g47e465db5` | Failed → failed | The adaptive candidate reached the routing audit. The candidate captured on main failed electrical equivalence. Each captured plan gives the same refusal on both bridge versions. |
| `xtqkr89xy3` | Failed → failed | The isolated GND1-copy-2 has no same-base home pin. Round 3 names the marker in its refusal. Main reported the routing audit. |

## Investigation results

The original worker lost the drain connection when it removed `route-ui-25`. M1.D, RD.2 and CGD.1 changed from VSS to net1, and verification refused publication. With the same worker request, round 3 reports electrical equivalence. GND5 follows M2.D at (238, 62), GND5-copy-2 stays on M2.S, GND5-copy-2-copy-3 follows C1.2 at (150, 196), and GND5-copy-2-copy-3-copy-4 follows V6.− at (−34, 82). The amplifier test checks exact ground IDs, original net membership and a drawn conductor to each home pin after the editor transaction.

## Deviations and open questions

The round 3 review names `tmp/t261-r3` as the output directory and `tmp/t261-lead2` as the round 2 comparison. The previously approved exception for separately named marker-only base nets and the annotation placement work assigned to T262 still apply.
