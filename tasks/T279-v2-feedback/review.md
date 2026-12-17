# T279 review

## Scope and design

The change is confined to native V2 and its optional pin-guided search.
The ordinary result remains a complete candidate. No changes to the
energy evaluator, fallback, V1, editor presets, API, labels or time limits.
The new relationships use actual control contacts and physical routes.
They impose layout constraints only. They do not establish electrical
equivalence or assert simulation results.

## Local review and revision

- The first pass protected matched devices but missed the receiving
  devices one connection further downstream. A diagnostic on 1,063
  development graphs identified 315 additional control pairs across 231
  inputs. In a 510-input development comparison, two of those pairs lost
  a level they had held. The revised rule checks both corresponding
  channel terminals, requires distinct signals and excludes rails, pass
  switches and ambiguous fanout. Count other control loads across the
  logical signal and require the target on the physical tree.
- For one-to-one pairs protect the entire vertical offset. Trying that
  constraint on every member of a multi-output bias group also locked
  in avoidable bends. Keep aligned and nearly aligned levels in the
  wider groups. Allow separate rows beyond that.
- The pilot aggregate for seed 42 showed a reversal among previously
  level shared controls. No identities or drawings from that observation
  informed placement. Four synthetic three-branch mirrors reproduced
  the missing check. Keep the relative order of controls in each aligned
  row of a shared group with at least three members. Separate rows stay
  free to change their horizontal order. The split was reused for aggregate checks.
  It is not a blind prospective trial.
- An overall gain in the routing proxy could mask a worse local return.
  Compare measured turns, crossings and length for each active feedback
  component on replay. Independent loops cannot pool these limits.
- Keep the ordinary refinement slot, span recovery and caption caps
  shared. Recheck the time reserve before another objective or expensive
  measurement. Validate a batch as a complete drawing and deliver the
  last verified winner when interrupted.

## Development evidence

The following comparison used 510 development inputs with cached
baseline geometry to evaluate the added search in isolation. The
figures are net reductions relative to the same baseline. The last
column counts previously level downstream pairs that became staggered.

| Constraint or proposal set                                           | Crossings | Turns | Wire length | Lost pairs |
| -------------------------------------------------------------------- | --------: | ----: | ----------: | ---------: |
| Direct relationships only                                            |       194 |   963 |      82,590 |          2 |
| Preserve all pair offsets                                            |       177 |   894 |      86,500 |          0 |
| One-to-one and adjacent receivers                                    |       193 |   954 |      84,840 |          0 |
| Also combine control sides and levels in a separate pose enumeration |       194 |   915 |      82,350 |          0 |

Selected the third option. The extra pose enumeration gave up 39 turns
and 2,490 units of wire to eliminate one more crossing. A separate late
pass for those poses saved six more turns and no crossings. Two early
collision filters preserved all 124 decisions in a smaller test but saved
only 1–2% of the additional search CPU time. These variants are excluded.

In a separate development check a rejected batch removed all remaining
placements sharing its devices. A simple two-passive return reproduced
this. Rejecting the first otherwise valid drawing exhausted the stream.
The new search can offer another placement of the same two devices.
It must reduce at least one of the three geometry estimates while
preserving the other two, and still pass the complete drawing checks.

| Branch replay schedule                                                                | Improved | Crossings saved | Corners saved | Wire saved | Higher energy than the first row |
| ------------------------------------------------------------------------------------- | -------: | --------------: | ------------: | ---------: | -------------------------------: |
| Initial joint placement                                                               |      311 |             193 |           954 |     84,840 |                                0 |
| Ten trials and retries in any stalled sweep                                           |      358 |             202 |         1,004 |     93,580 |                                9 |
| Eight trials, retry only on a stalled first sweep                                     |      350 |             194 |           973 |     88,080 |                                0 |
| Eight trials, retry in any stalled sweep                                              |      350 |             195 |           973 |     89,520 |                                2 |
| Eight trials, first-sweep retries and four extra trials only after complete rejection |      363 |             197 |           992 |     89,330 |                                0 |

This table uses the same 510 development inputs and cached geometry.
The last column compares the candidate variants with each other.
Selected the last schedule. Keep the eight-trial sequence after any
successful placement. On 45 inputs the first branch search had no
winner at that point. Only those could spend the four-trial reserve.

On 210 previously unchanged development inputs, continuing past the
first 8,192 moves into another full sweep improved just four more
inputs. It saved six corners and 330 units of wire with no reduction
in crossings. Processing time for that search increased by about
12%. On a separate 180-input probe, 117 graphs had at least 22
instances. Running the extra initial branch placement on those large
graphs produced 23 candidates that passed the preliminary crossing
and bend filter, but none beat the current verified drawing. Both
extensions were dropped. The release figures below come from fresh
calls to the public planner and editor worker. The search does not
consult reference placements, case keys or rank lists.

