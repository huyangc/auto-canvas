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

## Round 2 — changes requested (PR #233 review)

Codex PR review on `dfcc313f`, one P2. It is a regression against `7079e8de`, so it must be fixed.

1. **P2: keeping the coarse grid can block a marker repair that the finer grid allowed.** `markerSeats` (`packages/netlist2schematic-bridge/src/marker-seats.ts`, called from `apply.ts` around line 204) moves a ground marker with `move_instance`, which must satisfy the Document placement grid. The reviewer extended the subgrid case in `body-landing.test.ts` with a ground marker that must move 2 units to clear a wire: on `7079e8de` (grid 2) the marker moves from y=40 to y=38 and the layout verifies; on this branch (grid 10) it is refused with `NATIVE_ROUTE_AUDIT_FAILED`. Fix: keep the coarse grid when the layout verifies on it, and when it does not, retry with the grid the base would have used (every junction folded into the Document grid), so no layout that verified on `7079e8de` is refused. Investigate where the retry belongs (inside `markerSeats` or `applyNativePlan` by re-planning on the finer grid, or around build and apply in `run.ts`, `apply-worker.ts` and `web-result.ts`); prefer one place that every caller goes through, keep the deadline and timing behaviour of the existing alternate-candidate retry (`run.ts` around line 585), and report the choice. Do not weaken native verification. Tests: (a) the reviewer's case (subgrid junction plus a ground marker that needs a 2-unit move) lays out and verifies, the saved grid is the finer one and the marker moved; show it fails on `dfcc313f`; (b) the round 1 subgrid case still keeps grid 10; existing tests keep their expectations.

Then rerun the acceptance commands and the full gallery into `tmp/t246-after-r2`, and compare with `tmp/t246-baseline`: no regressions, byte-identical baseline-complete files (known variance only, with evidence).

### Round 2 result — accepted

Codex gpt-6.2-astra ran the round. When the coarse junction fold changes a planning pass, `buildNativePlan` also builds the plan with the `7079e8de` fold and attaches it as `junctionGridFallback`; `applyNativePlan` applies the coarse plan first and, only if it is refused, the fallback once, returning the first refusal if both fail. Both attempts run inside the existing native worker deadline; `run.ts` and `web-result.ts` publish and replay the edits that verified. Without a subgrid junction no fallback is built and behaviour is unchanged.

Lead checks: vendor check OK (46 local changes); static checks pass; bridge and scripts tests 403 passed; slow suite 25 passed; `engines:n2s:test` known failures only; `test:local` 10706 passed, 7 skipped. Independent gallery run `tmp/t246-after-r2-lead` against `tmp/t246-baseline`: 0 regressions, 947 of 950 baseline-complete files byte-identical, the others from known variance (`m7jcwrpkex`, `p7mrh78gjj`, `ray97q5c2j`); `4fb59zv76m` draft → refused (known variance; it moved the other way in T245, and the report's fixed-input replay reproduces all 958 baseline files).
