# T277 review

## Maintainer verification

Compared the production diff with `680316cd` following the timing failures
in [the main branch workflow](https://github.com/huyangc/auto-canvas/actions/runs/49977328185).
The additional independent review belongs on the PR at the exact pushed commit.

### Correctness checks

- Retain the first equal-cost path in the heap. Cache foreign occupancy
  for one tree only. A crossing with an owner's own segment costs zero,
  but that segment still blocks a strict bend. A test changes track
  ownership while keeping the grid fixed.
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
  The large cascade keeps a separate 12 s planning assertion. Two
  optional bridge tests also timed out polling for a worker PID on
  both revisions under load. Giving setup 3 s kept all three repeats
  green without changing the one-second abort requirement.

### Validation

The plan's build, type, documentation, formatting, lint, unused-code and
diff checks passed. Layout tests passed 2,184 checks, derived tests 526.
A separate Node 24.22.3 run passed all 270 checks in the affected files.
The default slow suite passed 51 checks. All 33 optional bridge checks also
passed with NetworkX enabled.

Offline differential checks exercised 30,000 weighted routing grids
(including 3,093 interruptions) and 100,000 pin and track changes.
The router matched the baseline paths and cancellation results. The
topology proposals matched in order and coordinates. The 19 stress
inputs used 7.3% less CPU in two runs with reversed order.

### Frozen corpus

Each row compares the same 2,088 inputs with the merged baseline.
Fifteen workers timed the two revisions consecutively on the same thread.
Negative percentages indicate less time. The last column uses the
original frozen set of 50 drawings, including all results in that group.

| Mode | Inputs | Scored | Fallback | Thread CPU | Elapsed sum | Fixed 50 CPU |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Fixed budget, seed 1 | 2088 | 2064 | 19 | -10.61% | -10.16% | -5.42% |
| Editor defaults | 2088 | 2064 | 18 | -10.66% | -9.99% | -4.11% |
| Fixed budget, seed 42 | 2088 | 2063 | 17 | -10.31% | -9.34% | -5.23% |

All plan hashes, diagnostics and applied document hashes matched their
paired baseline. Both evaluators agreed on integrity and every energy
component. Input and edit hashes also matched the saved results from
#278. The corpus includes refusals, which count in time and coverage
but have no score. A separate set of 100 CircuitThink netlists, 896
generated topologies and 128 permutations retained their saved edits
and scores.

The seed 42 run resumed after a missing temporary import. Rebuilding
all 1,326 imported projects reproduced the exact frozen hashes. Kept the
663 completed pairs, then ran the other 1,425 with the same 15-worker
configuration. Checked all 2,088 unique IDs.

Elapsed totals sum planning calls across workers. Host contention,
garbage collection and call order can affect individual measurements.
A time-limited interactive search may complete more work before stopping.
