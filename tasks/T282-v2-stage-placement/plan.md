# T282 — Place connected stages around shared signal paths in V2

- Branch: `codex/T282-v2-stage-placement`
- Base: `6b429bada81108ef33bfcd04b238ecf1ca829c3f` (T281 merged in PR 287)
- Status: approved
- Plan review: self-checked against the placement, replay and scoring paths

## Goal

Keep a control line and its receiving branches easy to follow. Reduce
crossings and visible turns without breaking a conducting stack, hiding
a local feedback path, or splitting a sensed divider. Keep the T281
scorer fixed on both sides.

## Context

The planner builds its primary placements and initial column proposals
before it routes them. The two starts in `intent-columns.ts` already
handle changes of side, banks of loads and bridges. A terminal on a
shared signal may still have to leave sideways. Aligning its device
alone can break a stack on another net. In the fixed development set
2,275 of the 4,555 visible turns are at a terminal.

## Scope

- `packages/auto-layout/src/v2/intent-*.ts` for the initial proposals,
  their geometry and projection. Use `topology.ts`, `topology-search.ts`
  and `plan-v2.ts` only for scheduling, comparing and validating those
  placements. Preserve the existing public options and routing budgets.
- `packages/auto-layout/test/v2-stage-placement*.test.ts`,
  the initial placement section of `docs/specs/auto-layout.md`, and
  this task's plan and review.

Leave fixed-device routing, the module flow passes, scoring, all drawing
guards, V1, editor behaviour, existing tests and their timeouts intact.
Keep the data and generated drawings local. No case names, reference
coordinates, expected scores or dataset membership in the algorithm.

## Steps

1. Measure the frequency of pin turns and opportunities to move a
   complete branch. Test proposals first on synthetic circuits. Include
   unrelated, fixed and interrupted cases and keep seeds immutable.
2. Derive alternate common tracks from physical net membership, pin
   normals and initial contact coordinates. Preserve the aligned legs
   of current paths and consider both sides of each functional branch.
3. Compare complete routed alternatives against the verified result.
   Keep the existing fallback, time limits, feedback checks, geometry
   and terminal identity. A failed or interrupted trial cannot replace
   the incumbent.
4. Verify the real editor path on all 256 fixed inputs with the same
   evaluator. Report the development, validation and historical groups
   separately. Check additional seeds and inspect the drawings. Report
   any regressions, no-ops and rejected experiments.

## Acceptance

Use Node 26 and the pinned pnpm version.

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

Use the local T281 sample runner with `--mode editor` and the two
additional seeds 1 and 42. Its ID list has SHA-256
`4e8015ebc09c1b80e5f80c667c1d2d0c3d2dc9ad66e60201963593399dbdd789`.
Compare against T281, including the aggregate time limit of 50% and
the individual chart counts of crossings, visible turns, wire length,
functional defects, gate failures, refusals and fallback plans.
No new electrical, placement or connectivity failures are acceptable.

## Supply branches and a shared comparison

The first development pass often shortened a wire but removed few
crossings. Check the outward load contacts on each physical supply
tree. Place a feed and its local return together, or move a row of
loads with a neighbouring tap. Never join namesakes or change marker
ownership. Cover both polarities and a pure signal in tests.

Compare these and the other track starts to the same verified drawing.
A later start may use the latest geometry but cannot renew a wire
allowance. Count the extra work in the same time comparison. Inspect
the unseen and historical groups separately for gains that might be
concentrated in a small number of large branches.

## Keep matched loads together during supply placement

In the development partition, a shorter supply line could split an
already aligned pair of loads without changing the count of crossings,
corners or symmetry violations. Reuse the aligned stack and matched
row relationships for supply moves as well. Do not couple unrelated
loads through a common rail. Check passive and active loads on a
synthetic differential stage. Compare the recognised relationships
before and after replay as a separate diagnostic on the fixed panel.

## Keep the host of every local rail marker

The existing bilateral amplifier test failed on straight two-grid
connections to local ground symbols. Turning off supply placement
still shortened three leads when signal branches moved. Most of
the preliminary wire savings involved local marker stubs.

For an independently routed two-terminal group on a repeated rail,
keep its established vertical contact run and clearance. Allow
translation with its actual host. Give a longer run room to shorten
to two grids. Never infer membership from the shared rail name.
Check emitted drawings as well as proposals. Add positive and negative
rail examples in the stage tests and leave the existing slow test,
the scorer and all time limits unchanged. Rebuild and repeat all three
fixed comparisons and the cumulative timing check. Exclude preliminary
results from the delivered comparison.

A second trial protected direct drops but could still turn an offset
feed into a one-step stub. Require two grid steps on newly straight
drops as well. Exercise both directions, a bent lead, an unchanged
pair, a translation and a longer lead. Count shortened leads after
replay independently from the energy score.
