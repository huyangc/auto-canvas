# T284 review

## V2 initial placement

The two primary layouts supply terminal identities and relative
distances before routing. On a physical control net, detect a local
reference only when a diode-connected device drives another device
of its family and polarity. Keep separate drops on a shared control
row distinguishable. For a change in a vertical branch, try moving
the row, the conducting column and the next matched tier with their
taps and dedicated supply leads. Check the result again on the
emitted drawing.

The initial spacing search has three sweeps of at most 1,200 offers
and six emitted trials in total. If an earlier placement lost an
interval and no alternative qualifies, the affected suffix may run
once more with its own original limits. A rejected or interrupted
repair leaves the verified drawing available. V1, the fixed-device
router, public scoring and the input panel are unchanged. The
planner never reads example names, reference positions or a fold.

## Revisions on PR 290

- On `24c78a88`, a long initial gap could redefine a full row,
  a straight drawing could exit before the spacing search, and
  better alignment of wire ends or less overlap two steps apart
  could be missed. Four new tests failed. They passed after measuring
  actual excess over six grid steps, keeping the straight spacing
  start and checking both distances in projection and replay.
- On `e581abc6`, a simpler path could still displace a drawing with
  clearer branch separation. A four-device test reproduced the loss.
  All verified replacements must now pass the clearance comparison.
  A change that only improves spacing must also preserve matched
  tiers and demonstrate a local benefit.
- Another test on that head used a five-device current reference
  crossing an unrelated control bus. An earlier start had to save a
  corner for the spacing projection to be allowed to use it. With
  that allowance, the search can remove the crossing while recovering
  a full row. The emitted drawing still has to fit the original
  corner ceiling. This test failed before the projection fix.
- The first revision with both fixes took 50.56% more aggregate
  planning time than early V2. To recover budget, reuse symmetry
  within a single plan and compilation, score and measure label
  boxes only for placements that need emission, and skip failed
  track offers only on the same graph under the same constraints.
  Repeated offers still consume their original slots. Recheck
  accepted moves against the current batch. A regression test checks
  the first proposal of each track start on two graphs. Alternating
  the three builds across 123 development examples reduced thread
  CPU in this phase by 4.02% compared with the version before
  these speed changes.
  A separate comparison varied MOS and BJT reference layouts,
  reflection, input order and spacing on 64 synthetic graphs.
  It compared three signal starts with both acceptance outcomes.
  All 384 candidate streams matched before and after the changes,
  including the order and geometry of 1,347 emitted proposals.
- Review of `01beba09` found four more cases where the start and
  replay disagreed. Four tests failed before these fixes. A pair
  that first lines up now gets the normal spacing limits. A new
  column that saved a turn uses the provisional drawing as the
  origin for full-row recovery. Facing gates may reach the wire
  check on a retry, where only a continuous conductor qualifies.
  A cached score now carries the initial spacing decision. A trial
  can advance the first search and fail the spacing search without
  a second emission. The circuit test reproduces this with a
  reference stretched from two to seven steps despite shorter wire.
- A separate sweep varied transistor family, polarity, reflection,
  terminal order and spacing. All 864 new alignments and all 864
  existing alignments matched the expected limits. The previous
  head missed 608 violations on the new alignments. In 64 more
  configurations recovery passed the direct-control exception
  through projection and still rejected a bent conductor. Of
  64 routed layouts with an initially staggered column, 48 saved
  a turn and admitted a full-row repair with fewer crossings.
  All 48 repairs won the final comparison, up from zero.
- The review on `055fec07` found that when two parallel runs met
  at the level of a T-junction, the straight conductor through
  the junction could be counted as a wire end. Two tests failed
  on that revision. The check now looks for collinear continuation
  in the same polyline and through each incident wire in the same
  physical tree. An elbow still counts when the run ends there.
  Across 512 horizontal, vertical, reversed and split configurations,
  false tip counts fell from 160 to zero. The 64 genuine aligned
  ends still counted. An independent comparison merged collinear
  intervals along each physical tree and matched the new count on
  all 1,492 measurable drawings across both sides and three runs.
