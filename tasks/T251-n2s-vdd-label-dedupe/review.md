# T251 review

## Round 1 — accepted with a lead fix

Reviewed: the round 1 diff against `077a58f8` on
`task/T251-n2s-vdd-label-dedupe`. Codex (gpt-6.2-astra) implemented it. Opus
reran the acceptance commands.

| #   | Severity            | Where                                                                          | Finding                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Expected fix                                                                                                                                                                                                       |
| --- | ------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | must-fix (lead fix) | `packages/netlist2schematic-bridge/src/native-plan.ts` (marker display labels) | Step 1 was applied to both reused and new markers, which removed 183 display labels from 180 complete gallery drawings. The renders show the problem. In `296p9s5vn2`, the new marker on M7 lost its `VDD` text. The "visible label" that counted was an authored `V_DD` Power Label left detached far to the right. It binds to the same conductor, but it does not name the symbol to a reader. Binding to the same physical component does not mean the label is near the marker. | Apply the check only to reused markers, as in the P2 finding. Codex measured this variant on identical geometry: 0 complete drawings change. The lead made this one-line fix and recorded the reason in a comment. |

The rest of the diff matches the plan. Edits are removed from the end, so the
surviving edits keep their order. The grid `unshift` shifts the recorded
indices. The preview is invalidated after each removal and each split label.
Both new tests use reused markers, so they still cover P2 and P3 after the
fix. Authored claim scopes are checked unchanged. Existing tests are
unchanged.

Acceptance rerun (lead fix):

```text
pnpm engines:vendor:check → 0 (594 files, 46 recorded local changes)
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck → 0
pnpm vitest run packages/netlist2schematic-bridge scripts → 0 (432 passed)
slow bridge suite → 0 (25 passed)
pnpm engines:n2s:test → 0 (only the known failure and error)
pnpm test:local (lane 2) → 0 (10982 passed, 7 skipped)
pnpm n2s:corpus … --out-dir tmp/t251-lead → 0
```

Gallery: `tmp/t251-lead` matches `tmp/t251-main`: 506 complete, 3 drafts,
152 refused, 0 regressions. All 1,012 published files are byte-identical. The
change affects only the constructed P2 and P3 cases.

Fail-first: with only `src/native-plan.ts` reverted, both new tests fail and
the 27 existing tests pass.

Verdict: accepted with the lead fix.

## Round 2 — PR review fix by the lead

The PR #245 review of `5165ab4f` raised one P2. A reused marker still lost
its display label when the authored label was drawn far away, for example
with a free anchor at (2000, 2000). `resolveNetLabelBinding` falls back to
the nearest wire with no distance limit. Round 1 had the same root cause on
new markers.

Lead fix: `conductorHasNamingLabel` takes an `attached` flag, and only the
marker display check sets it. With the flag set, the label's planned anchor
must be a route, instance or junction that exists in the planned drawing.
Free and detached labels no longer count. The split-label checks are
unchanged.

Test: the P2 test now has two rows. With the label attached to `RD`, the
label is dropped. With the label free and far away, `Z2` keeps its label.
The free row fails when the flag is not passed.

Acceptance rerun (round 2): vendor check, static checks, bridge (433), slow
(25), `engines:n2s:test` (known failures only), and `test:local` (10983) all
pass. The gallery is still byte-identical to `tmp/t251-main`: 506/3/152, all
1,012 files.

## Round 3 — scope change by the owner: P3 only

The PR #245 review of `91bfa6e7` raised another P2. An authored label
attached to `RD` but with a `localOffset` of (2000, 2000) still removed
`Z2`'s display label. This is the third constructed case of one root cause:
the net-label binding has no distance limit, so electrical binding does not
show that the text is drawn near the marker. Losing a visible name is worse
than showing a redundant one.

Owner decision (2026-12-09): drop the P2 marker dedupe and keep only P3.
A reused marker always keeps its own display label. The plan's P2 step is
withdrawn; a nearness rule, if ever wanted, is new work.

Change: `native-plan.ts` is back to the base except the P3 line that clears
`preview` after each pushed split-label claim. `split-label.ts` is back to
the base (no `attached` flag). The P2 test becomes "keeps the relocated VDD
marker's label next to a global Power Label", which asserts that `Z2` keeps
its label. The P3 test is unchanged and still fails without the fix
(1 failed, 28 passed); with it, 29 pass.

Acceptance rerun (round 3): vendor check, static checks, bridge (432), slow
(25), `engines:n2s:test` (the 2 known failures only), and `test:local`
(10982 passed, 7 skipped) all pass. The gallery is byte-identical to both
`tmp/t251-main` and the `91bfa6e7` run: 506/3/152, all 1,012 files.

Verdict: accepted, P3 only.
