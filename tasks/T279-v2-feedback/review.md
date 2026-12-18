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

## Changes since the initial review

- Compare an already prepared joint placement with a straight incumbent
  as well. A shorter drawing can still win after the ordinary search
  removes the last corner. Require signal direction at both ends when
  following a matched pair to its receiver. A tied control and channel
  can represent a return. Both review findings have regression tests.
- After #282, reuse its routing and early exit rules. For smaller guides
  keep the raw starting point and also try a distinct, lower-cost
  projection with compatible supplies. The ordinary winner remains
  available throughout.
- A visual check caught a split tapped resistor pair with identical wire,
  corner and crossing counts. The old evaluator even preferred the split
  drawing. Protect the ordered contacts of a series pair, like passives
  on a tap, parallel loads and facing complementary output drains. Check
  these relations after emission as well. The energy formula is unchanged.
- The RC replay check then caught a false positive. Each amplifier
  stage has an input resistor, a series RC return and an output shunt.
  The return touches the other arms at the amplifier terminals. An
  already aligned pair or a sensed divider tied to a rail still gets
  span protection. A staggered external arm need not follow the first
  or last element of a separate return. Identify a local return using
  both signal roles on the same unambiguous block. Let it unfold in
  an initial guide and recheck its internal link against the verified
  layout. Added tests for single, distinct and shared owners without
  changing the projection, replay or wire limits.
  On the synthetic two-stage check this reduces visible corners from
  ten to nine and wire length from 1,360 to 1,110, with no crossings.
  The two amplifiers are no longer level. More consistent expression
  of repeated stages remains a visual limitation.

## Release verification

We used main at `f589f1fa` after #282 as the control. Main at `5ca52702`
incorporates the Node 26 CI and server updates in #286. We verified the
rebased package and tests against the measurement build. The runtime
check covers compiled JavaScript and both editor worker sources.

The frozen corpus has 661 Gallery, 462 SPICE, 864 CircuitGenome and
101 LOADBench inputs. Both sides use the same bytes, evaluation budget,
seed and presentation. We ran Algorithm A through the actual editor
worker handler with its default budget. Both planner runs used the
T274 per-input evaluation counts. The three profiles reuse the same inputs.
We recompiled all input topologies after the RC change. Thirteen
inputs had a potential multi-element feedback bridge, and eight
also had a block touching both ends. For all thirteen we replayed
both the actual programs and each of the initial-placement ablations.
We also reran all 2,088 inputs with the revised source on every release
profile and rechecked the exact edit, plan, document and energy hashes.
The revised recognition did not change a corpus result.

We compared totals on native V2 drawings. Lower is better. Cases
with the same result stay in the denominator. The last two columns
include all 2,088 planning calls per side, including refusals and fallbacks.

| Profile | Better of native | Refused | Fallback | Energy | Crossings | Corners |   Wire | Elapsed |     CPU |
| ------- | ---------------: | ------: | -------: | -----: | --------: | ------: | -----: | ------: | ------: |
| Editor  |    1,255 / 2,046 |      24 |       18 | -2.86% |    -2.39% |  -3.41% | -6.09% | +24.35% | +23.70% |
| Seed 1  |    1,217 / 2,045 |      24 |       19 | -3.16% |    -2.83% |  -3.68% | -5.50% | +29.33% | +29.77% |
| Seed 42 |    1,211 / 2,046 |      25 |       17 | -3.25% |    -2.87% |  -3.69% | -5.46% | +30.38% | +30.96% |

No new refusal, fallback or replay failure. No individual increase
in energy, crossings, visible corners or wire length against main.
We independently evaluated the emitted geometry and compared each
input and output transaction. For the editor comparison the absolute
counts on the native drawings were as follows.

| Measure         |      Main |      T279 | Drawings improved | Worse |
| --------------- | --------: | --------: | ----------------: | ----: |
| Crossings       |    18,564 |    18,121 |               190 |     0 |
| Visible corners |    73,769 |    71,253 |               555 |     0 |
| Wire length     | 9,112,894 | 8,557,584 |             1,239 |     0 |

### Unseen structures and the lowest-scoring drawings

Keep the fingerprint split grouped by transitive source pairs, as
recorded in the plan. For the stricter sample also remove drawings
sharing a wiring or degree signature with other folds. All 284 held-out
inputs were attempted. The table reports native results only. Select
the 50 hardest drawings with the control before comparing them. The
last two rows also rank each side separately and can contain different
drawings.

