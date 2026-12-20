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

- Review of `5ac05b98` found that a spacing trial could spend a
  replay slot on a position that only met the provisional limits.
  Check the original intervals, facing gates and compact direct
  reference width first. The projected placement may still establish
  a new straight control. Trace its actual conductor after emission.
  In 144 controlled searches, each offer was declined to inspect up
  to six trials. Of those searches, 112 included ineligible positions
  and 42 returned six such proposals. None of the updated proposals violated
  these limits. On 64 row-recovery fixtures this filter skipped eight
  ineligible first offers, found another proposal on four and kept
  all 48 qualified repairs.
- Final refinement can move a device after a goal has finished.
  Remember which goal supplied the finalist. When refinement first
  loses a landing, restart at that goal from the intact drawing.
  A controlled sequence varied the goal, device family, reflection,
  translation, input order and spacing across 256 layouts. Of 192
  that needed a retry, 144 previously started too late. All 192
  now retry the right goal and keep the repair. The other 64 need
  no retry.
- Two-step parallel drops and aligned ends could improve on replay
  without a lateral move in the search. Trying the extra moves for all
  nearby wires early added two turns and 450 wire units across 123
  development drawings. Offer the new shifts after the
  original moves, only on separate straight connections between
  terminals. This retained all 123 development outputs exactly.
  On 256 synthetic straight layouts, gains rose from 244 to 248.
  Seven new tests and an additional compact-mirror assertion failed
  on the previous code and passed with these changes.

- On `b2b57112`, two independent straight terminal connections could
  remain close in the absence of a channel pair. With no such pair,
  start only at the actual terminals of nearby straight connections
  on distinct nets. Try translating the line or shortening leads at
  the identified devices. No rail or channel role is inferred.
- A failed batch could also hide an alternative on one of the same
  devices that separated aligned wire ends. Giving those shifts equal
  priority in the individual retries displaced a useful solution on
  the development split. Wire length and two-step parallel overlap
  each rose by 20 units. Keep the path-saving moves first. Use
  remaining trials for measurable clearance gains. Do not spend
  those trials on placements that already failed projection.
  The six-trial replay limit remains in force.
- Three new regressions failed on that head. A fourth failed on the
  first revision because rejected projections used up the individual
  retries. All four passed with this change. Three additional tests
  cover lateral moves with no channel pairs and disjoint controls.
  In 192 controlled starts, declining each offer to inspect up to
  six trials kept the previous proposals in order. Sixteen starts
  gained offers including eight previously missed. The extra offers
  added no wire, turns or crossings. On the 144 original-interval
  checks, 52 searches gained proposals. All 572 offers were eligible,
  up from 420. Both observations are about search opportunities.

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
| Editor      |    250 |     51 |    21 | -0.109% |        -1 |            -6 | -2750 |        -8 |
| Development |    123 |     39 |    12 | -0.195% |        -1 |            -7 | -1810 |        -6 |
| Validation  |     29 |      5 |     7 |  0.009% |         0 |             1 |  -500 |        -1 |
| Historical  |     98 |      7 |     2 | -0.021% |         0 |             0 |  -440 |        -1 |
| Fixed 50    |     50 |     21 |     4 | -0.096% |        -1 |            -3 | -1730 |        -3 |
| Seed 1      |    249 |     49 |    17 | -0.121% |        -1 |            -7 | -3040 |       -10 |
| Seed 42     |    250 |     48 |    16 | -0.139% |        -1 |            -9 | -2800 |       -10 |

All modes kept the same four refusals. The editor and seed 42
kept two fallbacks and seed 1 kept three. No integrity check
failed. Of 249 common native cases, 34 improved in all runs and
11 scored worse in all runs. The validation fold regressed by
0.009% in editor mode. Its energy fell by 0.171% and 0.174% on
the other two seeds.

