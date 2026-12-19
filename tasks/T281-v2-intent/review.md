# T281 review

## Sixth review of PR 287

Two synthetic tests failed at `1c0d47f8`. After the fixes all 57 tests
across the four focused suites passed.

- The flow score now recognizes a differential pair with a shared
  multi-finger active load during search and in the final drawing.
  Only the final drawing uses geometry to resolve individual fingers.
- A feed can qualify for the bypass exemption only when the physical
  net at its driver also has two contacts. A third passive contact at
  either end of the feed invalidates the exemption.

Recomputing 10,746 records across 5,222 distinct inputs and drawings
gave the same scores as the previous review. The following table uses
the same 256 inputs and budgets. Quality changes are relative to T279,
restricted to native V2 pairs. The last column counts plans or replayed
documents that changed since `1c0d47f8`.

| Run | Native | Better | Worse | Energy | Crossings | Turns | Wire | Longer | Changed plans |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| editor | 250 | 74 | 0 | -1.16% | -29 | -113 | -7330 | 3 | 0 |
| 1 | 249 | 91 | 0 | -1.32% | -30 | -119 | -7910 | 5 | 0 |
| 42 | 250 | 90 | 0 | -1.40% | -31 | -119 | -7940 | 4 | 0 |

No case changed status or failed its replay checks. Six workers ran
both versions in editor mode in 699.4 s. Aggregate planning time
changed by +6.17% and thread CPU by +5.03%. The other two seeds used
saved T279 drawings and new T281 candidates. The offline replay matched
all 512 editor records and the two bottom-fifty lists.

Node 26.7.0 and pnpm 11.16.0 passed the static checks, 2,274 layout
tests, 126 editor tests and 99 slow tests. The slow run took 443.86 s
with two workers. The source and build manifest has SHA-256
`b76ca8bfb5d504dacb6e8021f1de81dbbd6f1a919e90878ec92a78f5d514ccaa`.

## Fifth review of PR 287

Both P2 findings reproduced. The synthetic latch and three attempts to
recover span failed against `177344bf`. All 56 tests in the four focused
suites passed after the fixes.

- Routing retains the electrical guide for a bank of parallel fingers.
  The full drawing checks whether a reflected partner exists in the same
  row. Requiring the final geometry too early could rerank a provisional
  layout. The completed scores of 10,746 archived readings across 5,222
  distinct inputs and drawings were byte-identical to the last review.
- The six-trial limit could yield eight emitted drawings. On the editor
  panel the previous functional searches exceeded their limits six
  times. Compact recovery now spends one slot within the active search.
  Skip it if the requesting trial has the last slot. Tests force a retry
  at positions one, five and six, with a rejected emission stream and
  the original drawing remaining available.

All comparisons below use the same 256 inputs, budgets, presentation
and seeds as before. Changes in quality are relative to T279 and only
include pairs native on both sides. The last column counts differences
in the plan or replayed document relative to `177344bf`. No input
changed status or failed its replay checks.

| Run | Native | Better | Worse | Energy | Crossings | Turns | Wire | Longer | Changed plans |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| editor | 250 | 74 | 0 | -1.16% | -29 | -113 | -7330 | 3 | 3 |
| 1 | 249 | 91 | 0 | -1.32% | -30 | -119 | -7910 | 5 | 1 |
| 42 | 250 | 90 | 0 | -1.40% | -31 | -119 | -7940 | 4 | 1 |

Compared with the last review, the three editor changes kept crossings
and visible corners unchanged. They added 70 units of wire in total,
leaving an overall saving of 7,330 units against T279. Six workers
ran both editor versions in 707.0 s. Aggregate planning time changed
by +5.07% and thread CPU by +5.13%. The two seed checks replayed saved T279
drawings and generated new T281 candidates. Replaying the editor
snapshots reproduced all 512 records and both worst-fifty groups.

Node 26.7.0 and pnpm 11.16.0 passed all static checks, 2,273 layout
tests, 126 editor tests and 99 slow tests. Slow tests took 475.79 s on two
workers. The source and build manifest has SHA-256
`0326dc66c7697b18740d03e99ddc84d4774979f859d875bce468fabe459a685e`.

## Fourth review of PR 287

Three tests failed on `c5775c4f`. All 50 tests in the three focused
suites passed after correction.

- A sensing input on a disconnected tree used to turn two resistors
  on the same Base Net into a sensed divider. Check the physical
  component of the terminals and wires. Connecting the two trees
  restores the expected penalty. The electrical driver check still
  covers the logical signal, and unwired nets keep placement scoring.
- A stored wire note remained byte-identical when the underlying leg
  and its text moved by 20 units. Compare resolved artwork, including
  arrow and leader endpoints, during placement and restoration.
- Swapping a centred fork's stem terminal with a branch on the same
  net leaves the visual fork count intact. Require terminal-subtree
  identity on restoration, without a regrouping allowance.

