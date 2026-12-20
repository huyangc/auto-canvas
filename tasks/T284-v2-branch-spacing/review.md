# T284 review

## PR 290 revision

The review of `24c78a88` found two ways to miss a repair and an
incomplete test for a spacing improvement. All four additional tests
failed on that commit. Fixing the first two points left two tests
failing. The final comparison passed all 19 branch-spacing tests.

- A long original reference can stay, but its starting length cannot
  redefine a row. When considering the cost of a corner, compare the
  excess over six grid steps before and after on the same link. A move
  from 18 to 12 recovers a whole row. A move from 11 to two recovers
  only five excess steps.
- Keep the spacing search available even when there is no crossing
  or bend. Leave the early exit for ordinary placement searches.
- Compare aligned tips and parallel overlap at both distances during
  projection and on the emitted drawing. An improvement at two steps
  can break a tie, but cannot hide worse overlap at one step.

An extra sweep with two straight drain or collector connections
varied the device family, order, reflection, length and offset. In
each group of 64, the intended clearance improved in 60 adjacent
pairs, 64 pairs two steps apart and 52 pairs with aligned tips.
No tested clearance became worse. All 192 layouts stayed straight
and passed replay and integrity checks. These are synthetic checks of
the placement phase on routed drawings, separate from the panel.

## Initial placement and replay

The new search derives relative pin positions from the first two
placements before routing. It projects them onto actual pins after
the ordinary supply and track starts. A proposal moves devices with
their aligned branches, taps and local markers. The existing route
builder and the public score are unchanged. No case names, target
coordinates, panel membership or reference drawings enter the search.

I rejected an earlier version that allowed a compact control row to
split. On that exploratory version both readers preferred the old
drawing on 12 pairs and the new one on 8. Preserving a row's height
alone also let a short mirror become a long bias bus. The final
comparison follows the conductor through taps, checks the spacing
again after the move, and also protects the original control row
when a second tier moves. Separate physical trees that share a
logical name supply no evidence of a local pair.

The additional start has three sweeps of at most 1,200 proposals
and at most six emitted trials in total. If the ordinary starts
lose an interval and no replacement qualifies, a retry can revisit
the remaining starts once, with their original individual limits.
Reusing the verified graph avoids rebuilding it after each winner.
A rejected or interrupted repair leaves the verified winner in place.

## Paired validation on Node 26

Compared with T282 at `6b207fcc` using the same T281 scorer and the
fixed 256 inputs in each mode. Both editor planners ran live in
alternating order. The two extra seeds used verified T282 snapshots.
Independent replay reproduced the statuses, drawing hashes and scores
on both sides. I checked the plan and edit hashes against the captured
runs. Both live editor runs produced identical T284 snapshots.

The table counts paired native V2 drawings. Better and worse refer to
lower and higher energy. Wire is in canvas units. Near taps counts
crossings close to visible junctions. The fixed group is the 50
highest-energy T282 drawings. Reselecting the worst 50 kept the
same members in each comparison.

| Group       | Native | Better | Worse |  Energy | Crossings | Visible turns |  Wire | Near taps |
| ----------- | -----: | -----: | ----: | ------: | --------: | ------------: | ----: | --------: |
| Editor      |    250 |     47 |    22 | -0.126% |        -1 |            -9 | -1890 |        -8 |
| Development |    123 |     36 |    12 | -0.219% |        -1 |            -9 | -1320 |        -6 |
| Validation  |     29 |      4 |     8 | -0.023% |         0 |             0 |  -130 |        -1 |
| Historical  |     98 |      7 |     2 | -0.021% |         0 |             0 |  -440 |        -1 |
| Fixed 50    |     50 |     19 |     4 | -0.106% |        -1 |            -4 | -1340 |        -3 |
| Seed 1      |    249 |     40 |    17 | -0.120% |        -1 |            -7 | -2960 |       -10 |
| Seed 42     |    250 |     41 |    16 | -0.139% |        -1 |            -9 | -2860 |       -10 |

All three comparisons retained every status and had no integrity
failure. There were four refusals in each mode, two fallbacks in
editor mode and seed 42, and three for seed 1. Of 249 common native
cases, 28 improved on every run and 11 scored worse on every run.
In the editor run 26 layouts used more wire, at most 40 extra units.
One layout used an additional visible corner. No layout increased
its crossings. All 69 changed editor drawings moved devices. Of
these, 64 moved more than one functional device. Compared with
the first PR head, eight more drawings improved. The remaining
editor results matched the previous drawings exactly.