All 73 changed editor drawings moved functional devices and 67
moved several. One changed drawing tied on total energy. The other
177 native drawings were unchanged. No crossing count rose.
Three layouts lost turns
and one gained a turn. Wire length fell on 40 and rose on 24
by at most 40 units. The worst 50 gained little on the public score.
On the 29 native validation drawings, the number of reference
intervals under two steps fell from five to 0 and those over six
fell from 28 to 24. Total excess fell from 177 to 153 steps.
8 drawings gained clearance and none lost it.

The gains are concentrated in CircuitGenome, which contributes
575 of the 651 measured reference links and 37 of the 44 editor
clearance gains. It accounts for the net reduction in editor
crossings and turns. Excluding it leaves 157 native editor drawings,
with 11 score gains, eight losses and 138 ties. Energy fell 0.032%,
seven gained clearance and none lost it. Tight reference links fell
from 12 to one, but 15 long links remained. Excluding each input
source in turn left a small reduction in total energy on all three
runs. This is a sensitivity check on the existing panel.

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

From `5ac05b98` to `b2b57112`, two editor drawings changed. One of those changes also occurred on both repeat seeds. The two editor drawings used 40 and 180 fewer wire units, with the same numbers of crossings and turns. Two independent readers compared each distinct pair in opposite orders. Both rated the two changes and six identical controls as ties. These judgements are separate from the T282 comparison.

Against `b2b57112`, the editor and seed 42 drawings were identical. One seed 1 drawing changed. The third transistor column and its ground moved left one step. Wire length dropped by 10 units, energy by 0.25 and two-step overlap by one grid step. The feedback tap also moved closer to a crossing. Two independent readers saw the pair in opposite orders. One saw a tie and the other slightly preferred the previous arrangement for its wider separation at the feedback tap. Both rated four identical controls as ties. This observation is separate from the comparison with T282.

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
| Seed 1  |             649 | 37 → 15 | 114 → 109 | 908 → 866 |       1149 |  1360 |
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

Comparing the final drawings by branch clearance, 44 improved,
205 tied and none regressed. This comparison includes same-net runs,
prioritizes one-step separation and checks short links between
forks, nearby crossings and aligned ends on different nets
at one and two steps. Of 49 measurable drawings in the fixed 50, 23 improved by this check.
Their excess reference length fell from 404 to 369 grid steps.

Two independent readers saw each changed pair and nine identical
controls in opposite orders, without scores or version identities.
The earlier readings were checked again. After a fresh render,
71 changed pairs matched the earlier images and orientation
by SHA-256 and retained both judgements. Two fresh sessions read
the other 2 changed pairs and all nine controls. These judgements
concern traceability only.

- Both chose T284 on 10 pairs, T282 on 1 and a tie on 43.
  One chose T284 and one tied on 9 pairs. One chose T282
  and one tied on 8 pairs. They chose opposite versions on 2. Both tied every identical control.
- Of 26 changed in the fixed 50, 4 received two votes for
  T284, 18 tied twice, 0 received two votes for T282 and 4
  had differing assessments.
- Of the 21 score losses, 20 recovered at least one reference to
  the two-to-six-step interval. 3 received two votes for T284,
  12 received two votes for a tie and 6 had different votes.
  Both readers favoured bringing an 18-step reference down to five
  despite its extra turn. The shared control whose exits widened
  from two to five steps received one vote for T284 and one tie.
- Both readers preferred T282 on a two-stage amplifier. The new
  drawing saved 130 wire units at the same turn and crossing counts.
  The older drawing separated two long horizontal paths earlier,
  making the gate connection easier to follow. Local clearance
  checks do not capture every long-range visual grouping.

A separate follow-up examined the remaining references and 18
in-range controls. Readers saw only the highlighted pair in the
new drawing. Initially one of four repeat votes agreed with the
first judgement. Six new sessions therefore completed an independent
second reading. The latest render retained both readings only for
identical PNGs of the same pair. Two additional readers evaluated
the 4 changed images in independent orders with four
repeat controls each. Of 127 final pairs, 119 had
matching readings. The two readers reproduced seven of eight
repeat judgements on vertical pairs.