The scoring audit covered 10,746 archived observations across 5,222
distinct drawings and inputs. Only five reference drawings changed
score. Each had a routed Base Net with multiple physical components.
The functional terms stayed unchanged when the instance, terminal,
net, junction and route lists were reversed. The automated drawings
and the previous pairwise judgements retained their scores.

Three new runs of the 256 inputs reproduced all device placements,
wires, statuses, integrity checks and scores of the preceding revision.
On one input the editor retained a different free note position. With
seed 1 only the sequence of annotation edits changed on that input,
including one repeated upsert. Seed 42 matched the preceding archive byte for byte.
Replaying all changed plans
confirmed that every non-annotation edit was identical.

With six workers the paired editor run
took 583.9 s. Relative to T279, cumulative planning time changed by
+5.03% and thread CPU by +4.86%. Seeds 1 and 42 used the saved T279
drawings and took 260.5 s and 269.1 s, respectively.

Node 26.7.0 and pnpm 11.16.0 passed the static checks, 2,269 layout
tests, 126 editor tests and 99 slow tests. The slow suite took
355.83 s on two workers. The source and build manifest has SHA-256
`323c3df226bb8415935e02e10d1604f639cf1a06572f14c1caa4f0a008a1ee11`.

## Third review of PR 287

Both issues on `c79197f0` reproduced on synthetic diagrams. The three
focused suites passed all 48 tests after the fixes.

- For parallel fingers require a mirrored orientation, a common row
  and distinct columns before excluding a control from the directional
  penalty. A second failing assertion exposed a dependence on device
  names for the symmetry term. Pick the representative by geometry
  on the finished drawing. Keep proposal scoring unchanged.
- When an earlier layout can replace a more compact winner, apply the
  stationary wire note and drafting clearance checks relative to the
  winner. An old route which would move a note stays rejected.

On Node 26.7.0 and pnpm 11.16.0 all static checks, 2,267 layout tests,
126 editor tests and 99 slow tests passed. The slow suite used two
workers and took 350.78 s.

All 10,746 archived scoring observations across 5,222 unique inputs
and drawings matched the preceding revision. Replanning all 256 inputs
under each configuration reproduced the statuses, edits, plans,
drawings, integrity checks and scores. Each of the three compressed
drawing archives matched the previous one byte for byte.
The paired editor run took 1,031.4 s with three workers. Cumulative
planning time changed by +4.81% and thread CPU by +4.79% against T279.
The two additional seeds used saved T279 drawings. They took
391.2 s and 431.0 s respectively.

The source and build manifest has SHA-256
`3709deec2c6bdc6541c4a91495d38543202865ba0fda9c03f3fa5b683cc7239b`.

## Second review of PR 287

The findings on `0eefc692` each reproduced on a synthetic circuit.
All 39 tests in the two focused suites passed after correction.

- Measure the functional terms at the resolved contact. A variant
  with a contact at 110.4 and a grid landing at 120 previously lost
  credit for a straight drive. Keep the established routing terms
  on integer pins. A detour still fails the straightness check.
- Separate the two outside nets by logical identity. Two distinct
  positive supplies can feed a divider. Two markers for the same
  supply do not make a divider.
- When undoing compaction, compare the two drawings again with
  the regular drawing guards. Permit the earlier wire length only.
  A test with three possible returns checks local feedback, parallel
  wire clearance and a safe alternative. The original right port
  faced into its own wire. Turning it outward lets the fixture
  exercise the actual Gate 0 and clearance checks.

The same 256 inputs ran under all three configurations. The plans,
edits, statuses and scores matched the previous revision. Each of the
three output archives was byte-identical. The paired editor run with
three workers took 1,089.8 s. Compared with T279 the sum of planning
times rose 5.17% and thread CPU rose 5.15%. The seed runs used the
saved T279 outputs and took 411.2 s and 430.6 s respectively.
The full scoring audit reproduced all 10,746 stored observations
covering 5,222 distinct input and drawing combinations.

The local checks ran on Node 26.7.0 with pnpm 11.16.0. All static
checks passed along with 2,266 layout tests, 126 editor tests and
99 slow tests. The complete slow run used two workers and took
389.51 s. On the preceding revision a bridge test exceeded the
three-second wait for the Python worker to start. It passed again
in isolation. Both the startup and cancellation limits are unchanged.

The checked source and build manifest has SHA-256
`f0bdd0fd79e2ba55e4aec535ec9c9e0df9db3e492c4db78906db747330382822`.

## Follow-up on PR 287

The full search below describes the first published T281 commit
`c35d2c230856a99b2cf7dafce9131fed28cab6db`. The follow-up uses the
same fixed sample for live placement, and re-evaluates the saved
drawings separately. The 2,088 original plans were not regenerated
after review.

### Findings and fixes

- Determine a unique driver, receiver and local feedback owner per
  physical tree. Keep pin roles and the exclusion of a remotely
  driven sense tap at logical signal scope.
- Check the displacement perpendicular to each drain of a complementary
  output column. Swapping the contact order cannot select an easier
  axis when the two devices have different orientations.
- Compare the actual two-output paths when a wider or narrower fanout
  appears symmetrical. Follow endpoint identities through junctions,
  preserving reversals and ignoring side branches and subdivisions.
  For equal pitch check each straight run independently.