Also tried allowing an extra corner in a move when the other moves
in the batch could compensate. On 180 development inputs the two
variants both saved only one extra crossing. They gave up either two
corners and 70 units of wire, or 20 units of wire. Both left the
number of improved drawings at 139. Kept the simpler per-move limit.

### Spacing experiment

Evaluated spacing changes on the same development set after the
joint search. Repeating the existing channel pass shortened wire
in 23 drawings by a total of 970 units. Running the ordinary packing
again improved 64 by 3,090 units. Relaxing the group boundary on
one axis at a time improved 93 by 41,770 units. A single proposal
across both axes left too little space on some inputs. Keeping two
grid steps improved 151 by 59,180 units. Also trying either axis
and the most valuable single cut if needed improved 172 by 68,300
units with no additional crossings or turns. The median envelope
area in these 172 drawings fell by 5.15%. Further joint searches
after this step gave little benefit for their cost and are omitted.

The first integration put this translation inside the topology
chooser. Seven existing tests caught a contract violation. If every
candidate was rejected, a translation could still change the
original. It could also introduce a new contender after the final
emission was chosen. Moved the pass to the end of the planner.
Reran the seven original tests unchanged. They now pass.

Rebuild the geometry and feedback limits from the selected drawing.
Keep the relative positions of attached loads and apply the same
coordinate change to devices, junctions and route vertices. Use the
existing channel checks against that drawing, including clearance,
terminal partitions, Gate 0 and both energy comparisons. Limit this
pass to untimed plans without annotations or drafting objects.

As a separate diagnostic, attempted to reposition or exchange whole
columns for reversed placement pairs. After the final spacing pass,
640 development inputs had at least one right-to-left pair in the
placement model. The additional search produced three shorter drawings
and saved 510 units of wire. It did not remove a crossing, corner or
scored direction violation. The energy evaluator applies different
criteria to signal direction, including ranking and exemptions for
stacks, mirrored devices and nearby columns. Only 42 development
inputs showed any such violation. The additional moves did not help
that group and are excluded.

An order retry during routing was also tested on the cached 180-input
development subset before spacing. Moving the first blocked lead to
the front gave six lower and eight higher energies than the selected
schedule, with one extra corner and no net crossing reduction.
Prioritizing short, straight pin-to-pin runs gave seven lower and nine
higher energies, with three extra crossings. Both saved some wire
but cost additional search time. Neither is included.

Finally tried an additional local packing pass inside the remaining
gaps, keeping attached loads rigid. On cached development drawings
this shortened 76 of 510 drawings, including 43 with shorter feedback
trees. It did not save any crossing or corner. Normalized detour rose
in 61 of these 76, and relative clearance between neighbouring groups
was harder to read in the densest examples. Requiring improvements
in feedback length without increasing elongation or normalized detour
left just six gains. Omitted this extension. The local experiments
use cached guides, isolated replay budgets and existing geometry.
The results of the actual public entry points follow below.

## Release verification

Compared with main at 4fedbe54 on 2,088 frozen inputs (661 Gallery,
462 SPICE imports, 864 CircuitGenome, 101 LOADBench). Reran both
builds for each profile using the same file, per-input evaluation
budget and seed. The editor profile runs Algorithm A through the real
worker handler without overriding the budget. The planner profiles
keep the T274 evaluation counts. Relative changes compare sums over
all scored results, including unchanged fallbacks. Lower is better.

| Profile         | Better / scored | Energy | Crossings | Corners | Wire   | Elapsed | CPU     |
| --------------- | --------------- | ------ | --------- | ------- | ------ | ------- | ------- |
| Editor defaults | 1,263 / 2,064   | -2.99% | -2.54%    | -3.63%  | -6.11% | +25.03% | +25.27% |
| Planner seed 1  | 1,231 / 2,064   | -3.35% | -3.04%    | -3.96%  | -5.49% | +31.49% | +31.80% |
| Planner seed 42 | 1,217 / 2,063   | -3.42% | -3.08%    | -3.98%  | -5.45% | +31.86% | +31.96% |

The three profiles reuse the same inputs. The editor and seed 1
have 24 prior refusals each. Seed 42 has 25 prior refusals.
The editor produced 2,046 native results with 18 prior fallbacks.
The planner profiles had 19 and 17 prior fallbacks, respectively.
There were no new errors or fallbacks. Checked input hashes, transaction
replay, Gate 0, the full energy breakdown and ordering against the
unchanged evaluator. No scored input increased in energy, crossings,
visible corners or wire length. The editor counts were
18,743 → 18,266 crossings, 74,528 → 71,821 corners
and 9,212,131 → 8,649,451 units of wire. Relative measures can rise.
The editor run increased normalized detour on 624 inputs, aspect
ratio on 136 and void ratio on 85.

