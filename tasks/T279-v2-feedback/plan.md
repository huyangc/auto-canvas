# T279 — Place local returns and related branches together in V2

- Branch: `codex/T279-v2-feedback`
- Base: `main` at `4fedbe54ca8e35e78d17dea587cde131de33059d`
- Status: approved
- Plan review: self-checked against the planner, IR, drawing guards, and replay boundary. Scope and runtime allowance confirmed by the user.

## Goal

Make local feedback paths easier to follow, place related branches together,
and preserve signal direction and repeated units. Reduce crossings and visible
turns without losing valid drawings. Allow up to 50% more planning time over
the same corpus. Do not use example identities or reference drawings as
inputs to search.

## Context

`motif-compiler.ts` exposes stage members, control pins, feedback modules,
physical and logical nets and pose geometry. In `topology.ts` the initial
projections and later restarts give `initialLayouts` a routed guide.
`topology-moves.ts` slides leads, rows and companions, but the individual
moves may be worse until both sides of a circuit relationship move together.
`topology-routes.ts` can preserve branch geometry or rebuild affected
physical trees. A changed placement still needs normal emission, replay,
clearances, Gate 0 and the drawing checks in `drawing-guards.ts`.
Keep the verified incumbent available at interruption boundaries.

## Scope

- `packages/auto-layout/src/v2/topology.ts`, `topology-*.ts` and
  `functional-*.ts` for recognition, bounded placement alternatives and
  scoring with the existing chooser. Integrate at `plan-v2.ts` if needed.
- `packages/auto-layout/test/v2-functional-*.test.ts` and slow counterparts.
- `docs/specs/auto-layout.md`, this plan and review record.

Do not change V1, editor defaults, API, scoring, connectivity, presentation,
label rules, existing tests, time limits or fallbacks. Preserve the fixed,
constrained, quick, partition and recovery paths. No private inputs in Git.

## Steps

1. Freeze the full corpus, original ranking, timing and independent controls.
   Exclude every previously inspected Gallery comparison, current and
   historical tails, and equivalent fingerprints from development. Keep
   the separate topology validation split. Use synthetic graphs and
   development inputs only for iteration.
2. Investigate coverage of native pin, channel and stage relationships.
   Record which proposals survive routing, packing and validation. Infer
   local returns, related branches, signal interfaces and repeated members
   from the circuit. Try coupled poses and pin alignments with bounded
   generation. Keep the prior schedule as a control.
3. Reuse physical tree membership and existing geometry guards. Try
   alternative placements before labels and on the verified incumbent.
   Bound rerouting and compare the complete drawing before accepting an
   improvement. Check cancellation and deadlines within optional work.
4. Test renamed and reordered nets, positive and negative structures,
   repeatability, budgets and transactional safety. Inspect the final
   drawings in addition to unchanged score and integrity checks.
5. Rebuild, compare both revisions on all 2,088 inputs, check the independent
   topologies and the old and re-ranked tails. Repeat with editor defaults
   and another seed. Record changes in defects, energy, runtime and limitations.

## Acceptance

Run from the task worktree with the lockfile dependencies installed.

```bash
pnpm --filter @icm/auto-layout... --filter @icm/render-svg... build
pnpm test:local packages/auto-layout
pnpm test:slow
pnpm format:check
pnpm docs:check
pnpm typecheck
pnpm lint
pnpm deadcode
git diff --check
```

Require no new refusals, fallback or integrity failures. Require improvements
on held-out topologies as well as the development set. Report energy,
crossings, corners, wire length and timing on identical inputs, budgets
and seeds. Verify both sides of each changed transaction against the
unmodified evaluator. Measure aggregate per-input planning time and CPU,
and report distribution and outliers separately. Treat full-set evidence
as a release check, never a source of circuit-specific adjustments.

## Notes for the implementer

Planning started at `680316cd`. Main advanced by 36 commits during the
first paired runs. All of those changes were in netlist2schematic, its
bridge or task records. An independent build of the updated base
reproduced all 700 JavaScript files used here and both editor worker
sources byte for byte. Use the updated checkout for the final rerun.

The original fingerprint split put 1,344 inputs in development, 443 in
validation and 301 in quarantine. After an initial aggregate probe we found
that paired Gallery and SPICE inputs can have different hashes. Tie each
source pair and take the transitive closure with fingerprint equality.
Quarantine every family that crossed a fold boundary. No development
example enters validation. The final split contains 1,094 development
inputs (964 topologies), 284 validation inputs (235 topologies) and 710
quarantined inputs (613 topologies). SHA-256 of the split is
`5ea7a0ca3dfea393ff44bc2f4d6f1708d8e5476a6c55a6ec8c14b7d2ae26b9ec`.
Use the existing T274 per-input budgets and fingerprinting procedure.

## Follow-up after the first PR check

Both runs of the Linux job exceeded existing test limits. Keep the
unchanged tests as a performance check. Profile placement and routing
on the development fold using the local Node 26 runtime. Compare
a smaller pre-emission search and conservative bounds on retained
paths. Keep the full post-emission search, including its validation.
Recheck on the original three full-corpus configurations. Report the
difference from the previous PR head separately from gains over main.

