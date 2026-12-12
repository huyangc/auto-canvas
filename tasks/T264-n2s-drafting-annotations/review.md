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

## Round 3 — changes-requested (PR 264 codex review round 2)

Dispatch: task round 3 = Codex round 3, gpt-6.2-astra. Last round within the three-round limit: make the rendered marker geometry one shared model so this class of finding closes.

| # | Severity | Where | Finding | Expected fix |
| --- | --- | --- | --- | --- |
| 1 | must-fix | `annotation-follow.ts:322-325` | The fallback displacement of a voltage (and horizontal current) marker starts from `resolveVisualAnchor`, which includes `normalOffset`, but the renderer draws at the conductor point (`drawnRouteMarkerPlacement`); a fallback moves the visible marker by the offset even with zero owner displacement. | Compute the free fallback from the rendered position. Test with the voltage-marker fixture (conductor (0,100), offset anchor (60,100)). |
| 2 | must-fix | `drafting-follow.ts:407-408` | The drafting pass rebuilds a generic `createLabelClearanceContext`, losing the rendered caption and polarity-sign obstacles from `annotationClearance`; a drafting note can land on a voltage caption or sign without a warning. | Share the rendered marker obstacles with the drafting clearance search. Test it. |
| 3 | must-fix | `annotation-clearance.ts:43-45` | `renderedInk` records only the caption of a current marker; two markers on the same conductor point can both keep their arrowheads there. | Record the rotated arrowhead bounds as occupied ink (own conductor allowed) and try another position along the segment on conflict. Test it. |

Rerun all acceptance commands including the gallery into `tmp/t264-r3`, and report every drawing that differs from round 2 (`tmp/t264-lead2`).

## Round 3 — accepted

Lead rerun: static checks 0; fast 204 files / 2357 tests pass; slow only the known RC golden failure; gallery `tmp/t264-lead3` 529/2/130, regressed 0 vs T261, 1 newly complete. Versus round 2, 3 drawings differ: m7jcwrpkex and ray97q5c2j (known adaptive variance) and q44rkdkb5b, whose routes and junctions alone changed and whose two outcomes both bridge versions reproduce — added to the adaptive-variance list.

## Round 4 — changes-requested (PR 264 codex review round 3; owner approved one extra round, 2026-12-13)

Dispatch: task round 4 = Codex round 4, gpt-6.2-astra. Beyond the three-round limit by owner decision. After this round, further non-blocking findings are carried as follow-ups.

| # | Severity | Where | Finding | Expected fix |
| --- | --- | --- | --- | --- |
| 1 | must-fix | `annotation-follow.ts:334-336` | Seating depends on annotation order: a fallback-displaced annotation is registered after earlier seats were chosen, so it can land in a seat just given to another label (reverse `source.annotations.push(value, label)` in the supply-label test). | Register unavoidable fallback positions before searching movable seats (or recheck affected seats after fallback). Test both orders give clear results. |
| 2 | must-fix | `annotation-clearance.ts:155-162` | `canSeat` checks captions and glyphs with `conflictsAt`, which excludes junction dots (`dotsAt`); a caption or polarity sign can overlap a visible dot. | Apply the dot check to rendered caption and glyph bounds, as the drafting search does. Test it. |
| 3 | must-fix | `annotation-follow.ts:443-450` | A generated cap label replaced by the authored one is still an obstacle in the clearance context. | Exclude removed annotation IDs from later clearance queries. Test it. |

Rerun all acceptance commands including the gallery into `tmp/t264-r4`, and report every drawing that differs from round 3 (`tmp/t264-lead3`). Adaptive-variance list now also includes q44rkdkb5b.

## Round 4 — accepted

Lead rerun: static checks 0; fast 204 files / 2361 tests pass; gallery `tmp/t264-lead4` 529/2/130, regressed 0 vs T261. Versus round 3, 4 drawings differ: 2bqpr5kx5c (ohn moved clear of a junction dot) and n4byvdcnar (vip moved by the fallback reservation) as intended; q44rkdkb5b and ray97q5c2j adaptive variance.
Slow suite: besides the known RC golden failure, `web-job.slow.test.ts` "skips the rail attempt when the first of 25 RC Cells needs the full plain budget" fails. The lead reproduced the failure alone on the committed round-3 code (8274dd0e, which passed it in the round-3 full run), so it depends on machine timing, not on this round.