| Editor unless specified | Native | Better | Energy | Crossings | Corners |   Wire |
| ----------------------- | -----: | -----: | -----: | --------: | ------: | -----: |
| Editor holdout          |    274 |    220 | -2.79% |    -2.19% |  -3.18% | -6.97% |
| Editor stricter sample  |    126 |     88 | -2.97% |    -2.92% |  -3.92% | -7.98% |
| Seed 1 holdout          |    274 |    215 | -3.88% |    -3.38% |  -4.18% | -6.14% |
| Seed 1 stricter sample  |    126 |     86 | -3.22% |    -4.06% |  -3.93% | -6.88% |
| Seed 42 holdout         |    275 |    218 | -4.02% |    -3.39% |  -4.24% | -6.12% |
| Seed 42 stricter sample |    127 |     90 | -3.73% |    -4.17% |  -4.20% | -6.73% |
| Full corpus fixed       |     50 |     46 | -3.46% |    -2.87% |  -4.58% | -5.14% |
| Gallery fixed           |     50 |     17 | -1.77% |    -2.94% |  -2.64% | -1.84% |
| Full corpus re-ranked   |     50 |      — | -2.88% |    -2.24% |  -3.86% | -4.89% |
| Gallery re-ranked       |     50 |      — | -1.68% |    -1.07% |  -1.56% | +0.42% |

Among the original 50 hardest editor results, 41 have fewer
crossings or corners and 5 additional results improve wire length
alone. Giving each source family equal weight across native editor
results changes mean energy by -2.88%.

Among the 50 hardest native results within the holdout, 48
improve and 37 have fewer crossings or corners. The energy
change is -3.51% at fixed membership and
-3.42% with separate ranking.

### Functional relationships

Independent extraction worked on 2,026 of the 2,046 native
editor drawings. Of 1,313 drawings with a feedback
component, 804 improve a local return. None make a measured
return worse. No loss of a level in the monitored matched or receiver pairs.

Count contacts separately. The tapped signal subset overlaps the
broader tapped set. These counts include relationships outside the
narrower production checks.

| Contact pairs        | Total | Aligned on main | Aligned on T279 | Lost | Closer | Wider |
| -------------------- | ----: | --------------: | --------------: | ---: | -----: | ----: |
| Direct series        |  1037 |             108 |             144 |    0 |    288 |     0 |
| Parallel             |   282 |              47 |              49 |    0 |     65 |     0 |
| Tapped               |  1016 |              83 |              91 |    0 |    277 |     0 |
| Tapped signal subset |   170 |              33 |              39 |    0 |     43 |     0 |
| Clamp                |   150 |              13 |              17 |    0 |     18 |     0 |

Before the final group checks, 4 tapped pairs lost alignment
and 78 moved farther apart. The revised search avoids these losses.
In a separate survey of 1,609 complementary drain pairs, 5 gain alignment
and none lose it. The transverse offset still grows on 20 already
misaligned pairs. The guard preserves established columns. It does
not repair every split column.

### Reading the actual circuits

A second visual check used 36 different development families with
both the main and revised editor drawings. It included closer crossings,
changes to the balance of a common tail, better grouping and controls.
We hid the version, randomized left and right and obtained two judgments
per pair. Both readers preferred this revision on 15 pairs and main on
two. On six pairs one reader preferred an option and the other saw a
tie. Both saw a tie on 13 pairs. Counting the single preferences gives
20 for the revision and three for main. This stratified sample cannot
estimate the preference rate for the corpus.

Short connected RC runs and direct shared controls were easier to
follow. A crossing close to a junction could be mistaken for a tap.
In a separate diagnostic we also re-scored the same 2,046 native
editor pairs with an experimental functional evaluator. It prefers
the revision on 1,244 drawings and prefers main on 11. On seven of
those 11, a crossing moved closer to a junction. No extra split
sensed divider was found. The experimental score includes a penalty
for an off-centre tail. Its sum increased by 1.16%, all on drawings
that already had a nonzero offset. The new evaluator is outside
this PR. These readings show what the current score can miss.

### Repeated units

We measured how often pairs share a level. These measurements help
describe the drawing. On a physical signal, count two devices of the same
class, polarity and symbol with separate drains and a shared control
or source. Exclude switches and self-ties. For blocks with one output,
count matches of one symbol connected directly or through passives or
sharing a signal input. Matching levels can be helpful, but an intentional
offset is also possible.

| Correspondence        | Drawings | Pairs | Same level before | After | Gained | Lost |
| --------------------- | -------: | ----: | ----------------: | ----: | -----: | ---: |
| Common controls       |     1073 |  3142 |              2040 |  2100 |     60 |    0 |
| Common sources        |      417 |   681 |               565 |   568 |      3 |    0 |
| Related load contacts |       56 |   104 |                98 |    98 |      0 |    0 |
| Related block outputs |       46 |   109 |                55 |    55 |      0 |    0 |

### Contribution of the initial placements

For seed 1, we removed both initial branch placements while retaining
joint search and spacing. Enabling the initial placements again changes
36 results out of 2,045 native drawings. Energy improves in
32 and increases in 3 relative to that ablation. The net
reduction is 1 crossing, 20 visible corners and
1,050 units of wire. Most gains come from later joint placement.

