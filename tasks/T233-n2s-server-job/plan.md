# T233 — Netlist2schematic server job API (submit / poll / cancel, lease, shared 300 s)

- Branch: `task/T233-n2s-server-job`
- Base: `main` at `bea8332d` (T232 merged)
- Checkout: task-created worktree `.claude/worktrees/T233-n2s-server-job`
- Status: approved (owner, 2026-12-05: offline package out of scope; admin setting in T234)
- Plan review: self-checked against the code; no codex plan review requested

## Goal

Let a signed-in editor run the Netlist2schematic engine on the server, as the
upstream adapter's local web service does (`web_jobs.py`, `web_server.py`,
`web-native.mjs` on branch `adapt/auto-canvas-huyangc` at `c7cdc221`). After
this task:

- `POST /api/netlist2schematic/jobs` takes the editor's in-memory Project and
  1–32 Document ids and returns a job id at once.
- The server runs one job at a time in the editable policy with the adaptive
  budget (T232). The Documents of one job share one 300 s budget, as upstream.
- `GET /api/netlist2schematic/jobs/:id` reports progress. When the job
  succeeds, it returns one result per Document **in the editor's existing Auto
  Layout result shape** (`{documentId, result: {edits, groups, diagnostics},
resultKind, milliseconds}`). T234 can then apply the result as one
  transaction through the existing Auto Layout session.
- `DELETE /api/netlist2schematic/jobs/:id` cancels a job. A job whose editor
  stops polling for 8 s (the lease) is cancelled as well. In both cases the
  job's whole process tree stops.
- The server records each job's run directory for diagnosis.

No editor change, and no admin engine setting. T234 adds the editor side and
the admin three-way setting (existing engine / Netlist2schematic / both side
by side). Complete-mode CLIs and the bridge's results are unchanged.

## Context

### Upstream web service (the behaviour to follow)

Read-only extract, gitignored, staged by the lead before dispatch:
`tmp/lead-adapter/integrations/auto_canvas_huyangc/` (the same bytes as
`git -C /Users/huzhifeng/workspace/Netlist2schematic show c7cdc221:integrations/auto_canvas_huyangc/<file>`).

- **`WEB.md` (117 lines, Chinese).** The contract:
  - one Python job at a time, and at most four unfinished requests;
  - a request holds at most 32 MiB and 32 distinct Documents;
  - the client never supplies commands, directories or budgets;
  - the total budget is 300 s across all Documents of a job, and queue time
    does not count against it;
  - a job is cancelled when its editor stops polling for 8 s (the lease), or
    when the server stops, and the job's process tree is stopped;
  - Host and Origin checks, no CORS;
  - a run directory per job holding the input, each Document's output and
    `web-job.json`.
- **`web_jobs.py` (282 lines).**
  - `validate_request`: `type: "plan"`, integer `runId ≥ 0`, a Project with
    `documents`, 1–32 distinct ids of at most 200 characters, all present.
    Only `type`, `runId`, `project` and `documentIds` are kept.
  - `JobManager`: states `queued → running → succeeded | failed | cancelled`.
    `submit` refuses when four jobs are unfinished, and forgets all but the
    last 60 finished jobs (their directories stay).
  - `get(touch=True)` renews the lease. `expire` cancels jobs whose lease
    lapsed and is run every 0.25 s.
  - `_run`:
    - writes `source.icproj.json` through `web-native.mjs input`;
    - for each Document, gives it `available = remaining / documents left`,
      keeps `min(20, available × 0.1)` for the result step, and runs the
      adapter with `--result-policy editable --total-seconds <the rest>
--layout-budget adaptive`;
    - then runs `web-native.mjs result`.
    - A Document that fails yields a result with no edits and one error
      diagnostic `NETLIST2SCHEMATIC_REFUSED` (rule `python-adapter`) whose
      message comes from `refusal_message`. Other Documents of the same job
      still return their results.
  - `_view`: `{jobId, status, stage, runId, leaseSeconds, totalSeconds,
executionSeconds, progress: {cell, cells, evaluations: 0, budget: 0}}`,
    plus `results` on success and `message` when set. On success `stage` is
    `draft_ready` if any result is a draft, otherwise `verified`.