### Placement and feedback

Read back the physical trees using the baseline build. Count turns with
pin exits and proper orthogonal crossings. Recompute the geometry per
active strongly connected component. A signal tree qualifies if it
connects distinct devices within that component. Report the union once
for totals. All individual components preserved or reduced each of the
three measurements in all profiles. An active component can contain
more than one electrical loop.

| Profile         | Better inputs | Better components | Crossings | Turns  | Wire   | Extra level pairs | Of which one-to-one | Of which receivers |
| --------------- | ------------- | ----------------- | --------- | ------ | ------ | ----------------- | ------------------- | ------------------ |
| Editor defaults | 803 / 1,313   | 987 / 1,657       | -3.36%    | -5.01% | -7.41% | 349               | 169                 | 18                 |
| Planner seed 1  | 765 / 1,312   | 941 / 1,656       | -4.20%    | -6.04% | -7.21% | 346               | 189                 | 17                 |
| Planner seed 42 | 762 / 1,312   | 940 / 1,656       | -4.29%    | -6.12% | -7.32% | 320               | 188                 | 18                 |

The editor had 2,026 readable physical graphs. The other 20 native
outputs were unchanged. Among the 1,263 improvements,
1,238 changed a device pose or relative origin and
1,150 moved at least two device origins, excluding port and supply
markers and factoring out a common translation. 213 drawings
changed a horizontal control pin direction.

- Editor feedback results were 8,405 → 8,123 crossings,
  18,125 → 17,217 turns and 2,199,755 → 2,036,655 units of wire.
  Individual trees can trade costs within a component. Of
  5,702 trees, 248 lengthened, 76 had more turns
  and 61 had more crossings. These sets can overlap.
- Of 23,408 corresponding control pairs, the number at
  equal height rose from 13,304 to 13,653.
  No aligned pair became staggered. No one-to-one pair, including
  downstream pairs, grew further apart. In the wider bias groups
  336 pairs moved further apart.
- Of 13,000 directed pairs measured at the placement origins, 33 advanced and
  0 moved backward. On the 10 recognized repeat groups
  of non-channel parts or pass switches, 0 aligned neighbours
  lost alignment and 0 changed order. The sample is small.
  These pairs are distinct from the filtered energy opportunities.
  Repeating the direction check at mean visible contacts on the
  placement axes gave 33 pairs moving out of reverse and
  0 newly reversed pairs.
- Shared controls were checked separately. Of the 3,385
  groups of three or more in the editor, 240 narrowed
  and 77 widened in vertical span. Of 7,886
  aligned pairs, 0 lost their level and 0
  changed their horizontal order.

### Generalization and the tails

Held out 284 inputs, keeping paired Gallery and SPICE sources and
identical topology signatures in the same family. Also checked a
stricter subset of 136, removing entire families with either untyped
wiring or degree-sequence overlap with development or quarantine.
Family percentages give each native family equal weight. Intervals
resample whole families 2,000 times and describe this corpus only.

| Profile         | Better / scored | Energy | Crossings | Corners | Wire   | Family energy | 95% interval     | Strict wins / native | Strict energy |
| --------------- | --------------- | ------ | --------- | ------- | ------ | ------------- | ---------------- | -------------------- | ------------- |
| Editor defaults | 220 / 278       | -2.84% | -2.23%    | -3.28%  | -6.77% | -2.87%        | -3.48% to -2.31% | 87 / 126             | -3.19%        |
| Planner seed 1  | 216 / 278       | -3.84% | -3.26%    | -4.14%  | -5.84% | -3.77%        | -4.66% to -3.00% | 86 / 126             | -3.09%        |
| Planner seed 42 | 219 / 278       | -3.85% | -3.25%    | -4.18%  | -5.81% | -3.78%        | -4.69% to -2.98% | 90 / 127             | -3.24%        |

For each source set the first row follows the 50 highest-cost native
drawings in main, and the second selects the highest-cost 50 in each
version separately. These profiles use the editor budgets.

| Set                    | Count     | Energy | Crossings | Corners | Wire   |
| ---------------------- | --------- | ------ | --------- | ------- | ------ |
| All sources, fixed     | 46 better | -3.47% | -3.10%    | -4.60%  | -5.02% |
| All sources, re-ranked | 46 shared | -2.73% | -2.09%    | -3.79%  | -4.69% |
| Gallery, fixed         | 18 better | -1.43% | -1.87%    | -1.62%  | -1.48% |
| Gallery, re-ranked     | 49 shared | -1.37% | +0.54%    | -0.30%  | +1.17% |

