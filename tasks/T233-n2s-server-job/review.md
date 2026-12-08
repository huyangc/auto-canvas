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

## Round 3 — changes-requested (codex PR review 2 on PR #219, head f0300976)

Raw review:
<https://github.com/huyangc/auto-canvas/pull/219#issuecomment-7419241233>.
The lead checked each finding; all four hold. This is the task's last round
under the three-round limit, so keep every fix minimal and exactly as
specified.

| #   | Severity      | Where                                                                                                                     | Finding                                                                                                                                                                                                   | Expected fix                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| --- | ------------- | ------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | must-fix (P1) | `apps/server/src/netlist2schematic-jobs.ts` (`registerNetlist2schematicJobs`), `apps/server/src/app.ts` (`registerLocal`) | In `AUTO_CANVAS_AUTH=local` the job routes need no credentials, and the origin check compares against the request's own `Host`, so DNS rebinding can submit jobs.                                         | Add an optional `trustedHost` check to `registerNetlist2schematicJobs`. `registerLocal` passes a loopback allowlist: the request URL hostname must be `localhost`, `*.localhost`, `127.0.0.1` or `[::1]` (any port, so the Vite proxy with `changeOrigin: false` still works); otherwise 403 `{error: "forbidden"}` for every job route, health included. Accounts and notebook modes are unchanged. Tests: local mode accepts `localhost:5173` and `127.0.0.1:4310` Hosts, and refuses `evil.example:4310` even when `Origin` matches it.                                                                                                                                                                                                                                                                                                                                |
| 2   | must-fix (P1) | `apps/server/src/netlist2schematic-jobs.ts:318-322`, `packages/netlist2schematic-bridge/src/web-job.ts`                   | The reservation counts only the request bytes, but each Document stages an engine copy (about 2.6 MB) plus artifacts. The RC fixture reserved 59 KB and wrote 2.7 MB.                                     | **(a)** In `web-job.ts`, after each Document (success or refusal), delete that cell's staged engine copy (`cell-<n>/private/engine`) so retained output stays small. **(b)** The estimate becomes `requestBytes × (2 × documents + 2) + documents × perDocumentBytes`. `perDocumentBytes` is measured once, when the runner is created, as three times the byte size of the engine tree that `stageEngine` copies (`engines/netlist2schematic`, measured the same way as the job root), with a floor of 16 MiB. Live staging plus logs then fit. Document it in `docs/specs/server.md`. Do not add write enforcement during a run. **(c)** Test: a fake per-Document cost changes admission (a job that fits on request bytes alone is refused with 507 once the per-Document cost is counted). The slow test asserts that `cell-1/private/engine` is gone after the run. |
| 3   | must-fix (P2) | `apps/server/src/netlist2schematic-jobs.ts` (`stop`, `close`)                                                             | `pnpm start`/`pnpm dev` stop the server after a 10 s timeout, but a worker that ignores SIGTERM is escalated only after 10 s, so the launcher can kill the server first and leave detached groups behind. | `close()` uses a 2 s grace: SIGTERM, then after 2 s SIGKILL the worker and the recorded groups. Cancel, lease and the hard deadline keep 10 s. Test with the fake runner and fake clock: `close()` escalates at 2 s.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 4   | must-fix (P2) | `apps/server/src/netlist2schematic-jobs.ts` (constructor, `close`)                                                        | Two servers sharing a job root (the default under one checkout) can prune each other's running or queued directories.                                                                                     | Take an exclusive lock on the root when the runner is created: create `<root>/server.lock` with `{pid}` using the `wx` flag. If the file exists and its pid is alive (`process.kill(pid, 0)`), the feature is unavailable with reason `Layout job root is in use by process <pid>`. A stale lock is replaced. `close()` removes the lock only if it still holds this process's pid. Pruning ignores the lock file. Tests: a second manager on the same root reports unavailable; after the first closes, a new one becomes available; a stale lock (dead pid) is taken over.                                                                                                                                                                                                                                                                                              |

Acceptance for this round: the plan's commands, plus a rerun of the live
harness by the lead.

### Round 3 — accepted

Reviewed the round-3 diff; the four findings are fixed as specified:

- **Hosts:** local mode only accepts loopback Hosts on job routes.
- **Storage:**
  - each Document reserves the larger of 16 MiB and three times the engine
    tree;
  - each Document's staged engine copy is deleted when that Document ends,
    so the RC job directory is now 396 KB, down from 2.7 MB.
- **Shutdown:** `close()` escalates after 2 s, and a shorter escalation is
  never pushed later.
- **Job root lock:** an exclusive lock on the job root, with stale-lock
  recovery behind a recovery lock. `close()` removes only this process's
  lock, and it is gone after the live run.

Acceptance rerun by the lead: build, focused 101, server 523, slow 12,
engine 2714 (the 2 known failures) and bridge Python 21, vendor, static
checks, and `test:local` 10593 passed. All exited 0. Live harness: RC 17
edits in 2.2 s, DELETE 97 ms, lease 8.4 s, groups gone, 503 without Python.
