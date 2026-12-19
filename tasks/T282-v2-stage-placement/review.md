# T282 review

## Third revision for PR 288

Both P2 findings on `ed5ebc2e` reproduced. The two new rail examples
and the stronger assertions in both fanout tests failed on that head.
All 27 stage and tapped-start tests pass after the changes.

- Count power markers on the resolved logical rail while keeping each
  physical tree and its load separate. A single marker on each of two
  base nets can be repeated even if neither net uses local clusters.
  Without a shared logical rail, matching symbols alone create no tie.
  In 168 routed trials with two loads, including 132 distinct initial
  drawings, both the positive and negative rail groups now have zero
  clearance violations. The previous revision shortened a two-grid
  lead to one in 23 ground and 21 supply trials. All outcomes replayed
  and passed the integrity check.
- Keep one entry per axis and set of device displacements. A different
  projection may improve the rank of an entry without taking another
  slot. In the large fanout test the previous revision retained 1,182
  distinct contact moves and 1,922 wider approaches. The respective
  counts are now 1,200 and 2,000. A separate check against complete
  sorting followed by deduplication matched all 240 streams of
  370,657 offers, including ties and 45,291 improved occurrences.
- The wider physical check covered 1,367 dedicated straight rail leads
  of at least two grid steps in editor mode, up from 1,254. On the
  previous head it found 27 violations on 19 drawings, including 22
  shortened leads. None remain. This supersedes the narrower rail
  checks in the earlier records below.

### Final-source measurements

Reran all 256 inputs in each of the three modes with the T281
scorer, comparing the editor path with a live `6b429bad` and both
seeds with verified T281 snapshots. Independent replay matched plans,
edits, output drawings, statuses and scores. No new refusal, fallback
or integrity failure occurred. Editor mode kept four refusals and
two fallbacks. Geometry columns report signed total changes for
paired native V2 results. The fixed 50 use T281's highest energy.

| Run | Native | Better | Worse | Energy | Crossings | Visible turns | Wire | Near taps |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| editor | 250 | 173 | 0 | -1.42% | -15 | -82 | -7810 | -19 |
| dev | 123 | 101 | 0 | -0.82% | -5 | -23 | -4990 | -11 |
| test | 29 | 25 | 0 | -1.69% | -1 | -29 | -730 | -4 |
| tail | 98 | 47 | 0 | -2.21% | -9 | -30 | -2090 | -4 |
| fixed50 | 50 | 39 | 0 | -0.78% | -10 | -44 | -2700 | -12 |
| 1 | 249 | 173 | 0 | -0.94% | -10 | -65 | -7510 | -19 |
| 42 | 250 | 161 | 0 | -0.89% | -10 | -63 | -6780 | -19 |

The first four numeric columns below compare this revision with the
previous PR head `ed5ebc2e`. The remaining columns compare it with T281. The
alignment count is over changed drawings. The drop count includes
dedicated leads at least two grid steps long. No measured alignment
or drop was lost. No short direct lead was introduced.

| Run | Plans changed | Drawings changed | Better | Worse | Alignments | Drops | Longer wire | More pin turns |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| editor | 25 | 25 | 4 | 18 | 1984 | 1367 | 5 | 21 |
| 1 | 25 | 24 | 3 | 18 | 1922 | 1360 | 7 | 21 |
| 42 | 25 | 25 | 2 | 22 | 1930 | 1359 | 7 | 18 |

In editor mode, 128 drawings moved multiple functional devices,
20 moved one and 25 moved markers alone. The largest wire
increase was 30 units. Crossings fell in 5 drawings and visible
turns fell in 36. Reselecting the worst 50 retained 50 members and
changed their energy sum by -0.78%. For seed 1 the reselected
group retained 49 members and changed the crossing total by
+2. Across all three runs, 150 of 249 common native
cases improved every time.

Two independent visual readings per pair covered 102 anonymized
comparisons including 22 identical controls. The 25 new pairs were read in both orders.
The 77 earlier pairs matched both the SVG and raster hashes.
Both readers preferred the revision on 10 pairs and T281 on 2.
They agreed on equivalence for 79 and differed on 11. The sample
includes all crossing reductions, wire growth and terminal-turn
increases. It cannot estimate overall preference. The separate
92-circuit check saved one crossing, 23 visible turns and 1,750 wire
units. The 60 supply-only drawings matched the first revision exactly.

