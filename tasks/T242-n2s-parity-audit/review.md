# T242 review

## Round 1 — accepted

Reviewed: the uncommitted round-1 output on `task/T242-n2s-parity-audit` against `cabc0d32` (plan on `a82dbe48`), 2026-12-06. Codex gpt-6.2-astra ran the round.

Only `tasks/T242-n2s-parity-audit/report.md` and `stats/` are new. No product code, script, spec or engine file changed, and `plan.md` is unchanged.

Lead checks:

- Acceptance commands rerun: `report.md` exists; `stats/parity.json` has 661 IDs; `git status --short` lists only the task directory; `pnpm docs:check` and `pnpm format:check` pass.
- Independent recount from the raw run outputs, not the round's verify script:
  - A on drawings: `tmp/t242-a-drawing/report.json` plus the ten restored-input cases give 645 completed and 16 refused, matching the case map.
  - B on drawings: `tmp/t242-b-drawing/results.jsonl` with the overrun replays gives 409 complete, 3 drafts and 249 refused, and every ID matches the case map.
  - Four-way table on drawings: 404 both, 241 A only, 5 B only, 11 neither, as reported.

Decisions on the report's deviations:

- Seven B runs that overran the 300 s limit were replayed and the replays are used in the primary table. The first-pass results stay in the case map. Accepted: the overruns are a host timing effect, and both values are recorded.
- The staged gallery contained 63 links that did not resolve in the worktree. The round restored them from an identical earlier staging area and reran the affected A cases. Accepted: no planner refusal comes from input staging.
- The netlist-only B column runs the real web-job path through a `tmp/` driver, because `n2s:corpus` has no presentation option. Accepted, as the plan allowed.
- The fix sizes are estimates without a T242 implementation measurement, and the report says so.

## Round 2 — changes requested (PR #229 review)

Codex PR review on `39619412` (passed, three P2 findings). All three are accurate and in scope. Must fix:

1. **Whole-import order.** `tmp/t242-editor-a.mjs` and the all-Cell `tmp/t242-web.mjs` run submit Cells in Project storage order. The editor submits the top Cell first and only nonempty Cells (`apps/editor/src/features/auto-layout/use-auto-layout.ts:295-302`). Four of the ten requests differ (for example `dz689bvy2n` puts the top Cell 24th), and B splits its deadline over the remaining Cells and needs 24 s to try rail presentation. Rerun both all-Cell comparisons with the editor's selection and order, and update the "Whole-import sensitivity" section, the multi-Cell row of the capability table, `netlist.importCells` in `stats/parity.json` and the summary wherever these counts appear.
2. **Switch interfaces.** Keep the switch-class totals, but break the row down by drawn interface: two contacts (`1`/`2`, 47 of the 55 drawing first offenders as the review counted, including `386ggqhz53`), three or four contacts (8), and the netlist form's `P`/`N`/`CTRL` (45). Verify these counts from the replay, correct the "with control and signal pins" wording, and reflect the split in the recommended order (a two-contact switch may not need control-pin placement).
3. **Coupled inductors.** Add a row for inductors linked by an authored `inductorCouplings` record: A groups and preserves them (R143, `docs/specs/auto-layout.md`), B refuses any such record before device classification (`packages/netlist2schematic-bridge/src/profile.ts:345-349`). State it is code-confirmed with zero gallery coverage in either input form.

Keep the round-1 counts and wording discipline elsewhere. Update `report.md` to round 2 and rerun the acceptance commands.

Round 2 result — accepted. The diff touches only `report.md` and `stats/parity.json`. Acceptance rerun: 661 IDs, the verify script reproduces both four-way tables, `docs:check` and `format:check` pass. Lead spot checks: `tmp/t242-features/round2.json` gives first switch interfaces 47 `1/2`, 7 `P/N/CTRL`, 1 four-contact on drawings and 45 `P/N/CTRL` on netlists, and zero coupling records in 708 drawing and 592 converted Cells; `profile.ts:345-348` emits the quoted coupled-inductor refusal. The editor-order rerun keeps 57 of 59 Cells for A and 12 for B.
