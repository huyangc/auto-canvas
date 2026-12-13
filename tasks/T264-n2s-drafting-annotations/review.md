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

## Round 5 — changes-requested (pre-merge gpt-6.2-sol review after rebase onto main 47f9db7e)

The hook rounds ran on `gpt-6.3-astra`, so the lead ran the manual `gpt-6.2-sol` review before merge (`tmp/pr264-sol.txt`). It found one P1, which blocks the merge. Owner authorised the merge on 2026-12-13, and the workflow requires blocking findings to be fixed before it. The P2 items are carried (see below).

Dispatch: task round 5 = Codex round 5, gpt-6.2-astra. Blocking fix only.

| # | Severity | Where | Finding | Expected fix |
| --- | --- | --- | --- | --- |
| 1 | must-fix | `marker-clearance.ts:185-196` (lead check), `marker-clearance.ts:146` (body check), seat search in `leftover-markers.ts` | Drafting text is in `createLabelClearanceContext`, so a movable drafting note that covers the only attachment point rejects every seat. The drawing is then refused with `NATIVE_MARKER_UNSEATED`. Reproduction: add a free drafting text `X` at `(332, 68)` to the copied-ground RC fixture. It publishes without the note and is refused with it. The plan (lines 73-75) says never refuse a drawing for drafting alone. | Keep every electrical and label check. If the search finds no seat and drafting text is the only reason, search again with drafting text ignored, so the drafting follow pass can move the note, or warn when it cannot. Drafting text must stay an obstacle in the first search, so ordinary drawings keep their seats. Add a regression test with the reproduction: the drawing publishes, and the note is either clear of the new marker and lead or carries the displacement warning. |

Carried as follow-ups, not in this round:

- (P2) An upright drafting note that follows a replaced vertical route copies `shape.rotation`. T266 (PR 269) already fixes this in `detachRemovedAnchors`.
- (P2) A current-marker free fallback uses the caption position, not the displaced arrowhead and bearing (`annotation-follow.ts:326-331`).
- (P2) Lead clearance reads generic label bounds and misses polarity signs drawn outside the caption (`marker-clearance.ts:187-193`). It should reuse the rendered ink from `annotationClearance`.

Acceptance: rerun every acceptance command, including the gallery into `tmp/t264-r5`. Compare it with `tmp/t264-rebased`, the rebased round-4 code, and report every drawing that differs.

## Round 5 — accepted

The Codex round was cut off by an app restart after implementing and testing the fix, before its gallery run and report. The lead reviewed the diff and reran acceptance:

- Static checks all exit 0.
- Fast tests: 212 files, 2536 tests, all pass.
- Slow tests fail only on two tests:
  - the known RC golden test;
  - the known timing-dependent 25-RC-cells test.
- Gallery `tmp/t264-lead5`: 528 valid / 1 draft / 132 refused, identical to the rebased round-4 run `tmp/t264-rebased` (0 drawings differ). Against main before T261 (`9d0d629b`): regressed 0, newly complete 7.

The fix:

- The seat search first runs with drafting text as an obstacle.
- If no marker can be seated, a marker that only movable drafting text blocked is retried once with that text ignored.
- The drafting follow pass then moves the note.
- An exhausted edit budget is returned as a failure, so it takes part in that retry instead of throwing at once.

## Round 6 — changes-requested (gpt-6.2-sol review of the rebased round-5 head 6fe7cf3d)

The rebased head is `6fe7cf3d`, on main `eba4cfeb` after T267 merged. Its review (`tmp/pr264-sol2.txt`) found a second P1. Round 5 only retries when the blocking ink is movable drafting text. Two cases still refuse an electrically valid circuit:

- a locked note (the round-5 test "preserves the attachment obstacle when a locked stroke fixes its touching note" asserts this refusal);
- blocking ink that is not drafting text, such as a stroke or a free annotation label.

Dispatch: task round 6 = Codex round 6, gpt-6.2-astra. Blocking fix only.

| # | Severity | Where | Finding | Expected fix |
| --- | --- | --- | --- | --- |
| 1 | must-fix | `leftover-markers.ts:363-372` (`blocksLabel` callback and the stalled-search retry), `marker-clearance.ts` | The plan (lines 73-75) says never refuse a drawing for drafting alone. A drawing is still refused when ink that cannot move blocks the only seat: a locked note, a stroke, or a free annotation label. | Keep the strict first search unchanged. When the search stalls, retry with all non-electrical ink ignored: every drafting object of any kind, locked or not, and annotation label ink. Symbol bodies, pins, wires of other nets, the `auditRouting` check and the edit budget all still apply. Locks are preserved: a locked object never moves. After the follow passes, any drafting object or label that still overlaps the new marker or its lead adds one warning diagnostic and the drawing publishes. Replace the round-5 locked-stroke test with one that expects publication and the warning. Add a test where a non-text drafting object, or a free annotation label, blocks the only seat. |

The three P2 items in this review are the same as in round 5 and stay carried.

Acceptance: rerun every acceptance command, including the gallery into `tmp/t264-r6`. Compare it with `tmp/t264-lead5` and report every drawing that differs.

## Round 6 — accepted

The lead reran acceptance:

- Static checks all exit 0.
- Fast tests: 213 files, 2547 tests, all pass.
- Slow tests fail only on the known RC golden test.
- Gallery `tmp/t264-lead7`: 528 valid / 1 draft / 132 refused, with 0 drawings differing from round 5 (`tmp/t264-lead5`). Against main before T261 (`9d0d629b`): regressed 0, newly complete 7.

The fix:

- The seat search stays strict until it stalls. A marker blocked only by label or drafting ink is then retried without ink checks. Symbols, pins, other nets' wires, `auditRouting` and the edit budget still apply.
- Locks are unchanged.
- After every follow pass, any drafting object or label still overlapping a seated marker or its lead gets one warning. This includes the pieces of a lead that a junction split.
