# T287 — Global signal flow and functional groups in the V2 initial placement

- Branch: `codex/T287-v2-global-flow`
- Development base: `b636eba56ddd0c5ee6d927a9b7b91b0d1a363b6c` (T284)
- Integration base: `0e5d350c34a5352036b93646ccdced8e57efc867` (T288)
- Review base: `9aa2d08cb358ddf1464cdd9020d92a113cee2a26` (T291)
- Status: approved
- Plan review: self-checked against placement, route selection and the editor

## Goal

Arrange complete signal paths and the functional groups they connect in
complex schematics. Preserve the recognisable relationships within each
stage. Reduce avoidable crossings, return paths, wire and visible corners
without special rules for particular drawings. Measure the requested
half-energy target against matched references with the same public
scorer. Distinguish documented hand drawings from community, historic
and unverified references. Report the gap when a target is missed.

## Context

- `placer-search.ts` lines 312–485 limits a large layout to at most six
  routed primary starts. The first slots may all describe the same
  order before and after local alignment.
- `placer-macro-floorplan.ts` builds symmetric and shared-axis units.
  Its pairwise links are weighted by fanout. They do not represent
  the number of real signal trunks that cross each boundary.
- `placer-functional.ts` lines 18–226 searches a strip and two rows.
  Its current limits skip many large drawings. A later improvement
  cannot generally undo an unfortunate order across a long stage.
- `plan-v2.ts` lines 415–594 realizes and routes initial candidates,
  then validates and ranks the results. Preserve the ordinary fallback,
  connectivity, drawing checks and cancellation behaviour.

## Scope

- `packages/auto-layout/src/v2/placer-*.ts`, `parametric-placer.ts`,
  `dc-spine-compaction.ts` and `functional-*.ts` for signal grouping,
  order, pose, spacing and placement candidates.
- `packages/auto-layout/src/v2/plan-v2.ts`, `route-span.ts` and
  `topology*.ts` only for scheduling, comparing and projecting
  initial placements through existing checked paths.
- `packages/auto-layout/src/v2/intent-spacing.ts` to reuse the same
  physical channel and reference recognition during contact placement
  even on trees excluded by the smaller track-projection budget.
- `packages/auto-layout/test/v2-global-flow*.test.ts`, the V2 section of
  `docs/specs/auto-layout.md` and this plan and review.
- `packages/auto-layout/test/v2-symmetry-chirality.slow.test.ts` to
  isolate the existing crossing versus symmetry check on routed inputs.

Leave fixed-device routing, V1, editor behaviour, labels, public
scoring, limits, connectivity and acceptance thresholds unchanged.
Separate the work from the other routing branches. Do not commit local
inputs, drawings, scores, experiment runners, API keys or provider settings.

The main branch picked up T283, T285, T286 and T288 during development. Refresh
the base and compare the two sides with identical routing and polish.
Keep the earlier placement-only measurements separate. T288 changes
ranking and scoring. Run the planner again on both sides and recompute
the energy of all reference drawings with the integrated scorer.

T289 landed while this change was under review. Rebase onto its structural
polish and power-rail changes. Keep both stages identical on both sides of
the comparison and repeat the checks on this base. Reuse a visual reading
only if the exact paired images match. Reassess the runtime allowance
against early V2 as well as the paired difference from T289.

The integrated build exceeded the cumulative allowance. Profile secondary
placement trials on the development fold. Test whether their emitted
crossings and visible corners, together with the existing energy window,
can avoid an unproductive second pass. Compare to the unchanged integrated
build. Preserve the eligibility of close contenders, route and emit the
same placements, and keep all final checks. Extend the global flow tests to
cover the boundary, independent comparison against the original winner,
both energy modes and cancellation. Retest the entire panel and both seeds.

T290 changed the common router, post-processing and drawing guards.
Rebuild both sides on this base. Compare their final editor results
directly and recheck the early-V2 time budget. Repeat the visual
comparison for any changed inputs or images. Keep the T289 timings
and refinement experiments separate from the new results.

The T290 comparison took 50.20% more planning time than early V2.
Examine the remaining development trials for newly introduced signal
and rail crossings, separating exempt cross-coupled intersections.
Test omitting a second refinement for a more expensive preview that
adds either charged kind of crossing. Preserve ties and improvements,
the prior rule for exempt crossings, and the original comparison pool.
Retain the existing assertions and add both energy modes and changes
of crossing type. Validate the final scheduling choice on every input.

The two builds above produced identical planning results, drawings and
integrity checks on all 256 inputs, but neither met the cumulative time
allowance. Test shortening the recovery window for an extra detour.
Keep the first added corner, a shorter or equal wire, and a reduction in
total crossings eligible under this additional check. Test both metrics
on either side of the window, measure possible lost improvements on the
development fold and compare the whole editor run and both seeds again.