- Measure the control side using the conducting line of the device.
  A gate or base can face away from a driver in both mirrored poses
  if the driver lies on that line. Only count it as reversed when
  all local drivers are strictly on the other side. Preserve the
  ordinary costs of wire, crossings and bends.

The two focused suites reproduced six failures before the first
three corrections. A separate test reproduced an asymmetric
backtrack hidden by collinear simplification. Four synthetic MOS
and BJT tests reproduced the on-axis ambiguity before the last
change. Mirrored and rotated versions preserve the location of
the conducting contacts. All 61 tests in the four targeted suites
passed after the changes.

### Independent direction check

Two visual reviewers examined the same 32 drawings from distinct
families, using opposite reading orders. The panels marked the
control and the local drivers. The scores and source versions
were hidden. Neither reviewer saw the other's decisions. Both
favoured keeping 24 orientations and flipping 3. They disagreed
on 5. Of 13 on-axis examples, both preferred to keep 9 and to
flip 1. They disagreed on the other 3. Even among the 7 examples
with every driver strictly across the channel, both favoured
keeping 5. Adjacent wires and symmetry can make the apparent
shorter path harder to read. This is a diagnostic selection.
The reviewers considered possible reroutes from a static picture.
A flip still needs a routable candidate and an independent check.

### Re-evaluation of saved drawings

Verified the hashes of the 2,064 available documents per editor
version, including the 18 fallback documents. On the 2,046 native
pairs only the reversed-control count changed. It affected 21 T279
and 20 T281 drawings, compared to the first published scorer.
The corrected counts are 825 and 815. The aggregate energy change
remains -1.07% with 703 lower and none higher. The top and bottom
50 lists for both editor versions also retain their original order.
No paired decision changed in 427 previously reviewed image pairs.
These observations do not establish that a new search will produce
unchanged layouts outside the sample.

### Repeated placement on the fixed sample

The comparison used the frozen 256 inputs from the original review.
Both versions ran live in editor mode. Execution order varied by input.
Both seeded controls had already been run and matched to their
recorded plans, edits and replay hashes. The last two runs reused
those verified control drawings and generated fresh candidate
layouts. The same implementation checked integrity and rescored
both versions. Quality changes below are relative to T279 and cover
the common native pairs.

| Mode    | Native | Refused | Fallback | Lower energy | Energy | Crossings | Corners | Wire   | Longer wires |
| ------- | ------ | ------- | -------- | ------------ | ------ | --------- | ------- | ------ | ------------ |
| Editor  | 250    | 4       | 2        | 76           | -1.16% | -1.54%    | -1.49%  | -0.82% | 3            |
| Seed 1  | 249    | 4       | 3        | 91           | -1.32% | -1.53%    | -1.54%  | -0.89% | 5            |
| Seed 42 | 250    | 4       | 2        | 90           | -1.40% | -1.58%    | -1.53%  | -0.89% | 4            |

The candidate plans, edits, output states and documents in all
three runs matched the first T281 build. Each rerun reproduced the
saved document archive byte for byte. No native pair regressed in
total energy, crossings, visible corners or any of the ten
functional measures. The prior scoring formula can still report
regressions, and some drawings have longer wires.

Editor timing includes refusals and fallback plans. Summed planning
time rose 4.90% and thread CPU rose 5.03%. The paired run took
711.9 seconds with six workers while other validation was active.
Rechecking both saved editor versions with three workers took
7.6 seconds and reproduced the same integrity results, scores and
statuses. This second measurement excludes placement. Reversing
and shuffling the device, net, pin, junction and route order did
not change any score component on either set of 250 native drawings.

Verified 450 source and test files and 717 runtime files against
the worktree. The build manifest has SHA-256
`787331d163553e7fea05edc0d807d580b006b149c0d6839168ff9a371d6fa7c3`.
Repeated the acceptance commands below on Node 26.7.0 and pnpm
11.16.0. The layout package passed 2,264 tests across 167 files.
The editor feature passed 126 tests across 16 files and all 99 slow
tests passed across 17 files. Lint reported 5,596 warnings and no
errors in 2,625 files. The two tag hints remain in the dead code
check.

## Original review of the first T281 build

Compared with the reviewed T279 implementation on main at
`8e87bb1ebc267458a84f5f0c38a54c4fe3af00a4`. The release build matched all 448
auto-layout source and test files and 716 runtime files in
the local measurement manifest. See the PR for independent review and CI
evidence tied to the published commit.

### What changed

- Propose complete arrangements before the ordinary drawing is
  finalized. Use actual pin exits, conducting columns, two-ended
  branches and driver-to-receiver relationships. A column obstructing
  a drive can move together. Measurements below separate the candidate
  information from routed projection and later search.
- Try alternative attachments, preserve physical signal partitions,
  check terminal equivalence and replay edits. Keep the existing
  limits on absolute defects. In the new search allow at most the
  smaller of four grid steps and 8% extra wire for fewer crossings or
  visible corners. The final comparison can recover a verified
  drawing if a shorter wire obscured a functional relationship.
