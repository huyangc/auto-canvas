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

## Round 2 — changes-requested (codex PR review 1 on PR #219, head ce685405)

Raw review:
<https://github.com/huyangc/auto-canvas/pull/219#issuecomment-7418838645>.
The lead checked each finding against the code; all three hold.

Owned paths added for this round (a lead decision, recorded here instead of
in plan.md):

- `packages/netlist2schematic-bridge/src/run.ts` (an optional spawn hook in
  `runBounded` and its callers only; no layout behaviour change);
- `scripts/dev.sh`;
- the `server:dev` script line in the root `package.json`.

| #   | Severity      | Where                                                                                                                                   | Finding                                                                                                                                                                                                                                                                                                                                                                                  | Expected fix                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| --- | ------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | must-fix (P1) | `packages/netlist2schematic-bridge/src/web-job.ts:103-112`, `apps/server/src/netlist2schematic-jobs.ts` (`submit`, `prune`, body limit) | Job storage is bounded only by directory count. Passing `project` + `bytes` makes the bridge write `private/source.icproj.json` and `private/supplied-project.json` per Document (`run.ts:389-396`), on top of the snapshot and the output project. A 32 MiB, 32-Document job can leave gigabytes, and pruning runs only after a new request was written, so a full disk blocks cleanup. | **(a)** `web-job.ts` calls `layoutDocument({projectPath: <job>/source.icproj.json, documentId, …})` without `project`/`bytes`, so the bridge copies nothing per Document. Reuse the bytes read once for `browserResult`. Keep the result and the checks identical; prove it with the existing web-result test and the slow test. **(b)** Lower the request body limit to 8 MiB (four times the 2 MiB stored-Project limit) and document it. **(c)** Add a byte budget: `AUTO_CANVAS_N2S_JOBS_MAX_BYTES`, default 2 GiB. Before writing a new request, `submit` (made async) measures the job root, deletes the oldest **finished** job directories until the root plus an estimate for the new job (request bytes × (2 × documents + 2)) fits, and otherwise answers 507 `{error: "storage-full"}`. Never delete the active or a queued job's directory. Keep the 200-directory limit too. **(d)** Tests: a fake root over budget is pruned oldest-finished-first before admission; a root that cannot fit answers 507 and writes nothing; active and queued directories survive. |
| 2   | must-fix (P2) | `apps/server/src/netlist2schematic-jobs.ts:146-150`, `packages/netlist2schematic-bridge/src/run.ts:99-158`                              | Escalating to SIGKILL kills only the worker's own process group. Bridge subprocesses run in their own groups (`runBounded`, `detached`), so an unresponsive worker (for example one blocked in synchronous verification) leaves Python running while the slot is freed.                                                                                                                  | Give `runBounded` an optional `onSpawn(pid)` (and `onExit(pid)`) hook, threaded through `layoutDocument` as an optional option. `web-job.ts` records live subprocess group ids in `<job>/process-groups.json`, written atomically. On escalation (and on the hard deadline), the manager SIGKILLs the worker group **and** every group listed there, ignoring ESRCH. The next job starts only after the worker has exited. Test with a fake worker that lists a real detached `sleep` group, never answers SIGTERM, and must leave no live `sleep` after escalation. Windows keeps its `taskkill /T` path.                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 3   | must-fix (P2) | `scripts/dev.sh:11`, root `package.json` `server:dev`                                                                                   | `pnpm dev` and `pnpm server:dev` build only `@icm/server...`, which excludes the bridge, so an enabled dev server answers 503 on a fresh checkout.                                                                                                                                                                                                                                       | Build `@icm/netlist2schematic-bridge...` in both (always; the bridge build is small). The `pnpm start` path already runs `pnpm build`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

Acceptance for this round: the plan's commands, plus a rerun of the live
harness (the lead keeps it in the scratchpad) by the lead.

Lead decision during round 2: `scripts/launcher.test.mjs` is added to the
owned paths only to update the `pnpm dev` build-log expectation (around line 442) so it expects the server **and** bridge builds that finding 3 requires.
No other change to that file.

### Round 2 — accepted

Reviewed the round-2 diff. All three findings are fixed as specified:

- **Storage:**
  - the worker now passes `projectPath` (no per-Document copies);
  - the body limit is 8 MiB;
  - admission is serialized and keeps a byte budget that reserves room for
    active and queued jobs, deletes only finished directories oldest first,
    and answers 507 `storage-full` when the job still does not fit.
- **Process groups:** every bridge subprocess goes through `runBounded`
  (the only spawn site). The worker records live groups in
  `process-groups.json`, and escalation SIGKILLs them with the worker.
- **Dev builds:** `pnpm dev` and `server:dev` build the bridge, and the
  launcher test expectation was updated.

The slow-test edits add assertions (no source copies, an empty group list,
the recorded group equals the live engine group); none was weakened.

Acceptance rerun by the lead: build, focused 97, server 518, slow 12, engine
2714 (the 2 known failures) and bridge Python 21, vendor, static checks, and
`test:local` 10588 passed. All exited 0. The live harness repeated the round-1
results (RC 17 edits in 2.2 s, DELETE 93 ms, lease 8.5 s, groups gone, 503
without Python).