In the fixed editor tail across all sources, 35 of
39 families had at least one gain. The family-weighted
change was -3.37%. The 95% paired resampling interval
on this fixed set was -4.98% to -2.10%.
Of these 50 inputs, 41 had fewer crossings or corners.

The Gallery tail still has wide repeated branches and distant returns
that often need a different stage ordering. Reference images inform
the visual comparison only. Only 24 native Gallery inputs carry an
explicit human-made tag.

### Runtime

Measure each planning call on 15 workers on one machine, interleaving
the two orders by input hash. The 50% allowance applies to the sum
over all 2,088 calls, including refusals and fallbacks. It does not
bound the ratio for every input. Times below are seconds per call.

| Profile         | p50         | p95           | p99           | Over +50% | Also over 1 s extra | Over +100% |
| --------------- | ----------- | ------------- | ------------- | --------- | ------------------- | ---------- |
| Editor defaults | 4.40 → 5.48 | 21.56 → 25.91 | 34.06 → 38.69 | 261       | 197                 | 10         |
| Planner seed 1  | 3.67 → 4.79 | 14.80 → 20.51 | 26.29 → 31.15 | 358       | 289                 | 17         |
| Planner seed 42 | 3.63 → 4.69 | 15.67 → 21.80 | 26.96 → 33.08 | 360       | 287                 | 22         |

For the 244 native editor inputs with 41–96 instances and
markers, 240 improved. Aggregate planning time rose
+45.81% with 97 individual cases over +50%.
For the fixed 50 most expensive drawings by baseline energy, time rose
+46.09% and 23 exceeded +50% individually.

### Additional checks

The 808 inputs with equal editor and seed-1 budgets agreed on
status, edit hashes and reviewed scores. 1,092 inputs improved
in all three profiles, 1,387 in at least one. A deterministic
repeat sample of 94 inputs and a Node 24 editor smoke test reproduced
plans, edits, replays and scores.

Isolated the new initial placement by withholding only its entry into
the final selection in a second full seed-1 run. Of 1,089 native
inputs with a proposal, 28 had different final edits.
With the proposal available, energy was lower in 26, higher in one
and equal in one. The extra decrease of 1,535.24 accounted for
2.64% of the overall decrease in native seed-1 energy. These deltas compare two variants of the new
algorithm. They are separate from the comparison with main.
On 16 inputs the final result beats main only when the proposal
is available. Withholding the initial proposal still permits late
placement and spacing. The initial option changed the starting point
for later work. Compared to withholding, it never increased crossings
or corners. Three drawings used more wire. Two saved a crossing or a
corner. The other increased energy by about 0.70, remaining about 99
below main. Repeated and re-rendered all 28 changed selections from
the ablation, including tradeoffs. Verified each edit sequence and
the hash of each resulting drawing before comparing them.

| Native seed 1              | Energy      | Crossings | Corners | Wire      |
| -------------------------- | ----------- | --------- | ------- | --------- |
| Main                       | 1,695,327.3 | 19,766    | 76,662  | 8,954,754 |
| Withhold initial placement | 1,638,744.3 | 19,159    | 73,605  | 8,457,614 |
| Full release               | 1,637,209.1 | 19,158    | 73,592  | 8,457,104 |

Ran additional comparisons outside the 2,088 inputs. The second row
excludes overlaps in topology signature, wiring or degree sequence.
Renamed inputs are permutations of 128 of the synthetic cases.

| Group         | Better / total | Energy | Crossings | Corners | Wire   |
| ------------- | -------------- | ------ | --------- | ------- | ------ |
| CircuitThink  | 39 / 100       | -1.29% | -1.70%    | -1.09%  | -3.33% |
| Strict subset | 34 / 90        | -1.00% | -0.62%    | -1.10%  | -3.36% |
| Synthetic     | 489 / 896      | -2.89% | -2.07%    | -3.57%  | -4.05% |
| Permuted      | 77 / 128       | -3.08% | -2.27%    | -3.69%  | -4.30% |

Read the synthetic layouts again using the control build. The
896 reconstructed pairs included 37 repeated groups
with 28 aligned neighbours. In 18 inputs containing
such a group the final drawing changed. There were 0 lost
alignments, 1 new alignment and 0 reversals of aligned
neighbours. One of 401 signal relations improved.
None regressed. These counts exclude the 128 permutations.

### Intermediate comparison

