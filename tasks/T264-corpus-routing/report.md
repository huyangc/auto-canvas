# T264 — Corpus-wide routing and recovery

## Scope and comparison

The comparison is against main at `cf9ec49e`. It includes the stage grouping
work in T263. No source, circuit name, device reference, dataset ID or split
selects a layout rule. The default engine and the held-out ceilings are unchanged.

One top document per input, identical bytes on both sides, seed 1,
`defaultLayoutSearch(document)`, first with v1 and then v2. The Gallery run
uses all 661 catalog entries and verifies their SHA-256. The 462 active SPICE
inputs use native import and editor instance displays. These and the 101
LOADBench projects use netlist presentation. The removed inputs and the
30-case LOADBench subset are excluded. There are 2,448 old/new pairs.
This is an engineering comparison on known inputs, not an unseen holdout.

For each plan, reject error diagnostics, replay all edits in one transaction
and run Gate 0 against the corresponding planning input. For netlists that
includes R165. Compare only pairs that passed on both sides, using
`compareEnergyV2` order (topology, structure, routing, space). Count
fallbacks as delivered plans and also report them separately. Crossings
and corners below are the Energy v2 visible metrics. Length is in canvas
units, summed before rounding.

| Engine / inputs | Both pass | Better | Tie | Worse | Crossings |       Corners |            Length |
| --------------- | --------: | -----: | --: | ----: | --------: | ------------: | ----------------: |
| v1 Gallery      |       625 |      8 | 617 |     0 | 443 → 442 | 7,300 → 7,298 | 617,122 → 617,022 |
| v1 SPICE        |       462 |     11 | 451 |     0 | 162 → 162 | 4,842 → 4,842 | 372,334 → 372,054 |
| v1 LOADBench    |       101 |      2 |  99 |     0 | 515 → 514 | 4,121 → 4,118 | 437,081 → 437,051 |
| v2 Gallery      |       635 |     14 | 621 |     0 | 758 → 755 | 6,922 → 6,922 | 807,822 → 807,662 |
| v2 SPICE        |       456 |      7 | 449 |     0 | 331 → 331 | 3,921 → 3,921 | 462,420 → 462,260 |
| v2 LOADBench    |       101 |      0 | 101 |     0 | 621 → 621 | 3,774 → 3,774 | 411,440 → 411,440 |

42 of 2,380 comparable engine/input pairs improved across 40 distinct
inputs. The other 2,338 tied. The 42 changed edit sequences all improved.
Five drawings removed one crossing each. Four of those used longer wire
(+20 to +80 units). Overall length fell by 730 and visible corners by 5.
The magnitude on this mix is modest. No input crossed from passing to
failing, no transaction failed to apply and no run threw or timed out.

v1 had 16 drawing-interface refusals and 20 additional failures under the
stricter v2 Gate 0 audit on both revisions. v2 went from 32 refusals to 26,
including the same 16 unsupported drawings. All six recoveries use the
v1 fallback (7 → 13 fallbacks), not native v2 routing. The remaining
failures kept identical edit sequences. Do not count them as ties.

## What changed

- Search can now try moving the track between two bends without cutting a
  net that contains direct contacts. When two arms approach the same pin,
  sharing the final stretch needs a real junction. An early probe produced
  coincident wires that the ordinary cross-net intersection count missed.
  The pass rejects overlapping same-net segments and implicit taps. Local
  previews screen proposals before replay from the source. Only a strict
  ordered and additive score improvement can replace the incumbent.
- A call-local cache reuses exact route geometry on frozen previews. It is
  scoped to document, resolver and route identity. Parallel corpus times
  include worker contention and are not evidence of an end-user speedup.
- Six SPICE inputs were refused because a v2 fallback compared the final
  drawing with the document before R165 added supply symbols. Replay still
  starts from the original. The reference advances only on an exact
  deterministic presentation prefix.
