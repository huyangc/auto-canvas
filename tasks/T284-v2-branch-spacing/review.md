# T284 review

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
| Editor      |    250 |     39 |    22 | -0.119% |        -1 |            -9 | -1470 |        -8 |
| Development |    123 |     31 |    12 | -0.214% |        -1 |            -9 | -1030 |        -6 |
| Validation  |     29 |      4 |     8 | -0.023% |         0 |             0 |  -130 |        -1 |
| Historical  |     98 |      4 |     2 | -0.010% |         0 |             0 |  -310 |        -1 |
| Fixed 50    |     50 |     16 |     4 | -0.102% |        -1 |            -4 | -1240 |        -3 |
| Seed 1      |    249 |     33 |    17 | -0.114% |        -1 |            -7 | -2390 |       -10 |
| Seed 42     |    250 |     35 |    16 | -0.135% |        -1 |            -9 | -2400 |       -10 |

All three comparisons retained every status and had no integrity
failure. There were four refusals in each mode, two fallbacks in
editor mode and seed 42, and three for seed 1. Of 249 common native
cases, 22 improved on every run and 11 scored worse on every run.
In the editor run 26 layouts used more wire, at most 40 extra units.
One layout used an additional visible corner. No layout increased
its crossings. All 61 changed editor drawings moved devices.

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
| Editor  |             651 | 45 → 14 |  103 → 96 | 807 → 750 |                 1020 |            1367 |
| Seed 1  |             649 | 37 → 16 | 114 → 109 | 908 → 869 |                  889 |            1360 |
| Seed 42 |             652 | 39 → 18 | 113 → 108 | 912 → 874 |                  914 |            1359 |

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

Six independent visual model sessions gave two readings per pair
on all 61 changed editor drawings and nine identical controls.
The two readers saw opposite orders without scores or version
labels. The final renders matched all 140 reviewed PNG hashes.

- Both chose the new version on six pairs and the old version on
  none. Both saw no material difference on 44. One chose the new
  version and one tied on ten. They disagreed on one. All controls
  were called equal by both.
- The disagreement concerned a straighter bias line closer to its
  neighbour. The drawing saves two turns and 170 units of wire but
  adds two grid steps of adjacent parallel overlap.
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
times rose 1.52% against T282 and thread CPU rose 2.33%. P95 went
from 22.36 s to 23.50 s. No individual planning time rose over 50%.
In a separate live pairing with the original V2 at `133aada5`,
the aggregate increases were 48.67% and 47.62% respectively.
The 50% allowance applies to the whole panel. In the historical
comparison 116 individual times rose over 50% and the original
worst 50 took 60.97% longer. The energy reduction for that fixed
group was 15.79% across all iterations.

The source and runtime manifest has SHA-256
`86f1096add1e7ac6f8f685ae2497ca08aefd6ecdb186269ee67cb451b674fa1c`.
The editor snapshot has SHA-256
`560a40f2acf91d93958234fda079dc5dfaccd0173bc583d82001b195b6f7f811`.

A separate sweep of 128 generated bias circuits with one to four
loads passed planning, replay and integrity checks. Energy improved
on 15 and stayed the same on 113. Total wire decreased by 440 and
visible turns by four. One circuit traded 30 extra units for two
fewer turns.

A second sweep ran after the code was frozen. For 128 generated
inputs I substituted neutral names, reversed the input order, varied
polarity and load count, and used seed 7. All 64 MOS and 64 BJT
inputs replayed and passed integrity checks. In each family 11
improved and 53 stayed level. There were no additional crossings or
turns. Wire fell by 850 units across the set, with three increases
of at most 30 units.

Node 26.7.0 and pnpm 11.16.0 passed the plan's build, static
checks, 2,311 auto-layout tests and 126 editor tests. Lint reported
5,600 existing warnings and no new warnings on the changed lines.
The sandbox denied `ps` in the bridge worker cleanup test. I reran
the full slow suite with process inspection available. All 100 tests
in 18 files passed in 338.84 seconds with two workers.