Aggregate editor planning time changed by +9.84% and CPU by
+9.98%. The 95th percentile changed from 27.05 s to
30.33 s. The number of inputs above a 50% increase was
1. Compared with `133aada5` in a separate paired run, time
changed by +43.52% and CPU by +44.80%. The fixed worst 50
from that historical reference changed by -15.68% in energy
and +59.00% in time. The time allowance applies to the entire panel.

Node 26.7.0 and pnpm 11.16.0 passed the same static checks, 2,296
layout tests, 126 editor tests and 99 slow tests. The full slow run
took 550.48 s with two workers. The source and runtime manifest
has SHA-256 `5fe92a3fa01b121c7331ed91c7a865f452d6d667bd7faeed1f6629ecdb68b3b0`.

Lint reported zero errors and 5,600 warnings, including two new
non-null assertions in the rank queue. An upgrade always has a
resident entry in its original bucket. Eviction only occurs at
capacity from the lowest occupied rank. The independent comparison
also exercised a queue of size one and repeated replacements.

## Second revision at ed5ebc2e

The remaining measurements refer to earlier heads.

Both comments on `f56fc186` reproduced. All three new tests failed
on that commit and all 25 stage and tapped-start tests now pass.

- When more than one device can anchor a track at the same height
  or column, the first device may now move if another one stays.
  Keep at least one reference while choosing a base shift. A bend or
  tap has no fixed contact. On 864 synthetic projections the proposed
  set matched the union of separate single-anchor searches, including
  reversed terminal and track order.
- The search now stores at most 1,200 base moves per contact or
  junction sweep and 2,000 per wider approach sweep. A higher-ranked
  late move can still displace a lower one. Ties keep input order.
  A local comparison with full stable sorting covered 168 streams
  and 176,778 offers. The routing limits are unchanged. The separate
  cap on base moves can exclude alternatives after group expansion
  and deduplication. The table against the previous revision records
  both the gains and the losses.

The fixed 256 inputs were replanned for each mode, comparing with
T281 at `6b429bad` under its unchanged scorer. The editor run paired
both planners. Seeds 1 and 42 used verified T281 snapshots. Replays
reproduced the scores, status, edits, plans and document hashes.
No case changed status or failed an integrity check. The editor run
had four refusals and two fallbacks. Values below are aggregate
differences over native pairs. The fixed 50 refer to the worst T281
energy values in editor mode.

| Run | Native | Better | Worse | Energy | Crossings | Visible turns | Wire | Near taps |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| editor | 250 | 185 | 0 | -1.50% | -15 | -85 | -8250 | -19 |
| dev | 123 | 103 | 0 | -0.77% | -5 | -23 | -5040 | -11 |
| test | 29 | 26 | 0 | -1.72% | -1 | -29 | -760 | -4 |
| tail | 98 | 56 | 0 | -2.53% | -9 | -33 | -2450 | -4 |
| fixed50 | 50 | 39 | 0 | -0.78% | -10 | -44 | -2770 | -12 |
| 1 | 249 | 184 | 0 | -0.97% | -10 | -66 | -8110 | -19 |
| 42 | 250 | 177 | 0 | -0.95% | -10 | -64 | -7330 | -19 |

The first four numeric columns below compare this revision with the
previous PR head. The remaining columns compare it with T281. The
alignment count is over changed drawings. The drop count includes
dedicated leads at least two grid steps long. No measured alignment
or drop was lost. No short direct lead was introduced.

| Run | Plans changed | Drawings changed | Better | Worse | Alignments | Drops | Longer wire | More pin turns |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| editor | 41 | 41 | 19 | 17 | 2007 | 1254 | 6 | 20 |
| 1 | 41 | 41 | 17 | 22 | 1954 | 1246 | 7 | 21 |
| 42 | 39 | 39 | 16 | 21 | 1967 | 1243 | 7 | 18 |