- Use the wiring checks for incomplete candidates. Compute
  the functional terms on both completed documents under the same
  scorer. Topology and structural errors keep priority. The score
  remains a visual heuristic, with no claim about analog operating
  points or stability.
- Reuse a common path prefix within one comparison when the contact
  choices share the actual leading polylines. Check body collisions
  before copying the placement. Keep the branch budgets, independent
  suffix checks and interruption behavior.

### Measurement protocol

Use Node 26.7.0, pnpm 11.16.0 and the same input bytes, public planner,
budget, seed and presentation on both sides of each run. Interleave
execution order per input. Retain refusals and fallback results in the
timing population. Report drawing quality only for paired native
outputs. Validate each replay, its physical and logical terminal
groups, electrical definition and the control's recorded plan and
document hashes. Re-time a matched tuple only when a host clock gap
intersects the original measurement. Require all other fields to
match. Include unchanged cases in each relevant denominator.

The development, validation and reserved groups have 1,022, 275 and
791 inputs. The split separates both source and family fingerprints
and reserves earlier reviewed cases and hard sets. No per-project
drawing, name, rank or identifier enters the algorithm. Split SHA-256
is `870a8dee5c9e636dfb41e8dec9c15a467cdd5161604d43f8050bc71614aeac52`. The comparison manifest is
`03aa49582a0250082ab5cc389f7472126d28ad8d9756e0b9e7d80cc7d8b603df`.

### Development choices

Two cached development panels contained 330 and 345 drawings from
299 and 345 disjoint families. Moving obstructions as whole columns
saved one crossing and ten corners in the first panel and seven
crossings and seventeen corners in the second. Only trying this when
other moves failed gave smaller gains. Adding a preference for
crossings clear of junctions to the projected moves saved another
18 near-junction crossings, one crossing overall and 530 wire units
across the panels. It cost four additional visible corners.

Three readers split 42 blinded pairs from distinct development
families, with two readers per pair. They agreed on 34 ties, three
preferences for earlier junction clearance and none against. Including
one preference with the other reader tied gave 5 to 3. A reduced
preview made a line hard to see. The route, SVG and all 265 intervening
pixel rows were intact. Excluding the affected page changes the latter
count to 5 to 2. We kept the early preference. This small diagnostic
does not establish a universal readability gain.

Rotating a second parallel device improved one of 54 development
drawings, without changing aggregate crossings, corners or wire.
That experiment was left out. Other rejected trials included exchanging
columns without enough information about the driver and ordering
candidates on junction distance alone.

With a fixed candidate generator, 72 inputs from 71 development families
gave identical plans with the prefix and placement-copy optimization
in both execution orders. Combined CPU fell 3.87% and elapsed time
3.59%. A separate route check compared 4,800 choices and 4,800
interruption points. The isolated savings are included in the end-to-end
figures below and cannot be added to them.

The editor comparison resumed after the local application updated.
The first process completed 104 three-way comparisons. The second
ran the remaining 1,984 inputs. Their disjoint union covers the full
corpus with exactly one complete matched observation per input.
No partial comparison or restart delay enters the per-call times.

### Shared loads during initial placement

An experiment applied the final symmetry rule while pair pitches
could still move. It failed the per-drawing comparison on
10 of 2,088 inputs. The failures included
4 with more crossings and
4 with more visible corners.
These counts overlap. The experiment was rejected.

During placement and trial wiring, a tie now keeps the nearest
guide in proposal order. Complete drawings use both columns and
leave an unresolved tie unassigned. Two synthetic tests failed
before the change. All 65 checks in the four relevant test files
passed after the change. A fresh run preserved all the original
limits. The symmetry change altered 14 native outputs
relative to the rejected experiment, with net changes of
-4 crossings and
+3 visible corners. The failed
experiment contributes no timing observations below.

### Public planner results

Negative changes indicate lower cost. Each scoring column applies a
single formula to both versions. The editor uses 2,088 matched inputs. Seeds 1 and 42 each use the
same 256 inputs. The control in these three rows is
T279 with the restored divider protection.

| Profile       | Native | Refused | Fallback | Improved | Functional | Original | Crossings | Visible corners | Wire   | Elapsed | CPU    |
| ------------- | ------ | ------- | -------- | -------- | ---------- | -------- | --------- | --------------- | ------ | ------- | ------ |
| Editor        | 2046   | 24      | 18       | 703      | -1.07%     | -0.78%   | -0.99%    | -1.02%          | -0.70% | +4.37%  | +4.36% |
| Seed 1 (256)  | 249    | 4       | 3        | 91       | -1.32%     | -1.02%   | -1.53%    | -1.54%          | -0.89% | +6.29%  | +6.40% |
| Seed 42 (256) | 250    | 4       | 2        | 90       | -1.40%     | -1.02%   | -1.58%    | -1.53%          | -0.89% | +6.83%  | +6.80% |