- Draft ranking puts branch order and fork intrusions before progress.
  Empty slots and stem position break ties after actual connections.
  Prioritizing all fork position metrics in an intermediate experiment
  cost 251 extra open joins on 78 paired drafts. Moving stem distance and
  centering behind progress removed that penalty on the same checkpoints.
  The independent ten-stage checkpoints improve from 4 to 10 completed
  nets of 33 and from 76 to 52 open connections. The draft remains incomplete.
  The final run saved candidates for 1,158 inputs. Of 1,114 paired
  checkpoints, 72 were draft pairs. Re-ranking the same candidates against
  the historical four-field key changed five choices, all delivered drafts.
  Together they had 77 instead of 91 open connections, 18 more connected
  terminals and 5 additional crossings. One accounted for all connectivity
  gains. The other four improved stem geometry at equal progress.

## Algorithm B coverage

Run `scripts/netlist2schematic-corpus.mjs` with each input directory and a
fresh output directory, `--result-policy editable --layout-budget adaptive
--total-seconds 21 --iterations 2000`. Use the project writer
`serializeProject` on SPICE imports before passing them to the file bridge.
A raw in-memory JSON dump omitted built-in component definitions. Repeating
all 462 with the saved form kept every net's terminal membership unchanged.
These are short-budget observations, not production timeouts or a paired
completion-rate claim.

| Source    | Complete | Editable draft | Not delivered |
| --------- | -------: | -------------: | ------------: |
| Gallery   |      508 |             20 |           133 |
| SPICE     |      420 |              2 |            40 |
| LOADBench |       46 |             55 |             0 |

974 complete plans, 77 editable drafts and 173 not delivered.
42 stopped in profile compilation, 24 during engine search, one at native
plan construction and 106 in native verification (91 electrical equivalence
checks). No validation was relaxed or failed output published.

## Verification

- `pnpm test:local packages/auto-layout/test --maxWorkers=4` passed all
  1,792 tests. The suite caught a difference between implicit and explicit
  default search during development. Both now reach local track refinement
  while zero-budget runs skip it.
- `pnpm test:slow` passed 48 tests with 25 skipped by suite configuration.
  The original LTC3452 failure was reproduced before implementation. The
  editor plan now has 11 crossings instead of 12, 58 visible corners instead
  of 60, and length 4,930 instead of 4,890.
- The combined layout and bridge run passed 1,982 tests, including the
  locked drawing and rule ablation regressions. After adjusting the final
  draft key, 190 bridge tests and all 23 Python tests passed. The ranking
  and the generated fork regression failed on the old implementations.
- Package builds, type checking, formatting, Markdown links, lint (warnings
  only) and dead-code checks passed.
- `node scripts/auto-layout-eval-v2.mjs --out tmp/T264-eval` changed just
  the LTC3452 row among 16 drawings and no conversion rows, ignoring timing.
  Only 7 of the 16 conversion rows produced a netlist. On the 52-instance
  stress case v1 crossings fell from 135 to 133 and v2 from 88 to 31.
- `node scripts/auto-layout-recognition.mjs` with both external corpus
  flags covered 864 CircuitGenome flat/hier pairs and 101 LOADBench entries.
  The optional two-evaluation v2 stress comparison on the flat bodies is
  reported separately from the default-budget totals.

Input data, individual results and the reproduction scripts stay local.

## Follow-up to review

The first review reproduced a route crossing a locked rectangle, missing
fork data at checkpoint creation, and a shared ablation gate. Candidate
audits now reject drafting intersections, the Python engine measures fork
geometry before ranking and R181 has its own retained-edit witness. The
complete first comparison was followed by rerunning both planners on the
union of every input with drafting and every input with changed edits
(355 inputs, 710 calls), plus every changed CircuitGenome case (18 calls).
The remaining inputs have no drafting objects and use no ablation. The
new guard preserved the baseline on 12 more drawings. Counts above include
these reruns. Algorithm B was rerun on every input after adjusting its key.

## Additional sensitivity checks