In editor mode, 130 drawings moved multiple functional devices,
21 moved one and 34 moved markers alone. The largest wire
increase was 30 units. Crossings fell in 5 drawings and visible
turns fell in 38. Reselecting the worst 50 retained 50 members and
changed their energy sum by -0.78%. For seed 1 the reselected
group retained 49 members and changed the crossing total by
+2. Across all three runs, 165 of 249 common native
cases improved every time.

Two independent visual readings per pair covered 82 anonymized
comparisons including 9 identical controls. Reuse was restricted
to identical pairs verified by their SVG and rendered image hashes.
Both readers preferred the revision on 11 pairs and T281 on 2.
They agreed on equivalence for 59 and differed on 10. The sample
includes all crossing reductions, wire growth and terminal-turn
increases. It cannot estimate overall preference. The separate
92-circuit check saved one crossing, 23 visible turns and 1,750 wire
units. The 60 supply-only drawings matched the first revision exactly.

Aggregate editor planning time changed by +11.79% and CPU by
+11.11%. The 95th percentile changed from 27.25 s to
30.44 s. The number of inputs above a 50% increase was
2. Compared with `133aada5` in a separate paired run, time
changed by +42.55% and CPU by +44.01%. The fixed worst 50
from that historical reference changed by -15.68% in energy
and +58.60% in time. The time allowance applies to the entire panel.

Node 26.7.0 and pnpm 11.16.0 passed the same static checks, 2,294
layout tests, 126 editor tests and 99 slow tests. The full slow run
took 550.12 s with two workers. The source and runtime manifest
has SHA-256 `695d3eca1a81e1d1dfab8a8fe6291c08e57b310a9125f9032768e9addf6b3b4e`.

## First revision at f56fc186

Measurements below refer to earlier revisions.

Both P2 findings on `148c5674` reproduced. The three new tests failed
on that revision. All 22 tests across the stage and tapped-start suites
passed after the fixes.

- A bank connected only to power and ground can now try the supply
  sweep. Without a signal track the three signal sweeps stay idle.
  On 60 distinct synthetic starting drawings of resistor or capacitor
  banks, every revised result saved turns and wire. The previous
  search kept every input drawing. In total the revised pass removed
  306 turns and 25,240 wire units with no change in crossings. All
  outputs replayed and passed the integrity checks. This comparison
  exercises the placement pass with supplied guides.
- Both types of proposal now enforce the same 12-anchor limit before
  entering search, including after reflection and after carrying a
  marker or tap. The regression tests verify that the 12-anchor move
  survives while its expanded alternatives never reach the router.

### Verification on the revised source

With the same T281 reference, panel and evaluator, all 256 inputs
were replanned in each of the three modes. Both sides ran in the
editor comparison. The other two runs used the T281 snapshots for
the reference. Replays matched the live measurements. No case changed
status or failed an integrity check. The editor run still had four
refusals and two fallbacks.

| Run | Native | Better | Worse | Energy | Crossings | Visible turns | Wire | Near taps |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| editor | 250 | 184 | 0 | -1.52% | -15 | -91 | -8000 | -18 |
| dev | 123 | 102 | 0 | -0.81% | -5 | -28 | -4890 | -10 |
| test | 29 | 26 | 0 | -1.71% | -1 | -29 | -740 | -4 |
| tail | 98 | 56 | 0 | -2.53% | -9 | -34 | -2370 | -4 |
| fixed50 | 50 | 39 | 0 | -0.83% | -10 | -49 | -2660 | -11 |
| 1 | 249 | 184 | 0 | -1.05% | -10 | -76 | -7900 | -18 |
| 42 | 250 | 177 | 0 | -1.03% | -10 | -74 | -7070 | -18 |

The first four numeric columns below compare this revision with the
previous PR head. The remaining columns compare it with T281. The
alignment count is over changed drawings. The drop count includes
dedicated leads at least two grid steps long. No measured alignment
or drop was lost. No short direct lead was introduced.

| Run | Plans changed | Drawings changed | Better | Worse | Alignments | Drops | Longer wire | More pin turns |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| editor | 6 | 6 | 3 | 3 | 2007 | 1254 | 6 | 20 |
| 1 | 3 | 3 | 1 | 2 | 1964 | 1246 | 7 | 17 |
| 42 | 5 | 5 | 2 | 3 | 1977 | 1243 | 7 | 15 |