That search still took 51.11% more time than early V2 in a full
T290 comparison. Evaluate one pair of axis-alternating span trials
on the development fold in place of up to five full reroutes. Keep the
first trial on sparse drawings and the existing initial, functional and
post-topology structural searches. Add regression checks for the budget,
the order of both displacements and retention of the finished winner.
Keep all deadlines and final guards. Repeat the panel and both seeds.

T291 changed the public scorer, visual checks and allowance for functional
repairs. Rebase on the integrated tree. Keep those changes on both sides,
and re-run all three editor settings and reference scoring. Verify that
the only runtime differences are placement, its track index and scheduling.
Report the T290 and T291 comparisons separately. Reuse blind votes only
on byte-identical, same-order diagrams from the same input. Include a
breakdown of the half-cost target and how often independent readers agree.

The T286 measurement alone was 54.5% above early V2. Test early stopping
inside the existing projection limits. Keep the full alignment and
specialised placement budgets, keep the full search in the absence of
crossings, extend productive searches, and report
the speed and drawing tradeoff separately. Choose the schedule on the
development fold only. Leave hard caps, routing rules and timeouts intact.

Check the review cases with synthetic circuits. Include sources tied to
a supply through a label, changes to load orientation after seeding and
differential observers connected across a local feedback path. Charge
the ordinary orientation cost when a trial splits a row of like-facing
loads. Preserve the existing candidate and replay test assertions.
Exercise bias-reference spacing through the compact search entry point.
Check that a full shunt pool can coexist with vacant general slots after
deduplication. Retain the original winners and the wire-length limit.

Review the edges of the contact search on the same panel. Protect
complete rows of passive shunts sharing both physical trees. In the
72-trial bank sweep, locking a partial row lost seven drawings and
improved none. In another 96 trials, locking the full two-dimensional
offset still prevented fitting one intact row. Replace the trial's
fixed-width assertion with checks for preserved poses, relative order,
equal signal-pin height and room to compact horizontally. Exercise
incomplete rows, separate supplies and the contact fanout limits.
Keep the independent track search and its fanout cutoff unchanged.

The T291 integration exposed a confounder in the symmetry slow test.
Its artificial crossing turns on route-dependent visual costs on just
one side. Keep the original layout, shifted devices, expectations and
timeouts. Give each side equal lengths on the same two output nets.
Move a segment clear of the crossing on the asymmetric side. Check the
port counts and wire lengths explicitly. Measure full drawings and port
movement separately. Do not change scoring weights, the search or
acceptance criteria for the fixture. Verify the new head against the
timed build and repeat all local checks.

## Steps

1. Measure reference provenance, flow, structure and geometry. Have
   independent readers inspect a size-stratified sample of the development
   fold before selecting the approach. Use synthetic circuits for tests.
2. Generate candidates from the electrical graph and pin geometry only.
   Keep matched stages and series stacks intact. Compare directed ordering,
   track demand across column boundaries and the need for local feedback.
   Bound memory and work, retain guaranteed candidates and avoid
   duplicating a placement already tried.
3. Check the initial placement boundary and complete V2 plans through
   edit replay. Include negative controls, permutations and deadline or
   cancellation paths. Evaluate the same editor execution as the frozen
   panel. Never use provenance, case IDs, reference coordinates, ranking,
   votes, data split, or family fingerprints in planner decisions.
4. Compare all 256 cases and seeds 1 and 42, independently assess
   changed drawings with swapped order and identical controls. Report
   the default run, dev, validation, historical, complex and low 50 groups.
   Check equivalent terminals, Gate 0, changes of refusal or fallback,
   signal structure, local readability and elapsed time.

## Acceptance

Use Node 26 and pnpm 11.16.0. Run these in the T287 worktree.

```sh
pnpm --filter @icm/auto-layout... --filter @icm/render-svg... build
pnpm test:local packages/auto-layout --maxWorkers=2
pnpm test:local apps/editor/src/features/auto-layout --maxWorkers=2
pnpm format:check
pnpm docs:check
pnpm engines:vendor:check
pnpm agent-docs:generated:check
pnpm components:check
pnpm typecheck
pnpm lint
pnpm deadcode
git diff --check
pnpm test:slow --maxWorkers=2
```

Use the local V2-256-T281 runner with the fixed ID digest
`4e8015ebc09c1b80e5f80c667c1d2d0c3d2dc9ad66e60201963593399dbdd789`.
Recheck drawings under the same scorer and the time allowance of
50% over early V2 on the full panel. No added refusal, fallback,
electrical mismatch or invalid replay. Record tradeoffs and limitations.
