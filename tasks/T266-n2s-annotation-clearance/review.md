# T266 review

Dispatch: task round 1 = Codex round 1, gpt-6.2-astra. Baseline tmp/t264-lead4 = T264 at 30b50b6e: 529 valid / 2 editable_draft / 130 failed.

## Round 2 — changes-requested

Dispatch: task round 2 = Codex round 2, gpt-6.2-astra.

| # | Severity | Where | Finding | Expected fix |
| --- | --- | --- | --- | --- |
| 1 | must-fix | `annotation-clearance.ts` / `annotation-follow.ts`, gallery `f1a0b46a-…` (Common-Source Amplifier) | The leg-level check finds no clear station for `current-4`, so the marker detaches to a free fallback: the arrow lands on R_D and overlaps its "I_out = 0" caption (see `tmp/t266-png/f1a0b46a-…-after.png`). The base drawing (arrow on the drain-to-ground wire, caption below M1) is clearly better. Detaching a marker from its conductor is worse than its head touching its own route's bend. | Seat in three tiers: (a) a station whose head clears every other leg (this round's check); (b) otherwise, the best station under the base rule (any leg of the marker's own route exempt), so the marker stays on its conductor; (c) only if neither exists, the displaced free fallback with a warning. Add a test where (a) is impossible and (b) keeps the marker route-anchored. The gallery amplifier must come out as on the base (or better), with no new warning. |

Rerun all acceptance commands including the gallery into `tmp/t266-r2` and report every drawing that differs from `tmp/t264-lead4`, with before/after PNGs.

## Round 2 — accepted

Lead rerun: static checks 0; fast 2368/2369 (the one failure, `scripts/lib/codex-log.test.mjs` "reports silence once…", is timing-sensitive and passes alone, 11/11); slow only the two known failures; gallery `tmp/t266-lead2` 529/2/130, regressed 0 vs T264, only q44rkdkb5b differs (adaptive variance). The Common-Source Amplifier keeps its current arrow on the drain conductor with no warning. Diff read: ordinary text keeps authored rotation; A's free-label seats are checked against rendered marker ink and dots; current markers use leg-clear → route-exempt → free fallback tiers.

## Round 3 — lead fix (PR 269 codex review round 1)

[P2] free labels each ran a full verified replay. Lead fix (a few lines in `drawing-follow.ts`): collect the clearance-approved label edits and pass them to `apply`, which verifies the batch once and isolates a rejected label. Obstacle order is unchanged. Bridge fast tests 236/236, typecheck and lint 0 errors. Gallery `tmp/t266-lead3` vs round 2: m7jcwrpkex and q44rkdkb5b differ, and 9r4prxnen5 is refused with NATIVE_ROUTE_AUDIT_FAILED (a route crossing P3). All three are adaptive-variance drawings, and the refusal comes from routing, not labels.
