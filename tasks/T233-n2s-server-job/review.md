# T233 review

## Round 1 — accepted

Reviewed: the working tree on `task/T233-n2s-server-job` against `main` at
`bea8332d` (codex gpt-6.2-astra round 1), after the round ended; acceptance rerun by
Opus.

| #   | Severity | Where                                       | Finding                                                                                                                          | Expected fix                                          |
| --- | -------- | ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| 1   | note     | `apps/server/src/standalone-accounts.ts:85` | In accounts mode, job reads under `/api/netlist2schematic/jobs/` require the `X-Canvas-Account` binding, as private Projects do. | None here; T234's editor client must send the header. |
| 2   | note     | `apps/server/src/app.ts`                    | `createApp` builds one job manager per app in every mode. Without `AUTO_CANVAS_N2S_PYTHON` it starts no timer and no probe.      | None.                                                 |

Checked against the plan:

- The manager follows upstream: one job runs at a time, at most four are
  unfinished, the lease is 8 s and the total budget is 300 s, counted from
  when the job is dequeued.
- Planned additions are present: per-owner 404s and a limit of two per
  owner, SIGTERM to the process group and SIGKILL after 10 s, a hard
  deadline of 330 s, and pruning to the newest 200 directories.
- `browserResult` runs every upstream check. It combines `plan.edits`, the
  draft joins and the marker-seat edits in the same order as T232's apply.
- The worker child shares the budget as upstream does. A refused Document
  carries `NETLIST2SCHEMATIC_REFUSED`, and the other Documents still return.
- Shutdown awaits `jobs.close()` before the pool ends.

Acceptance rerun (logs in the lead's scratchpad):

```text
pnpm --filter "@icm/netlist2schematic-bridge..." build && pnpm --filter @icm/server build → 0
pnpm vitest run packages/netlist2schematic-bridge apps/server/src/netlist2schematic-jobs.test.ts → 0 (94 tests)
AUTO_CANVAS_TEST_DATABASE_URL=postgresql:///auto_canvas_test_2 pnpm vitest run apps/server → 0 (515 tests)
AUTO_CANVAS_N2S_PYTHON=<venv> pnpm vitest run --mode slow --project slow packages/netlist2schematic-bridge/test → 0 (12 tests)
AUTO_CANVAS_N2S_PYTHON=<venv> pnpm engines:n2s:test → 0 (engine 2714, the 2 known failures; bridge Python 21 OK)
pnpm engines:vendor:check → 0
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck → 0
AUTO_CANVAS_TEST_DATABASE_URL=postgresql:///auto_canvas_test_2 pnpm test:local → 0 (10585 passed, 7 skipped)
```

Live run by the lead (built accounts server on 127.0.0.1:4321, temporary
schema in `auto_canvas_test_2`, the RC fixture):

- **Real job:** succeeded in 2.2 s with 17 edits. Applying them with
  `executeTransaction` keeps the electrical graph equal.
- **DELETE during the engine step:** cancelled in 93 ms, and the worker and
  Python process groups exited.
- **Lease (a 32-Document job, polling stopped):** cancelled at 8.5 s with the
  lease message, and both groups exited.
- **Without `AUTO_CANVAS_N2S_PYTHON`:** health, submit, poll and cancel
  answer 503 `netlist2schematic-unavailable`, and `/api/health` answers 200.
