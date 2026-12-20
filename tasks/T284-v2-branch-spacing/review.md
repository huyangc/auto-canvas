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
  distance now count. Previously none of the 64 at two steps were
  counted. Merging collinear intervals independently verified both
  counts across the 1,492 measurable drawings on both sides.

- Review on `3044470b` identified two more gaps. Two geometry
  tests failed when distinct wires shared a start or end and a
  positive overlap. Count both ends independently from overlap.
  On identical spans there are two shared levels. A separate check
  varied axis, reflection, separation, direction, order, splits and
  spans. Of 3,072 configurations, 768 failed on the previous
  commit. All now match the unsplit intervals. Merging collinear
  runs independently confirms both tip counts on all 1,492
  measurable drawings from the three paired runs. Applied to the
  previous commit, this check found one loss of clearance in the
  editor mode compared with T282. That drawing now ties T282.
- Two recovery tests failed because a goal could win twice, first
  keeping a branch interval, then losing it. Retain the most recent
  intact graph inside that goal and start the retry there. Of 64
  controlled layouts, 48 previously restarted too early. All 48
  now use the intermediate placement and keep the repair. The other
  16 need no retry. No search cap changed.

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
| Editor      |    250 |     50 |    23 | -0.108% |        -1 |            -6 | -2530 |        -8 |
| Development |    123 |     39 |    12 | -0.195% |        -1 |            -7 | -1810 |        -6 |
| Validation  |     29 |      4 |     9 |  0.015% |         0 |             1 |  -280 |        -1 |
| Historical  |     98 |      7 |     2 | -0.021% |         0 |             0 |  -440 |        -1 |
| Fixed 50    |     50 |     21 |     5 | -0.096% |        -1 |            -3 | -1690 |        -3 |
| Seed 1      |    249 |     48 |    18 | -0.121% |        -1 |            -7 | -2990 |       -10 |
| Seed 42     |    250 |     48 |    17 | -0.139% |        -1 |            -9 | -2760 |       -10 |

All modes kept the same four refusals. The editor and seed 42
kept two fallbacks and seed 1 kept three. No integrity check
failed. Of 249 common native cases, 33 improved in all runs and
12 scored worse in all runs. The validation fold regressed by
0.015% in editor mode. Its energy fell by 0.170% and 0.173% on
the other two seeds.

All 73 changed editor drawings moved functional devices and 67
moved several. No crossing count rose. Three layouts lost turns
and one gained a turn. Wire length fell on 39 and rose on 25
by at most 40 units. The worst 50 gained little on the public score.
On the 29 native validation drawings, the number of reference
intervals under two steps fell from five to 0 and those over six
fell from 28 to 24. Total excess fell from 177 to 153 steps.
7 drawings gained clearance and none lost it.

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

Compared with `3044470b`, three editor drawings changed. One also changed on both repeat seeds. This left three distinct comparisons. Two independent readers viewed them in opposite orders. Both preferred the revision with a longer straight section of the bias line. Both tied the other two comparisons and all six identical controls. These votes are separate from the T282 comparison.

Across all three comparisons, 17 structural terms including signal
direction, stack continuity, mirror alignment, load placement and
divider grouping were unchanged on every native drawing. In editor
mode there were still nine forward-flow inversions, 22 unaligned
mirror gates and three split dividers. Equal term counts do not
establish equal readability.

## Reading the schematics

Compare the same two terminals on each side of the trial. Excess
sums the vertical distances above six grid steps. One unchanged
native drawing in each run lacked a reconstructed graph. The last
two columns count original alignments in changed drawings and
protected supply drops across the entire sample. None were lost.

| Run     | Reference links | Under 2 |    Over 6 |    Excess | Alignments | Drops |
| ------- | --------------: | ------: | --------: | --------: | ---------: | ----: |
| Editor  |             651 | 45 → 13 |  103 → 96 | 807 → 749 |       1212 |  1367 |
| Seed 1  |             649 | 37 → 15 | 114 → 109 | 908 → 866 |       1146 |  1360 |
| Seed 42 |             652 | 39 → 17 | 113 → 108 | 912 → 871 |       1154 |  1359 |

In editor mode, drawings with at least one gap outside the interval
fell from 84 to 63. Eight long links returned to range. One went
from three to eleven steps while two other references in that drawing
shortened. Of 96 remaining long links, 88 have at least one endpoint
in another horizontal transistor group. Pulling them closer can
split a useful row. Of 994 distinct neighbouring drops on common
control rows, those closer than four steps fell from 23 to 20.
Parallel overlap one step apart on different nets fell from 6,159
to 6,061 grid steps.

Comparing the final drawings by branch clearance, 43 improved,
206 tied and none regressed. This comparison includes same-net runs,
prioritizes one-step separation and checks short links between
forks, nearby crossings and aligned ends on different nets
at one and two steps. Of 49 measurable drawings in the fixed 50, 23 improved by this check.
Their excess reference length fell from 404 to 369 grid steps.

Two independent readers saw each changed pair and nine identical
controls in opposite orders, without scores or version identities.
Six model sessions handled the earlier complete set. After a fresh
render, 69 changed pairs matched the earlier images and orientation
by SHA-256 and retained both judgements. Two fresh sessions read
the other 4 changed pairs and all nine controls. These judgements
concern traceability only.

