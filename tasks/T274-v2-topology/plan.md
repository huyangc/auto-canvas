# T274 — Topology-driven initial V2 layouts

- Branch: `codex/T274-v2-topology`
- Base: `main` at `133aada5`
- Status: approved
- Plan review: checked against the native planner, transaction, and scoring contracts.

## Goal

Improve the weakest drawings broadly through initial global placement.
Generate initial placements from circuit structure, symbol geometry and
a provisional route before label seating and local refinement. Verify
the drawings with the same public planner, transaction replay, Gate 0
and Energy V2 as the baseline.

## Context

The native search in placer-search.ts constructs several hundred candidate
arrangements, mostly from the same stage and column geometry. A few reach
the router. The optional functional pass in plan-v2.ts and placer-functional.ts
orders intact components in one or two bands. Changing just their order
helped very few drawings in T273. Significant routing costs can come from
pin directions, rail and signal interfaces, long feedback and channel
competition even when the order of the stages is already right.

## Scope

- `packages/auto-layout/src/v2/{topology,topology-*,plan-v2,placer-*,parametric-placer,route-span,pathfinder-router}.ts` for independent initial placement, projection, bounded routing and verified selection
- `packages/auto-layout/src/drafting-groups.ts` to share the existing
  geometric owner lookup between grouping and candidate caption placement.
  Keep the ownership rules and V1 behaviour intact.
- `packages/auto-layout/test/v2-topology{,.slow}.test.ts`
  (keep the more expensive four-stage feedback benchmark in the slow suite)
- `docs/specs/auto-layout.md`, this plan and the review record

Keep V1, API, scoring, electrical and transaction checks, existing tests,
timeouts, fallback and fixed or constrained behaviour unchanged. No
fixture keys, ranks, preferred reference coordinates or private assets in
generation or selection. Avoid using the input drawing as a target.

## Steps

1. Freeze the merged baseline, the original 50 and the current tail.
   Group structurally identical inputs by pin-labelled graph refinement.
   Reserve the tails and a separate hash-selected group of topologies.
   Develop only on the remaining circuits and generic synthetic graphs.
2. Investigate layout diversity, interface placement, predicted congestion
   and alignment. Try different global coordinate and ordering strategies.
   Limit exploration and preserve a validated incumbent under cancellation.
3. Test through the V2 planner, replay and scoring boundary. Verify
   determinism, net and terminal preservation and visual improvement.
4. Run the complete corpus with matched hashes, seed 1 and the original
   budgets. Check the unseen topology group, compare the fixed and current
   worst groups separately, and repeat with another seed. Inspect rendered
   comparisons, measure CPU and report remaining limitations on the PR.

Use 1,486 development inputs. Quarantine 106 including the original and
current tails and all inputs with matching structural fingerprints.
Reserve a disjoint 496 for validation. Choose the split by hashing
four rounds of pin-labelled graph refinement without coordinates.
Use aggregate Energy V2 on the development set to assess progress.
A blind check may report only whether both fixed-tail targets have
been met. Keep row-level results and the validation set sealed until
release. Additional drawing-only stress probes use 128 new unplaced
graphs with disjoint fingerprints, selected before evaluating them.
Stop further optimization if two consecutive complete rounds do not
improve the best result.
Keep the automated tests and full evaluation even when stopping early.
Compare early projections alone and all starts from provisional routes
against the full search to measure the effect of initial placement.
Use seed 42 for the second full run. Repeat seed 1 independently for the
94 inputs selected by the first 32 bits of SHA-256 of the input id modulo 20.
Also exercise the editor worker with its default V2 budget on all inputs
after freezing the implementation. Report this run separately.

## Acceptance

```sh
pnpm --filter @icm/auto-layout... --filter @icm/render-svg... build
pnpm test:local packages/auto-layout/test --maxWorkers=4
pnpm test:slow --maxWorkers=3
pnpm typecheck
pnpm docs:check
pnpm format:check
pnpm lint
pnpm deadcode
```

Target a reduction of at least 10% in aggregate Energy V2 with at least
25 wins among the original 50. Require improvements outside that cohort
and inspect the paired effect distribution and routing metrics. Verify
all 2,088 inputs. No new refusals, fallbacks or per-drawing increases in
energy, crossings, visible corners or total wire length.

## First PR review follow-up

The original run used seeds 1 and 42. Additional sensitivity measurements
use the consecutive seeds 2, 3 and 4 on all inputs. The first two seeds
remain the pre-specified measurements. Keep the same split throughout.

For PR #278, cover the three findings in review.md with synthetic tests.
Measure why the CI geometry tests time out and bound redundant work.
Use the same routing limits for all inputs and retain the existing test
timeouts. Evaluate performance changes on general development inputs
and do not select a revision by its results on the opened tails. Lock
the follow-up implementation before rerunning every comparison above.
Include a new set of previously unseen topologies for the revised build.

Also run the three affected suites together without changing their
time limits.

```sh
pnpm test:local packages/auto-layout/test/v2-round12b-layout.test.ts packages/auto-layout/test/v2-round24-crossing-reduction.test.ts packages/auto-layout/test/v2-symmetry-chirality.test.ts --maxWorkers=1 --reporter=verbose
```

### Routing cost of the additional placement search

CPU sampling during the CI investigation showed the graph router
accounted for 36% of samples in the slow examples. In pathfinder-router.ts
reuse arrival states within one placement, avoid per-expansion neighbour
arrays and skip paths already dominated by the length and bend lower
bound. Keep costs, tie-breaking, expansion limits, cancellation and
priority order identical. Verify via the existing router tests, a
four-terminal cancellation and congestion regression, differential
testing on 3,000 weighted grids and paired edit hashes over all 2,088
inputs with and without the router acceleration.
