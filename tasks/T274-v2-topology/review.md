# T274 review

## Round 1 — changes-requested

Reviewed PR #278 at `f51087ff7e7827b3ae2d6dbaec3ce142304dc39e` against
`133aada5`. The independent review is on the PR.

| #   | Priority | Where              | Finding and expected result                                                                                                                                            |
| --- | -------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | P2       | plan-v2.ts         | Pass the topology stop check through track refinement, drawing refinement and branch packing. Preserve 100 ms for a deadline.                                          |
| 2   | P2       | topology-routes.ts | Reject infeasible paths before ranking. Do not let a cheaper path outside the remaining allowance prune a valid alternative.                                           |
| 3   | P2       | topology-notes.ts  | Check clipped contacts relative to the caption before returning a nearby seat. Continue with other offsets when the net is the same but the segment is new.            |
| 4   | CI       | topology.ts        | Five existing V2 layout tests timed out on the runner. Avoid repeating the entire finishing pipeline for every geometry trial. Keep the test budgets and expectations. |

Local reruns passed all 18 tests in the affected files. Profiling found
24 complete finishing calls in one 17-instance search. The three
review findings and the CI issue can be addressed within the current
production scope.

## Changes after round 1

- Propagate the reserve-aware stop check through the three finishing
  passes. Exercise both sides of the reserve with a controlled clock.
- Check the remaining crossings, length and turns before using any path
  as the upper bound. A synthetic blocked route now retains its feasible
  detour.
- Compute clipped contacts in the caption's frame at every candidate
  seat. A synthetic change of direction on the same net now advances to
  a clear seat.
- Compare the emitted geometry before expensive refinement on drawings
  with no annotations or drafting. Refine at most three proposals for
  these drawings. Reuse A* storage over a placement and cache occupancy
  for one net only. A multi-terminal test checks the order of tied
  routes, interruption and a change in congestion.

The four new review and finishing checks failed on the first revision
and passed after the changes. The three suites affected by the runner
timeouts passed locally with their existing limits (18 tests, one worker,
39.87 s before and 28.15 s after). On 3,000 seeded weighted grids the
old and accelerated routers returned identical paths, failure flags and
cancellation checks, including 295 interruptions.

Paired replay with and without the A* change matched all edit hashes,
statuses and score details for 2,088 inputs (seed 1). Compared with the
merged baseline, 1,826 of 2,064 scored drawings improved, 238 tied and
24 inputs retained the same refusal. The original 50 had 37 improvements
and an 11.36% drop in total energy. The reserved 496 had 422 improvements
among 488 scored drawings and a 13.89% drop. These are retests of the
original groups. The additional 128 unplaced topologies, unseen until
the reviewed revision was frozen, had 125 improvements and an 18.70%
drop. Neither the evaluation code nor any input IDs are used by V2.

## Round 2 — changes-requested

Reviewed PR #278 at `857a9039447736880a4fc24a1b6c62f633513ad4` against
`133aada5`. The independent review is on the PR.

1. P2 in topology.ts. Carry the reserve through emission. Stop between
   stages such as label seating and final replay if a trial has exhausted
   the remaining time.
2. P2 in topology-routes.ts. Enforce separate crossing allowances for
   signals and rails before ranking. A path that exchanges a rail
   crossing for a signal crossing will fail the final comparison.
3. P2 in topology-notes.ts. Include stationary ink in the grouping test
   when choosing a nearby caption displacement.

The Check job also timed out in three tests of the crossing-reduction
suite (5.07–6.07 seconds for a five-second limit). Keep those tests and
the limits unchanged. Isolate deterministic speedups from any change
to the unlabelled shortlist.

## Changes after round 2

Four synthetic checks reproduced the three review findings. They now
pass. The emitter can discard the private trial between stages without
changing the normal layout path. The lead search accounts for both
directions of a signal/rail crossing exchange. The caption search uses
the same grouping distance for stationary ink as for other moving groups.

For the runner timeouts, evaluate a repeated annealing state only once
within that search. Do not skip transitions or progress reports. Cache
only static pin and edge information between negotiation passes. Keep
congestion and arrival data separate. Prune paths whose lower bounds
already exceed the same final budgets.

In a development-only trace (1,486 inputs, 1,470 scored), the first
finishing pass on drawings without annotations or drafting improved
339 of 686 trials. A second pass improved three of 94, and a third
improved none of 66. Select one finalist to cap the cost per drawing.
The trace estimates a change in aggregate development improvement from
14.84% to 14.82%, with one fewer strict win. Compare both policies to
the original main branch. No reserved input was used for this choice.

## Round 3 — changes-requested

Reviewed PR #278 at `83703779` against `133aada5`. The P2 requests
keeping unowned drafting stationary when repairing a caption. The
shared displacement helper skips those groups in the electrical loop,
then assigns them a whole-drawing edge displacement in a second pass.
Including them in a local repair can therefore move an unrelated title.
Keep them as obstacles and limit the repair to groups with an owner.

Two tests cover the direct and obstructed caption moves. The original
implementation shifted the independent title by 100 and 50 units
respectively. Both tests now pass without moving the title. The general
edge-displacement logic is unchanged.

CI also ran over five seconds in the large cascade (5.13 s) and a
complementary clock placement (5.95 s). Timing samples across a mix
of 19 placements, including unplaced synthetic graphs, showed 14% in
Gate 0 and 20% in tree routing. Reusing the source-side evaluation on
a private presentation snapshot leaves all electrical comparisons in
place. Verify that the source stays mutable and that a later call sees
edits.

## Changes after round 3

- Keep free titles and other ownerless drawing groups in the obstacle
  set. Limit translations and seat retries to owned captions.
- Accumulate pin extents directly and keep the ordered routing tree
  separate from the per-point congestion bit. Cache the immutable
  presentation's signature within the plan only. A three-part test
  reproduced 21 reads of the same unplaced input before the change.
  Each call now reads it once, and a second call sees the new reference.
- The 19 stress and synthetic inputs produced the same edit hashes,
  scores, crossing counts, bends and lengths in two alternating runs.
  Summed thread CPU time fell from 133.82 to 123.26 seconds for these
  last three accelerations. The separate grid comparison still matched
  in all 3,000 trials. All 23 tests in the four affected timing suites
  passed locally with their original budgets.

## Round 4 — changes-requested

The independent review of PR #278 at `843ad796` raised two P2s.
Marker polishing could start further marker moves or costly checks
after a topology trial reached its reserve. Also, the same number of
nearby branches on one net did not prove that their junction dot was
still at the same point relative to the caption. Keep the previous
wire checks and distinguish dot positions. Both CI jobs passed at
this revision.

## Changes after round 4

The three synthetic checks reproduced the findings. Two stop the
planner after marker positioning or marker replay. Both used to
start the next marker. The emitter now observes its reserve inside
the batch and discards the interrupted trial before accepting it.
The third keeps a horizontal line clear of the text while moving
the junction dot along its edge. A dot on a new part of the text
now fails. A rigid translation of the ink and dot still passes.
The derived context uses the same distance and rail exclusions for
the original wire ID query and the dot position query.

All 27 topology tests, 2,003 layout tests including them, 524 derived
tests, 124 editor tests and 51 default slow tests passed locally.
Recheck the frozen build with an additional 128 graphs, eight from
each of the 16 structural families. The generator rejects any previous
fingerprint before planning. The results have no role in selection.

## Round 5 — changes-requested

Both CI jobs for `00731293` passed. The independent review found two P2
issues and one P3. A local caption move can detach a functional frame
after emission has already checked it. Drafting retries can start new
work after the time reserve. A centred T with another junction at the
end of its stem can be confused with another T on the same axis and net.
Use independent synthetic drawings and retain the original guards.

## Changes after round 5

Four synthetic checks reproduced the three findings on `00731293`.
The final check now compares open wire ends and drafting frames to
the original document after any caption repair. Each centred junction
keeps its stem and the terminal sets of its three branches. Reflected
arms can still trade places. A retry interrupted after either replay
now returns to the verified drawing. The label and drafting helpers
use the same optional stop check as the emitter. A fifth integration
test interrupts a private emission after its first group preview and
checks that it is discarded without a second preview.

All 32 focused checks passed. The full local suites passed 2,008 layout,
524 derived, 124 editor and 51 default slow tests. The four previous
timing suites passed another run of all 23 checks at their original
limits. The grid differential check again matched all 3,000 inputs.
Repeat the frozen comparisons with both earlier revisions as additional
controls. No placement policy or evaluation criterion changed to pursue
a score on an opened cohort.

## Round 6 — changes-requested

The review of `139fb65b` reports two P2 issues. A stop check between
the source and trial partition is missing, as are the checks before
each unowned-group count in the fallback. A failed caption search
can consume its full allowance of probes without counting as one of
the five allowed searches. Both are within the planned scope.

## Changes after round 6

All four new checks failed on `139fb65b`. The sixth caption search ran
despite the five-attempt limit. The source and replay partitions both
ran when only the first was allowed. A rejected joint move followed
by a fallback performed both ownership checks even when only zero or
one was allowed. Each step now observes the existing reserve, and a
caption search consumes one attempt when it starts. All 36 focused
tests passed after the change.

Four timing checks on the previous head ran over their limits on the
first CI runner. The original checks passed on a rerun of the same
commit and all 23 tests in the four affected files also passed locally.
A separate experiment cached each net's resolved pins and span during
routing. Across 19 stress and synthetic inputs, alternating run order
twice, edit hashes and scores matched but CPU time changed by only
0.06%. Discard that experiment. Preserve the original budgets and test
timeouts.

## Round 7 — changes-requested

The independent review on `f112ed09` found three P2 gaps. Frame
validation can start after the R161 preview uses the remaining
time. Label repair builds replay-side data even when the source
ownership read exhausted the budget. Reseating a net label can
also project both documents after the source ownership read.

