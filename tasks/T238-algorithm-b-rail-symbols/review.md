# T238 review

## Round 1 — accepted

Reviewed: the uncommitted diff on `task/T238-algorithm-b-rail-symbols` against
`origin/main` (`a98e7fb9`), 2026-12-05. Opus reran the acceptance commands and
the browser check.

Every changed path is in the owned paths. `plan.md` is unchanged.

The diff matches the steps:

- The editor sends `presentation` through the serializer the 8 MiB check
  measures. The server accepts only `"netlist"` and forwards it to the worker.
- The worker applies R165's `netlistPresentation` to a presented copy of the
  project. The first attempt gets half of the Cell's remaining layout budget.
  `browserResult` prepends the R165 edits to the native edits and executes the
  combined transaction against the original browser Document, so the existing
  equivalence and round-trip checks apply to it.
- A refused presented attempt retries the original bytes in the same job and
  adds `AUTO_LAYOUT_NETLIST_PRESENTATION_DROPPED`. That message does not name
  the engine.

Measurement (68 netlist-only Cells): the result is unchanged for every Cell
(56 complete, 12 refused). Ten Cells needed the plain retry, all of them
baseline refusals. The median time ratio is 0.998.

Not a finding: the bridge does not consult R165 ablation (`runRule`). Ablation
is an Algorithm A experiment switch.

Acceptance rerun:

```text
pnpm vitest run apps/editor/src/features/auto-layout apps/server/src/netlist2schematic-jobs.test.ts packages/netlist2schematic-bridge → 0 (213 passed)
pnpm format:check && docs:check && lint && deadcode && typecheck → 0
slow bridge suite with AUTO_CANVAS_N2S_PYTHON → 0 (14 passed)
pnpm --filter @icm/editor build; server build → 0
browser check (lane 2): routes 5, symbols vdd-port + ground, one Undo restores the original
pnpm test:local → 0 (10636 passed, 7 skipped)
```