- On `8d24fcf7`, a pair of unrelated aligned ends two steps apart
  counted as zero overlap and the recovery pass continued to the
  next candidate after a qualifying repair. One new end-to-end
  test, two extended geometry tests and two controlled recovery
  tests failed before the fixes. Keep separate one-step and
  two-step counts for true ends. Protect the one-step value first,
  as for parallel overlap. The broader check changes the baseline.
  On the previous commit it revealed two losses in the editor run
  and four on each repeat seed. All current comparisons below use
  the broader check on both versions.
- Compare each newly verified intact candidate immediately during
  recovery. Stop before requesting a later trial. In 64 controlled
  searches varying transistor family, reflection, translation,
  order, reuse of a rejected placement and cancellation, the old
  search always asked for the next trial. The new search kept the
  first qualified repair in all 64 with matching connectivity on
  replay. These checks used real routing and emission with a
  supplied search sequence.
- In the 512 split and orientation checks, 64 genuine ends at each
  distance now count. Previously none of the 64 at two steps were counted. Merging collinear intervals independently verified both
  counts across the 1,492 measurable drawings on both sides.

## Fixed panel on Node 26

The fixed 256 inputs and T281 scorer match T282 (`6b207fcc`).
Both editor planners ran live in alternating order. Seeds 1 and
42 used verified T282 snapshots. The editor comparison with early
V2 used both planners live. Each seed and editor run reproduced the
same plans, edits, drawings, terminal checks and scores before and
after the speed changes. The two final editor runs produced identical
T284 snapshots. Replaying both sides verified every status and score.

The table counts paired native V2 outputs. Lower energy is better.
Changes are T284 minus T282, wire length is in canvas units and
near taps counts crossings near visible junctions. Fixed 50 uses
the 50 highest-energy T282 drawings. The membership was unchanged
after reranking each run.

| Group       | Native | Better | Worse |  Energy | Crossings | Visible turns |  Wire | Near taps |
| ----------- | -----: | -----: | ----: | ------: | --------: | ------------: | ----: | --------: |
| Editor      |    250 |     51 |    22 | -0.108% |        -1 |            -6 | -2580 |        -8 |
| Development |    123 |     40 |    12 | -0.195% |        -1 |            -7 | -1860 |        -6 |
| Validation  |     29 |      4 |     8 |  0.013% |         0 |             1 |  -280 |        -1 |
| Historical  |     98 |      7 |     2 | -0.021% |         0 |             0 |  -440 |        -1 |
| Fixed 50    |     50 |     22 |     4 | -0.097% |        -1 |            -3 | -1710 |        -3 |
| Seed 1      |    249 |     48 |    17 | -0.121% |        -1 |            -7 | -2990 |       -10 |
| Seed 42     |    250 |     48 |    16 | -0.139% |        -1 |            -9 | -2760 |       -10 |

All modes kept the same four refusals. The editor and seed 42
kept two fallbacks and seed 1 kept three. No integrity check
failed. Of 249 common native cases, 33 improved in all runs and
11 scored worse in all runs. The validation fold regressed by
0.013% in editor mode. Its energy fell by 0.172% and 0.174% on
the other two seeds.

All 73 changed editor drawings moved functional devices and 67
moved several. No crossing count rose. Three layouts lost turns
and one gained a turn. Wire length fell on 41 and rose on 24
by at most 40 units. The worst 50 gained little on the public score.
On the 29 native validation drawings, the number of reference
intervals under two steps fell from five to 1 and those over six
fell from 28 to 24. Total excess fell from 177 to 153 steps.
5 drawings gained clearance and none lost it.

From `055fec07` to `8d24fcf7`, tracing through splits left all editor
outputs unchanged. One validation drawing changed identically on
seeds 1 and 42. One reference gap grew from one to two steps, and
a long one fell from 20 to nine. This saved 490 wire units and one
crossing near a junction at the same turn and crossing counts.
Two independent readers saw that comparison once in opposite
orders, mixed with six identical controls. One preferred the
closer mirror in the new drawing. The other preferred the
separation of the earlier bias group. Both tied all six controls.
These judgements are separate from the editor results below.

