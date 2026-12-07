# T246 review

## Round 1 — accepted

Reviewed: the uncommitted round-1 diff on `task/T246-n2s-subgrid-split` against `068386fb` (plan on `7079e8de`), 2026-12-07. Codex gpt-6.2-astra ran the round.

Every changed path is in the owned paths; `plan.md` is unchanged; the vendored engine is unchanged.

Lead checks:

- Diff read: in `native-plan.ts` the final fold skips an `add_junction` already on `electricalConnectionGrid(grid)`; placements still fold into the Document grid. The grid and its electrical lattice only get finer, so a junction accepted early stays valid after later refinement. The planner emits no `move_junction`.
- Acceptance rerun: vendor check OK (46 local changes); static checks pass; bridge and scripts tests 402 passed; slow suite 25 passed; `engines:n2s:test` known failures only; `test:local` 10705 passed, 7 skipped.
- Independent gallery run `tmp/t246-after-lead` against codex's fresh baseline `tmp/t246-baseline` (on `7079e8de`): 475 complete, 4 drafts, 182 refused in both; 0 regressions; 948 of 950 baseline-complete files byte-identical, the others from `p7mrh78gjj` (known variance) and `ray97q5c2j` (the report shows two baseline runs alone producing both layouts). Codex's run and mine differ only in `p7mrh78gjj`.
- Step 2 investigation (engine route points through the electrical lattice): zero gallery drawings would keep a coarser grid, because component positions already require grid 2 or 1 for every publication. No owner decision needed; behavior unchanged.
- New test: the subgrid case keeps grid 10 with the junction at (122, 100) and reparses the serialized project; the report shows it fails on `7079e8de` (grid 2).
