# T277 — Reduce repeated work in V2 planning

- Branch: `codex/T277-v2-performance`
- Base: `main` at `680316cd`
- Status: approved
- Plan review: checked against the router, candidate search, trial replay and CI.

## Goal

Reduce time spent building and verifying V2 drawings. Preserve the complete
search and the exact public result for the same input, seed and evaluation
budget. Recheck the slow CI workloads without changing the product search budget.

## Context

Several tests exceeded their time limits on the hosted runners after #278.
The same checks pass locally on Node 24.22.3. Timing varies by runner, but
some circuits also take more CPU time. In a profile of 19 synthetic circuits
the router, drawing refinement and topology proposals each account for
about a fifth of planning time. Their relative costs vary by circuit.
A change to one hot inner loop alone may have limited impact.

## Scope

- `packages/auto-layout/src/v2/{pathfinder-router,router-*,topology*,placer-*,plan-v2,energy*,label-and-emit,post-route-refine,route-span}.ts`
- `packages/auto-layout/src/{planning-reuse,signal-tracks,drawing-*,routing-audit,transaction,net-roles,geometry,shared-track,readability-rail-crossings,parallel-wire-clearance}.ts`
  for plan-local work shared by the V2 passes
- `packages/derived/src/mos-bulk{,.test}.ts` for the repeated physical
  supply pin lookup. Opposite-order measurements on 120 development
  inputs showed a 2.1% CPU reduction for this change by itself. Extend the
  existing immutable net-array index to cover supply marker pin names.
  Never cache caller-specific logical grouping or mutable net lookups.
- New regression coverage in `packages/auto-layout/test/v2-performance.test.ts`
  and this task's plan and review record
- The two cancellation tests in `packages/netlist2schematic-bridge/test/plan.slow.test.ts` wait for a worker PID before measuring cancellation. Both the base and the candidate missed this startup poll under load. Allow 3 s for setup within the existing test timeout and retain the 1 s cancellation check, exit status and process cleanup assertions.
- Test limits in `packages/auto-layout/test/{drawing-clarity,v2-branch-packing,v2-engine,v2-module-flow,v2-round10-human-calibration,v2-round12b-layout,v2-round22-macro-floorplan,v2-round24-crossing-reduction,v2-route-span,v2-symmetry-chirality,v2-topology}.test.ts`

Keep V1 behaviour, public APIs, eligibility, budgets, tie order, costs,
checks, deadlines, cancellation and fallback contracts intact. Keep
functional assertions, the pull-request workflow and dependencies unchanged. No
fixture keys, timing-specific paths, goldens from private data or tuning
on the validation or tail sets.

- On follow-up, split heavy V2 unit tests between the normal and slow
  projects. This includes the tests listed above, `v2-engine.slow.test.ts`,
  `v2-round25-corners-and-calib.test.ts`, the new `v2-*.slow.test.ts`
  counterparts, shared V2 test fixtures and history assertions.
- Add `.github/workflows/auto-layout-daily.yml` and update
  `docs/testing/README.md` and `docs/workflow.md`. The new job targets
  the existing V2 slow project files. Leave pull-request checks, global
  timeouts, the product planner and the local review requirement intact.

## Steps

1. The developer allowed raising test time limits after three hosted CI
   runs failed on timing. For the 17 affected layout cases use a 15 s
   guard for one plan, 30 s for heavier or repeated searches and 60 s for
   the double symmetry search. Keep a separate wall-clock assertion on
   large cascade planning at 12 s (observed 5.35, 9.66 and 6.63 s).
   Do not extend production deadlines or the global test timeout.
2. Profile the merged code on synthetic circuits and a hash-selected
   development sample. Attribute costs by phase and check repeatability.
3. Remove redundant computation in the most expensive phases. Keep
   temporary data scoped to immutable inputs and a single planning call.
   The existing derived cache follows the lifetime of its immutable array.
   Bound retention, check equivalence and discard ineffective experiments.
4. Verify through public planning, transaction replay, Gate 0 and Energy V2.
   Check interruption and ties. Rerun affected CI suites under Node 24.
5. Freeze the implementation, then compare against the merged baseline
   on all 2,088 inputs. Report the editor defaults and fixed evaluation
   budgets separately. Measure paired CPU and elapsed times, including
   regressions and the fixed 50. Publish actual results and limitations.

### Review and test schedule follow-up

The independent review found that scanning every occupied vertex up
front makes a short route sensitive to remote tracks. Cache occupancy
only on the first visit to each vertex. Cover this with an owner lookup
test, then repeat the mixed-ownership differential checks and all three
paired measurements.

The developer requested daily coverage for the expensive cases and
individual timeout increases where appropriate. Two main-branch runs
took 43 and 80 seconds in the full bilateral tests alone. Keep their
three full checks, the repeated differential-pair, analog-logic and
clock-booster plans and the timed eight-stage cascade in the slow
suite. Exercise quick bilateral validity and the history round trip on
every change. Keep single-run geometry and interruption checks in the
PR job. Retain original input data, evaluation budgets and quality
assertions in daily runs.

A [subsequent V2 CI run](https://github.com/huyangc/auto-canvas/actions/runs/50178745713/attempts/1)
also exceeded the default 5 s timeout on six single-planning tests.
They exercise the feedback loop of an inverter ring, the span of a
chain, Norton input orientation and three feedback routing checks.
Keep them on every pull request with the same 15 s guard as other full
single-planning tests. Keep their search budgets and assertions intact.

Use the normal workflow's Node and pnpm versions. Run once a day off
the hour, with a manual trigger for reproduction. Compare test names
and file membership in both projects. Run the exact daily command
and the full slow suite locally, and check the workflow triggers.

## Acceptance

```sh
pnpm --filter @icm/auto-layout... --filter @icm/render-svg... build
pnpm test:local packages/derived/src --maxWorkers=4
pnpm test:local packages/auto-layout/test --maxWorkers=4
pnpm test:slow packages/auto-layout/test/v2- --maxWorkers=2 --reporter=verbose
pnpm test:slow --maxWorkers=3
# With AUTO_CANVAS_N2S_PYTHON set to a Python with NetworkX
pnpm test:slow packages/netlist2schematic-bridge --maxWorkers=1
pnpm typecheck
pnpm docs:check
pnpm format:check
pnpm lint
pnpm deadcode
git diff --check
```

Require a reproducible reduction in planning time, matching edits,
diagnostics, integrity outcomes and scores on the paired corpus, and
no lost valid drawings. Measure paired timings outside the tests. A run with
a real deadline can reach more candidates when work takes less time.