Compared with `8d24fcf7`, two drawings changed in editor mode and four on each repeat seed. After deduplication by both ordered PNG hashes, two independent readers saw five distinct changes. Both rated all five a tie. They agreed on five of six identical controls. One reader reported a gap in a tail current path in the sixth. The source SVGs matched and the conductor was continuous on both sides of the PNG. This supplementary check is separate from the T282 comparison.

## Reading the schematics

Compare the same two terminals on each side of the trial. Excess
sums the vertical distances above six grid steps. One unchanged
native drawing in each run lacked a reconstructed graph. The last
two columns count original alignments in changed drawings and
protected supply drops across the entire sample. None were lost.

| Run     | Reference links | Under 2 |    Over 6 |    Excess | Alignments | Drops |
| ------- | --------------: | ------: | --------: | --------: | ---------: | ----: |
| Editor  |             651 | 45 → 14 |  103 → 96 | 807 → 749 |       1197 |  1367 |
| Seed 1  |             649 | 37 → 16 | 114 → 109 | 908 → 866 |       1115 |  1360 |
| Seed 42 |             652 | 39 → 18 | 113 → 108 | 912 → 871 |       1123 |  1359 |

In editor mode, drawings with at least one gap outside the interval
fell from 84 to 64. Eight long links returned to range. One went
from three to eleven steps while two other references in that drawing
shortened. Of 96 remaining long links, 88 have at least one endpoint
in another horizontal transistor group. Pulling them closer can
split a useful row. Of 994 distinct neighbouring drops on common
control rows, those closer than four steps fell from 23 to 21.
Parallel overlap one step apart on different nets fell from 6,159
to 6,066 grid steps.

Comparing the final drawings by branch clearance, 42 improved,
207 tied and none regressed. This comparison includes same-net runs,
prioritizes one-step separation and checks short links between
forks, nearby crossings and aligned ends on different nets
at one and two steps. Of
49 measurable drawings in the fixed 50, 23 improved by this check.
Their excess reference length fell from 404 to 369 grid steps.

Two independent readers saw each changed pair and nine identical
controls in opposite orders, without scores or version identities.
Six model sessions handled the earlier complete set. After a fresh
render, 71 changed pairs matched the earlier images and orientation
by SHA-256 and retained both judgements. Two fresh sessions read
the other 2 changed pairs and all nine controls. These judgements
concern traceability only.

- Both chose T284 on 9 pairs, T282 on 1 and a tie on 42.
  One chose T284 and one tied on 10 pairs. One chose T282
  and one tied on 9 pairs. They chose opposite versions on 2. Both tied every identical control.
- Of 26 changed in the fixed 50, 3 received two votes for
  T284, 17 tied twice, 0 received two votes for T282 and 6
  had differing assessments.
- Of the 22 score losses, 20 recovered at least one reference to
  the two-to-six-step interval. Two had both votes for T284,
  twelve had both votes for a tie and eight had different votes.
  Both readers favoured bringing an 18-step reference down to five
  despite its extra turn. The shared control whose exits widened
  from two to five steps received one vote for T284 and one tie.
- Both readers preferred T282 on a two-stage amplifier. The new
  drawing saved 130 wire units at the same turn and crossing counts.
  The older drawing separated two long horizontal paths earlier,
  making the gate connection easier to follow. Local clearance
  checks do not capture every long-range visual grouping.

A separate follow-up examined all 110 remaining out-of-range
references with 18 in-range controls. Six model sessions saw only
the drawing and a highlighted pair. We kept the first judgement for
each matching image. Another session read the one updated image
and four repeat controls, agreeing on three of the four repeats.
Of 96 long links, readers would keep 85, shorten seven
and widen four. Of 14 short links they would keep 13. The remaining
short link and six controls drew requests for more room. Proposals
to shorten a branch usually aligned a gate with a bias run or
a neighbouring transistor row. The numeric interval alone is a
poor guide to whether to move an entire group.

