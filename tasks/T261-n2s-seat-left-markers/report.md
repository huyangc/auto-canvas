# T261 report — round 4

## Summary

Algorithm B keeps an authored ground or supply marker in place when its visible tip touches a device pin on the same net and the placement has clearance. When a marker taps the middle of an authored wire, the planner chooses its home from the devices reached by that conductor. The captured Common-Source Amplifier publishes with its original four grounds.

## Steps

| Step | Status | Evidence |
| --- | --- | --- |
| 1 | Done | Replayed the captured native plan to reproduce the electrical refusal, then ran the same worker request with the round 4 build. See the investigation below. |
| 2 | Done | A tap with no junction now joins the same-net route edge in the source conductor graph. The new test checks the recorded home after publication. |
| 3 | Done | The bridge checks the current document after each accepted seat. Both retained and proposed placements check symbol, wire and label bounds. |
| 4 | Done | The locked-marker tests distinguish a confirmed visible contact from a coincident routing landing and check the marker-specific refusal. |
| 5 | Done | All 18 marker tests pass, including the six new regressions. The captured-amplifier test checks exact ground IDs, original net membership and drawn connections after atomic replay. |
| 6 | Done | Compared all 661 cases with main and the previous round, including draft artifacts and refusal diagnostics. Rendered and inspected the SVGs for all seven newly complete drawings. |

## Review findings addressed

1. **Confirmed contact.** The adapter reads the marker's entry in `deriveDocumentContactEvidence` on the seated document and requires a device terminal on the home pin's current base net. In the regression fixture C1.1's artwork ends at x = 330 and its routing landing is x = 332. A locked ground at x = 330 publishes in place. At x = 332 the adapter reports `NATIVE_MARKER_UNSEATED` for that ground.
2. **Clearance.** Retained markers and candidate seats share the placement checks. At an intentional contact only the pin stem can meet the contacted device and its wire. The marker body, unrelated symbols, wires and labels still participate in the checks. Three publication tests place the ground over C1, across a foreign wire and over a label. Each gets a new seat and passes editor replay and the routing audit.
3. **Home pin on a tapped wire.** Each route incident in the source contact evidence joins the electrical edge for that base net. In the regression fixture the ground taps C1.1's wire at (290, 130). R1.2 is closer on the same base net. The accepted seat identifies C1.1 as its home.

Running the expanded marker suite against the implementation at `4a75c1eb` produced six failures, one for each new case. The twelve existing tests passed in that control run.

## Acceptance results

Commands ran from the worktree root with `AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python"`.

```text
pnpm --filter @icm/netlist2schematic-bridge... build → 0
node packages/netlist2schematic-bridge/dist/web-job.js tmp/t261-r4-worker-final → 0, complete, zero diagnostics
pnpm engines:vendor:check → 0, OK (712 files, 189 recorded local changes)
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck → 0
  Prettier passed, 74 Markdown files checked, lint reported 0 errors.
pnpm vitest run packages/netlist2schematic-bridge/test/leftover-markers.test.ts → 0, 18 passed
pnpm vitest run packages/netlist2schematic-bridge scripts apps/editor/src/features/auto-layout → 0, 55 files and 575 tests passed
pnpm vitest run --config vitest.config.ts --mode slow --project slow --maxWorkers=1 packages/netlist2schematic-bridge → 1 (expected)
  24 passed. The sole failure was the known serialized RC golden at plan.slow.test.ts:147.
pnpm n2s:corpus --result-policy editable --layout-budget adaptive --input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json --out-dir tmp/t261-r4 → 0
  Processed 661, skipped 0 in 882.14 seconds. 528 valid, 2 editable drafts, 131 failed.
node tmp/compare-corpus.mjs tmp/t261-main tmp/t261-r4 → 0
  Regressed 0, differed 6, checked 1042 previously valid files, newly complete 7.
node tmp/compare-corpus.mjs tmp/t261-lead5 tmp/t261-r4 → 0
  Regressed 0, differed 0, checked 1056 previously valid files, newly complete 0.
Single-drawing adaptive corpus runs for m7jcwrpkex and 4fb59zv76m → 0 each
  Both reproduced main’s project and SVG bytes. The latter draft also matched main in the full run.
```