## Reading the schematics

Measure the same two facing channel terminals before and after each
move. Count a reference where a diode-connected device also drives
another control of the same kind and polarity on that physical tree.
A gap under two grid steps can leave too little room for the contact.
A gap over six spans more than a device row. Excess sums only the
portion beyond six. One unchanged drawing in each run could not be
reconstructed for this diagnostic.

| Run     | Reference links | Under 2 |    Over 6 |    Excess | Preserved alignments | Dedicated drops |
| ------- | --------------: | ------: | --------: | --------: | -------------------: | --------------: |
| Editor  |             651 | 45 → 14 |  103 → 96 | 807 → 750 |                 1092 |            1367 |
| Seed 1  |             649 | 37 → 16 | 114 → 109 | 908 → 869 |                  953 |            1360 |
| Seed 42 |             652 | 39 → 18 | 113 → 108 | 912 → 874 |                  975 |            1359 |

Alignments are counted on changed drawings. No measured alignment
or protected supply lead was lost. The number of editor drawings
with at least one reference outside the interval fell from 84 to 64.
Of the 96 remaining long links, 88 have at least one endpoint in a
horizontal group with another transistor. A long link can preserve
a useful tier. Eight links returned to within six steps. One went
from three to eleven while two others shortened in the same drawing.
Of 994 adjacent pairs of distinct drops on a common control row, the
number closer than four grid steps fell from 23 to 21. Parallel
overlap one grid apart on different nets fell from 6,159 to 6,085
grid steps.

Eight independent visual model sessions gave two readings per pair
on all 69 changed editor drawings and nine identical controls. The
readers saw opposite orders without scores or version labels.
I retained the readings for 61 pairs from the first review after checking both
ordered PNG hashes for each. Two new readers compared the remaining
eight pairs and nine controls. All 156 image hashes match.

- Both preferred the new version on six pairs and the old version
  on none. Both tied on 50 pairs. Ten pairs had one vote for the new
  version and one tie, one had a vote for the old version and a tie,
  and two split evenly between versions. Both tied on every control.
- A straighter bias line saves two turns and 170 units of wire but adds
  two grid steps of adjacent parallel overlap. On other drawings
  a shorter tail moves the ground symbol closer to a supply run, and
  input devices can be harder to distinguish when unrelated neighbours
  occupy the same row.
- Among the 22 energy regressions, six were preferred by at least
  one reader, and 16 were ties for both. Both readers preferred
  the reference shortened from 18 to five steps despite its extra
  turn and higher energy. The earlier crowded pair widened from two
  to five steps. One reader preferred it and one tied.

The visual assessments describe traceability. They do not establish
electrical performance. The panel is a deduplicated subset and no
claim is made about the other inputs.

## Runtime and checks

Five workers ran the paired editor timings. The sum of planning
times rose 2.52% against T282 and thread CPU rose 2.50%. P95 went
from 23.68 s to 24.26 s. No individual planning time rose over 50%.
In a separate live pairing with the original V2 at `133aada5`,
the aggregate increases were 49.31% and 48.65% respectively.
The 50% allowance applies to the whole panel. In the historical
comparison 123 individual times rose over 50% and the original
worst 50 took 66.20% longer. The energy reduction for that fixed
group was 15.79% across all iterations.

The source and runtime manifest has SHA-256
`7f8a27bb2730432900e3763603cca3f8d6a3ad22bede144f68aa80fffa890fc0`.
The editor snapshot has SHA-256
`cbb9a535b8399c2e5f30a0b0b70cc211c3234c3fe5a7c06e560c4eb6062a0a06`.

A separate sweep of 128 generated branch circuits gave 24 score
improvements and 104 ties, with four fewer turns and 980 less wire.
A second set of 128 changed order, naming, polarity and device family
at seed 7. Of 64 MOS layouts, 14 improved. Of 64 BJT layouts,
12 improved. The others tied. The total wire length fell by 940.
Neither sweep added a crossing, a turn or a refusal. Four individual
examples used up to 30 more units of wire across the two sweeps.

Node 26.7.0 and pnpm 11.16.0 passed the plan's build, static
checks, 2,315 auto-layout tests and 126 editor tests. Lint reported
5,600 existing warnings and no new warnings on the changed lines.
On the first head the sandbox denied `ps` in the bridge worker
cleanup test. Both heads passed the full slow suite with process
inspection available. The revised version passed all 100 tests in
18 files in 384.25 seconds with two workers.