Two further groups of three readers each examined the same 75
neighbouring pairs with gates or bases facing outwards on 48
drawings. Each group received an independent shuffle with no scores,
input identity or spacing values. Both readings recommended more space for
11 of the 21 pairs closer than four steps. Both favoured retaining
six and the other four had different opinions. Of the other 54,
two drew two votes to widen, three drew two votes to shorten,
41 drew two votes to keep and eight had different opinions. The
most frequent concern on close pairs was a crossing or return wire
beside one of the two drops. For the exits widened from two to five,
both readers preferred keeping the new spacing.

On the final drawings, eight of the 21 close pairs had another
vertical segment strictly between the two columns. Check from
the source or emitter to six steps beyond the drain or collector.
On these eight pairs the readers both favoured more space, versus
three of the other 13. The eight pairs come from just five
drawings. This observation is descriptive. Neither the extra
measurement nor the votes take part in layout or scoring.

The following development experiments preceded the two-step end
check. The planner used no visual votes as inputs.
Of 66 originally long references, only three were long in either
of the first two placements. Fourteen shortened on the final
drawings. Nine came from new trials and five from choices already
available. Ten of 15 close horizontal pairs were already
close in a primary placement. Forcing a four-step separation in the
primary placement reduced crossings by two but added nine turns
against the proposed version. Offering both placements changed one
drawing, removing four crossings but introducing one turn and one
more long reference. Extra projections onto existing gate lines
did not reduce the number of long references. These experiments
are excluded from the change.

## Timing and verification

Five workers ran each live pairing. Aggregate planning time and
thread CPU rose 2.88% and 2.30% against T282. The 95th
percentile went from 35.49 to 37.24 seconds.
On 2 inputs this took over 50% longer than T282.
Other verification work ran at the same time. Comparing with
early V2 at `133aada5`, total planning time rose
51.66% and thread CPU rose 49.75%. The 50% limit applies
to the aggregate. 138 individual inputs exceeded a 50% increase
and the original fixed worst 50 took 65.24% longer.
That group's energy fell 15.78% across all iterations.

The concurrent comparison exceeded the aggregate 50% allowance by 1.66 percentage points. We repeated the paired test after the other jobs ended, keeping the two builds, five workers, inputs, budgets and alternating order fixed. The two builds took 588.25 seconds together. The repeat took 43.14% more total planning time than early V2 and 43.18% more thread CPU. The original low 50 took 62.66% more time. 117 inputs took over 50% longer. Both runs reproduced all plans, edits, statuses and scores.

A control drawing also triggered a separate check of the inputs.
We found ten visible device pins with no assigned net and no
explicit no-connect mark on six inputs. Three of those drawings
were refused in both versions. This audit excludes markers and
MOS bulk pins. Among the 252 drawings available on both sides,
the two versions had identical sets of unassigned and single-pin
endpoints. A single visible terminal can be an external interface.
The spacing pass does not infer missing supply connections.

The source and runtime manifest has SHA-256
`4710008f1ea8b033268f4754249ba9415e4827d7638ed628897b2cb51bc25f93`.
The editor snapshot has SHA-256
`a2a51725c914c9bbdbfe188426e93063fdb27d6ecbe8747d42a01522a55d29a9`.

Separate synthetic checks changed device names and order, polarity,
fan-out, loading and device family. In two 128-input banks, 20
and 26 improved with no score loss, added crossing, added turn or
fallback. Five used up to 30 more units of wire. In 256 straight
layouts, clearance improved in 244 and none gained a bend. Of
96 alternative parallel placements, all 64 crowded ones were
rejected and all 32 clear ones passed. On 42 of 64 crossed
reference fixtures a saved corner exposed an extra proposal
with fewer crossings and full-row recovery. The latter are checks
of the placement phase on routed inputs.

Node 26.7.0 and pnpm 11.16.0 passed the planned build and static
checks, 2,327 auto-layout tests, 126 editor tests and all 100
slow tests in 18 files. The two-worker slow run took 657.35 seconds.
The bridge cleanup assertion needed local process inspection after
`ps` was denied in the sandbox. Lint reported 5,600 existing warnings
and no new warnings on changed lines.
On `8d24fcf7`, CI failed one existing notebook identity test. The
server files are unchanged. The isolated file passed all 64 tests
on Node 26. The test deadlines and assertions are unchanged.