The host fast run could bind the loopback address used by the launcher tests. In the sandbox those tests received `EPERM`, and an existing marker test exceeded five seconds under concurrent load. The host slow run could inspect worker process groups with `ps`, which the sandbox had denied.

Round 4 rebuilt the native plans for all 523 cases published on main from their captured engine wire plans. The 518 cases without leftover markers reproduced main’s project and SVG bytes exactly, including both editable drafts. Replaying the previous round’s 18 captured native plans with leftover markers reproduced 12 pairs of published files and six refusal codes.

### Gallery differences from the previous round

All 661 cases retain their previous publication status. All 530 published projects and SVGs match byte for byte, including both editable drafts. The sole change in the recorded outcomes is the diagnostic for `g47e465db5`.

`g47e465db5` failed in both runs and published no files. The adaptive search returned different engine wire plans. Replaying the plan from `tmp/t261-lead5` with the round 4 build reproduced `NATIVE_ROUTE_AUDIT_FAILED`. Replaying the round 4 plan reproduced `NATIVE_ELECTRICAL_EQUIVALENCE_FAILED`, the same diagnostic as main. Both plans have zero leftover markers.

### Gallery differences from main

| Drawing | Change | Marker or inspection result |
| --- | --- | --- |
| `2sdassf7em` | Failed → valid | Separate short leads run from the two lower current sources, I3 and I4, to upright grounds. |
| `eafrm5c3q9` | Failed → valid | The VDD bar connects to R1.1 on a short branch at the top right of the parallel load. |
| `ec4pqk2sbd` | Failed → valid | A copied VDD bar connects above the load resistor R1-copy-1. |
| `f1a0b46a-180f-47cc-9bb2-815554aa7575` | Failed → valid | Four distinct grounds terminate the input, capacitor, source and drain connections. The pre-existing current arrow remains at the lower right. |
| `faf6sbq7bc` | Failed → valid | Grounds sit on separate branches at the right-hand switch, left capacitor and central resistor. |
| `hrya6nrqet` | Failed → valid | Two short branches terminate in grounds at V4.− on the left and R1.2 on the right. |
| `tgz65cq5kt` | Failed → valid | The copied VDD bar connects above R1-copy-1-copy-1 at the top right. |
| `ced3zr4rr6` | Valid → valid | Four copied grounds follow two switch pins, C2.2 and R3.2. |
| `gn3g4kzvjv` | Valid → valid | GND1 follows M1.B. |
| `j8ap3bv7d6` | Valid → valid | GND follows MN2.S. |
| `sbdmdbt4wt` | Valid → valid | VDD1 follows M2’s auxiliary body pin. |
| `z9mewmgkst` | Valid → valid | Three grounds follow the emitter pins of QREF1, QM and Q1. |
| `xtqkr89xy3` | Failed → failed | The isolated GND1-copy-2 has no device pin on its base net. The refusal now names it with `NATIVE_MARKER_UNSEATED`. Main reported a routing-audit failure. |
| `m7jcwrpkex` | Valid → valid | The adaptive full run selected eight crossings, as in the previous round. Main selected nine. A single-drawing rerun reproduced main’s project and SVG bytes exactly. Both plans have zero leftover markers. |

## Investigation results

Replaying the original captured plan reproduced `NATIVE_ELECTRICAL_EQUIVALENCE_FAILED`. Removing `route-ui-25` separated GND5 from the drain conductor. In the captured netlist, M1.D, RD.2 and CGD.1 changed from VSS to net1. The fresh worker run reports electrical equivalence and completes editor replay. GND5 sits beside M2.D at (238, 62), GND5-copy-2 stays on M2.S, GND5-copy-2-copy-3 sits beside C1.2 at (150, 196), and GND5-copy-2-copy-3-copy-4 sits beside V6.− at (−34, 82).

## Deviations and open questions

The round 4 review specifies `tmp/t261-r4` for this run and `tmp/t261-lead5` for the previous-round comparison. The worker requires a fresh cell output directory, so the final run used a byte-for-byte copy of the captured request in a fresh job directory. The accepted exception for separately named marker-only base nets and the annotation-following work assigned to T262 still apply.
