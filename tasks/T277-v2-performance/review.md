# T277 review

## Maintainer verification

Compared the production diff with `680316cd` following the timing failures
in [the main branch workflow](https://github.com/huyangc/auto-canvas/actions/runs/49977328185).
The additional independent review belongs on the PR at the exact pushed commit.

### Correctness checks

- Retain the first equal-cost path in the heap. Cache foreign occupancy
  for one tree only. A crossing with an owner's own segment costs zero,
  but that segment still blocks a strict bend. Look up ownership only
  at vertices reached by the search. A test changes track ownership
  while keeping the grid fixed.
- A new corridor has two bends plus nonnegative charges. Skip it only
  when infeasible or unable to beat an already feasible path. A retained
  long lead can simplify, so it still competes. The multi-terminal
  construction and ordering stay unchanged.
- Cache completed scans of one immutable document in one planning call,
  partitioned by the resolver. Compare the source and candidate afresh.
  An interrupted scan is retried. A new test reproduced the redundant
  third scan on the base and now verifies plan and resolver boundaries.
- Physical membership keeps the first matching terminal. Reuse the
  existing immutable net-array lifetime for the body and supply pins.
  Unfrozen documents still use direct reads. Tests exercise live edits,
  duplicate pins, replacement net arrays and alternate logical groups.
- Seventeen individual layout tests had exceeded the previous limits.
  Six more exceeded the default 5 s in a subsequent V2 CI run. Keep
  all six on the pull request path with a 15 s guard and unchanged
  assertions. The large cascade retains a separate 12 s check. Two
  optional bridge tests also timed out polling for a worker PID on
  both revisions under load. Giving setup 3 s kept all three repeats
  green without changing the one-second abort requirement.

### Pull request and daily tests

The seven moved checks used 71.13 and 134.24 seconds of combined test
time on two main-branch runs. Preserve full bilateral symmetry, branch
geometry and ground stubs, repeated analog logic and clock booster
searches, a 12-evaluation history check and a timed eight-stage cascade.
Run those and the existing V2 slow tests at 02:23 Asia/Shanghai or on
manual dispatch. The workflow uses Node 24, a frozen pnpm install, two
workers and read-only repository permissions. The ordinary workflow's
triggers and the local slow-suite requirement are unchanged.

A before/after collection comparison found exactly seven moves, two
new quick checks and no missing tests or overlaps. Comparing the syntax
trees of the 24 original checks in the five split files also verified
the moved fixtures, evaluation counts, assertions and seed values.
On the same planner build, running the five files twice in balanced
order (before, after, after, before) took 40.15 and 41.71 seconds before
the split and 17.99 and 18.75 seconds after it. These local Node 24.22.3
runs used two workers with the Vitest cache disabled. The observed 55%
reduction is specific to those files. End-to-end CI also includes other
tests, installation, static checks and the build.

### Validation

The plan's build, type, documentation, formatting, lint, unused-code and
diff checks passed. All 2,180 ordinary layout checks and 526 derived
checks passed. A separate Node 24.22.3 run passed 296 checks in 14
affected files. The daily selection passed 13 checks in five files
on Node 24 and Node 26. Also tested the daily workflow from an empty
build tree with these changes over main at `96044401`, offline frozen
install and Node 24.22.3. All 13 passed in 107.77 s. All 700 compiled
JavaScript files in the benchmark plus the two worker sources matched
the measured candidate. The lockfile did not change. The install warned
about a missing MCP server executable before compilation. The V2 job
does not use that executable.

All 91 local slow checks passed, including 33
bridge checks with NetworkX. The bridge tests also passed separately.

Offline differential checks exercised 30,000 weighted routing grids
(including 3,093 interruptions) and 100,000 pin and track changes.
The router matched the baseline paths and cancellation results. The
topology proposals matched in order and coordinates. Another 48,000
grids with mixed owner sets, including empty entries, were checked on
both Node 24 and Node 26. All 4,468 interruptions matched as well. The 19 stress
inputs used 5.4% less CPU in two runs with reversed order.

### Frozen corpus

Each row compares the same 2,088 inputs with the merged baseline.
Fifteen workers timed the two revisions consecutively on the same thread.
Negative percentages indicate less time. The last column uses the
original frozen set of 50 drawings, including all results in that group.

| Mode                  | Inputs | Scored | Fallback | Thread CPU | Elapsed sum | Fixed 50 CPU |
| --------------------- | -----: | -----: | -------: | ---------: | ----------: | -----------: |
| Fixed budget, seed 1  |   2088 |   2064 |       19 |     -9.60% |      -9.33% |       -3.08% |
| Editor defaults       |   2088 |   2064 |       18 |     -9.47% |      -9.25% |       -2.41% |
| Fixed budget, seed 42 |   2088 |   2063 |       17 |     -9.60% |      -9.53% |       -2.86% |

All plan hashes, diagnostics and applied document hashes matched their
paired baseline. Both evaluators agreed on integrity and every energy
component. Input and edit hashes also matched the saved results from
#278. The corpus includes refusals, which count in time and coverage
but have no score. A separate set of 100 CircuitThink netlists, 896
generated topologies and 128 permutations retained their saved edits
and scores.

The initial short-route regression was reproduced on an 80 by 80 grid
with 78 remote tracks. A four-edge route took a median 79.84 microseconds
of thread CPU in the first PR revision, versus 20.57 on the base and
20.45 after the fix. The path was identical in all versions. Each median
uses seven rounds of 500 calls after warmup, rotating the version order.
A regression test checks that the router never reads the owner of the
remote track during this short search. It has no clock assertion.

Host sleep affected the first editor run and the five reverse-order
checks for seed 1. Both batches were rerun in full. All non-timing
fields matched the interrupted runs. Measurements use the full reruns.

Reversing the call order on the 29 pairs flagged for a large slowdown
left one seed-42 input above the threshold. Its elapsed times were
155.39 to 213.29 seconds and 116.84 to 139.48 seconds. The CPU changes
went in opposite directions. None of the eight editor pairs remained
above the threshold. These retries do not replace the original pairs.

Elapsed totals sum planning calls across workers. Host contention,
garbage collection and call order can affect individual measurements.
A time-limited interactive search may complete more work before stopping.