In editor mode, 127 drawings moved multiple functional devices,
23 moved one and 34 moved markers alone. The largest wire
increase was 20 units. Crossings fell in 5 drawings and visible
turns fell in 40. Reselecting the worst 50 retained 50 members and
changed their energy sum by -0.83%. For seed 1 the reselected
group retained 49 members and changed the crossing total by
+2. Across all three runs, 165 of 249 common native
cases improved every time.

Two independent visual readings per pair covered 58 anonymized
comparisons including 9 identical controls. Reuse was restricted
to identical pairs verified by their SVG and rendered image hashes.
Both readers preferred the revision on 10 pairs and T281 on 2.
They agreed on equivalence for 40 and differed on 6. The sample
includes all crossing reductions, wire growth and terminal-turn
increases. It cannot estimate overall preference. The separate
92-circuit check still saved one crossing and 23 visible turns.

Aggregate editor planning time changed by +9.53% and CPU by
+9.75%. The 95th percentile changed from 26.39 s to
29.47 s. The number of inputs above a 50% increase was
0. Compared with `133aada5` in a separate paired run, time
changed by +42.69% and CPU by +43.91%. The fixed worst 50
from that historical reference changed by -15.72% in energy
and +58.54% in time. The time allowance applies to the entire panel.

Node 26.7.0 and pnpm 11.16.0 passed the same static checks, 2,291
layout tests, 126 editor tests and 99 slow tests. The full slow run
took 543.14 s with two workers. The source and runtime manifest
has SHA-256 `ddfd708c78addabc6555b86c01d2c8cd9925a45258f3d1a78ef2776df614f048`.

## Initial PR head 148c5674

The remainder of this record describes the pre-review measurements.

### Scope

The reference is main at `6b429bada81108ef33bfcd04b238ecf1ca829c3f`.
I compared the final source and compiled output with the paired run.
The V2 planner derives tracks from the initial placement of physical
signal contacts. Trials project them onto the routed winner, carry
aligned stacks and matched rows, and compare actual emitted drawings.
Supply trials stay within the physical tree. All four starts share a
single comparison for the added phase. V1, the public options, scoring,
fixed-device routing and the editor are unchanged.

### Rejected trials

- Moving supply loads independently could separate a matched row even
  when the aggregate symmetry count stayed constant. Both resistive
  and active load tests now check movement of the aligned dimension.
- An early version saved wire by shortening ground and supply drops.
  The existing slow bilateral amplifier test caught a two-grid lead
  shrinking to one. Disabling supply placement still left short leads
  when the host moved. Established two-grid drops now move with their
  host, and the emitted drawing must preserve ownership and clearance.
- Protecting existing straight drops alone let a bent feed become a
  one-grid straight drop. The synthetic examples failed in both
  polarities before the fix. Repeating the measurements below with
  the emitted-lead check excluded that apparent saving.

### Paired measurements

The same 256 local inputs were used for each run. Their ID list has
SHA-256 `4e8015ebc09c1b80e5f80c667c1d2d0c3d2dc9ad66e60201963593399dbdd789`.
Family, topology and pin-role fingerprints are distinct within the set.
The development, validation and historical groups have 124, 32 and 100
inputs. No data, prior coordinates or per-input rules ship in the planner.

The table compares native V2 results with T281 using the same evaluator.
Energy is the change in the sum. Crossings, visible turns, wire length
and crossings near junctions are signed differences. Fixed50 uses the
50 highest energies of the reference in the editor run.

| Run | Native | Better | Worse | Energy | Crossings | Turns | Wire | Near taps |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| editor | 250 | 185 | 0 | -1.52% | -15 | -91 | -8280 | -18 |
| dev | 123 | 103 | 0 | -0.81% | -5 | -28 | -5130 | -10 |
| test | 29 | 26 | 0 | -1.71% | -1 | -29 | -780 | -4 |
| tail | 98 | 56 | 0 | -2.53% | -9 | -34 | -2370 | -4 |
| fixed50 | 50 | 39 | 0 | -0.83% | -10 | -49 | -2660 | -11 |
| 1 | 249 | 185 | 0 | -1.05% | -10 | -76 | -8040 | -18 |
| 42 | 250 | 178 | 0 | -1.03% | -10 | -74 | -7300 | -18 |

