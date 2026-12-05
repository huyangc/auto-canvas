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

## Round 2 — changes requested (codex PR review on `081acbad`)

The codex PR review of PR #224 reproduced two regressions with the real worker.
Both must be fixed. Full text:
https://github.com/huyangc/auto-canvas/pull/224#issuecomment-7437518997

1. **Must-fix: the plain budget shrinks in many-Cell jobs.**
   - Path: `packages/netlist2schematic-bridge/src/web-job.ts`, the `attempt()` budget.
   - What is wrong: in a 25-Cell job, the imported `native-rc-filters` Cell completed
     without presentation but was refused with it. The presented attempt had too
     little time to finish, and its start-up cut the plain retry from 10.79 s to
     10.38 s, which was too little.
   - Done looks like: the presented attempt never makes a Cell that completes
     without presentation fail. Skip the presented attempt when the Cell's layout
     budget is too short to afford it. Derive the threshold from measurement and
     record it in the report. When the attempt is skipped, add
     `AUTO_LAYOUT_NETLIST_PRESENTATION_DROPPED` with a message that says there was
     not enough time. The message must not name the engine.
   - Rerun the reviewer's case: a 25-Cell job of the imported RC fixture, with and
     without presentation. Also rerun the step 3 measurement on the 68 Cells
     (`tmp/measure/`). Report both. No Cell may go from complete to refused.
2. **Must-fix: the presented project copy is outside the disk reservation.**
   - Paths: `web-job.ts` and `apps/server/src/netlist2schematic-jobs.ts` (the reservation).
   - What is wrong: the worker keeps a presented copy of the full project for each
     Cell with rail edits. The server's reservation covers one layout attempt per
     Cell. A ~1.1 MiB request used 26.5 MiB against a 23.5 MiB reservation.
   - Done looks like: the worker deletes each presented copy, and the refused
     presented attempt's staged outputs that are no longer needed, as soon as the
     attempt ends. When `presentation` is set, the server's reservation also
     includes the peak extra copy. Update `docs/specs/server.md` (the reservation
     formula) and add a test for the reservation.

Round 1 is committed (`081acbad`). Work on top of it and commit nothing.
Acceptance is unchanged from `plan.md`, plus the two reruns above.

### Round 2 verdict — accepted

Both findings are fixed:

- Cells under a 24 s layout budget skip the presented attempt and carry the time warning. The reviewer's 25-Cell RC job now completes 25/25 in both modes. The 68-Cell rerun is unchanged (56 complete, 12 refused, median ratio 0.995).
- The server computes `presentationBytes` (3x the request); a client value is dropped by `validateRequest`. The reservation adds it once per job. The worker refuses a larger copy and takes the plain path, and it deletes each presented copy and any refused presented output.

Known limit: on a Cell with a long budget, a presented attempt that times out still leaves the plain retry only the remaining half. No measured Cell went from complete to refused.

Acceptance rerun: focused 214 passed; static checks 0; slow bridge suite 16 passed; editor and server builds 0; browser check (5 routes, vdd-port + ground, one Undo restores the original); pnpm test:local 10637 passed, 7 skipped.
