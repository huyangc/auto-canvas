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