## Changes after round 7

Both CI jobs passed on `f112ed09`. Eight synthetic checks reproduced
the review issues and related interruptions. A detached frame still
causes R161 refusal in a normal call. A private trial that stops at
frame replay is discarded before R161, and one interrupted between
frame reads cannot claim a completed check. The ownership repair,
wire-label projections, marker classification, drafting contacts and
caption audit now observe the reserve between document-level operations.

A ninth test advances a controlled clock to the reserve and then moves
it back. Once a helper has stopped, the candidate can contain unfinished
work. The planner now remembers the interruption through the entire
topology pass. All 45 focused tests passed after the changes. The 3,000
weighted-grid trials also matched the reference. The reference runs
and full evaluation retain the original scoring and budgets.

The original timing suites passed 23 checks, with no change in their
budgets. The full local runs passed 2,021 layout, 524 derived, 126
editor and 51 slow tests. With the optional bridge enabled, a repeat
passed 23 tests with the known RC golden and 25-cell timing failures.
The first attempt also hit a worker start timeout. The RC project and
SVG were identical to those generated on the baseline.

## Round 8 — changes-requested

The three P2 findings at `0a6d62dd` concern the transition from the
incumbent to the trial in the readability and label comparisons and
the transition from clearance to grouping in R184 drafting repair.
The outer trial already rejects an interrupted drawing. A timed pass
should also avoid starting the next document-level scan or retaining
incomplete results for a later lookup.

## Changes after round 8

The new readability, caption and grouping checks reproduced all three
findings on `0a6d62dd`. A completed count can be reused when the second
document is interrupted. A partial clearance or label scan must be
recomputed. All six new regressions failed before the fix and all 51
focused tests passed afterwards. The same stop check guards the
corresponding paired scans during optional caption refinement.

With the revised planner, the first unplaced graph in each of 16
synthetic families was tested both with and without names. One variant
had no usable guide and both public planners refused it with the same
diagnostic. The other 31 each improved under full planning. A separate
probe of topology search and emission interrupted the 31 guides 1,085
times. Every returned plan replayed and passed Gate 0. The earlier
drawing was retained 565 times and a verified improvement 520 times.

The full local suites passed 2,027 layout, 524 derived, 126 editor and
51 slow checks. The optional Python bridge is separate. Two runs under
load had the known golden and 25-cell failures plus a timeout waiting
for the editable worker to start. Its RC project and SVG still match
the baseline byte for byte. Repeat the bridge under lighter load and
report that result on the PR.

