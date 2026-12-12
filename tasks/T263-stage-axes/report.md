# T263 report — Adaptive axes for symmetric stages

## Summary

With at least two evaluations, v2 keeps a clear shared-axis candidate when available and can
route a compact two-row fold and a grouped-axis layout. Both use the
existing route slots and compete under Gate 0 and the final energy ranking.
The fold keeps the full inter-row wiring channel. Groups with fewer than
four stages or any fixed device retain their axes. The editor default,
v1, Algorithm B and stored documents are unchanged.

## Acceptance results

- The two-slot regression initially produced one distinct axis in both
  placements. The original ten-stage test fixture had an aspect ratio of
  0.203. Both regressions now pass.
- `pnpm --filter @icm/auto-layout... --filter @icm/render-svg... build` passed.
- `pnpm test:local packages/auto-layout/test/v2-` passed 333 tests in 36 files.
- `pnpm test:slow packages/auto-layout/test/v2-stage-axes.slow.test.ts` passed.
- `pnpm test:slow` exited 1 with 47 passed, 25 skipped and one failure.
  The default v1 LTC3452 case had 12 crossings against a ceiling of 11 at
  `packages/auto-layout/test/held-out.slow.test.ts:101`. Running
  `pnpm test:slow packages/auto-layout/test/held-out.slow.test.ts -t ltc3452`
  on a clean archive of `cf9ec49e` reproduced the same assertion. The
  omitted-search case passed. No existing thresholds changed.
- `pnpm typecheck`, `pnpm lint`, `pnpm deadcode` and Prettier on changed
  files passed. Lint reported 5,564 warnings and zero errors.
- `node scripts/auto-layout-eval-v2.mjs --out tmp/T263-eval` passed. The
  16 drawing and 16 conversion rows were unchanged from `cf9ec49e` after
  omitting timing. Both versions refused the drawing with unsupported
  drafting interfaces and skipped nine blocked exports.

## Investigation results

For the benchmark differential chain, vary the stage count in
`buildLargeDiffChainSpice`, keep seed 1 and eight v2 evaluations, apply
the transaction and measure with `computeEnergyV2`. All four new layouts
passed Gate 0 without falling back to v1.

| Stages | Crossings | Visible corners | Wire length   | Width / height |
| ------ | --------- | --------------- | ------------- | -------------- |
| 4      | 20 → 13   | 70 → 60         | 8310 → 8170   | 0.32 → 1.00    |
| 6      | 37 → 18   | 111 → 85        | 14920 → 12030 | 0.25 → 1.43    |
| 8      | 49 → 25   | 143 → 111       | 21120 → 16210 | 0.25 → 1.81    |
| 10     | 88 → 31   | 184 → 141       | 29740 → 21120 | 0.24 → 2.25    |

## Review follow-up

The first review of PR #262 found that a stage reassigned to a longer
chain could still name a shorter axis. Reusing that stage ID for the
new group merged the chains. The coupled three- and five-stage SPICE
reproduction initially placed MLA1, MLA2 and MLB3 on x = 700. With fresh
axis keys the first two share x = 1340 and MLB3 remains on x = 700.
The regression test reproduces the overlapping ownership in a compiled
six-stage circuit. It failed before the fix and now passes.

The second review found a two-evaluation fallback with a locked rectangle
over the original and folded placements. The four-stage public API test
reproduced AUTO_LAYOUT_V2_FALLBACK before the fix. The first fix preserved the original order
when the flow seed overlapped the rectangle.

The third review found a larger rectangle that blocked the flow seed but
left a clear alternative. It also found a six-stage chain with 1 pF loads
on both outputs of each stage where two evaluations gave 65 crossings
against 60 on main. Both regression tests failed before the latest change.
Candidates now pass clearance individually. The placer reserves a slot for
a clear original finalist, preferring a two-row macro on that shortlist.
Both rectangle cases now produce v2 edits without fallback. The loaded
chain again gives 60 crossings and energy 2417.17 at seed 1 with two trials.
All four benchmark SVGs still match the first revision byte for byte.

The fourth review tested five stages with 1 pF loads on the first four
only. Picking a macro outside the original two finalists changed routing
energy from 2358.44 to 2386.74. The new regression failed before the fix.
The search now assembles the original distinct, clear finalists before
reserving a slot for one of them. The two-trial result again matches main
at 2358.44 routing energy, 47 crossings, 124 corners and aspect ratio 1.18.

The fifth review extended the partially loaded case to three trials and
tested a controlled deadline on four fully loaded stages. Both new tests
failed before the fix. That revision alternated original and new layouts.
Three trials keep two distinct original layouts if available. Under a
deadline, original finalists route first in proxy order. That revision's three-trial
result matched main at 2358.44 routing energy and 124 corners. With
the simulated deadline after 80 or 90 clock checks during routing, the
four-stage case produces no fallback on either branch.

The sixth review tested four stages with loads on the first three.
Three or four trials raised crossings from 31 to 32 and corners from
97 to 103. Both regression cases failed before the fix. After selecting
the incumbent, the placer now ranks the remaining original finalists
by proxy and protects up to three originals before adding a second
axis trial. Both budgets match main at 31 crossings and 97 corners.
For five stages with loads on the first four, three trials now produce
2352.95 routing energy and 121 corners. Four trials match main.
The six-stage loaded case and all four benchmark SVGs remain unchanged.

The seventh review compared an hour-long deadline with no deadline
on six fully loaded stages at seed 1 and two trials. The new finalist
signature test failed before the fix. Both modes now reserve the same
incumbent and route original finalists first. The two JSON edit streams
matched exactly, with 60 crossings and 156 visible corners in each.
The simulated early deadline still produces no fallback at either cutoff.

The eighth review found two small-budget regressions. With no two-row
macro, selection now preserves the lowest-proxy original. The partially
loaded five-stage chain at two trials now has 121 corners and routing
energy 2352.95. With five trials, the crossing-reduced original seed
survives if shortlisted. The four-stage, three-load full routing test
initially failed at 33 crossings. It now passes its limits of 31 crossings
and 97 visible corners. Both stage-axis slow tests passed separately.

## Limitations

The four sizes cover one synthetic topology. At fixed budget the new
alternatives can displace other placements. The separate v1 LTC3452
quality failure remains open.