- **`web-native.mjs` (97 lines), `result` operation.** Builds the browser
  result from a Document's native plan and validation:
  - `edits = [...plan.edits, ...validation.nativeMarkerSeats.transactions.flatMap(t => t.edits)]`,
    at most 1024;
  - re-executes them as one transaction on the original Document and checks
    electrical equivalence (with and without `topDocumentId` set to it), the
    instance set, the exact pin positions, the routing audit metrics, visible
    signals and supplies, and a round-trip;
  - adds a warning diagnostic `NETLIST2SCHEMATIC_EDITABLE_DRAFT` (rule
    `manual-routing`) for drafts;
  - writes `{documentId, resultKind, result: {edits, groups: [], diagnostics}, validation}`.
- **`web_server.py` (302 lines).** Routes under `/api/netlist2schematic`:
  `POST /jobs`, `GET /jobs/<32 hex>`, `DELETE /jobs/<32 hex>`, and a health
  route.

### This repository

- **Bridge (`packages/netlist2schematic-bridge`).**
  - `layoutDocument(options)` in `src/run.ts:206-212` accepts `{project,
bytes}` or `projectPath`, plus `documentId`, `outDir` (must be empty),
    `resultPolicy`, `totalSeconds`, `layoutBudget` and `signal`. It returns a
    `LayoutReport` (`src/run.ts:183-205`).
  - Editable mode refuses an explicit `engineSeconds` (T232 PR round 4).
  - The bridge finds its own files relative to its `dist`:
    - `src/run.ts:177`: the repository root, then `engines/netlist2schematic`;
    - `src/run.ts:387`: `../dist/apply-worker.js`;
    - `src/run.ts:468`: `../python/engine_runner.py`.

    It therefore runs only from a repository checkout with `pnpm build` done,
    and cannot be bundled into the server module.

  - `runBounded` (`src/run.ts:99-158`) spawns each subprocess in its own
    process group and kills the group on timeout or abort.
  - `scripts/netlist2schematic-plan.mjs:8-12` turns SIGINT and SIGTERM into
    an abort.
  - `applyNativePlan` (`src/apply.ts`) already executes the plan's edits and
    draft joins as one transaction and verifies equivalence, pins, the audit
    and visible routing. Its report carries `nativeMarkerSeats.transactions`
    (`src/apply.ts:333-337`). The browser result still needs the combined
    edit list and the upstream `result` re-verification on the **posted**
    Project.
- **Editor result shape.**
  - `AutoLayoutCellResult` in
    `apps/editor/src/features/auto-layout/auto-layout-protocol.ts:35-40` is
    `{documentId, result: AutoLayoutResult, milliseconds}`.
  - `AutoLayoutResult` (edits, groups, diagnostics) comes from
    `@icm/auto-layout`.
  - The job results must satisfy that type, with `resultKind` added.
- **Server (`apps/server`).**
  - Hono app; routes are registered per identity mode:
    - `registerLocal` (`src/app.ts:120-228`);
    - `registerNotebook` (`src/app.ts:230-370`, projects at `:360`);
    - `registerAccounts` (`src/standalone-accounts.ts:39-448`, projects at
      `:447`).
  - `c.get("sessionUser")` is the signed-in user (`src/identity.ts:1-26`);
    the local mode's user is `"local"`.
  - Same-origin guards for non-GET requests already exist per mode
    (`src/app.ts:127-147`, `src/standalone-accounts.ts:111-122`).
  - Body limits use `hono/body-limit`. Stored Project text is limited to
    2 MiB (`docs/specs/server.md:115-117`).
  - `createApp` takes test seams (`now`, `log`, `onDispose`) in
    `AppOptions` (`src/app.ts:21-34`).
  - The server process starts in `src/server-main.ts`; the launcher
    `scripts/start.sh` runs `pnpm build` first, so a checkout deployment has
    the bridge `dist`.
  - The offline notebook package (`scripts/package-notebook-canvas.mjs`)
    bundles the server into one module and ships no Python engine. The
    feature is therefore unavailable there (out of scope, see Notes).