Cover both issues from independent review with synthetic circuits.
A precomputed alternative can shorten a drawing after the original
search removes its last corner. Always compare such an eligible
alternative. Use the signal graph's directional classification for
both ends of a one-hop connection, including tied channel and control
pins. Keep the physical-tree and logical fanout checks.

## Integration with the performance and test split

The developer allowed longer per-test limits and a separate daily job
for expensive V2 tests. PR #282 handles the split and the routing and
verification optimizations. Use its single-lead and tree selection
logic for both ordinary and joint trials. Review this PR against main
after #282, keeping its original placement and scoring thresholds.
Keep existing tests from main unchanged. Split the new synthetic RC
return coverage into a projection check and a full replay test. Give
the latter up to 60 seconds for two complete searches. Recheck these
tests in the PR suite and in the V2 daily selection as appropriate.

Compare the original independent branch placement with a single
short sweep and different pose orderings on development inputs.
Also test a second start from a lower-cost pin-guided projection with
a distinct placement and the same supply grouping. Preserve the first
start, time limits, grouping constraints, original search winner and
replay checks. Avoid spending the additional search on large inputs
if it yields little benefit. Verify the decision with the public
planner. Run all three paired profiles against the updated control.
Separately measure the contribution of the early starts, keeping
the later optimization in place in each comparison.

## Release on Node 26

Use Node 26 for all release comparisons and local checks. The performance
baseline is main at `f589f1fa`, after #282. The next main revision
`5ca52702` (#286) changed CI selection and the server's URL rewrites,
with no change to any package, editor entry point or dependency lock.
Verify the installed build against the frozen runtime files before
publishing this revision.

To check cumulative overhead, run the initial V2 planner at `133aada5`
and this revision directly on every input from the same editor host.
Reverse the paired order relative to the main experiment. Check the
candidate's plans, edits, replay hashes and scores against the main run.
Within the reserved topology groups report the 50 most costly native
drawings selected by the control and also re-rank each side separately.
Use these measurements only for validation.

## Preserve functional relationships during joint placement

A visual review found a better-scoring drawing that split an existing
tapped branch. Treat this as a regression in this PR. Also check direct
series elements and parallel loads on a shared signal. Extend the
functional placement checks within the original paths. Do not infer
relationships from labels or input order. Require two distinct outer
nets for a series branch. A shared supply is insufficient for parallel
elements. Use actual pin positions and allow a rotated or reflected
group. Keep the ordinary verified layout available if a candidate
breaks a protected group. Test positive and negative topologies and
a public replay. Measure the effects across all inputs and the reserved
topologies, independently of the original energy metric. Recheck
changed decisions against the unmodified control. Record the rejected
development experiments separately from release results.

## Separate a local return from adjacent arms

The synthetic two-stage check exposed an overly broad grouping rule.
Check the compiled feedback module and both signal roles on the same
block. Distinguish its elements from a staggered neighbouring arm.
Keep the axis of a facing pair, the span of a sensed divider to a
rail and the final check on an internal series connection. Leave
shared and ambiguous owners under the conservative rule. Add synthetic
coverage of the distinction. Keep all existing assertions. Repeat
the complete public measurements on Node 26 with the same data,
seeds, budgets, groups and source checks.

## Latest review and CI on Node 26

Review of `0e74f391` exposed an incorrectly skipped second start.
Verify the same failure using a separate allocation of the rail
grouping maps. Compare each base net's unordered physical terminal
groups by instance and pin. Accept a missing and an empty map as
equivalent. Avoid mutating either candidate. Retain the bounds on
the number of starts, work and quality. Check reordered groups and
differing pin membership separately from the end-to-end test.

In CI run 50408013688 two full-layout tests reached the default
five-second limit. Under the developer's existing test-time allowance,
change only the timeout argument on the RC ladder test in
`packages/auto-layout/test/v2-branch-packing.test.ts` and the tapped
divider test in `packages/auto-layout/test/v2-round9-generalization.test.ts`
to 15 seconds, consistent with the neighbouring full-layout tests.
Keep both tests in PR CI, with all inputs, quality thresholds and
assertions intact. Production timeouts and the default test limit stay
unchanged. This supersedes the earlier test-file restriction for these
two timeout arguments. Repeat the full paired verification and the
release checks on the new build.

## Check the first projection before advancing a branch search

Review of `a69873b8` identified a difference between raw and reported
crossings. A cross-coupled pair can lose an exemption without adding
a raw crossing. Compare the first assembled proposal with the routed
guide. On a loss, allow bounded batch splitting from the same guide.
Keep the existing sweep, proposal and interruption limits. Test an
actual crossing leaving the exempt region and the recovery of a valid
shorter path. Check the other search suggestions independently.
Repeat the three full paired profiles and verify the drawings, edits,
integrity checks and scores against the previous revision.

For channels with legal lateral poses, verify that two devices sharing
a control can reflect together with unchanged conduction contacts
and exit directions. Use the contact geometry for each device and
the straight track through its neighbours. Keep control reversal
subject to the original placement and routing checks.
