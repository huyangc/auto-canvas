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
