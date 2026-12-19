# T282 review

## Scope

The reference is main at `6b429bada81108ef33bfcd04b238ecf1ca829c3f`.
I compared the final source and compiled output with the paired run.
The V2 planner derives tracks from the initial placement of physical
signal contacts. Trials project them onto the routed winner, carry
aligned stacks and matched rows, and compare actual emitted drawings.
Supply trials stay within the physical tree. All four starts share a
single comparison for the added phase. V1, the public options, scoring,
fixed-device routing and the editor are unchanged.

## Rejected trials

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

## Paired measurements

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

## Readability checks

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

## Timing and verification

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