- Both chose T284 on 10 pairs, T282 on 1 and a tie on 42.
  One chose T284 and one tied on 10 pairs. One chose T282
  and one tied on 8 pairs. They chose opposite versions on 2. Both tied every identical control.
- Of 26 changed in the fixed 50, 4 received two votes for
  T284, 17 tied twice, 0 received two votes for T282 and 5
  had differing assessments.
- Of the 23 score losses, 21 recovered at least one reference to
  the two-to-six-step interval. 3 received two votes for T284,
  12 received two votes for a tie and 8 had different votes.
  Both readers favoured bringing an 18-step reference down to five
  despite its extra turn. The shared control whose exits widened
  from two to five steps received one vote for T284 and one tie.
- Both readers preferred T282 on a two-stage amplifier. The new
  drawing saved 130 wire units at the same turn and crossing counts.
  The older drawing separated two long horizontal paths earlier,
  making the gate connection easier to follow. Local clearance
  checks do not capture every long-range visual grouping.

A separate follow-up examined all 109 remaining out-of-range
references with 18 in-range controls. Readers saw a single drawing
and a highlighted pair. We retained the first judgement for 124
byte-identical views. Another session read the three changed views
and four repeats. Only one repeat agreed with the first reading.
We therefore reshuffled all 127 images and requested a full second
reading in six independent sessions. The two rounds agreed on 118
pairs. Repeat controls were counted only once per round.

- Of 96 long links, both would keep 82, shorten five and widen
  two. They differed on seven. All 44 links with both devices
  tied into other horizontal groups received two votes to keep.
  All five suggestions to shorten could bring one device closer
  to an existing gate line or a neighbouring row. Both long
  links marked for widening crossed at least three wires on other nets.
- Of 13 short links, readers agreed to keep 12 and widen one.
  Of 18 controls, both would keep 12 and widen four. They
  disagreed on two. Numerical separation alone is a poor reason
  to move a device out of an aligned group.

Two initial groups of three readers each examined the same 75
neighbouring pairs with gates or bases facing outwards on 48
drawings. Each group received an independent shuffle with no scores,
input identity or spacing values. The two readings for 72 unchanged
pairs matched the final image hashes. Two new readers assessed the
other three pairs plus four repeat controls each. They reproduced
seven of eight earlier control votes. Both recommended more space
on 10 of the 20 pairs closer than four steps. Both favoured retaining
six and the other four had different opinions. Of the other 55,
one drew two votes to widen, three drew two votes to shorten,
43 drew two votes to keep and eight had different opinions. The
most frequent concern on close pairs was a crossing or return wire
beside one of the two drops. For the exits widened from two to five,
both readers preferred keeping the new spacing.

On the final drawings, seven of the 20 close pairs had another
vertical segment strictly between the two columns. Check from
the source or emitter to six steps beyond the drain or collector.
On these seven pairs the readers both favoured more space, versus
three of the other 13. The seven pairs come from just five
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
thread CPU rose 1.28% and 1.25% against T282. The 95th
percentile went from 25.04 to 26.12 seconds.
No input took over 50% longer than T282.
Other verification work ran during the T282 comparison.
The comparison with early V2 at `133aada5` ran separately.
Total planning time rose
42.54% and thread CPU rose 42.54%. The 50% limit applies
to the aggregate. 113 individual inputs exceeded a 50% increase
and the original fixed worst 50 took 62.57% longer.
That group's energy fell 15.78% across all iterations.

Both live comparisons ran the same T284 build and produced identical
T284 drawings. Seed measurements used stored baselines and do not
contribute to the timing figures.

A control drawing also triggered a separate check of the inputs.
We found ten visible device pins with no assigned net and no
explicit no-connect mark on six inputs. Three of those drawings
were refused in both versions. This audit excludes markers and
MOS bulk pins. Among the 252 drawings available on both sides,
the two versions had identical sets of unassigned and single-pin
endpoints. A single visible terminal can be an external interface.
The spacing pass does not infer missing supply connections.

The source and runtime manifest has SHA-256
`ae04ebe5738a947a6c476727a07321d2931c3dc340dfa2ad0d43a3b25d3d3948`.
The editor snapshot has SHA-256
`9d0ac802d3c06b1737578309169dce8b06fc8890aec4db0237fb65ea68c7749e`.

Separate synthetic checks changed device names and order, polarity,
fan-out, loading and device family. In two 128-input banks, 20
and 23 improved with no score loss, added crossing, added turn or
fallback. Five used up to 30 more units of wire. In 256 straight
layouts, clearance improved in 244 and none gained a bend. Of
96 alternative parallel placements, all 64 crowded ones were
rejected and all 32 clear ones passed. On 42 of 64 crossed
reference fixtures a saved corner exposed an extra proposal
with fewer crossings and full-row recovery. The latter are checks
of the placement phase on routed inputs.

Node 26.7.0 and pnpm 11.16.0 passed the planned build and static
checks, 2,329 auto-layout tests, 126 editor tests and all 100
slow tests in 18 files. The two-worker slow run took 464.62 seconds.
The bridge cleanup assertion needed local process inspection after
`ps` was denied in the sandbox. Lint reported 5,600 existing warnings
and no new warnings on changed lines.
On `8d24fcf7`, CI failed one existing notebook identity test. The
server files are unchanged. The isolated file passed all 64 tests
on Node 26. The test deadlines and assertions are unchanged.
Both CI jobs passed on `3044470b`.