The release adds retries, the row-order guard and spacing adjustments
to the first joint-placement pilot. Verified identical baseline
plans, edits, replays, budgets and seeds for both rounds. The last
four columns compare the release with that pilot. Both rounds
preserved all four primary drawing metrics for every scored
input against main.

| Profile         | Better than main, pilot | Better than main, release | Lower energy | Higher energy | Crossing delta | Corner delta |
| --------------- | ----------------------- | ------------------------- | ------------ | ------------- | -------------- | ------------ |
| Editor defaults | 1032                    | 1263                      | 696          | 1             | -26            | -163         |
| Planner seed 1  | 961                     | 1231                      | 683          | 2             | -26            | -186         |
| Planner seed 42 | 959                     | 1217                      | 679          | 2             | -30            | -197         |

### Effect of closing space inside inferred groups

An additional paired run compared the release with the same search
before adding the spacing pass. The controls matched exactly. This
pass applies a common translation to every point beyond each cut.
Replayed every changed drawing. Each had lower energy, strictly less
wire and the same crossings and visible corners. Median percentages
below describe only the drawings changed by the spacing pass. With
unchanged device shapes, the void-ratio change measures the change
in the area of the drawing envelope, including routes.

| Profile         | Shorter | Additional wins vs main | Wire saved | Median wire | Median area | Area down >5% | Area up | In validation |
| --------------- | ------- | ----------------------- | ---------- | ----------- | ----------- | ------------- | ------- | ------------- |
| Editor defaults | 541     | 40                      | 241,920    | -3.36%      | -5.56%      | 291           | 0       | 126           |
| Planner seed 1  | 513     | 59                      | 208,500    | -2.89%      | -4.66%      | 243           | 0       | 124           |
| Planner seed 42 | 512     | 60                      | 207,480    | -2.89%      | -4.66%      | 242           | 0       | 122           |

The editor counts by source were 509 in CircuitGenome,
32 in LOADBench, 0 in SPICE and 0 in Gallery.
An annotation or a drafting object makes the drawing ineligible
for this particular pass.

### CPU time by stage

For a separate diagnostic, selected the first 64 development inputs by
SHA-256 of their identifiers. Repeated the editor run and timed the three
additional stages on the worker thread. Verified the plan, edits, replay
and score against the uninstrumented run. All 64 matched. On this sample
the three stages account for 19.15% of the new planner CPU time.
Within that fraction, 2.91% went to initial placement, 95.52% to coupled
branch placement including rerouting and validation, and 1.57% to spacing.
The timing allowance is evaluated on the complete uninstrumented runs.

### Remaining limitations and visual review

The editor's separate energy counter for signal inversions stayed
at 158. The origin-based changes above cannot be interpreted as
corrections of that many scored violations. On the 376 Gallery cases
with a valid original and two native drawings, the number with
energy below the reference rose from 166 to 174. Against the same
50 originals with the largest old gap, the sum of gaps fell by 5.62%.
Only one of those 50 now scored below its reference.

Visually inspected 122 sets of diagrams. Reused an observation only
where the image hashes still matched. The re-ranked Gallery 50
included 29 with dispersed related branches, 22 with hard-to-follow
stage transitions, 15 with distant or obscured returns and eight with
displaced repeated units. Categories overlap. Only one original in
that group has an explicit human-made tag. The re-ranked full set
contains 43 CircuitGenome, six Gallery and one LOADBench drawing.

## Local checks

- `pnpm --filter @icm/auto-layout... --filter @icm/render-svg... build`
- `pnpm test:local packages/auto-layout` passed 2,194 tests in 160 files.
- `pnpm test:local apps/editor/src/features/auto-layout` passed 126 tests in 16 files.
- `AUTO_CANVAS_N2S_PYTHON=<local-python> pnpm test:slow --maxWorkers=3`
  passed 86 tests in 14 files, including the Python bridge.
- Formatting, documentation, vendored engine, generated agent documentation,
  component catalog, type checking, lint, dead code and Git whitespace
  checks passed. Lint reported zero errors and 5,596 warnings.
- Additional unplaced synthetic drawings covered stages, mirrors and
  loaded returns. Of 92 inputs, 24 improved. Of the same 92 with renamed
  devices and nets and reordered inputs, 21 improved. No input regressed on
  the four primary metrics. The two versions always receive identical
  permutations. Layouts need not be identical between permutations.

Local tests used Node 26.7.0 and pnpm 11.16.0. A separate Node 24.24.0
editor check used 12 paired inputs. The local application-bundled Node
24 runtime could not load the native test binding due to macOS signature
validation. GitHub CI runs on Node 24.