- **Editor dev proxy.** `apps/editor/dev/api-server-proxy.ts:13-19` lists the
  forwarded `/api` prefixes; `/api/netlist2schematic` must be added so that
  T234 works under Vite.
- **Tests.**
  - Server contract tests use real PostgreSQL through
    `AUTO_CANVAS_TEST_DATABASE_URL` (`src/app.test.ts`).
  - Slow tests are `*.slow.test.ts`, collected only by
    `pnpm vitest run --mode slow --project slow` (`vitest.config.ts:10,66-68`).
  - The bridge's Python needs `AUTO_CANVAS_N2S_PYTHON` with `networkx`.

## Scope

Owned paths (may be created, edited or deleted):

- `packages/netlist2schematic-bridge/src/web-result.ts` (new), `src/web-job.ts`
  (new child entry), `src/index.ts` (exports), `test/web-result.test.ts`,
  `test/web-job.slow.test.ts`
- `apps/server/src/netlist2schematic-jobs.ts` (new),
  `apps/server/src/netlist2schematic-jobs.test.ts` (new),
  `apps/server/src/app.ts`, `apps/server/src/standalone-accounts.ts`,
  `apps/server/src/server-main.ts` (shutdown only),
  `apps/server/package.json` (only if a workspace dependency is needed for
  types)
- `apps/editor/dev/api-server-proxy.ts` (one prefix)
- `docs/specs/server.md` (new section and contract rows),
  `apps/server/README.md` (configuration rows), `engines/README.md`
  (a pointer)
- `tasks/T233-n2s-server-job/` (report, stats)

Out of scope (do not change):

- The editor UI, the Auto Layout session, and any admin setting (T234).
- The bridge's layout behaviour, the vendored engine, and `scripts/netlist2schematic-*.mjs`
  CLIs.
- The offline notebook package and its Python runtime.
- Database migrations: jobs live in memory and in their run directories.

## Steps

1. **Bridge: browser result (`src/web-result.ts`).** Port the `result`
   operation of `web-native.mjs` as
   `browserResult({bytes, project, documentId, plan, validation, expected, allowDraft})`.
   - Use the posted Project's serialized bytes as the source.
   - Combine the edits exactly as upstream (`plan.edits`, then the draft
     joins this repository adds (`draftMembership`, as `applyNativePlan` does),
     then the marker-seat transaction edits), with at most 1024 in total.
   - Re-execute them on the original Document and run every upstream check:
     - staleness: source hash, project id, revision and model version;
     - draft policy;
     - electrical equivalence, both plainly and with `topDocumentId` set to
       the Document;
     - the instance set matches the expected project exactly;
     - exact pin positions, after marker seats;
     - `auditRouting` with no unsafe problems and metrics equal to the
       validation's;
     - visible signals (`allowIncomplete` for drafts) and visible supplies;
     - the round-trip.
   - Return `{documentId, resultKind, result: {edits, groups: [],
diagnostics}, validation}` with the same draft warning text and codes.
   - Use the bridge's own TS modules (`visible-routing.ts`,
     `visible-supplies.ts`, `@icm/auto-layout`'s routing audit); do not load
     `.mjs` upstream files.
   - Error codes keep the upstream names (`STALE_OR_UNVERIFIED_WEB_PLAN`,
     `WEB_ELECTRICAL_EQUIVALENCE_FAILED`, `WEB_INSTANCE_SET_CHANGED`, …).