The editor comparison changed 703 native drawings and kept
1,343 unchanged. 281 drawings reduced crossing
or corner counts and 310 improved at least one functional term.
43 had higher original energy. 27
used more wire. There was no increase in the crossing count, visible
corner count or any of the ten functional defects on any matched native
output in the three profiles.

| Editor geometry   | Before → after              | Reduced | Increased | 95% interval     |
| ----------------- | --------------------------- | ------- | --------- | ---------------- |
| Functional energy | 1,670,612.85 → 1,652,803.26 | 703     | 0         | -1.23% to -0.92% |
| Original energy   | 1,579,400.16 → 1,567,114.67 | 648     | 43        | -0.92% to -0.65% |
| Crossings         | 18,122 → 17,943             | 96      | 0         | -1.25% to -0.75% |
| Visible corners   | 71,238 → 70,512             | 254     | 0         | -1.21% to -0.84% |
| Wire length       | 8,555,484 → 8,495,934       | 578     | 27        | -0.78% to -0.62% |

The intervals resample topology families with replacement 4,000
times. Read the routing and placement checks separately from the energy.
The unnormalized wire and crossing totals do not depend on the scorer.

| Functional component | Total before → after | Reduced | Increased | Removed | Introduced |
| -------------------- | -------------------- | ------- | --------- | ------- | ---------- |
| `splitDividers`      | 27 → 24              | 3       | 0         | 3       | 0          |
| `displacedBridges`   | 383 → 368            | 15      | 0         | 12      | 0          |
| `splitOutputColumns` | 378 → 374            | 4       | 0         | 4       | 0          |
| `misalignedDrives`   | 63 → 63              | 0       | 0         | 0       | 0          |
| `reverseControls`    | 848 → 837            | 11      | 0         | 6       | 0          |
| `misalignedLoads`    | 199 → 161            | 33      | 0         | 26      | 0          |
| `crowdedCrossings`   | 5,126 → 4,826        | 197     | 0         | 18      | 0          |
| `parallelSeparation` | 36.23 → 35.86        | 5       | 0         | 2       | 0          |
| `seriesSeparation`   | 268.52 → 232.50      | 98      | 0         | 42      | 0          |
| `tailOffset`         | 371.71 → 369.38      | 22      | 0         | 0       | 0          |

We independently reversed and shuffled source collections and checked
the project-aware scoring path on 2,046 supported replays.
The ten individual functional terms have 0 differing records across these checks.
We also translated each emitted drawing and replaced internal instance
and net IDs in separate tests. The two transformations preserve the
electrical names and symbol choices. We validated each transformed
document and its pin-to-net mapping and rescored it without laying it
out again. The post-selection check flagged 8 changes
to the earlier scorer on T279 drawings. They affected local axis
assignment and signal direction on repeated transistor banks. The
new functional terms were stable. The fix uses the positions of
both columns in a tie and checks reflected members of parallel banks.
Unresolved ties keep distinct axes. For every difference to an
inherited term we independently evaluated the same document before
this correction, verified every original detail and attributed the
change in route cost to the symmetry and flow counts. These developer
checks do not establish input-order invariance of the planner.
For a complete drawing the base and functional charges must both
use the final axis rule. Using the provisional route as the base
would shift cost between these columns in six T279 drawings and
seven T281 drawings after replacing IDs. We confirmed that only
the provisional symmetry count accounts for those differences.
The table uses the actual completed drawing for each term. Each
cell counts changes exceeding 1e-8.

| Source                     | Action      | Drawings | Any new term | Added cost | Original cost | Total |
| -------------------------- | ----------- | -------- | ------------ | ---------- | ------------- | ----- |
| Before fix (T279 drawings) | Translate   | 2046     | 0            | 0          | 0             | 0     |
| Before fix (T279 drawings) | Replace IDs | 2046     | 0            | 0          | 8             | 8     |
| T279 drawings              | Translate   | 2046     | 0            | 0          | 0             | 0     |
| T279 drawings              | Replace IDs | 2046     | 0            | 0          | 0             | 0     |
| T281 drawings              | Translate   | 2046     | 0            | 0          | 0             | 0     |
| T281 drawings              | Replace IDs | 2046     | 0            | 0          | 0             | 0     |

The final comparison with the earlier verified drawing made no
difference on the 256 editor inputs. The runs used the same
source, inputs and limits. We tested its decision separately on
synthetic inputs.

A pre-release build failed the supplemental check. Its earlier
placement moved one crossing onto a feedback loop. The crossing count
and visible corners on the entire drawing stayed equal. The same final
comparison now reconstructs both graphs and checks each loop and its
relationships against the winner. A synthetic example beside an RC
return verifies both outcomes. Withdrawing only the final local limit
on the fixed sample also left all drawings unchanged. The separate
full editor audit reconstructed 1,657 feedback components.
360 improved, 1,288 stayed level,
3 worsened on wire and 6 traded more wire for fewer bends or crossings.
No reconstructed component gained a crossing or turn.