No status changed. The editor had four refusals and two fallbacks.
No additional replay, electrical, terminal or connectivity check failed.
Both nondefault seeds used verified T281 drawings with fresh T282
planning. Replaying all three pairs reproduced the measurements.
Among 249 inputs that yielded native results throughout, 166 improved
on all three runs. Reranking the worst 50 for each editor version
retained 50 members and changed the energy sum by -0.83%.

### Readability checks

The alignment check counts linked pairs of devices in changed drawings.
The lead check independently follows the terminal partition and sums
segment lengths in dedicated drops of two or more grid steps. The
two-grid column is a subset. Drawings outside the graph model have
matching document and plan hashes. No measured alignment was lost,
no protected drop broke and no new short direct lead appeared.

| Run | Alignments | Drops | Two-grid | Outside model | More wire | More terminal turns |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| editor | 2011 | 1254 | 1241 | 1 | 6 | 19 |
| 1 | 1968 | 1246 | 1232 | 1 | 7 | 17 |
| 42 | 1981 | 1243 | 1228 | 1 | 7 | 15 |

In editor mode, 128 drawings moved multiple functional devices,
23 moved one and 34 moved markers alone. The largest increase
in wire length was 20 units. Every increase saved a crossing or a
visible turn. Terminal turns changed from 3692 to 3676.
An aggregate reduction can still transfer a turn to a pin.

Two independent visual readings per pair covered 54 anonymized pairs
in opposite orders, including 8 identical controls. The sample
included all crossing reductions, wire increases and terminal-turn
increases. Both preferred T282 in 9 pairs, T281 in 2, and judged
39 equivalent. They differed on 4. These model judgments describe
a targeted sample and do not estimate a population preference.
All eight controls were rated equivalent. Among the five drawings
with fewer crossings, both readers preferred four. Forty drawings
had fewer visible turns. The two preferences for T281 were consistent
with adjacent bias branches becoming crowded and a local bias pair
moving farther from its feed. The scalar score missed these tradeoffs.

Five drawings had a rail symbol without a visible route. Their peer
terminals matched the source and both outputs. Two symbols correspond
to hidden amplifier supplies, two have no peer terminal, and one
ground is connected only to a MOS bulk terminal.

Seed 1 replaced one member when reranking the bottom fifty. Crossings
rose by two in the reselected groups even though the fixed group lost
ten and no paired drawing gained crossings.

### Timing and verification

In the editor configuration, five workers alternated the two planners
on identical inputs, seeds and budgets. The batch ran for 1030.8 s.
Aggregate planning time changed by +10.32% and thread CPU by
+9.98%. The 95th percentile was 26.47 s before and
29.00 s after. One input took over 50% longer,
with an absolute increase below one second.

For the cumulative comparison, four workers paired T282 with the
earliest frozen V2 at `133aada5` on the same inputs. Plan and drawing
hashes matched the historical records and the editor run. Aggregate
planning time changed by +43.47% and CPU by +43.04%. On that
reference's fixed worst 50 the energy changed by
-15.72% and planning time by +64.18%. The 50% limit applies
to the full panel, with slower individual cases reported separately.

Node 26.7.0 and pnpm 11.16.0 passed build, formatting, documentation,
generated checks, type checking, lint, dead-code and diff checks.
The layout suite passed 2,288 tests, the editor suite 126 and the
slow suite 99 in 541.46 s with two workers. On a separate 92-circuit
synthetic check, 60 energies fell and none rose. Totals fell by one
crossing, 23 turns and 1,730 wire units. Three circuits used more wire.

The paired source and runtime manifest has SHA-256
`6ef4b190575e0a3be6a12e249c81d84cfd1c06a36190ac9ed2fbe34667585917`. The broader archive
was used for hash verification. The current benchmark reran only the
fixed 256 inputs and the separate synthetic checks.