2. **Bridge: job child (`src/web-job.ts`).** A Node entry that the server runs
   once per job as a child process:
   - `node dist/web-job.js <job directory>`. It reads
     `<dir>/worker-request.json`, validates the Project with
     `validateProjectReadSnapshot` and the model version (upstream `input`),
     and writes `source.icproj.json`.
   - For each Document in order it computes the upstream shares
     (`available`, the `min(20, available × 0.1)` reserve) from one 300 s
     deadline. It runs `layoutDocument` with `resultPolicy: "editable"`,
     `layoutBudget: "adaptive"`, `totalSeconds` and `outDir: <dir>/cell-<n>`,
     then `browserResult`.
   - A failed Document becomes the upstream refusal result.
     `refusalMessage` reads `native-validation.json`, then
     `adapter-report.json`, then `editable-engine-report.json`, and clips the
     message at 1000 characters.
   - It writes `progress.json` (`{cell, cells, stage}`) atomically before each
     step and `results.json` at the end.
   - SIGTERM aborts the `AbortController` passed to `layoutDocument`, so the
     bridge kills its own process groups. Exit codes: 0 done, 130 aborted,
     2 error.
3. **Server: job manager (`apps/server/src/netlist2schematic-jobs.ts`).**
   Port `JobManager` with the upstream constants as defaults:
   - lease 8 s, one running job, four unfinished jobs, 60 finished jobs kept
     in memory, 300 s total;
   - the 300 s starts when the job runs, not when it is queued.

   Additions:
   - Each job records its owner's user id. `GET` and `DELETE` of another
     user's job answer 404, and at most two unfinished jobs per user.
   - The job's child is started with `detached` (its own process group).
     Cancel and server stop send SIGTERM to the group, then SIGKILL after a
     10 s grace. A hard deadline (total + 30 s) kills it too.
   - `runner` and `now` are constructor seams for tests.
   - `close()` cancels all jobs and waits for their children.

   Configuration:
   - `AUTO_CANVAS_N2S_PYTHON` enables the feature. Without it, every route
     answers 503 `{error: "netlist2schematic-unavailable"}`, and the health
     route says why.
   - At start the server checks once that the interpreter imports
     `networkx` and that the bridge's `dist/web-job.js` exists. It resolves
     the bridge through the workspace package, never through a request field.
   - `AUTO_CANVAS_N2S_JOBS_ROOT` sets the run directories; the default is
     `.local/netlist2schematic-jobs` under the working directory. Prune
     directories beyond the newest 200 when a job is submitted.

4. **Server: routes.** Register `registerNetlist2schematicJobs(app,
manager, userOf)` in all three modes, next to `registerProjects`, so the
   existing identity and same-origin guards apply.
   - `POST /api/netlist2schematic/jobs`: body limit 32 MiB; returns 202 with
     the view, or one of:
     - 400 `invalid-request` (upstream validation, message included);
     - 429 `queue-full` (four unfinished in total, or two for this user);
     - 503 when the feature is unavailable or the server is stopping.
   - `GET /api/netlist2schematic/jobs/:id`: the view, which renews the lease;
     404 `not-found`.
   - `DELETE /api/netlist2schematic/jobs/:id`: cancels the job and returns
     the view; 404 `not-found`.
   - `GET /api/netlist2schematic/health`: `{available, reason?, running,
unfinished, leaseSeconds, totalSeconds, layoutBudgetPolicy: "adaptive"}`.
   - Ids are 32 lowercase hex characters (`randomUUID` without dashes); any
     other id answers 404.
   - All responses are `private, no-store`.
5. **Server shutdown.** In `server-main.ts`, close the manager before the
   database pool ends, so stopping the server stops its jobs (upstream
   `close`).
6. **Dev proxy.** Add `/api/netlist2schematic` to
   `apps/editor/dev/api-server-proxy.ts`.
7. **Tests.**
   - `web-result.test.ts`: the T232 fixtures (`test/fixtures/native-rc-filters`
     complete, `test/draft-fixtures/native-rc-filters` draft). Check that:
     - the combined edits applied to the posted Document give the T232
       layout;
     - the draft carries the warning diagnostic;
     - a changed revision and a changed instance set are refused with the
       upstream codes.
   - `netlist2schematic-jobs.test.ts`, using a fake runner, no Python and no
     PostgreSQL for the manager. Cover:
     - validation refusals;
     - the queue limits (4 total, 2 per user);
     - one running at a time;
     - lease expiry cancelling a job and terminating the child (a fake
       child that records SIGTERM);
     - DELETE;
     - another user's id answering 404;
     - the deadline starting at run time;
     - pruning;
     - `close()`.
   - Route tests in the same file mount the routes on a bare Hono app with a
     fixed `sessionUser`. A contract row in `app.test.ts` (accounts mode,
     PostgreSQL) checks that the routes sit behind sign-in and the same-origin
     guard, and that they answer 503 without `AUTO_CANVAS_N2S_PYTHON`.
   - `web-job.slow.test.ts` (needs `AUTO_CANVAS_N2S_PYTHON`) runs the real
     child on the RC project:
     - one Document succeeds and its edits apply;
     - one unsupported Document yields the refusal result while the other
       succeeds;
     - SIGTERM midway leaves no live process of its group.