The previous CI job exceeded the existing five-second limit in the
crossing tests. The push job on the unmodified base `e9275303`
([run 49473684861](https://github.com/huyangc/auto-canvas/actions/runs/49473684861))
also exceeded those limits and three symmetry timeouts. Locally, all
23 checks in the four affected files passed with the original limits.
Keep the CI gate and test budgets unchanged.

## Round 9 — changes-requested

On `96a5edfa` the independent review reports two P2 issues. The
drafting comparison can proceed to the next completeness check or
score when the preceding read has used the reserve. Assembly of a
projected layout can start a pairwise route scan after constructing
the obstacle model. The previous bridge run under lower load passed
23 tests, leaving only the known RC golden and 25-cell failures.

## Changes after round 9

The completeness comparison, soft score and topology assembly tests
reproduced both findings on `96a5edfa`. Each completeness read can now
finish independently. Once interrupted the comparison has no ordering
and no incomplete count is retained. Assembly checks the reserve after
both the obstacle model and route measurement. Six additional checks
covered the same issue during drawing refinement, including paired
routing geometries for an anchored label. In total 14 new checks failed
on the previous code and all 65 focused tests passed after the changes.

All 2,041 layout, 126 editor, 524 derived and 51 default slow tests
passed locally. Another 23 tests in the four timing suites passed at
their original limits. The optional Python bridge again hit a worker
startup timeout under concurrent load as well as the two baseline
failures. The RC project and SVG still match the baseline byte for byte.

The previous CI job timed out on three tests at 5.31–5.45 seconds.
An isolated heap and path pruning experiment matched all 3,000 random
grids. In two alternating passes over 19 stress and synthetic circuits
the CPU reduction was 0.26%, with 16 of 38 faster. Discard the experiment.
Do not relax the test limits. In an interruption probe, the new build
matched all 32 full planning results on the earlier synthetic variants.
The 1,085 interrupted emissions all produced valid replays.

## Round 10 — changes-requested

The independent review on `ba4c64fd` confirmed the 65 focused tests,
and identified two P2 issues affecting deadline responsiveness. A
trial can start measuring a graph after rebuilding it or checking its
leads consumed the reserve. Restoring explicit MOS body wires can also
start another repair or preview after reaching the reserve.

Reproduced both boundaries with synthetic inputs. Recheck after
rebuilding the graph and after checking its leads. Propagate the
optional stop through visible body routing, including the projection,
target, preview and audit steps. Discard the whole private repair if
interrupted. The ordinary four-argument call still returns a complete
result. All 78 topology and visible-body tests passed with these fixes.
The previous PR run exceeded the five-second limit on a complementary
clock test (5.60 s). Keep the limit and all routing checks.

## Extra search time

The developer allowed a 50% increase in planning time. Keep
`133aada5` as the original baseline and `ba4c64fd` as the reference for
the incremental effect. Replaying the latter on all 2,088 inputs matched
all edits, states and energy terms in each of the three preceding builds.
Select variants using only paired aggregate results from the 1,486
development inputs. Of these, 1,470 can be scored. The remaining 16
refusals stay in the timing comparison. Use the same seed, evaluations,
inputs, energy and integrity gates on both sides.

The table gives wins, losses and changes relative to the previous
selected strategy. The CPU column is the ratio of summed planner-thread
time to the original baseline. Negative changes in counts and length
are improvements.

| Change                                                     | Wins | Losses | Crossings | Visible corners | Length |   CPU | Decision |
| ---------------------------------------------------------- | ---: | -----: | --------: | --------------: | -----: | ----: | -------- |
| Try a common channel from the cheapest initial geometry    |   41 |     31 |        -4 |             -44 |   +890 | 1.291 | Keep     |
| Repeat exploration and compaction after geometry changes   |  210 |      4 |       -18 |            -148 |  -3410 | 1.322 | Keep     |
| Add a compact projection when the early channel is long    |    6 |     10 |        -1 |              -4 |   +410 | 1.318 | Drop     |
| Allow up to four exploration and compaction rounds         |   85 |      2 |        -6 |             -26 |  -1850 | 1.330 | Keep     |
| Compare the early channel after the first full exploration |   33 |     24 |        -4 |              -5 |  -1770 | 1.335 | Keep     |
| Offer a second placement for bends and compare immediately |   42 |     37 |        +4 |              -8 |   +690 | 1.335 | Drop     |
| Offer the second placement and defer the common channel    |   19 |      2 |         0 |             -14 |  -1040 | 1.355 | Keep     |
| Add a third distinct guide to that shortlist               |   21 |     14 |        -2 |             -15 |  -1210 | 1.367 | Keep     |
| Try one more distinct placement (four total)               |   16 |     17 |        -4 |              -3 |   +170 | 1.377 | Drop     |
| Also defer alignment of the secondary guides               |   18 |     12 |         0 |              +4 |   +930 | 1.364 | Drop     |

The synthetic unplaced ladder and feedback chain failed the new
pre-emission tests without the extra projection. The shorter ladder
kept two bends and reduced length from 590 to 510. The feedback chain
went from four bends to three before label seating. Its final length
also went from 1,050 to 1,030 after repeating the channel search.

The new ordering test failed when the shared track could preempt the
original starts. It passed after deferring the comparison, including
when every trial is rejected. The three slow checks still pass. This
change also reduced the number of drawings worse than the pre-extension
implementation from 32 to 3 in the development run. The 19 additional
synthetic and stress fixtures had deterministic edits on each of two
alternating runs for the baseline, pre-extension and four-round builds.

A test using an uncrossed ladder reproduced the missing guide and
confirmed the second projection was usable. The third distinct
placement produced another candidate with valid edit replay. Removing
the two most improved development drawings from each comparison still
left aggregate energy savings of 925 and 636 respectively. The machine
slept during these two development runs. Their timing data uses thread
CPU. Do not use elapsed times from these runs. Check the subsequent
serial measurements for system sleep.

Stop after these two consecutive unsuccessful trials. The fourth
placement improved fewer drawings than it worsened. Omitting the
five largest gains also reversed its net energy change. Delaying all
secondary projections increased total energy and visible corners.

Freeze the three-guide strategy. Compared with the pre-extension
search it improved 257 development drawings and worsened 15, saved
34 crossings, 252 visible corners and 8,390 units of wire. The net
energy saving was 6,208, or 4,899 after excluding the five largest
gains. This adds 0.457 percentage points to the reduction from the
original baseline, making the total 15.18% in development. These are
development measurements only. Verify the exact selected edit hashes
again during the full run and keep the two new validation banks out
of all search decisions. Run an additional full comparison retaining
only pre-emission projections on both versions to measure their effect
apart from later restarts.

All 81 focused topology and visible-body tests and the three slow
topology tests passed with the chosen implementation. No timeouts
were changed.

Before rebasing, the 2,051 layout tests, 126 editor layout tests,
524 derived tests and 51 default slow tests passed. The latter skipped
25 optional Python bridge tests. Enabling them separately produced
23 passes and the previously recorded RC snapshot and 25-cell budget
failures. The RC file and SVG matched the old base byte for byte.
The 1,085 injected interruptions left 523 verified improvements and
562 original drawings. All 3,000 routing comparisons passed.

Main advanced to `b1531221` during the run. Only the separate Python
engine changed. The `packages` tree on main remains
`8b730866186808e8a2eee7f38f300690407f6ab3`.

## Round 11 — changes-requested

The independent review on `32647d07` reported 93 passing tests across
five suites. Both P2 findings are actionable. A wire hop or stroke edge
can touch a caption without crossing its centreline box. A pair of
uncached placement scores can also run without a reserve check between
the two scans. These are correctness fixes. Keep the frozen search
decisions and the development evidence for the reviewed build.

Reproduced all four failures with synthetic fixtures before changing
production code. An offset caption cleared the electrical centreline
in all three contact tests. A stroke edge, a raised crossing arc or a
larger overlap on the same net was incorrectly accepted. The fourth
test observed two placement scans instead of one. The new contact
reader uses the same positive-area hit test as the conductor index and
retains clipped centreline and dot comparisons. Translation with the
same contact is still accepted when branch IDs change. Check the reserve
between placement scores. All four tests now pass, as do the other
178 tests in the topology, visibility and drawing clarity suites.

## Round 12 — changes-requested

The independent review of `6675db19` covered 82 topology and slow
tests. The local caption movement already excluded unowned drafting,
but an earlier sheet displacement could move the title before that
code ran. An unchanged ownership key could hide this change. The
path search and final guard checked both types of crossing, while
the intermediate ranking checked only total and rail crossings.
A signal crossing replacing a power crossing could use up the sole
refinement slot. Both points concern validation, not guide selection.

Reproduced both issues with the actual sheet follower, energy
measurement and edit engine. The unowned title moved from 100 to
200 along the horizontal axis. The signal crossing scored better and
received the refinement slot. The revised trial restores independent
ink before repair, verifies its resolved bounds at final replay and
rejects an obstruction at that position. A stop immediately after
the restoration replay skips the audit. Both regressions and all 184
tests across the four relevant suites passed. The 3,000 routing
comparisons still matched.

On the previous head CI timed out on 15 tests including the MCP schema
and the large cascade. The same ten files run serially passed all 212
tests under their original limits, including the cascade in 2.97 s.
Leave the timing assertions and CI checks unchanged.

## Round 13 — changes-requested

The independent reviewer ran the full layout suite on `d86e0422`
and raised a P2 and a P3. The repair replay copied diagnostics for a
previous position. A caption cleared of a conductor could still report
that intersection. The relative dot contact was already recorded by
net and position, but its incident routes could also count as wire
contacts without crossing the caption. Cover both observations while
retaining all previous rejection cases and deadlines.

Reproduced stale warnings with both stationary-group variants and
a missing warning when restoring a sheet title. A junction with a
fourth spoke outside the text failed the contact guard. After repair,
only a centreline touching the ink contributes to the wire count. An
actual overlap, a changed stroke and a changed relative dot location
are still checked. Recompute drafting warnings on repaired trials.
Interruption before or during the extra audit discards the trial.

A separate check of all 2,064 delivered plans showed a related issue
on native V2 paths that skip topology search. Of 295 drawings with
drafting, 27 on the original V2 and 40 on the last review head had a
missing or stale warning. Reproduced the missing R10 at the public
planner with fixed devices and a locked rectangle. Use the final
verified drawing for every successful native selection, and the
source for R150 owner exemptions. Preserve the edits and unrelated
diagnostics. On both sets of saved drawings the resulting warnings
matched the routing audit on every replay. Repeat the check after
regeneration. No search parameter or layout choice used these results.

All five regressions failed before their corresponding fixes and
passed afterwards. The four related suites passed 186 tests. All 214
tests in the ten previously timeout-affected files passed serially
with the original limits. The layout suite passed 2,059 tests.
Routing and interruption results matched across all 3,000 weighted
grids for the baseline, control and candidate builds.

## Round 14 — changes-requested

The reviewer ran the 83 focused tests on `00323b38` and identified a
quadratic second routing scan when generating R10 diagnostics with
owner exemptions. A normal audit memo cannot tell which overlaps a
caller may preserve. Cache each hit with its object and instance
identity instead. A warning refresh should not repeat pin checks or
pair comparisons on a verified drawing.

The regression counted one full routing audit when refreshing a
warning with an owner exemption. The corrected refresh counted zero.
The full audit and the drafting-only query now share ordered contacts.
Both call orders, changes to the exemption map and a retry after an
interrupted geometry read passed. The four relevant suites passed
188 tests, including 85 focused topology and guard tests. The ten
files with earlier CI timeouts passed all 216 tests serially.
The layout suite passed 2,061 tests. The 3,000 weighted routing
comparisons preserved route and cancellation results.

On all 295 saved drawings with drafting, results matched the full
audit with and without owner allowances. Of these, 136 had allowances.
After two warmups, four alternating reads on those drawings took
48.335 ms of thread CPU using the uncached full audit versus 0.543 ms
reading the shared contacts. This isolates the warning read. Use the
complete paired planner measurements to evaluate the time limit.

## Round 15 — changes-requested

The independent reviewer passed the 2,061 regular layout tests and
reported two P2 issues. Ordering label groups used an uninterrupted
map over their scores. A free caption could also remain in place
while two different local power branches exchanged positions. The
owner key used all Base Net terminals and could mask this change.

The remote Check job passed 11,450 tests and timed out on one
elapsed-time assertion. The large cascade took 5.36 s against a
5 s limit. Keep the original assertion and measure the new revision
on that test as part of general validation.

The four new tests failed on the preceding revision. With three
label groups the planner made all three clearance queries even when
the first or second had exhausted the reserve. It now stops after
one or two respectively and returns no label edits. Both versions of
the disconnected-ground example used to accept a swapped owner.
Matching physical terminal sets now rejects the swap while permitting
new route and junction IDs. Replaying the corrected edits preserves
the wiring and placements and moves the caption with its own branch.

The four related files passed all 192 tests. All 218 tests in the ten
files with previous timeouts passed in sequence, including the 5 s
cascade check in 1.72 s. The 19 regression and synthetic circuits
produced identical edits and scores on both runs, taking 54.54 s and
54.62 s of thread CPU in total. All 3,000 weighted routing and
cancellation comparisons matched. The normal suites passed 2,065
layout, 126 editor layout and 524 derived tests. The regular slow
run passed 51 and skipped 25 optional bridge tests. Two timing
failures under concurrent load passed on the dedicated bridge rerun
with Python 3.14 and NetworkX 3.7. It passed 24 of 25, leaving only
the known RC golden mismatch. The generated project and SVG match
the main branch byte for byte and pass electrical equivalence.

## Round 16 — changes-requested

Both CI jobs passed on `cbd89ccf` with 11,455 tests passing in Check.
The independent reviewer ran the two focused files (89 passed).
One P2 finding remains. During a trial, a call to conflictsAt that
used the reserve could leave dotsAt and the rest of the group to run
before the next stop check.

All ten regressions in this round failed before their corresponding
fixes. With two touching objects, the first three interruption points
used to trigger four queries each. The planner now performs one, two
and three respectively, and never commits a partial group. Seating,
edge repair and packing use the same check. The authored owner
allowance does not suppress junction dots.

The other tests cover the wire ink and sightline reads of a caption
comparison, a second annotation during marker validation, separating
captions, repairing struck labels, aligning rows and seating power
labels. An interrupted comparison is recomputed on retry. All 99
focused tests passed. Four related files passed 202 tests. The ten
files with earlier timeouts passed 218 tests serially, including the
large cascade in 1.78 s with the original 5 s limit. All 19 stress
drawings reproduced both previous edit hashes and scores. All 3,000
weighted grid comparisons matched. The regular suites passed 2,075
layout, 126 editor layout and 524 derived tests. The slow suite passed
51 and skipped the 25 optional bridge tests. With Python 3.14 and
NetworkX 3.7, 24 passed. The same RC golden mismatch remains with
no change in electrical equivalence, project bytes or SVG bytes
relative to main. Type checking, lint, dead code, documentation and
generation checks passed.

In the interruption sweep all 1,085 returned drawings replayed
successfully and passed Gate 0. Of those, 523 retained a verified
improvement and 562 retained the starting drawing.

## Round 17 — changes-requested

The two focused files passed all 99 tests in independent review of
`4125e6e9`. Both P2 findings identify missing checks. New paths can
grow beyond the original 512 segments before pairwise scoring. A
clear port label bound to a net can start an ownership scan when
the preceding clearance read has consumed the time reserve.

Added six tests. The 512-segment boundary already worked. The other
five cases reproduced both review findings and a related size issue.
A 513-segment replacement reached the graph builder. A replay with
257 routes or 129 junctions reached energy measurement. Both styles
of port started an ownership scan after a clear label consumed the
reserve. The revised guards stop before those operations. Each
uninterrupted retry still reads the label's ownership.

The topology suites passed 105 tests. The four related files passed
208 tests, and the ten files with previous timeouts passed 222 tests
serially, including the 5 s cascade check in 1.53 s. All 19 stress
drawings retained their edit hashes, energies and routing metrics.
The 3,000 weighted routing comparisons matched. All 700 compiled
files matched the frozen build. The ablation drivers were checked
against the pre-review versions after applying the same graph limits
to every driver. No search choice changed.

The regular tests passed 2,081 layout, 126 editor layout and 524
derived assertions. The slow suite passed 51 and skipped the 25
optional bridge tests. The initial Python 3.14 / NetworkX 3.7 run
under concurrent load passed 23 of 25, with the two existing baseline
failures recorded in T266. The RC output was electrically equivalent
and matched the main branch project and SVG byte for byte. The other
failure was the timing-sensitive 25-cell job. Keep both original
assertions and check the optional suite again under lower load.

All 1,085 interrupted trials passed replay and Gate 0. They retained
a verified improvement in 522 trials and the original drawing in 563.
The cut points include fractions of the total query count, which can
move when the number of reserve checks changes.

## Round 18 — changes-requested

Check passed 11,471 tests and the engine job passed on `1a350631`.
Independent review passed the 2,081 layout tests and identified two
P2 issues. Processing painted contacts between queries can use up the
reserve before the dot or conflict query starts. A Base Net pin lookup
that uses the last available time can also be followed by a second
lookup on the Logical Net.

### Fix and verification

The six new interruption tests failed on the reviewed code. They pass
after the fix alongside the original three related checks. A contact
can consume the reserve after a query returns, so read the clock again
between processing the contact and starting the next query. In either
drawing, a failed physical pin search now checks before the logical
search. An uninterrupted retry still takes the same fallback. Also
check between free-label pin and conductor scans and between measuring
and checking a power label.

The two topology files passed 111 tests. The four related suites passed
214 and the ten timing-sensitive suites passed 222 serially. The
five-second cascade check took 1.43 s. The regular suites passed 2,087
layout, 126 editor layout and 524 derived tests. Type checking, formatting,
lint, dead code, vendor and generated documentation checks passed.
All 19 stress drawings matched both earlier runs in edit hash, energy
and routing metrics. All 3,000 weighted routing comparisons matched.
All 700 compiled files matched the frozen build. No changes to the
search policy, time limits or evaluation cohorts.

The slow suite passed 51 and skipped the 25 optional bridge tests.
With Python 3.14 and NetworkX 3.7 the bridge passed 24, including the
25-cell job. Only the known RC snapshot assertion failed at
plan.slow.test.ts:147. Both the project and SVG matched the main
branch outputs byte for byte and electrical equivalence passed.
The same results were obtained under lower load on the preceding
commit. The snapshots and tests are unchanged.

Across 1,085 injected interruptions, 522 trials preserved a verified
improvement and 563 retained the incumbent. All passed replay and
Gate 0.

## Round 19 — changes-requested

The two CI jobs passed on `a6205d8f` with 11,477 tests passing in Check.
The independent review ran 111 focused tests and found two omissions.
Timed Gate 0 validation could start further scans after a source
ownership read exhausted the reserve (P2). A valid one-instance
drawing could bypass the final drafting warning check (P3).

### Fix and verification

All nine regressions failed on the reviewed commit. The five label and
ERC checks, three paired projections and the one-instance warning test
pass after the fix. Two further tests inject a single stop pulse at
every check during validation. The incomplete report is discarded in
each case. A full retry matches public Gate 0 both on an unchanged
circuit and on one with a changed device definition. The three existing
spies now observe the internal trial check with their original call
counts. The 16 signal-track tests pass.

Compared the full public Gate 0 reports on all 2,088 original inputs
using the baseline and revised builds, and compared the new trial
check with no interruption. All reports matched, including all reasons
on the 1,699 inputs that did not yet pass before layout. The other
389 inputs passed on all three paths.

The two topology files passed 122 tests. Four related suites passed
225, and the ten timing-sensitive suites passed 230 serially with the
original five-second cascade limit (1.56 s measured). Regular suites
passed 2,098 layout, 126 editor layout and 524 derived tests. Static
checks passed after using named imports to capture the original
implementations in the new spies. No linter settings or exclusions
changed. The 19 stress drawings kept their edit hashes and routing
metrics. All 3,000 weighted routing comparisons matched and all 700
compiled files matched the frozen snapshot. Across 1,085 interrupted
trials, 522 kept a verified improvement and 563 the original solution,
all with successful replay and Gate 0.

All 51 regular slow checks passed. The 25 optional Python bridge
checks were skipped in that run. Python 3.14 with NetworkX 3.7 passed
24 checks separately. Only the known RC assertion at plan.slow.test.ts:147
failed. The native drawing is electrically equivalent and both project
and SVG are byte-identical to the main branch outputs. The snapshots,
limits and existing assertions are unchanged.

## Round 20 — changes-requested

The independent reviewer passed the 122 focused topology tests and
identified two P2 gaps. The emitted drawing was checked for size
only after its marker pass and Gate 0. The packing verification
could measure the next visible label after the previous measurement
used up the reserve.

### Fix and verification

The first CI run on `fe98335d` exceeded the five-second limit for a
latch. A retry on the same commit exceeded that limit for the latch
and the cascade. No other assertions failed. Keep all limits, tests
and CI settings intact.

Seven tests reproduced the two review findings before the fix. The
emitter tests replace the final replay and then the polished output,
checking all three size boundaries. The exact maxima are accepted.
An oversized optional replay stops before polishing and an oversized
polished drawing stops before Gate 0. The normal emitter still
validates the large sheet. Four tests check the paired ink reads and
span construction in both packing paths. A further test checks anchor
resolution and retries the uninterrupted path.

Both topology files passed 130 tests. All 233 tests in the four
focused files passed. The ten timing-sensitive suites also passed
233 tests serially. The latch took 1.51 s and the cascade 2.29 s.
The normal test runs passed 2,106 layout, 126 editor layout and 524
derived tests, plus the separate 16 signal-track tests. All static,
documentation and generated-output checks passed. The 51 slow checks
passed, with the 25 optional Python checks skipped. Separately Python
3.14 with NetworkX 3.7 passed 24 checks. Only the known RC assertion
at plan.slow.test.ts:147 failed. The project and SVG still match the
main branch outputs byte for byte and electrical equivalence passed.

All 700 compiled files matched the snapshot and all 3,000 weighted
route comparisons matched. All 19 stress drawings retained both
previous edit hashes and scores. All 2,088 original-input Gate 0
reports matched. Of 1,085 interrupted trials, 522 kept a verified
improvement and 563 kept the original, with replay and Gate 0 intact.

A separate timing probe compared the frozen build with a temporary
cache for completed visual, wire, ownership and ERC checks on immutable
sheets. Across the 19 stress and synthetic drawings in alternating
order twice, all edit hashes and scores matched. Planning CPU fell
from 85.460 to 83.957 seconds in total (1.76%), but only 0.43% across
the seven existing stress drawings, with individual slowdowns.
These savings do not resolve the timing variability. Do not add
this cache to the product.

## Round 21 — changes-requested

Independent review passed 135 focused tests. An inner MOS body-lead
replay and an inner track adjustment can still start validation before
the emitter or selection boundary sees that their outputs exceed the
comparison limits. Also, the lightweight drafting audit could scan all
remaining objects after the reserve expired on one of them.

### Fix and verification

CI on `64b679cf` reported four timing failures: 30.824 and 16.264
seconds in the two symmetry tests, 5.687 seconds in the large cascade
and a timeout in the clocked latch. The engine checks passed. No
functional assertion failed. Keep the original limits and CI unchanged.

Five new tests failed before the fix. The local and source replays of
a signal-track move now skip an oversized drawing before inspection,
and a body repair that crosses a limit aborts the private trial. The
same optional predicate guards the other geometry-changing refinements.
The untimed emitter still supports large drawings. Contact scans now
stop between boxes and routes. A retry in the same planning call
recomputes interrupted contacts and reuses the complete answer.

Both topology files passed 133 tests. The four focused files passed
236 tests. All 235 tests in the ten timing-sensitive files passed
serially with the original limits. The two symmetry tests took 10.44
and 5.91 seconds, the large cascade 2.27 and the latch 1.46 seconds.
The layout, editor layout and derived suites passed 2,111, 126 and 524
tests respectively. The signal-track suite also passed all 18 tests.
All static, documentation, component and vendor checks passed.

The slow run passed 51 tests and skipped 25 optional Python tests.
Separately Python 3.14 with NetworkX 3.7 passed 24 of 25. Only
the known RC assertion at plan.slow.test.ts:147 failed. Both
generated files match the main branch byte for byte and the result
is electrically equivalent.

All 700 compiled files matched the snapshot. All 3,000 weighted
routing checks matched. All 19 stress drawings kept the previous
edit hashes, energies and routing metrics. Gate 0 reports on all
2,088 unmodified inputs matched on the baseline, the public path
and the uninterrupted private path. All 1,085 partial searches
under injected cancellation replayed safely. Of these, 522 retained
a verified improvement and 563 retained the input. Edits and scores
for both arms on 100 separate unplaced CircuitThink inputs matched
the previous measurement.

## Round 22 — changes-requested

The independent review passed 133 topology and 18 other layout tests.
When a timeout occurs within a single drafting-owner scan, another
segment can still be projected. Remapping an anchor written against a
different route can still resolve the next route after the reserve runs
out. The outer trial discards the result but does extra work.

### Fix and verification

The CI runner for `de5cf6a3` exceeded existing limits for 15 tests
in nine files, including the offline MCP schema test. The engine job
passed. Do not change the CI configuration or test limits.

Five regression tests failed on the archived sources of that commit
and passed after the fix. Cancel during projection when reading an
owner or following it. Cancel after one centerline resolution on the
original leg, a displaced leg or a renumbered leg. Repeat each query
without cancellation. Check the exact owner, displacement and drawn
leg selected after retry.

On the previous full replay set, compare source and final groups,
overlap exceptions, owner displacements and 25 trial seats per
group. All 46,750 positions across 1,870 groups on 295 drawings
agreed with the previous reader. All 351 route-anchored annotations
on 246 drawings matched the previous writer. The nearest of the five
sample projections still uses the original tie order.

Both topology files passed 138 tests, the four focused files 241
and the ten time-sensitive files 235. The two symmetry tests took
10.60 and 4.71 seconds, the cascade 1.70 and the latch 1.62 seconds.
The layout, editor layout and derived suites passed 2,116, 126 and
524 tests respectively. The separate signal-track run passed 18.
All static, documentation, component and vendor checks passed.

The slow run passed 51 tests and skipped 25 optional Python tests.
Separately Python 3.14 with NetworkX 3.7 passed 24 of 25 tests.
The RC assertion at plan.slow.test.ts:147 still differs from the
fixture. Both generated files match the main branch byte for byte
and the result is electrically equivalent.

All 700 compiled files matched the snapshot. All 3,000 weighted
route comparisons matched. All 19 stress drawings kept the previous
edit hashes, energies and routing metrics. All 2,088 original-input
Gate 0 reports matched. All 1,085 interrupted trials passed replay and
Gate 0. Of these, 522 retained a verified improvement and 563 kept
the original.

## Round 23 — changes-requested

Independent review passed all 2,116 regular layout tests. A replay
can come from another placement. Reconstructing it with the guide's
local rail membership may reject valid trees. Two loops can keep
reading route geometry or caption positions after the reserve expires.

### Fix and verification

The `8df345da` CI run again exceeded 15 timings in nine files.
For comparison, the main branch run 49549538207 exceeded eight
limits, including the same large cascade and latch. All previous
engine jobs completed successfully. Keep the tests, limits and CI
settings intact.

The seven new tests failed before this fix. Two exercise a guide
whose rail hosts are swapped or absent. The physical components of
the replay now control the membership of each tree and the proxy
score. Guide order breaks ties only. Three tests check interruption
at the first or last route read and at the physical projection.
Two more stop caption grouping on the first and second axes.
Uninterrupted queries still run after a cancellation.

Also checked the 2,045 native V2 replays from the previously saved
full run. Of 1,237 drawings with a local marker policy, 1,235 had
multiple components on a common rail. Rotate the host assignments
in the guide for each of these drawings while retaining the original
drawing. The previous feedback reader rejected all 1,235 mismatches.
The new reader reconstructed all 11,753 trees with 11,771 host pins.
This is a deliberately perturbed input count. It does not measure
how often real searches encounter a different guide.

Both topology files passed 145 tests, the four focused files 248 and
the ten timing-sensitive files 240. The two symmetry tests took 15.78
and 6.78 seconds, the cascade 2.37 and the latch 2.59 seconds. The
layout, editor layout and derived suites passed 2,123, 126 and 524
tests respectively. The separate signal-track run passed 18. All
static checks, component and vendor checks and 51 slow tests passed.
The slow run skipped 25 optional Python tests.

All 700 compiled files matched the snapshot. All 3,000 weighted route
comparisons matched. All 19 stress drawings kept the previous edit
hashes, energies and routing metrics. All 2,088 original-input Gate 0
reports matched. All 1,085 injected interruptions passed replay and
Gate 0. Of these, 522 retained a verified improvement and 563 kept the
original.

Python 3.14 and NetworkX 3.7 passed 23 of 25 on the first run while
synthetic tests were running, then 24 of 25 in isolation. The
25-cell budget test passed on the second run. Both runs failed the
known RC fixture comparison at plan.slow.test.ts:147. Both the project
and SVG matched the main branch outputs byte for byte in both runs.
Electrical equivalence passed.

## Round 24 — changes-requested

The independent review passed the 145 topology tests. The free label
repair only needs drafting intersections but starts a full routing
audit. Also, a second layout can beat the original in both energy
comparisons and have a lower total than the first winner, only to be
discarded on the additional tier comparison with that winner.

### Fix and verification

CI for `511c1813` passed on its first attempt. The Check job passed
11,513 tests, with seven skipped, in a 424.80 second test run. The
Netlist2schematic job passed.

Run five new regressions in both the previous archived sources and
the new code. Two orders cover unequal totals and two cover tied
totals. Before the fix, one order in each pair selected the wrong
verified candidate. A fifth test stopped a moved label during its
contact audit and checked the unmodified result and the retry. All
five pass after the fix. Both strict comparisons, absolute defects
and electrical guards remain checked against the original drawing.

Both topology files passed 150 tests. The four focused files passed
253, and the ten timing-sensitive files 244. The two symmetry tests
took 14.48 and 5.96 seconds, the cascade 1.99 and the latch 2.49
seconds. The layout, editor layout and derived suites passed 2,128,
126 and 524 tests respectively. All 18 signal-track tests passed.
All static, component and vendor checks passed. All 51 slow tests
passed, with 25 optional Python checks skipped.

All 700 compiled files matched the snapshot. All 3,000 weighted
routing tests matched. All 19 stress drawings kept their previous
edit hashes, energies and routing metrics. All 2,088 original-input
Gate 0 reports matched. All 1,085 injected interruptions passed
replay and Gate 0. Of these, 522 retained a verified improvement
and 563 kept the original.

The separate Python 3.14 and NetworkX 3.7 run passed 24 of 25.
Only the RC snapshot at plan.slow.test.ts:147 failed. Electrical
equivalence passed. The project and SVG remain byte-identical to
the main branch outputs.

## Round 25 — changes-requested

One equal-total choice was still decided by arrival order. The only
finalist could differ from the directly accepted winner. Capture the
drawing sent for refinement and verify both orders with and without
a total tie.

The other concern is about running past the reserve in bulk contact
repair. In V2 that helper cannot reach an audit or replacement. It
tests for a replayed route id absent from the routed drawing, and
both arguments are the same object. Only V1 passes different drawings.
Remove the empty comparison from V2 and retain the actual V1 repair.

### Fix and verification

CI on `902bf460` exceeded 13 time limits across eight files.
Twelve tests timed out and the cascade assertion took 6.85 seconds.
The engine job passed. Test limits and CI are unchanged.

The four order tests now rerun without cancellation, with identical
preliminary and verified scores for each candidate. A tied pair in
reverse order sent the wrong finalist for refinement on the old code.
After the fix both orders select and refine the same verified winner.
The additional ordinary and optional emission test detected the two
empty comparisons. A separate dashed contact test confirmed no audit
or preview is possible on identical inputs. All six tests passed.

Both topology files passed 152 tests and the four focused files 255.
All 246 tests in the ten timing-sensitive files passed serially. The
two symmetry tests took 13.97 and 6.27 seconds, the cascade 2.43 and
the latch 2.52 seconds. The full layout, editor layout and derived
runs passed 2,130, 126 and 524 respectively, with another run of all
18 signal-track checks passing. All static, documentation, component
and vendor checks passed.

The slow tests passed 51, with 25 optional Python checks skipped.
Python 3.14 with NetworkX 3.7 passed 24 of 25. Only the RC snapshot
at plan.slow.test.ts:147 failed. Electrical equivalence passed, and
the project and SVG match main branch output byte for byte.

All 700 compiled files matched the snapshot. All 3,000 weighted
route comparisons matched. All 19 stress drawings kept their edit
hashes, energies and routing metrics. The 2,088 original-input
integrity reports all matched. All 1,085 interrupted trials passed replay and
Gate 0, retaining 522 verified improvements and 563 originals. The
661 V1 replays matched the baseline. The 100 unplaced CircuitThink
inputs matched across repeats, with 96 improvements. Of the 61 with
independent unmarked connectivity, 58 improved.

## Round 26 — changes-requested

The independent review passed all 152 topology tests. In the frame
check either drawing could continue resolving endpoints after running
out of time. The source drawing can exceed the trial geometry limits.
Also a binding read could exhaust the reserve before collecting the
terminals or measuring a label.

### Fix and verification

CI on `575e2ff1` exceeded 14 time limits across eight files.
Thirteen tests timed out and the cascade assertion took 8.48 seconds.
The engine job passed. No timeout or CI settings changed.

Four new tests failed on that revision. The two frame reads continued
to the end of a drawing, and the label reads continued past binding
or terminal resolution. A fifth test exercises the junction incidence
rule. After the first fix, a sixth test exposed a repeated linear
junction scan. The final version indexes by id once per drawing and
checks the reserve during indexing. All six tests pass, including
uninterrupted retries with no partial index or label results.

The frame checks matched in 1,180 comparisons across the 295 saved
drawings with drafting objects, including moved frames. In a separate
stress check with two wires split into 2,000 routes, median per-check
thread CPU decreased from 188 to 2 ms. Each sample averaged an attached
and a detached frame, three samples after one warmup. This measures
only the interface check.

Both topology suites passed 158 tests, the four focused files 261
and the ten timing-sensitive files 246 serially. The two symmetry
tests took 15.51 and 6.67 seconds, the cascade 2.50 and the latch
2.35 seconds. All 26 routing tests, 2,136 layout tests, 126 editor
tests, 524 derived tests and the separate 18 signal-track checks
passed. The standard slow run passed 51 with 25 optional checks
skipped. All static, documentation, component and vendor checks passed.

Python 3.14 with NetworkX 3.7 passed 24 of 25 on the quiet run.
Under load, the 25-cell test also missed its budget, both with a
draft and with no result. The cancellation check on the earlier
unindexed build missed its deadline once. Both timing checks passed
on the final run. The only remaining difference was the known RC
snapshot at plan.slow.test.ts:147. Electrical equivalence passed and
the project and SVG matched main branch output byte for byte.

All 700 compiled files matched the snapshot. All 3,000 weighted
route comparisons matched. The 19 stress drawings retained edit
hashes, energies and routing metrics. All 2,088 original-input
integrity reports matched. All 1,085 interrupted trials passed
replay and Gate 0, keeping 522 verified improvements and 563
originals. All 661 V1 replays matched the baseline, including refusals
and invalid inputs. On the 100 unplaced CircuitThink inputs both
runs matched, with 96 improvements. Of 61 with independent unmarked
connectivity, 58 improved.

## Round 27 — changes-requested

The independent reviewer passed 2,136 regular layout tests. A timed
drafting check could finish all conductor signatures after the physical
projection had used the reserve. The topology caption retry could read
a wire sightline after measuring the owner margin had exhausted the
reserve. The same sequence is possible when moving a line of labels
and when clearing a struck label.

### Fix and verification

On `52cfaaf4` CI exceeded 17 time limits across ten files, including
the MCP resource check. The cascade assertion took 7.39 seconds.
The separate engine job passed. Timeouts and CI are unchanged.

Five interrupted index tests failed on that revision. Four read all
eight physical keys instead of stopping after 0, 1, 3 or 7. Stopping
on the final lookup also exposed a cached index that was not retried.
In each of three caption passes a sightline was read after the owner
margin had already used up the reserve. All eight new tests passed
after the fix. The projection import in the new test follows the
existing distinction between calling a named function and spying on
the module. Dead code analysis passed without a configuration change.

In 1,180 comparisons using 295 drawings with drafting from the earlier
replay, attachment and readability decisions agreed with the previous
version. Interrupting 10, 50 and 90 percent of the way through the
queries on each replay produced 885 interrupted decisions. Each retry
in the same planning cache matched an uninterrupted read.

Both topology suites passed 166 tests. The four focused files passed
269 tests. The eleven timing-sensitive files passed 259 tests in series.
The two symmetry tests took 10.07 and 4.37 seconds, the cascade
1.57 and the latch 1.63 seconds. The full layout package passed
2,144 tests, editor layout 126 and derived 524. The separate routing
and signal-track runs passed 26 and 18 respectively. The standard slow
suite passed 51, with 25 optional checks skipped. The build, static,
documentation, component and vendor checks passed.

The additional Python 3.14 and NetworkX 3.7 run passed 24 of 25,
including the 25-cell and cancellation cases. Only the known RC
snapshot at plan.slow.test.ts:147 failed. Electrical equivalence
passed and both the project and SVG were byte-identical to the
main branch outputs.

All 700 compiled files matched the snapshot. All 3,000 weighted
route comparisons matched. The 19 stress drawings retained edit
hashes, energies and routing metrics. All 2,088 original-input
integrity reports matched. All 1,085 interrupted trials passed
replay and Gate 0, keeping 522 verified improvements and 563
originals. All 661 V1 replays matched the baseline, including refusals
and invalid inputs. Both runs on the 100 unplaced CircuitThink
netlists matched the preceding revision, with 96 improvements.
Of 61 with independent unmarked connectivity, 58 improved.

## Round 28 — changes-requested

The independent review passed 2,144 regular layout tests. A new replay
in followDraftingGroups can miss the shared drafting contact cache.
A full audit was not passing the stop predicate to that scan, so the
planner could continue into the pin audit after interruption.

### Fix and verification

CI on `6083381b` passed the engine job. The only failure in Check
was the 5-second transmission-gate latch test, at 5.13 seconds.
Timeouts and CI did not change.

All five new tests failed on that revision and now pass. Two check
that the reserve reaches the full audit on each side of a drafting
move. Three interrupt the instance, route and pin reads, with and
without an owner exemption and a prefilled contact cache. A new
trial cannot read a partial result as a successful verdict. Body
lead tests observe the same operations through the internal audit
entry point. The public routing audit still has no deadline.

The public reports and internal pair counts agreed with the previous
version on all 2,088 original inputs and 2,064 saved V2 replays.
On the 295 replays with drafting, interrupting each of the 243,499
individual stop checks yielded no verdict. Every retry in the same
planning cache agreed with an uninterrupted audit, including the
separate drafting contact list.

Both topology files passed 171 tests and the four focused files passed
274 tests. Eleven timing-sensitive files passed 262 serial tests.
The two symmetry tests took 11.53 and 4.93 seconds, the cascade
1.67 and the latch 1.76 seconds. The complete layout suite passed
2,149 tests, editor layout 126, derived 524, routing 26 and the
separate signal-track run 18. Static, component, vendor, documentation
and build checks passed.

The slow run passed 51 with 25 optional checks skipped. With Python
3.14 and NetworkX 3.7, cancellation and the 25-cell budget test
failed under load and passed on the isolated run. Of the 25 tests,
24 then passed. The remaining RC snapshot difference at
plan.slow.test.ts:147 reproduced the known baseline issue. Electrical
equivalence passed and the project and SVG were byte-identical to
main branch output.

All 700 compiled files matched the snapshot. All 3,000 weighted
route comparisons matched. The 19 stress drawings retained edit
hashes, energies and routing metrics. All 2,088 original-input
integrity reports matched. All 1,085 interrupted trials passed
replay and Gate 0, keeping 522 verified improvements and 563
originals.

## Round 29 — changes-requested

The independent review passed 171 topology tests. Scoring a group
repeated both measurements for each pair and did not check the
reserve again until the next row. Gate 0 checked the reserve between
documents but not while building the label ownership model or
reading the visible labels on one document.

### Fix and verification

On `a53020d5`, CI passed the engine job. Two tests exceeded their
five-second limits. The cascade assertion took 5.16 seconds and the
latch test took 5.04 seconds. Timeouts and CI are unchanged.

Nine added tests pass. Two rigid-position tests originally read 40
positions instead of stopping after one or two. Six ownership checks
continued into a second read on the source or replay. The pair test
now counts coordinate reads only after the final clearance query
returns, since that query reads coordinates too. It checks a stop
inside one row and one measurement per scored group member on retry.

Ownership flags agreed with the preceding version on 2,088 original
inputs and 2,064 saved replays. All 1,097 saved layouts with labels
produced identical label seating edits. On the 913 documents with
net or power labels, a single stop at each of the 245,811 query
positions yielded no verdict and a complete retry matched every time.
For a synthetic group of 128 labels with a leader, median per-call
thread CPU went from 17.06 to 14.32 ms over six alternating runs
after warmup. This measures only label seating.

Both topology suites passed 180 tests, the four focused files
passed 283 tests and the eleven timing-sensitive files passed 262
tests serially. The symmetry cases took 11.96 and 5.29 seconds,
the latch 1.98 and the cascade 2.11 seconds. The full layout run
passed 2,158 tests, editor layout 126, derived 524, routing 26 and
signal tracks 18. The build, static checks, documentation, component
and vendor checks all passed.

The slow run passed 51, skipping the optional 25. With Python 3.14
and NetworkX 3.7, 24 of 25 passed. The RC snapshot assertion at
plan.slow.test.ts:147 reproduced the known baseline difference.
Electrical equivalence passed and the project and SVG matched the
main branch outputs byte for byte.

All 700 compiled files matched the snapshot. All 3,000 weighted
route comparisons matched. The 19 stress drawings retained edit
hashes, energies and routing metrics. All 2,088 original-input
integrity reports matched. All 1,085 interrupted trials passed
replay and Gate 0, keeping 522 verified improvements and 563
originals. All 661 V1 replays matched the baseline. Both runs on the
100 unplaced CircuitThink netlists matched the preceding revision,
with 96 improvements. Of 61 with independent unmarked connectivity,
58 improved.

## Round 30 — changes-requested

Independent review passed 180 focused tests. Gate 0 was still paying
for an eager measurement of all captions and spatial indexes before
checking the first visible electrical label. The seating model needs
those indexes, but a read-only ownership scan needs only resolved
routes, physical pins and the ink of the labels it actually reads.

### Fix and verification

The CI engine job on `205f6bb8` passed. Only the cascade test
exceeded its 5-second assertion, at 5.90 seconds. The timeouts and
workflow have not changed.

The flag reader now reuses the visibility and presentation functions
directly. It no longer builds a collision index. Eight tests on the
source and trial interrupt the actual visibility, routing, pin or ink
query. A ninth checks that an invisible label and an ordinary reference
do not cause extra measurements. All nine reproduced the eager read
or missed interruption on the previous revision and now pass.

Public ownership lists agreed on all 2,088 inputs and 2,064 saved
V2 replays. The 1,097 replays with annotations produced identical
seating edits. For all 913 documents with net or power labels, flags
also agreed with a separate read through the full clearance context.
A single interruption at each of 235,559 stop checks returned no
verdict. All retries matched. Across four alternating passes of the
913 flag reads, aggregate thread CPU fell from 2.028 to 0.498 seconds.
This measures only label ownership.

Both topology suites passed 183 tests. The four focused files
passed 286 tests and the eleven timing-sensitive files passed 262
tests serially. The symmetry cases took 13.36, 6.22 and 6.10
seconds, the latch 1.92 and the cascade 2.29 seconds. The full layout
run passed 2,161 tests, editor layout 126, derived 524, routing 26
and signal tracks 18. The build, static checks, documentation,
component and vendor checks passed.

The slow run passed 51, skipping the optional 25. With Python 3.14
and NetworkX 3.7, 24 of 25 passed. The RC snapshot assertion at
plan.slow.test.ts:147 reproduced the known baseline difference.
Electrical equivalence passed and the project and SVG matched the
main branch outputs byte for byte.

All 700 compiled files matched the snapshot. All 3,000 weighted
route comparisons matched. The 19 stress drawings retained edit
hashes, energies and routing metrics. All 2,088 original-input
integrity reports matched. All 1,085 interrupted trials passed
replay and Gate 0, keeping 522 verified improvements and 563
originals. All 661 V1 replays matched the baseline. Both runs on
the 100 unplaced CircuitThink netlists matched the preceding revision,
with 96 improvements. Of 61 with independent unmarked connectivity,
58 improved.

## Round 31 — changes-requested

The independent review of `c3ec02e7` found one P2 issue. Free text
ownership invokes a nearest-segment query for each source route.
A single input route need not fit the size limit on provisional
layouts. A timed trial can project and sort every segment of that
route before its next stop check.

### Fix and verification

Both CI jobs on `c3ec02e7` passed on the first attempt. The regular
suite passed 11,551 tests and skipped seven.

Free captions use the same projected distance and inclusive reach
as before. One qualifying segment ends the search. Check the reserve
before each projection. Four regression tests with valid previews
failed on `c3ec02e7` and passed with this change. They cover first and
last hits and stopping after one or two projections on a single route.

Applied both implementations to existing layout edits for all 295
replays with drafting objects. Of those, 279 source drawings had
free text and 239 had both free text and a multi-segment wire. The
old and new results matched with and without a stop signal. Across
813 interruptions the input edits were preserved, and complete
retries matched. Synthetic routes of 3, 5, 33, 513 and 1,025
segments showed one additional check per additional segment.
Interruptions at the first, middle and last checks preserved the
edits and all retries matched the original result.

Both topology suites passed 187 tests. The four focused files
passed 290 tests and the eleven timing-sensitive files passed 262
tests serially. The symmetry cases took 14.37, 6.02 and 5.55
seconds, the latch 2.10 and the cascade 2.30 seconds. The full layout
run passed 2,165 tests, editor layout 126, derived 524, routing 26
and signal tracks 18. The build, static checks, documentation,
component and vendor checks passed.

The slow run passed 51, skipping 25 optional Python tests. Running
the bridge explicitly with Python 3.14 and NetworkX 3.7 during
parallel verification passed 22 of 25. The engine cancellation and
25-cell budget assertions failed under load. The RC snapshot still
differed from the fixture. The actual project and SVG matched the
main branch output byte for byte. Electrical equivalence passed.
Report the isolated rerun separately on the PR.

All 700 compiled files matched the snapshot. All 3,000 weighted
route comparisons matched. The 19 stress drawings retained edit
hashes, energies and routing metrics. All 2,088 original-input
integrity reports matched. All 1,085 interrupted trials passed
replay and Gate 0, keeping 522 verified improvements and 563
originals.

## Round 32 — changes-requested

The independent review of `ee87e804` passed 187 topology tests
and found two P2 issues. Label repair could finish a long source
ownership scan after running out of time. The planner could also
begin a full drafting audit after exhausting optional search.
Both can delay a timed response. The delivered R10 warnings still
need to describe the same drawing as the returned edits.

The isolated Python 3.14 / NetworkX 3.7 bridge run passed 24 of 25.
Both timing checks passed. Only the existing RC fixture discrepancy
remained.

### Fix and verification

Source ownership uses the same pin and route features as Gate 0,
without preparing collision indexes. Repairs on the replay keep their
clearance context and share the interruptible feature builder. A replay
without annotations skips both reads. If a timed drawing contains
drafting, prepare the required first valid result and its warnings
together. Keep that pair until a later result has completed the same
check. An expired clock or cancellation blocks another optional audit.
An untimed search still checks only the final delivery.

Six regressions reproduced both issues and unnecessary work on an
unlabelled replay at `ee87e804`. All passed after the change. A
seventh test checks time moving backwards. The previous source
interruption test now uses a labelled drawing and still requires a
single reader call.

All 2,088 inputs and 2,064 saved drawings had the same ownership
reports. The 913 drawings with electrical labels agreed with an
independent read from the full clearance context. All 236,469
single-check interruptions discarded the partial verdict and
returned identical results on retry. Seating matched on the 1,097
saved drawings with annotations. A separate replay of object label
repair on those drawings, allowing all free power labels to be
considered for stub repair, matched with and without a stop signal.
All 3,291 early, middle and late interruptions retained the input
edits. Retries matched.

Both topology suites passed 194 tests. The four focused files passed
297 tests and the eleven timing-sensitive files passed 266 tests
serially. The symmetry cases took 8.23, 3.98 and 3.88 seconds, the
latch 1.70 and the cascade 1.48 seconds. The full layout run passed
2,172 tests, editor layout 126, derived 524, routing 26 and signal
tracks 18. The build, static checks, documentation, component and
vendor checks passed. The previous CI run on `ee87e804` failed on
one timing assertion and nine on its retry. Limits are unchanged.

On the 295 saved inputs with drafting, three live planning runs
per input replayed successfully, passed Gate 0 and matched the
independently computed contacts on each returned drawing. Eight
used the existing fallback. Of 287 native plans, all 287 stopped
when cancelled at the first completed result. Another 273 had
a subsequent optional audit to interrupt. They returned the
previous edits and warnings together. With a signal present but
never triggered, 273 native plans changed their edits after the
first result and 36 changed their warning sets.

All 700 compiled files matched the worktree. Only the six intended
modules changed. The search schedule, projections and controls were
checked against the frozen versions. All 3,000 weighted grid
comparisons, 19 stress drawings and 2,088 input integrity checks
matched. All 1,085 interrupted topology trials replayed and passed
Gate 0, with 522 improvements retained and 563 unchanged drawings.
The 279 interruptions sampled through the full planner retained 239
improvements and 40 originals. Only stop-check counts and positions
changed in these two sweeps. The 32 uninterrupted counterparts matched.

The V1 baseline matched on all 661 inputs, including 16 refusals
and 13 unchanged Gate 0 failures. Two runs on all 100 unplaced
CircuitThink netlists matched one another and the preceding revision.
There were 96 improvements, including 58 of the 61 netlists with
independent unmarked connectivity.

The slow run passed 51 tests, skipping 25 optional bridge tests.
With Python 3.14 and NetworkX 3.7 the bridge passed 24 of 25. Only
the known RC snapshot at plan.slow.test.ts:147 failed. The project
and SVG still matched the previously verified main branch outputs
byte for byte, and electrical equivalence passed. Keep the original
fixture and test limits. Record final full-corpus results on the PR.

## Round 33 — changes-requested

Independent review on `f16f185b` passed 194 topology tests and
18 focused tests. Two P2 findings are actionable. A timed plan
can start packing before retaining the latest reroute and its
warnings. Gate 0 can compare all pairs of segments on two wires
without checking the trial reserve. Neither issue changes the
untimed objective or calls for a new search experiment.

### Changes and verification

Save the drawing with its R10 warnings before packing a span
improvement, before packing matched modules and after any module
improvement. Reuse the existing result when that pair has not changed.
The untimed path keeps its single final warning check. During trial
Gate 0 check the stop predicate between foreign-net segment pairs
and after the last pair. Leave the public verdict unchanged.

Three tests reproduced the findings on `f16f185b`. An interrupted
pack returned ten older edits instead of the single replayed edit.
With the longer wire first or second, five intersections ran even
when the signal fired after one. Both orderings now stop exactly
after the first or third comparison, discard partial results and
recover the original overlap count on retry. A separate probe used
twelve pairs of synthetic wires up to 511 by 513 segments, including
coincident wires and a same-net control. All 128 interrupts passed.

The wire overlap audit agreed on all 2,088 sources and 2,064 saved
drawings. On the 2,722 with multiple routes all 8,166 interruptions
discarded the report and retried successfully. The paired, two-pass
CPU totals for this scan with a deadline were 2.94 and 3.23 seconds
on this machine. Measure the planner end to end separately.
Label checks matched on the same 4,152 drawings with 236,469
interruptions and retries. All 1,097 annotated replays matched for
seating and label repair. Another 3,291 repair interruptions kept
the incoming edits and matched on retry.

Both topology suites passed 197 tests. The four focused files passed
300 and the eleven timing-sensitive files passed 267 serially. The
three symmetry tests took 8.19, 3.78 and 3.49 seconds. The latch and
cascade each took 1.44 seconds. The full layout run passed 2,175
tests, editor layout 126, derived 524, routing 26 and signal tracks 18.
The build, type, static, docs, component and vendor checks passed.
The preceding commit failed 16 CI timing checks. Test limits and CI
are unchanged.

All four live passes on the 295 inputs with drafting replayed,
passed Gate 0 and matched independently recomputed warnings. Eight
used the existing fallback. All 287 native plans retained their
first pair on immediate cancellation. Of these, 273 had a later
audit to interrupt. The third pass cancelled before packing. On
all 15 inputs with a new span winner, the older build lost that
winner. The new output matched the verified reroute on every one.
With a signal present but never triggered, 273 returned different
edits from their first result and 36 changed their warning sets.

All 700 compiled files matched the worktree. Only the two intended
modules changed. The search schedule, projections and controls were
checked against the frozen versions. All 3,000 weighted grid
comparisons, 19 stress drawings and 2,088 input integrity checks
matched. All 1,085 interrupted topology trials replayed and passed
Gate 0, with 520 improvements retained and 565 unchanged drawings.
The 279 interruptions through the full planner retained 239
improvements and 40 originals. Both sets of 32 uninterrupted
outputs matched the preceding revision. Query counts changed,
so the two sweeps do not sample identical stages.

The V1 baseline matched on all 661 inputs, including 16 refusals
and 13 unchanged Gate 0 failures. Two runs on 100 unplaced
CircuitThink netlists matched one another and the preceding revision.
There were 96 improvements, including 58 of the 61 netlists with
independent unmarked connectivity.
The five synthetic banks reproduced all 640 results twice with 626
improvements. Renaming and shuffling the first 128 retained 123
improvements. No row-level results entered the layout search.

The slow run passed 51 tests, skipping 25 optional bridge tests.
With Python 3.14 and NetworkX 3.7 the bridge passed 24 of 25. Only
the known RC snapshot at plan.slow.test.ts:147 failed. The project
and SVG matched the previously verified main branch outputs byte
for byte, and electrical equivalence passed. Keep the original
fixture and test limits. Record final full-corpus results on the PR.

## Thirty-fourth PR review

The independent review of `fcf1e821` passed the local layout suite.
Both P2 findings concern time-limited plans. The full routing audit
has a separate pair loop from Gate 0. Delivery at the end of a
search may be too late when a previous trial already produced a
verified winner. Check the other searches that select complete
drawings as well. An internal improvement to a trial is insufficient
to replace the delivered drawing before its outer comparison.

### Changes and verification

At the outer topology, span and packing comparisons, pass every
accepted replacement to the existing delivery check. The callback
can only save a complete drawing with its own R10 warnings. Packing
inside a trial has no access to this callback. Untimed delivery
still performs only the final warning check. A full trial routing
audit now checks before rejecting route pairs by bounds, before
filtering segment pairs by distance, during symbol intersections
and when resolving touches on shared spans.

Two tests failed on `fcf1e821` and passed after the changes. On a
ladder with an independent title, cancellation just after topology
returned 24 earlier edits instead of the 28 chosen by the real
search. The test verifies delivery, replay, Gate 0 and diagnostics.
With two 33-segment wires, the full routing audit previously missed
a stop halfway through the number of segment pairs. The interrupted
call now returns no report. A retry recomputes the complete report
including all 33 overlaps. A further read matches it.

The public and trial routing checks agreed with `fcf1e821` for
2,088 input documents and 2,064 stored drawings. At 35,941
sampled stop positions the audit returned no report. All retries
and cached reads matched. The wire overlap check passed 8,166
interruptions on the 2,722 drawings with multiple routes. A
separate probe passed 128 interruptions on 12 pairs of wires, up
to 511 by 513 segments. The label checks passed 236,469 stop and
retry pairs. The 1,097 annotated replays matched for seating and
repair, including 3,291 further interruption and retry pairs.

The two topology files passed 199 tests. The four focused files
passed 302 and the eleven timing-sensitive files passed 268
serially. The three symmetry tests took 11.11, 5.48 and 4.81
seconds. The latch and cascade took 2.10 and 1.86 seconds. All
original limits stand. The full layout suite passed 2,177 tests,
editor layout 126, derived geometry 524, routing 26 and signal
tracks 18. Build, static, documentation, vendor and component
checks passed. On the preceding commit the main CI check passed
11,565 tests. The separate Python job expected exactly 3 seconds
and saw 2.999999999999943. Its rerun passed without changes.

For each of 295 inputs with drafting, compare the first accepted
topology improvement in the two builds and trigger an immediate
abort. Both produced the same winning edits on 251 inputs. The
old build delivered the previous drawing for all 251. The new
build delivered the winner every time, including 23 changed warning
sets. The remaining 44 did not reach this trigger and had identical
outputs. All 590 live plans were replayed, checked with Gate 0,
rescored, and independently checked for R10 warnings. This is an
interruption experiment, not an estimate of cancellation frequency.

Four separate live passes on all 295 inputs covered cancellation
after the first complete result, interruption during an optional
warning check, cancellation before packing, and an uninterrupted
signal. All 1,180 passed replay, Gate 0 and the independent R10
check. Eight retained the existing fallback. The 287 native plans
delivered the first complete pair on immediate cancellation, and
273 again delivered it when the next check was interrupted.
The 15 span improvements were retained. All completed plans with
a signal had the same edits and warnings as in `fcf1e821`.

All 700 compiled files matched the worktree. The intended changes
affect five modules. On all placement and timing arms the driver
matches the previous one after removing the new callback argument
and its invocation. All 3,000 weighted grids, 19 stress drawings
and 2,088 input integrity results matched.
The 1,085 interrupted topology trials retained 520 improvements
and 565 originals. Interruptions through the full planner retained
239 improvements and 40 originals. Query positions changed while
both sets of 32 uninterrupted outputs matched the parent build.

All 661 V1 results matched, including 16 refusals and 13 existing
Gate 0 failures. Two runs on the 100 unplaced CircuitThink inputs
reproduced the previous results. Of these 96 improved, including
58 of the 61 inputs with independent unmarked connectivity.
Five synthetic banks reproduced all 640 drawings and retained 626
improvements. The shuffled, renamed inputs retained 123 of 128.
The entire paired run of the parent passed the predeclared targets,
with 38 improvements in the fixed 50, a total energy reduction of
11.90 percent and no regressions on the full corpus.

The local slow run passed 51 tests and skipped 25 optional Python
bridge tests. Enabling Python 3.14 with NetworkX 3.7 passed 23 of
25 on the first run. The wait for the Python PID in the cancellation
test passed on retry. The only remaining failure in the full rerun
was the known RC snapshot at plan.slow.test.ts:147. In both runs
the RC project and SVG matched the previously verified main branch
bytes and passed the electrical check. No fixtures or limits were
changed. Report final full-corpus results on the PR.

## Thirty-fifth PR review

The independent review of `c266a98c` found a P2 delivery gap before
drawing refinement. A cancellation at that boundary on all 295
drawings with drafting reached 287 V2 finishes and eight fallbacks.
Four finishes produced different verified signal edits. All four
returned the previous edits after cancellation. This reproducible
loss warrants a fix. Test a separate unselected trial to guard
against prematurely publishing its internal improvements.

A further reproduction with a capacitor, resistor and capacitor in
a ring exposed the same gap during post-route placement refinement.
When cancelled after a successful move, the previous drawing was
returned. Retain the verified improvement after checking clearance
against locked drafting. Do not save a provisional move that fails
this outer check.

### Changes and verification

The normal V2 entry point now gives the incumbent a delivery
callback when the caller sets a deadline or cancellation signal
and the drawing has drafting objects. The post-route search
passes accepted placements through locked-object clearance before
that callback. The signal pass reports accepted moves, and the
caption passes report each changed drawing. An interrupted warning
check still leaves the previous complete pair in place. Neither a
span trial nor a placement trial can publish its own finishing
steps. V1 and untimed delivery keep their existing behaviour.

Five new regressions exercise these boundaries. The signal
callback and delivery tests failed on `c266a98c`. Interrupting
an actual post-route improvement also reproduced the loss before
the corresponding fix. The control tests verify that a shortened
trial awaiting comparison and a placement inside a locked title
do not displace the incumbent. The two topology suites passed
203 tests and the signal suite passed 19. All four focused files
passed 306 tests. The eleven timing-sensitive files passed 272
tests serially. Symmetry tests took 11.56, 5.76 and 5.48 seconds.
The large cascade and latch took 1.91 and 1.89 seconds. The full
layout suite passed 2,182 tests, editor layout 126, derived geometry
524 and routing 26. Build, typecheck, format, lint, dead code,
links, generators, vendor checks and diff checks passed.

On 295 inputs with drafting, interrupt the first accepted
post-route placement in `c266a98c` and the revised planner.
The same 69 improvements cleared the outer check. The earlier
version returned none of them. The revised version returned all
69, including 19 with changed warnings. On drawings without
an improvement the probe stopped before the next phase. The
comparison reached 287 native V2 plans with eight fallbacks.
In a separate run on the same inputs, stop between the signal
and caption passes. Both versions selected four signal changes.
The parent lost all four on cancellation and the revision
retained all four. The other 283 native outputs agreed. Each
returned drawing was replayed and independently checked for
electrical integrity and drafting warnings. These observations
measure interruption behaviour, not normal scoring gains.

A separate cancellation probe on the same 295 inputs stopped at
the first caption improvement, or at the end of that phase when
there was none. It retained 106 label repairs, eight drafting-edge
changes and one alignment. The other 172 native plans kept their
edits. Every delivered result agreed with its warning audit.
All 15 cases that lost a completed reroute in `f16f185b` retained
that reroute before packing. The counts include seven additional
post-route checkpoints on three of these inputs.

Compared with `c266a98c`, routing, overlap, and label probes
matched on 2,088 original inputs and 2,064 stored replays. The
probes verified 35,941 interrupted full audit attempts, 8,166
wire overlap interruptions, 236,469 label stop and retry pairs,
and 3,291 interruptions in label repair on 1,097 labelled
replays. All 3,000 weighted router grids and the 19 stress
drawings matched. The independent build check covered all 700
compiled files. Only three modules changed. All frozen candidate
schedules and comparison controls matched.

On all 295 inputs, the topology handoff probe still retained
251 improvements over `fcf1e821`, with 23 updated warning sets.
All four delivery probes passed on all 295 drawings. In particular,
an interrupted optional warning check preserved the previous
complete pair in all 273 triggered plans. With the signal present
and no interruption, edits and warnings matched `c266a98c`.
The 1,085 interrupted topology trials retained 520 improvements
and 565 originals. At the full entry point 279 interruptions
retained 239 improvements and 40 originals. Both uninterrupted
32-drawing controls matched the previous commit.

The full local build and `pnpm test:local --maxWorkers=4` passed
11,572 tests with seven skipped using an isolated PostgreSQL 16
cluster. Running the three timing-sensitive suites separately
passed 18 tests. The macro-floorplan suite passed all five tests.
On the previous commit GitHub Actions had 16 and 15 timing failures
in two attempts. The full Vitest run on the second runner took
663 seconds compared with 433 seconds on the preceding successful
check. Each failure was a timeout or elapsed-time assertion.
No test limit or CI setting changed.

V1 output and status matched on all 661 inputs, including 16
refusals and 13 existing integrity failures. The two unplaced
CircuitThink runs matched the parent. Of the 100 inputs 96 improved
over the merged baseline, including 58 of 61 with independent
unmarked connectivity. The parent passed its full 2,088-input
comparison with 38 of 50 improvements in the fixed group, 11.90
percent lower energy in that group and 14.33 percent lower energy
across all 2,064 scored inputs. Report the new head's full paired
quality, independent checks and single-worker timing on the PR.

Five synthetic banks reproduced the earlier results on 640
distinct fingerprints. A total of 626 improved and aggregate
energy fell by 21.88 percent. After renaming and permuting
inputs, 123 of 128 improved.

The default slow suite passed 51 tests, skipping 25 optional
bridge tests. With Python 3.14 and NetworkX 3.7, the first run
passed 23 of 25. The check waiting for the Python PID passed on
rerun at its original timeout. The rerun passed 24 of 25. The
remaining RC fixture assertion at `plan.slow.test.ts:147` is also
present on main. Both the native project and the SVG were
byte-identical to the previously checked main outputs in both
runs. The electrical equivalence check passed. All original
fixtures, assertions, time limits and CI settings were retained.