The old score overlooked 11 regressions in the preceding T279
comparison. Against that fixed set, 5
now reach or beat the pre-T279 result on functional energy,
1 closes part of the gap and
5 retain the T279 score.
In the editor comparison as a whole, 55
improvements in the new metric would be missed by a test for a
strict decrease in original energy.

### Fixed cohorts and re-ranking

| Editor subset against T279            | Native | Better / worse | Functional | Original | Crossings | Visible corners | Wire   |
| ------------------------------------- | ------ | -------------- | ---------- | -------- | --------- | --------------- | ------ |
| Held-out families                     | 266    | 134 / 0        | -0.92%     | -0.74%   | -0.81%    | -0.89%          | -0.63% |
| Historical fixed gallery 50           | 50     | 10 / 0         | -0.28%     | -0.20%   | -0.61%    | -0.69%          | -0.43% |
| Original V2 bottom 50                 | 50     | 33 / 0         | -1.56%     | -1.39%   | -1.53%    | -1.68%          | -0.89% |
| Pre-T279 bottom 50                    | 50     | 31 / 0         | -1.51%     | -1.33%   | -1.54%    | -1.63%          | -0.82% |
| T279 bottom 50 by functional score    | 50     | 32 / 0         | -1.62%     | -1.44%   | -1.64%    | -1.89%          | -0.87% |
| Current bottom 50 by functional score | 50     | 31 / 0         | -1.34%     | -1.16%   | -1.37%    | -1.49%          | -0.75% |
| Gallery                               | 628    | 83 / 0         | -0.91%     | -0.44%   | -0.74%    | -0.41%          | -0.43% |
| CircuitGenome                         | 861    | 526 / 0        | -1.25%     | -1.04%   | -1.04%    | -1.13%          | -0.72% |
| LOADBench                             | 101    | 40 / 0         | -0.34%     | -0.29%   | -0.18%    | -0.33%          | -0.50% |
| SPICE                                 | 456    | 54 / 0         | -0.68%     | -0.21%   | -0.35%    | -0.30%          | -0.79% |

Selecting the worst 50 afresh on each side using the same functional
score gives 48 common drawings, -1.43% energy,
-0.80% crossings and -1.88%
visible corners. The editor comparison against the pre-T279 main line
gives -4.07% energy, -3.35% crossings
and -4.42% corners, with 6
functional score increases. Separate selection can change the
population behind a geometry total.

Against the initial V2 at `133aada5`, the 50 hardest native outputs
selected once using that baseline's own energy have
49 lower and 0 higher
original scores. The aggregate changes are -12.46%
original energy, -12.89% functional energy,
-8.90% crossings, -16.57%
visible corners and -10.43% wire. Selecting
the worst 50 again on each side by original energy gives
-10.76% with 42 inputs in common.

### Initial placement contribution

Each comparison uses the same 256 inputs with seed 1 and holds the later
search and acceptance code fixed. Signs show the result of adding the
information described in the first column. Withholding an initial
layout at the handoff still incurs the preparation cost. These rows
measure drawing quality, overlap in scope and cannot be summed.

| Seed 1                                 | Native | Changes | Better / worse | Functional | Crossings | Visible corners | Wire   |
| -------------------------------------- | ------ | ------- | -------------- | ---------- | --------- | --------------- | ------ |
| All initial information                | 249    | 66      | 59 / 6         | -0.43%     | -8        | -17             | -3,260 |
| Only initial relationships             | 249    | 66      | 59 / 6         | -0.43%     | -8        | -17             | -3,260 |
| Routed projection                      | 249    | 0       | 0 / 0          | 0%         | 0         | 0               | 0      |
| Initial vs final-derived relationships | 249    | 47      | 21 / 22        | +0.01%     | 0         | 4               | 210    |

The relationships account for the observed gain on this sample.
The routed preview added no further wins. Reconstructing them from the final
placement was competitive. The two sources won on different inputs.

In the sample 220 inputs had initial
proposals and 179 had a projected full layout. On
held-out families the full initial comparison changed functional
energy by -0.36% and crossing and corner totals
by 0 and -6.
On the 50 hardest controls in that sample by original energy the changes were
-0.46%, -7
and -17.

### Independent pin geometry

This check recomputes positions from the public replay with the
pre-T279 geometry implementation. The first two measures require all
recognized inputs to be left of all outputs, or all positive supply
markers above all ground markers. The drive check uses the output
of one block and one identifiable receiver. The resistor check uses
two distinct outer nets, at least one rail and a sensed midpoint.
The capacitor check compares the direction between its terminals
with the direction between the corresponding control and drain or
collector pins. These are observations. A local ground, a return
signal or a symmetric fanout can justify another drawing.

| Position                   | Observations | Pre-T279 | T279 | T281 | Gained | Lost |
| -------------------------- | ------------ | -------- | ---- | ---- | ------ | ---- |
| Ordered I/O                | 538          | 380      | 381  | 381  | 0      | 0    |
| Separated rails            | 320          | 316      | 315  | 315  | 0      | 0    |
| Local inputs on the left   | 805          | 574      | 574  | 574  | 0      | 0    |
| Local outputs on the right | 187          | 134      | 134  | 134  | 0      | 0    |
| Level rightward drives     | 206          | 143      | 143  | 143  | 0      | 0    |
| Inline tapped resistors    | 32           | 19       | 22   | 23   | 1      | 0    |
| Capacitor terminal order   | 581          | 330      | 355  | 361  | 7      | 1    |