On all 864 CircuitGenome flat topologies at two v2 evaluations (seed 1), 14 improved, 846 tied and 4 were recovered by validated fallback. Across the 860 comparable results, crossings fell from 20,250 to 20,233, including 10 fewer rail crossings. Visible corners stayed at 83,406. Wire length rose by 800 (+0.010%). A separate three-round timing probe found no consistent speedup.

For the timing probe take the 25th, 50th and 75th instance-count
percentiles from the passing inputs in each source plus deadtime. Alternate
both versions on each input. The sums of per-input median planning-thread
CPU times changed by +0.3% (v1) and −0.4% (v2). Wall-clock sums changed
by +5.4% and +2.5% under concurrent load. No timed sample changed in the
review reruns. Do not use those numbers as latency predictions. An overlapping
slow-suite run hit the unchanged 60-second deadtime timeout. The final run
with three workers passed all enabled tests.

## Curve bounds and diagonal obstructions

A second review reproduced two additional edge cases. Construction-line
bounds now include interior quadratic extrema along both axes, with the
existing stroke padding. The shared geometry change also affects consumers
outside auto layout. Diagonal obstacles now use the audit's strict segment
intersection predicate when ranking potential elbow flips.

The two route regressions and the geometry test failed before the fix.
The combined layout, derived and bridge run passed 2,508 tests. The slow
suite passed 48 with 25 skipped. All repository benchmark rows matched
the previous revision apart from timing. Both corpus drawings with curved
construction lines had unchanged v1 and v2 edits and metrics. In Algorithm B
one remained unsupported and the other failed electrical equivalence.

## Route identity and implicit locks

Two further regressions failed before the fix. When two same-net arms
coincide, normalization can delete an untouched styled route. Check the
proposed geometry before normalization and verify all untouched branches,
junctions and proposed paths after replay. The v1 pass also checks the
effective fixed set, including locked groups and constraints.

Rebuilt and reran all 2,448 primary pairs against the frozen baseline and
all 864 stress comparisons after both geometry and route protection fixes.
Each run reproduced all recorded statuses, edit hashes, diagnostics and
quality metrics. The unchanged repository benchmark also passed. All 2,510
layout, derived and bridge tests passed. One concurrent slow run exceeded
the 60-second deadtime limit. After reducing concurrent load, all 48 enabled
slow tests passed with 25 skipped, without changing the limit.

The repeated three-round timing probe changed the CPU sums by −1.8% (v1)
and −0.3% (v2), wall sums by −3.2% and −0.8%. These small and variable
differences do not establish a consistent speedup.

## Large drawing shortlist

The preview cap did not bound the earlier obstacle scans. Each disjoint
test route goes from (x, 0) to (x + 30, 20) via a track at x + 100 on
its own net, with x spaced by 300. Timing only candidate generation against
the previous revision, in milliseconds on this machine, gave the following
single-run results.

| Routes | Before | Bounded |
| -----: | -----: | ------: |
|    100 |    195 |      74 |
|    250 |  1,133 |      69 |
|    500 |  4,474 |      77 |
|  1,000 | 18,523 |      92 |

R181 now limits scans and scoring to four million units. A deterministic
test counts cancellation polls during enumeration. It failed without
the limit. The cap can leave later routes unexplored. These times cover
only shortlist generation. General planning timings above predate this
cap. The combined run passed 2,511 tests, the slow suite passed 48 with
25 skipped and the repository benchmark matched apart from timing.

## Full replay budget

The capped shortlist reproduced all 3,312 corpus results except for timing.
A separate test with two pairs of short doglegs and a crossed elbow
showed that longer shared stubs could use all 12 full replays. Apply the
same crossing, bend and wire length checks to the incremental preview
and to the normalized replay. The test initially left one crossing.
After the fix it cleared the crossing. All 2,512 local module tests and
48 enabled slow tests passed (25 skipped). The repository benchmark
matched the previous revision apart from timing.

## Preview order

