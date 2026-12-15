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