Only 376 native gallery entries have a
reference that passes the integrity checks. Of those,
14 explicitly identify a human author.
Do not generalize the smaller sample to all original drawings.
A common failure mode is trading an apparently tidy wire for a
dispersed functional unit. In the reported divider example, the split
and restored drawings both had zero crossings, three visible corners
and 520 units of wire. The original energy preferred the split
drawing, 212.36 versus 215.41. The functional energy ranks the intact
drawing ahead, 275.41 versus 368.36. The protection is already in
T279. T281 keeps that result. The amplifier output still sits below
the control pin.

### Visual review

For each panel, three visual subagents read overlapping subsets.
Each pair had two readers. Versions and scores were hidden and sides were randomized.
The held-back review uses one pair per topology family without reuse
across the three panels. Only two explicit votes for the same
drawing count as consensus in the score-agreement columns. We report
the comparison order and the scalar total separately.

| Blind pairs               | Total | Both tied | Opposite | First preferred | Second preferred | Order matches | Total matches |
| ------------------------- | ----- | --------- | -------- | --------------- | ---------------- | ------------- | ------------- |
| Reference vs T281         | 48    | 3         | 3        | 30              | 4                | 11 → 11       | 11 → 11       |
| T279 vs T281              | 48    | 10        | 6        | 8               | 16               | 14 → 16       | 14 → 16       |
| Pre-existing alternatives | 36    | 7         | 8        | 11              | 9                | 12 → 17       | 12 → 17       |
| All three panels          | 132   | 20        | 17       | 49              | 29               | 37 → 44       | 37 → 44       |

First and second identify the versions in the table before
randomizing their display. The paired order comparison matched
37 and 44 of 78 decisions. It corrected
8 and lost 1. The alternatives panel
deliberately includes scoring disagreements. A separate stress test on
84 development pairs had 46 consensus decisions. The original,
selected and doubled weights matched 18, 23 and 28 decisions.
The development panel deliberately selects changes in ranking and
does not justify selecting weights on its own.

Each of the 50 most costly T281 replays under the functional score
was also viewed alone alongside a separately randomized set of
50 controls matched by source and size. Readers did not know the group.
Mean ratings on a one-to-three scale were 1.27 and
1.86. Both readers used the highest rating on
2 hard drawings and 3 controls.
The following counts require both readers to name the same obstacle.
They are not a measure of electrical correctness.

| Observation         | Current worst 50 | Size controls |
| ------------------- | ---------------- | ------------- |
| Scattered branches  | 15               | 4             |
| Reversals           | 5                | 9             |
| Ambiguous crossings | 3                | 6             |
| Return ownership    | 25               | 12            |
| Pair recognition    | 1                | 0             |
| Supply paths        | 2                | 0             |
| Crowding            | 41               | 19            |
| Other               | 0                | 0             |

### Time and reproducibility

| Paired run                   | Before (s) | After (s) | Elapsed | CPU     | Above +50% | Also above +1 s |
| ---------------------------- | ---------- | --------- | ------- | ------- | ---------- | --------------- |
| Editor                       | 14884.0    | 15534.0   | +4.37%  | +4.36%  | 2          | 1               |
| Seed 1 (256)                 | 1406.7     | 1495.2    | +6.29%  | +6.40%  | 0          | 0               |
| Seed 42 (256)                | 1425.0     | 1522.4    | +6.83%  | +6.80%  | 0          | 0               |
| Initial V2 to current editor | 11705.0    | 15534.0   | +32.71% | +32.73% | 872        | 640             |

Elapsed totals are summed per call on a shared host. The 50% allowance
applies to the aggregate. Individual inputs and subsets can exceed it.
The 50 most costly T279 inputs took 12.68% longer relative to T279.
For the initially hardest 50 the total elapsed change was +76.11%
and CPU changed +76.31%. The full editor CPU interval is
+3.80% to +4.97% relative to T279. The elapsed interval
is +3.78% to +4.98%.

The reverse-order replay on 94 editor inputs matched. The separate
V1 comparison checked 661 gallery inputs against the recorded V1
states and edit identities. All matched. This includes 632
accepted results, 16 refusals and 13 existing
integrity failures in V1. No failed reference is treated as a valid
comparison. The developer narrowed subsequent evaluation to a fixed
sample while the editor replay was in flight. The additional
1,124-input suite used in development was not repeated for this commit.

### Representative iteration set

The existing 2,088 inputs have 1,812 topology fingerprints. Linking
presentations of the same source leaves 1,390 families. A further
role-labelled graph screen with five rounds of neighbour comparison
leaves 1,361 groups. This is a conservative duplicate screen.
The 256 choices use distinct families and signatures. Each of 17
source and circuit categories receives seats according to its size
raised to 0.8, with the largest remainders assigned first. Within
each category we group adjacent sizes, match representatives and
balance structural coverage. Selection reads no placement or score.

