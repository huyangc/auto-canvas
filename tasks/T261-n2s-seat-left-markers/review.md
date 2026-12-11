# T261 review

Dispatch: task round 1 = Codex round 1, gpt-6.2-astra (hard: seating search, replay and verifier coupling). Main gallery baseline in tmp/t261-main: 521 valid / 2 editable_draft / 138 failed.

## Round 1 — accepted

Reviewed: `git diff d15fd3cc` on `task/T261-n2s-drafting-follow`; acceptance
rerun by the lead.

| # | Severity | Where | Finding | Expected fix |
| --- | --- | --- | --- | --- |
| 1 | note | `leftover-markers.ts` | A named marker alone on its own base net (a separate piece of a multi-base supply, 16 in the gallery) is kept where it was, not seated. | Lead decision: keep (seating would refuse 11 valid drawings); make such markers follow the circuit in T262 with the other drafting. |
| 2 | note | `z9mewmgkst` | Q1's seated ground lands on the authored I_C,M current arrow. | Annotation placement is T262. |

Acceptance rerun:

```text
pnpm engines:vendor:check → OK
format / docs / lint (0 errors) / deadcode / typecheck → 0
pnpm vitest run packages/netlist2schematic-bridge scripts apps/editor/src/features/auto-layout → 55 files, 561 tests pass
slow bridge suite → 24 pass, 1 known RC golden failure
pnpm n2s:corpus … --out-dir tmp/t261-lead → 0
node tmp/compare-corpus.mjs tmp/t261-main tmp/t261-lead → 528/2/131 (main 521/2/138), regressed 0, differ 5 (ced3zr4rr6, gn3g4kzvjv, j8ap3bv7d6, sbdmdbt4wt, z9mewmgkst: markers left behind now seated), newly complete 7
```

## Round 2 — changes-requested (PR 259 codex review round 1)

Dispatch: task round 2 = Codex round 2, gpt-6.2-astra.

| # | Severity | Where | Finding | Expected fix |
| --- | --- | --- | --- | --- |
| 1 | must-fix | `leftover-markers.ts:331-335` | Atomic replay from the source fails when an earlier `markerSeats` edit references a `junction-canonical-*` ID created only by normalization of the first commit (gallery `zsgcm4w69n`, `GND1-copy-3` / `P2`): every candidate fails and the marker is reported `NATIVE_MARKER_UNSEATED` although no position could help. | Build the seat edits against endpoints that exist in the atomic transaction the editor replays (see `docs/specs/connectivity-and-routing.md` §115-120). A replay failure that is not about the candidate's geometry must not be reported as an unseated marker. Add a regression test. Report what `zsgcm4w69n` does afterwards. |
| 2 | must-fix | `leftover-markers.ts:138-139` | The search steps by `ceil(8/grid)*grid`, so on a 2-unit grid it skips seats between 8, 16, 24 …; codex found a 12-unit lead on the RC fixture that passes native verification and `browserResult`, but the search refused. | Keep the coarse pass if useful, then try every remaining document-grid position within the same distance limit before refusing. Add a test with a constrained pin that needs an in-between position. |

After the fixes, rerun all of the plan's acceptance commands, including the gallery into `tmp/t261-r2`, compared against `tmp/t261-main`; report every drawing that differs from round 1 (`tmp/t261-lead`).

## Round 2 — accepted

Acceptance rerun by the lead: static checks 0; fast 55 files / 564 tests pass; slow only the known RC golden failure; gallery `tmp/t261-lead2` 528/2/131 vs main 521/2/138, regressed 0, differ 6 (the five seated-marker drawings plus `m7jcwrpkex`, on the variance list).
