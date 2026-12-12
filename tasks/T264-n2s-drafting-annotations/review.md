# T264 review

Dispatch: task round 1 = Codex round 1, gpt-6.2-astra (hard: ownership, re-anchoring, replay and verifier coupling). Baseline tmp/t264-base = T261 at 672473b8: 528 valid / 2 editable_draft / 131 failed.

## Round 1 — accepted

Acceptance rerun by the lead: vendor check OK; format, docs, deadcode, typecheck 0; lint 0 errors (warnings 5564 -> 5567, non-null assertions); fast 202 files / 2346 tests pass; slow only the known RC golden failure; gallery `tmp/t264-lead1` 528/2/131, regressed 0 vs T261, 360 drawings differ, identical to the implementer's run. Lead looked at the Common-Source Amplifier (one VDD, I_out arrow on the drain wire, + V1 − beside C_GS; minor: "+" touches the C_GS wire) and at 2b6xxwhh59 and hcxjndfa8e (stray V_DD text replaced by the authored label on the supply symbol).

| # | Severity | Where | Finding | Expected fix |
| --- | --- | --- | --- | --- |
| 1 | note | Common-Source Amplifier | The "+" of the voltage note touches the C_GS wire; "I_out = 0" sits below M1 rather than at its arrow. | Readability polish, not blocking. |

## Round 2 — changes-requested (PR 264 codex review round 1)

Dispatch: task round 2 = Codex round 2, gpt-6.2-astra.

| # | Severity | Where | Finding | Expected fix |
| --- | --- | --- | --- | --- |
| 1 | must-fix | `annotation-follow.ts:384-392` | Duplicate generated caps are matched only near the initial preferred position, before `nearSeat` tries other positions; a quarter-leg seat near a generated cap keeps two labels for one supply, or the authored seat is rejected needlessly. | Match generated caps against each candidate's resolved position. Test it. |
| 2 | must-fix | `annotation-follow.ts:303-307` | A failed re-anchor queues the displaced free position without registering it in `clearance`, so later annotations can overlap it. | Register the fallback annotation in the clearance context before continuing. Test it. |
| 3 | must-fix | `annotation-follow.ts:411-424` | Voltage route markers are measured at the offset anchor, but `render-svg/src/render.ts` draws their caption and polarity at the conductor point from `drawnRouteMarkerPlacement`; a seat can pass clearance yet overlap when rendered. | Measure the rendered voltage-marker geometry (same placement function as the renderer). Test it. |

Rerun all acceptance commands including the gallery into `tmp/t264-r2`, and report every drawing that differs from round 1 (`tmp/t264-lead1`).

## Round 2 — accepted

Lead rerun: static checks 0; fast 204 files / 2351 tests pass; slow only the known RC golden failure; gallery `tmp/t264-lead2` 528/2/131, regressed 0 vs T261, 1 drawing differs from round 1 (m7jcwrpkex, adaptive variance). 4fb59zv76m stayed a draft in the lead's run (the implementer's run refused it), confirming it as adaptive variance.