The four sources contribute 84 gallery projects, 61 SPICE imports,
93 CircuitGenome inputs and 18 LOADBench projects. The earlier split
contributes 124 development inputs, 32 held-out and 100 reserved.
The two seeds, placement ablations and final return ablations use this
sample only. The editor and historical 50-case figures use the single
full editor calibration. Times include refusals and fallbacks.

The packaged runner reproduced both versions on all 256 inputs,
including plan, edit and replay hashes. Execution took
8.91 minutes with 6 workers.
Selecting the corresponding records from the full run reduces summed
candidate CPU time by 88.91%. Direct sample
figures are unweighted. The sample missed all ten regressions from the
rejected shared-load experiment. Retain the synthetic checks and treat
small effects as uncertain.

A second six-worker run used the saved T281 drawings as the
baseline and regenerated the candidate from the verified source.
It took 297.2 seconds. The runner rechecked every available
baseline drawing and rescored both sides. All 256 results matched
the original run, including plan, edit and document hashes where
available, gate reports and scores. Saving again reproduced the
exact compressed baseline. This is an iteration-time measurement.
Comparing planner speed still requires two live runs.

| Editor change     | Whole corpus | Fixed sample | Difference (pp) |
| ----------------- | ------------ | ------------ | --------------- |
| Functional energy | -1.07%       | -1.16%       | -0.09           |
| Crossings         | -0.99%       | -1.54%       | -0.55           |
| Visible corners   | -1.02%       | -1.49%       | -0.47           |
| Wire              | -0.70%       | -0.82%       | -0.13           |

### Drawing comparisons independent of wire counts

Every changed editor pair tying on crossings, visible corners and
wire length entered a separate blind panel. There were 82
pairs from 76 families. Both readers preferred the same
side on 45 pairs, 4 for T279 and
41 for T281. On those consensus decisions the
original order matched 12 and the updated order matched 41. The change gained 29 matches and lost 0. The ten extra measurements differed on
47 pairs overall. This panel includes development
inputs and can overlap the other panels.

Each of the following panels kept all 50 baseline selections.
Identical renderings are counted separately. The two preference
columns require both readers to choose the same side on different
renderings. Other decisions include ties, disagreement, a single
preference and uncertainty.

| Earlier selection          | Pairs | Identical | Earlier | T281 | Other |
| -------------------------- | ----- | --------- | ------- | ---- | ----- |
| Earliest 50 vs T281        | 50    | 1         | 0       | 27   | 22    |
| Historical gallery vs T281 | 50    | 14        | 2       | 26   | 8     |
| T279 functional 50 vs T281 | 50    | 18        | 3       | 13   | 16    |

The first two compare the initial version with T281. The third uses
the merged T279 baseline. Together the sets contain 103
distinct inputs.
All 33 pairs with identical SVGs received two ties. Three different
T279 drawings won against T281 in the last panel. Reviewers pointed
to routing symmetry, capacitor alignment and separation near supply
connections. Four misses in the equal-geometry panel differed only
in normalized wire detour, which can favor a less recognizable group.
No weights were retuned on these decisions.

In a separate comparison with the 50 lowest-ranked T281 outputs
having valid gallery references, both readers favored the reference
47 times and T281 once. For the 14 verified human originals they
favored the original eight times and T281 twice, with four ties.
These groups overlap by one. They measure visual model preferences,
with a known bias toward difficult automatically drawn examples in
the first group. The reference panels still expose substantial gaps
in assigning feedback paths and separating main and return signals.

We also checked 105,217 orthogonal segments in 954 displayed drawings.
Every run of two or more pixels without nearby ink coincided with a
declared dashed route. The check skipped 26 segments. It cannot
detect omitted lines. Reviewers occasionally described continuous
thin strokes as gaps. Their opinions are preserved. The gallery
audit found no new changes to visible terminal partitions or loose
supply markers relative to T279. Existing cases can still lose
free stroke ends that a human uses to show a measurement.

### Local acceptance

The layout package passed 2,252 tests across 166 files, the editor feature passed
126 tests across 16 files and the slow selection passed 99 tests across 17 files.
Lint reported zero errors and 5,596 warnings in 2,623 files. The dead-code checks completed with 2 tag hints. The slow suite used the local Python environment for the bridge.

```sh
node -v
pnpm --version
pnpm --filter @icm/auto-layout... --filter @icm/render-svg... build
pnpm format:check
pnpm docs:check
pnpm engines:vendor:check
pnpm agent-docs:generated:check
pnpm components:check
pnpm typecheck
pnpm lint
pnpm deadcode
pnpm test:local packages/auto-layout --maxWorkers=2
pnpm test:local apps/editor/src/features/auto-layout --maxWorkers=2
pnpm test:slow --maxWorkers=3
git diff --check
```

All validation commands listed above exited successfully. The release
evidence, corpus, generated SVGs, blind votes and local diagnostic
scripts remain outside the repository.
