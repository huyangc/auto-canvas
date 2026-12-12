# T264 — Whole-corpus routing validation and signal track improvement

- Branch: `codex/T263-stage-axes` (follow-up to PR #262, new checkout)
- Base: main at `cf9ec49e`, previous PR head `f2244b69`
- Status: approved
- Plan review: checked R1, R10, R96, R175, routing ADR and the editor replay

## Goal

Improve the delivered wires across the available drawing and netlist datasets.
Resolve the existing editor-default crossing failure without special cases.
Check the previous stage placement changes and this pass together against main.

## Context

The editor replay of the held-out circuit has 12 crossings against 11 allowed.
A crossed signal has a coincident pin pair. R175 correctly skips tree rebuilds
for such nets. Moving only bends of a branch can leave the entire terminal
and junction graph untouched. Independent endpoint and connectivity checks
remain necessary on the actual transaction.

## Scope

- packages/auto-layout/src/{auto-layout,signal-tracks,track-candidates,shared-track}.ts
- packages/auto-layout/src/v2/plan-v2.ts
- packages/auto-layout/test/signal-tracks*.ts
- docs/specs/auto-layout.md and tasks/T264-corpus-routing/
- No changes to the default engine, dependencies, existing test ceilings,
  data files, persisted formats or charged model services.
- packages/netlist2schematic-bridge/{python/drafts.py,python/tests/test_drafts.py,src/drafts.ts,test/drafts.test.ts}
  and accompanying draft selection documentation. Preserve hard structural
  priorities; move empty slots behind connectivity in both selection keys.
  Validate both test suites and score frozen editable candidate pairs.
- When two signal branches meet a pin, also test sharing the last segment
  via an explicit junction. Reject overlap and implicit same-net taps.

- Profiling and corpus follow-up: packages/auto-layout/src/{planning-reuse,
  route,local-reroute,routing-audit,net-label-seat}.ts and related tests.
  Share resolved paths on immutable previews during a single call. Reject
  infeasible local edits before full replay. Investigate label ownership
  regressions on drawings without relaxing Gate 0 or editing inputs.

- packages/auto-layout/test/netlist-presentation.test.ts and v2/plan-v2.ts.
  Six active netlists failed v2 fallback by comparing a presented transaction
  with the unpresented source. Require the exact deterministic R165 prefix
  before using its post-presentation document for fallback Gate 0.

- Review follow-up: reject drafting conflicts in signal-tracks.ts, measure
  fork domains in Python checkpoint creation and test the resulting rank.
  Keep intrusions before progress and stem geometry after progress.
  Separate the R181 witness in auto-layout.ts, rule-trace.ts and search.test.ts.
  Recheck the input classes affected by these decisions and rerun Algorithm B.

- Geometry follow-up: fix construction-line bounds at their shared source
  in packages/derived/src/drafting-geometry.ts and its test. The endpoint
  bounds miss curved ink in routing audits. Use the same proper-crossing
  predicate for diagonal obstructions in track-candidates.ts as in
  routing-audit.ts. Recheck all affected inputs and the derived suite.

- Preserve untouched routes before and after normalization in signal-tracks.ts
  and shared-track.ts. Use the effective fixed layout set for the v1 gate.
  Cover both protections in the existing search and signal track tests.

- Performance follow-up: limit the total segment comparisons in the local
  track shortlist before the preview cap. Check deterministic truncation
  and profile disjoint doglegs at four scales.

- Check preview crossings and wire length before full source replay, retaining
  the full audit. Cover competition between shared stubs and elbow flips.

- Use the R87 physical endpoint check for same-net taps in shared-track.ts
  and routing-audit.ts. Test coincident junctions. Retain and test the
  pair-count guard against flipping an elbow into a multiway crossing.

- Recheck intersecting segment pairs in the local and final audits against
  each new incumbent. Index endpoint lookups and poll cancellation during
  same-net contact probes in shared-track.ts and planning-reuse.ts.

- Account for R165 edits when checking R181 transaction capacity in v1.
  Poll for cancellation while scanning long same-net paths. Test the
  presentation prefix and the exact admission boundary.

## Steps

1. Freeze inputs and measure both engines on every Gallery project, active
   SPICE input and LOADBench project. Count refusals and failures explicitly.
   Use the recognition suite separately on the CircuitGenome pairs.
   As an additional stress test compare both v2 builds on all 864 flat
   topologies at seed 1 and two evaluations. Keep this separate from the
   three-source comparison at the editor budget.
2. Reproduce the existing failure. Add independent geometric regression cases.
   Evaluate bounded grid tracks for orthogonal signals without cutting nets,
   moving pins or rebuilding contacts. Verify edits, safety, labels, wiring and
   readability before accepting a strict improvement. Preserve quick mode.
3. Re-run the full paired comparison. Inspect improvements and all regressions
   by domain, status, fallback, crossing count, bends, length and score.
4. Record outcomes, limitations and reproduction steps. Keep private inputs
   and individual results local. Revalidate PR #262 and independent review.

Use the validated R181 snapshot for v1 metrics without another source replay.
Poll before each full Gate 0 check. Verify expiry inside the first validation
and snapshot identity, then compare the complete corpus again.

## Acceptance

```sh
pnpm --filter @icm/auto-layout... --filter @icm/render-svg... build
pnpm test:local packages/auto-layout/test --maxWorkers=4
pnpm test:local packages/netlist2schematic-bridge/test
PYTHONPATH=packages/netlist2schematic-bridge/python:engines/netlist2schematic python3 -B -m unittest discover -s packages/netlist2schematic-bridge/python/tests
pnpm test:slow
pnpm typecheck
pnpm lint
pnpm deadcode
pnpm format:check
pnpm docs:check
node scripts/auto-layout-eval-v2.mjs --out tmp/T264-eval
```

Require a green held-out suite with the unchanged ceiling and no safety
regressions. Publish per-source paired counts, including unchanged inputs.