8. **Docs.**
   - `docs/specs/server.md`: a "Netlist2schematic jobs" section (contract,
     limits, lease, states, configuration, the checkout-only availability)
     and rows in the Contract table.
   - `apps/server/README.md`: the two variables.
   - `engines/README.md`: a pointer to that section.
9. **Report** (`tasks/T233-n2s-server-job/report.md`):
   - the commands run;
   - one manual run through the real server (step "Behavioral checks"),
     with the job view JSON and the time it took;
   - any deviation from upstream.

## Acceptance

Run from the repository root; all must pass.
`<venv>` = `/private/tmp/claude-501/s/931121252636/scratchpad/n2s/.venv/bin/python`
(Python with `networkx`, as in T232).

```bash
pnpm --filter "@icm/netlist2schematic-bridge..." build && pnpm --filter @icm/server build   # expected: 0
pnpm vitest run packages/netlist2schematic-bridge apps/server/src/netlist2schematic-jobs.test.ts   # expected: pass
AUTO_CANVAS_TEST_DATABASE_URL=postgresql:///auto_canvas_test_2 pnpm vitest run apps/server   # expected: pass (lane 2)
AUTO_CANVAS_N2S_PYTHON=<venv> pnpm vitest run --mode slow --project slow packages/netlist2schematic-bridge/test   # expected: pass, incl. web-job
AUTO_CANVAS_N2S_PYTHON=<venv> pnpm engines:n2s:test                          # expected: as on main (2714 with the 2 known failures; bridge Python 21 OK)
pnpm engines:vendor:check                                                    # expected: OK
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck   # expected: 0
pnpm test:local                                                              # expected: 0
```

Behavioral checks:

- **A real run (lane 2: port 4321, `postgresql:///auto_canvas_test_2`).**
  Start the built server with `AUTO_CANVAS_N2S_PYTHON` set, sign in through
  the API, then:
  - POST the RC fixture Project with its Document id;
  - poll every 2 s until the job succeeds;
  - apply the returned edits with `executeTransaction` to the posted
    Document;
  - check that the electrical graph is unchanged.
- **Lease.** Submit, poll once, then stop polling. Within about 8 s the job is
  `cancelled` with the lease message, and no Python process of that job is
  alive (`ps` by the job directory).
- **Cancel.** A DELETE during a run cancels the job, and its process group
  is gone.
- **Unavailable.** Without `AUTO_CANVAS_N2S_PYTHON`, the routes answer 503
  and the rest of the server behaves as on main.

## Notes for the implementer

- Follow the upstream behaviour and numbers. The additions are the per-user
  ownership and limit, the process-group kill with a grace period, and the
  directory pruning. Record any other difference in the report.
- The client never chooses budgets, policies, paths or the engine; the
  request keeps only `type`, `runId`, `project` and `documentIds`.
- Do not import the bridge into the server bundle. The server only resolves
  the path of `dist/web-job.js` and spawns `process.execPath` with it, so the
  bridge keeps its file-relative layout and its Python children run outside
  the server process.
- Python children of the bridge use their own process groups
  (`runBounded`). SIGTERM to the job child must reach them through the
  bridge's abort, which is why the grace period exists. Do not SIGKILL first.
- Use one test database lane (lane 2) for every PostgreSQL command; other
  sessions may use lane 1.
- Commit with a `Test-Impact:` trailer; never push, merge, rebase or switch
  branches.
