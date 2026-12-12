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
| v1 Gallery      |       625 |     15 | 610 |     0 | 443 → 442 | 7,300 → 7,298 | 617,122 → 616,802 |
| v1 SPICE        |       462 |     11 | 451 |     0 | 162 → 162 | 4,842 → 4,842 | 372,334 → 372,054 |
| v1 LOADBench    |       101 |      2 |  99 |     0 | 515 → 514 | 4,121 → 4,118 | 437,081 → 437,051 |
| v2 Gallery      |       635 |     19 | 616 |     0 | 758 → 754 | 6,922 → 6,922 | 807,822 → 807,622 |
| v2 SPICE        |       456 |      7 | 449 |     0 | 331 → 331 | 3,921 → 3,921 | 462,420 → 462,260 |
| v2 LOADBench    |       101 |      0 | 101 |     0 | 621 → 621 | 3,774 → 3,774 | 411,440 → 411,440 |

54 of 2,380 comparable engine/input pairs improved across 50 distinct
inputs. The other 2,326 tied. The 54 changed edit sequences all improved.
Six drawings removed one crossing each. Five of those used longer wire
(+20 to +80 units). Overall length fell by 990 and visible corners by 5.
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
- In editable Algorithm B results, branch order and fork constraints still
  precede wiring progress. Empty slots now break progress ties. Python and
  TypeScript agree on all 1,158 inputs with saved candidates. Re-ranking
  those same artifacts isolates selection from time-dependent generation.
  Of 1,115 pairs, 78 had two drafts. Two selected drafts changed, one in
  Gallery and one in LOADBench. Together they connect 67 instead of 51
  terminals, leave 4 instead of 15 connections, and have 4 instead of 3
  crossings. Both new choices passed native verification. On the separate
  ten-stage checkpoint the choice changed from 4 to 10 completed nets of
  33 and from 76 to 52 open connections. It remains incomplete.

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
| Gallery   |      510 |             17 |           134 |
| SPICE     |      419 |              3 |            40 |
| LOADBench |       35 |             66 |             0 |

42 stopped in profile compilation, 24 during engine search, one at native
plan construction and 107 in native verification (89 electrical equivalence
checks). No validation was relaxed or failed output published.

## Verification

- `pnpm test:local packages/auto-layout/test --maxWorkers=4` passed all
  1,790 tests. The suite caught a difference between implicit and explicit
  default search during development. Both now reach local track refinement
  while zero-budget runs skip it.
- `pnpm test:slow` passed 48 tests with 25 skipped by suite configuration.
  The original LTC3452 failure was reproduced before implementation. The
  editor plan now has 11 crossings instead of 12, 58 visible corners instead
  of 60, and length 4,930 instead of 4,890.
- The bridge tests plus the new signal track suite passed 195 tests. All
  22 Python bridge tests passed. The ranking regression failed on the old key.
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

## Additional sensitivity checks

On all 864 CircuitGenome flat topologies at two v2 evaluations (seed 1), 14 improved, 846 tied and 4 were recovered by validated fallback. Across the 860 comparable results, crossings fell from 20,250 to 20,233, including 10 fewer rail crossings. Visible corners stayed at 83,406. Wire length rose by 800 (+0.010%). A separate three-round timing probe found no consistent speedup.

For the timing probe take the 25th, 50th and 75th instance-count
percentiles from the passing inputs in each source plus deadtime. Alternate
both versions on each input. The sums of per-input median planning-thread
CPU times changed by +0.3% (v1) and −0.4% (v2). Wall-clock sums changed
by +5.4% and +2.5% under concurrent load. Do not use those as latency
predictions. An overlapping slow-suite run hit the unchanged 60-second
deadtime timeout. The final run with three workers passed all enabled tests.