The full replay filter reproduced all 3,312 corpus results apart from
timing. Six pairs of short doglegs could still spend all 36 previews.
The six-pair regression failed on the previous revision. Alternating
shared-stub proposals with ranked individual changes fixes both the
two-pair and six-pair cases while preserving both limits. There is no
guarantee of an optimal route within those limits. All 2,513 local tests
across the three modules and 48 enabled slow tests passed, 25 skipped.
The repository benchmark was unchanged apart from timing.

## Endpoint identity

Alternating previews reproduced the 3,312 results above. A separate
shared-stub test found two different junctions at one location. Apply
the existing R87 physical contact check to same-net proposals, including
the snapshot before normalization. The test now keeps the existing tap
and wire intact. The segment-pair guard remains intentional. Routing a
third wire through an existing crossing could turn two simple intersections
into three intersecting pairs at a single point. A regression test protects
against choosing this apparent reduction. The combined suite passed 2,514
tests and all 48 enabled slow tests passed, 25 skipped. The benchmark
matched apart from timing. Three module tests timed out in CI on the
previous revision. The new local run included all three at unchanged limits.

## Current drawing and cancellation

The physical endpoint guard reproduced all 3,312 results apart from
timing. Two further regressions showed that an earlier move could
invalidate a later pair estimate, and a contact scan could ignore
cancellation. Compare segment pairs against the current drawing on
each preview and replay. Contact probes now index instances and
junctions once and poll for cancellation during each branch scan.
The additional count is internal. Five bridge fixture checks caught a
change to the public validation report before this separation.

The combined suite passed 2,516 tests with the original fixtures,
including the tests that exceeded CI time limits on the prior commit.
The slow suite passed 48 tests with 25 skipped. All repository benchmark
metrics matched the prior revision apart from timing.

## Deadline checks and final results

With pair rechecks and indexed probes, all 2,448 main and 864 additional
runs reproduced the reported edit hashes, status, diagnostics and quality.
The planning workload uses no deadline or cancellation signal. The last
change adds stop checks immediately after preview and replay, and between
expensive checks. These are no-ops on that workload. Two tests simulated
expiry during a transaction. Both failed before this change and now pass.
The combined suite passed 2,518 tests and all 48 enabled slow tests passed
with 25 skipped. The repository benchmark matched apart from timing.

After the corpus run and before the final stop checks, another three-round
timing comparison gave +0.4% and −1.9% for v1 and v2 CPU sums respectively,
and +0.4% and −2.0% for wall time. The median per-input CPU ratios were
1.002 and 1.000. The separate 1,000-dogleg shortlist probe took 103 ms
on repeat. The measurements support a faster bounded shortlist on that
workload and no broad speedup claim.

The follow-up also checks cancellation after the initial audit, during
route collection and while assembling shared proposals. Two new tests
initially observed unnecessary work after expiry and now pass. All 2,520
module tests passed. The full slow suite passed 48 with 25 skipped and
repository benchmark results matched apart from timing.

## Presentation budget

The cancellation changes reproduced all 3,312 engine observations.
The v1 track pass now accounts for edits that R165 will prepend to
the result. The integration test observed a nine-edit prefix. An
exact-limit test checks that an optional change cannot displace that
presentation. Contact checks also poll for cancellation within long
routes. All three tests failed before the change. The combined suite
passed 2,523 tests and the slow suite passed 48 with 25 skipped.
The repository benchmark matched the preceding revision apart from timing.

## Reuse the winning transaction

All 3,312 results on the presentation-budget revision matched apart
from timing. A simulated deadline inside the first Gate 0 check still
allowed a second check to start. Poll between validations. R181 now
returns its validated snapshot alongside the accepted edits. Reuse that
snapshot for v1 metrics instead of replaying the edits again. Two new
regressions failed before this change. The combined suite passed 2,525
tests and the slow suite passed 48 with 25 skipped. The repository
benchmark matched the preceding revision apart from timing.