- Of 96 long links, both would keep 83, shorten five and widen
  two. They differed on six. All 44 links with both devices
  tied into other horizontal groups received two votes to keep.
  All five suggestions to shorten could bring one device closer
  to an existing gate line or a neighbouring row. Both long
  links marked for widening crossed at least three wires on other nets.
- Of 13 short links, readers agreed to keep 12 and widen one.
  Of 18 controls, both would keep 12 and widen four. They
  disagreed on two. Numerical separation alone is a poor reason
  to move a device out of an aligned group.

Readers independently examined 75 neighbouring pairs with
outward-facing gates or bases on 48 drawings. Earlier votes were
retained on identical images. Two new sessions covered 2
updated pairs with four repeat controls each in different orders.
Seven of those eight repeats matched their earlier judgements.
On close pairs, they agreed to widen the spacing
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
thread CPU rose 2.63% and 2.18% against T282. The 95th
percentile went from 24.76 to 26.04 seconds.
No input took over 50% longer than T282.
Other verification work ran during the T282 comparison.
The comparison with early V2 at `133aada5` ran separately.
Total planning time rose
42.55% and thread CPU rose 42.61%. The 50% limit applies
to the aggregate. 114 individual inputs exceeded a 50% increase
and the original fixed worst 50 took 62.20% longer.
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
`934c5de42d539ad731503c729fe88021515d8f6c703b99e3d097f382ae1b8ae7`.
The editor snapshot has SHA-256
`21d5df4fda7e09ade1b16c0ba1dd515e12d4c8395bde7dcb72f1ca66e345d280`.

Separate synthetic checks changed device names and order, polarity,
fan-out, loading and device family. In two 128-input banks, 21
and 23 improved with no score loss, added crossing, added turn or
fallback. Five used up to 30 more units of wire. In 256 straight
layouts, all 256 improved clearance and none gained a bend. Of
96 alternative parallel placements, all 64 crowded ones were
rejected and all 32 clear ones passed. On 42 of 64 crossed
reference fixtures a saved corner exposed an extra proposal
with fewer crossings and full-row recovery. The latter are checks
of the placement phase on routed inputs.

Separate straight connections on passive devices were also checked
without a transistor pair. On 96 resistor layouts all 96 reduced
overlap or separated nearby wire ends. Two readers independently
compared one example per length and relative alignment, with side
order reversed. Both preferred the new placement on ten, the original
on one, and split on one. In the counterexample, compaction placed
two resistors from different branches too close together.

A separate sweep crossed four directions, both net orders, all
four pairings of resistors and capacitors, three lengths, two
offsets and four geometries. The fixtures select legal poses by
terminal direction because symmetric symbols can have equivalent
mirrored poses. Of 576 close pairs, clearance improved on 552
and tied on 24. All 192 distant controls were unchanged. No new
crossing, turn or score regression appeared. Counting only eligible
individual retry projections accounted for 72 of the gains without
changing wire length. Two readers saw eight of those gains with
opposite A/B ordering. Both preferred the new placement on seven
and disagreed on one. Four identical controls across the two visual
checks all tied twice. These synthetic experiments use the
placement phase on routed inputs. They are separate from the 256
real inputs.

Node 26.7.0 and pnpm 11.16.0 passed the planned build and static
checks, 2,346 auto-layout tests, 126 editor tests and all 100
slow tests in 18 files. The two-worker slow run took 464.34 seconds.
The bridge cleanup assertion needed local process inspection after
`ps` was denied in the sandbox. Lint reported 5,600 existing warnings
and no new warnings on changed lines.
On `8d24fcf7`, CI failed one existing notebook identity test. The
server files are unchanged. The isolated file passed all 64 tests
on Node 26. The test deadlines and assertions are unchanged.
Both CI jobs passed on `3044470b`, `5ac05b98` and `b2b57112`.