The second start alone changes 15 drawings compared with the
raw start alone. Of those, 10 have lower and 2 have higher energy.
The projected start saved eight corners and 580 units of wire overall.
The crossing count stayed the same.

### Checks beyond the corpus

| Supplemental inputs | Better of total | Energy | Crossings | Corners |   Wire |
| ------------------- | --------------: | -----: | --------: | ------: | -----: |
| CircuitThink        |        38 / 100 | -0.90% |    -1.14% |  -0.75% | -3.04% |
| Generated           |       475 / 896 | -2.42% |    -1.59% |  -3.00% | -3.81% |
| Permuted            |        77 / 128 | -3.67% |    -3.03% |  -4.18% | -4.43% |

The 128 permutations test order sensitivity and reuse the corresponding
generated topologies. On a separate set of 92 small synthesized stages
and returns, 25 improve. With renaming and reordering, 21 improve.
Changing input order can change the drawing.

Two readers independently compared each of 36 randomized pairs on
distinct reserved families before and after the final group checks.
There were 12 preferences for the revision, 13 for the prior version,
eight ties and three conflicts. A preference and a tie count as one
preference. These model judgments show a tradeoff and give little
evidence of an overall visual preference for either revision.

The editor comparison includes 628 native Gallery drawings. Some
reference drawings use free line ends as visual cues. Both the control
and T279 omit the one-ended route anchors on 337 of these drawings.
In two drawings, free circles previously on a stroke appear separated
from it. These counts match main. Checks
on electrical terminal sets alone cannot detect such changes.

All 808 editor and seed-1 calls with the same budget
agree on edits, status and measured result. Across all three profiles,
1,087 improve in each and 1,376 improve in at least one.
Reversing the order on another 94 editor pairs reproduces the hashes,
plans and scores.

### Timing and previous revisions

Each measurement compares paired runs on the same host, alternating
which build starts first. Use aggregate planning time for the 50%
allowance. Individual calls can exceed it. Elapsed times include
contention among workers. CPU figures are for the executing thread.

These are the times of the last paired run of each release profile.
An earlier experiment included a host pause that affected 29 seed-42
pairs. Repeating both sides with identical non-timing fields changed
that earlier elapsed comparison from +57.38% to +29.01%, close to
its +28.98% CPU change. The earlier timings are separate from the
release measurements.

| Profile | Elapsed | P95 change | Over 50% | Over 50% and 1s extra |     CPU |
| ------- | ------: | ---------: | -------: | --------------------: | ------: |
| Editor  | +24.35% |    +27.79% |      277 |                   271 | +23.70% |
| Seed 1  | +29.33% |    +33.82% |      358 |                   354 | +29.77% |
| Seed 42 | +30.38% |    +34.01% |      374 |                   363 | +30.96% |

A separate direct editor comparison to `133aada5` changes aggregate
elapsed time by +33.50% and CPU by +34.37% over 2,088 inputs.
All candidate edit and replay hashes agree with the main comparison.
Of those paired elapsed times, 856 exceed the individual 50% mark.

We also kept the 50 highest-energy inputs from that early revision
fixed. Energy improved on 49 of them. Their combined energy fell by
11.22%, crossings by 7.49%, visible corners by 15.14% and wire length by
9.62%. This group took 67.75% longer and consumed 67.92% more CPU.
The full corpus meets the time allowance. This subset exceeds it.

Relative to the first reviewed PR head at `8d00ff23`,
242 editor outputs differ. Energy decreases for 82
and increases for 150. Net differences in crossings,
corners and wire are +34.0, +191.0, +7,370.0.

Relative to the build just before the final group checks,
226 editor outputs differ. Energy decreases for 71
and increases for 149. Net differences in crossings,
corners and wire are +34.0, +194.0, +7,920.0.

### Build and regression checks

On Node 26.7.0 and pnpm 11.16.0, the release worktree built and the
following checks exited with status 0. We selected the local bridge Python
interpreter with `AUTO_CANVAS_N2S_PYTHON` for the slow tests.

```sh
pnpm --version
pnpm test:local packages/auto-layout --maxWorkers=2
pnpm test:local apps/editor/src/features/auto-layout --maxWorkers=2
pnpm test:slow --maxWorkers=3
pnpm --filter @icm/auto-layout... --filter @icm/render-svg... build
pnpm format:check
pnpm docs:check
pnpm engines:vendor:check
pnpm agent-docs:generated:check
pnpm components:check
pnpm typecheck
pnpm lint
pnpm deadcode
git diff --check
```

The layout package passed 2,208 tests in 162 files. The editor feature
passed 126 tests in 16 files. The slow selection passed all 94 tests in
16 files. During earlier parallel runs, three ordinary tests and one
slow test timed out on a loaded host. All passed at their original
limits after reducing concurrent benchmark work. The two actual RC
assertion failures are addressed above. Lint reported 5,598 warnings
and no errors. The production dependency scan also reported two tag hints.
