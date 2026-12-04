# T234 — Netlist2schematic in the editor, with an admin engine setting

- Branch: `task/T234-n2s-editor`
- Base: `main` at `d1d15fd7`
- Status: approved (the owner asked to dispatch without reviewing the plan,
  2026-12-05: "写完就直接开始实现，不用等我review")
- Plan review: self-checked against the code

## Goal

An administrator chooses which engine the editor's Auto Layout uses. The
choices are the existing engine, Netlist2schematic, or both side by side,
where the user keeps one result. The default is the existing engine. The
setting is stored on the server and applies to every user of that server.
With Netlist2schematic selected, the editor's Auto Layout (manual run and
the run after a netlist import) submits a T233 server job instead of running
the local Worker. It applies the returned edits through the editor's existing
fenced transaction, so undo, stale-revision fencing and the report behave as
they do today.

## Context

Editor Auto Layout (all paths under `apps/editor/src/features/auto-layout/`):

- `auto-layout-session.ts:24-29` defines the `AutoLayoutWorker` interface
  (`postMessage`, `terminate`, `onmessage`, `onerror`). `createAutoLayoutSession`
  takes `createWorker` (`:124`). `launch()` (`:586-659`) creates one worker per
  run and posts `{type:"plan", runId, project, documentIds, presentation?, search?}`.
  It handles the messages `progress {runId, cell, cells, evaluations, budget}`,
  `result {runId, results}` and `failed {runId, message}`, and calls
  `terminate()` on cancel, on dispose and when a run ends.
- A result row is `AutoLayoutCellResult {documentId, result: {edits, groups,
  diagnostics}, milliseconds}` (`auto-layout-protocol.ts`). An error-severity
  diagnostic makes the session refuse that Cell (`firstError`, `:201`), and
  other diagnostics become warnings in the report.
- `start()` runs one Document. `startImport()` runs every imported Cell and
  writes them as one undo step with `transactStepAtRevisions`.
- `use-auto-layout.ts:31-36` creates the module Worker. The binding already has
  an optional `createWorker` (`:63`), which is used at `:97-103`. The only
  caller of `useAutoLayout` is `apps/editor/src/app/App.tsx:4741`.

The T233 server job API is described in `docs/specs/server.md`, section
"Netlist2schematic jobs". In summary:

- `POST /api/netlist2schematic/jobs` takes `{type:"plan", runId, project,
  documentIds}` and returns 202 with a job view. The server keeps only those
  four fields, so `presentation` and `search` are ignored.
- `GET /api/netlist2schematic/jobs/:id` returns the view. Polling is the lease
  and must happen within 8 s. `DELETE` cancels.
- A view has `status` (`queued`/`running`/`succeeded`/`failed`/`cancelled`),
  `progress {cell, cells, evaluations, budget}`, `message` and, on success,
  `results` in request order in the session's own row shape.
- A refused Document has empty edits and one error diagnostic
  `NETLIST2SCHEMATIC_REFUSED`. A draft has a warning
  `NETLIST2SCHEMATIC_EDITABLE_DRAFT`.
- `GET /api/netlist2schematic/health` answers 200 with `available: true`, or
  503 when unavailable.
- Errors: 429 `queue-full`, 503 `netlist2schematic-unavailable`, 507
  `storage-full`.
- The server code is in `apps/server/src/netlist2schematic-jobs.ts`. It is
  registered in all three identity modes from `apps/server/src/app.ts` and
  `apps/server/src/standalone-accounts.ts`.

Upstream's browser integration is in
`tmp/lead-adapter/integrations/auto_canvas_huyangc/web/auto-layout.worker.mjs`
(copied into this worktree). Its `planWithPython` does the following:

- submits the job and polls it, with polling serving as the lease;
- posts `progress` from every view;
- checks that the results match the request (`runId`, count and ids) before
  it posts `result`;
- on failure, sends DELETE and posts `failed`.

Follow it. Upstream's token header does not apply here.

Account requests:

- In accounts mode, `apps/editor/src/accounts/account-gate.tsx:~340-395`
  wraps the main thread's `fetch`. For API paths it sets `X-Canvas-Account`
  and handles expired sessions.
- A Web Worker does not get this wrapper. So the server-job adapter must run
  on the main thread and call the global `fetch` at call time. Build URLs with
  `apiUrl(path)` from `apps/editor/src/lib/app-url.ts:6`, so the `/canvas`
  base path works.

Admin:

- On the server, admin routes check `c.get("sessionUser").isAdmin`. See
  `user-analytics.ts:98-105`, which answers 403 `forbidden` and sets
  `Cache-Control: private, no-store`.
- In accounts mode, `standalone-accounts.ts:~85-101` makes `/api/admin*`
  require the account binding.
- The local-mode user is admin (`app.ts:~203`). In notebook mode, `isAdmin`
  is the notebook admin or the canvas admin (`app.ts:~343-356`).
- Migrations are `apps/server/src/migrations/001…010-*.sql`. The next one is
  `011-*.sql`.
- On the editor side, `apps/editor/src/accounts/header-account-menu.tsx:153`
  shows admin-only items when
  `account?.isAdmin === true || notebookUser?.isAdmin === true`. The
  "Auto-save to Cloud" toggle (`:166-…`) is the pattern for a menu control.
- The dev proxy is `apps/editor/dev/api-server-proxy.ts:11-23`. It already
  forwards `/api/admin` and `/api/netlist2schematic`.

Previews: `renderDocumentSvg` from `@icm/render-svg` renders a Document (see
`apps/editor/src/headless/artifacts.ts:41`). Use `applyEdits` /
`executeTransaction` from `@icm/edit-engine` to apply edits to a copy for a
preview.

## Product decisions (made; do not revisit)

1. **Setting.** One server-wide value, `layoutEngine`, which is one of
   `"existing" | "netlist2schematic" | "both"`. Default `"existing"`. It is
   stored in PostgreSQL. Every signed-in user can read it, and only an
   administrator can change it. It applies in all three identity modes.
2. **Where the admin changes it.** In the header account menu, next to
   "User Analytics" and shown only to the same admins. Use a small radio
   group or select labelled "Auto Layout engine" with the options "Built-in",
   "Netlist2schematic" and "Both (choose per run)". A change is saved at once.
   The control shows a saving or error state. When Netlist2schematic is
   unavailable on the server, the two options that need it are disabled, with
   the reason as a title.
3. **Unavailable engine.** If the setting needs Netlist2schematic but the
   server reports it unavailable, the editor uses the built-in engine. It adds
   a short status note: "Netlist2schematic unavailable — used the built-in
   engine". A job that fails at submit with 503 behaves the same way: the run
   is retried once with the built-in engine.
4. **Netlist2schematic mode.** Manual runs and import runs submit one server
   job per run, covering the same `documentIds` the session already chose.
   Progress shows `cell / cells`. Cancel sends DELETE.
5. **Both mode.**
   - Both engines run at the same time for the same request. When both have
     finished, a dialog shows, for each Cell of the run, the two layouts side
     by side as SVG previews, each with its edit count or refusal and its
     warnings.
   - The user keeps one engine for the whole run. Only that engine's results
     go to the session, which applies them as today. Closing the dialog
     without choosing cancels the run, and nothing is applied.
   - If one engine fails, or refuses every Cell, the other engine's result is
     applied without the dialog. The status names the engine that failed.
   - If both fail, the run fails with both messages.
   - Cancel stops both.
6. **The setting is read per run.** The editor fetches the setting when a run
   starts, so a change made by an admin applies to the next run without a
   reload. If the fetch fails, the editor uses the built-in engine.

## Scope

Owned paths (may be created, edited or deleted):

- `apps/server/src/migrations/011-layout-engine-setting.sql` (new)
- `apps/server/src/layout-engine-setting.ts` and its test (new)
- `apps/server/src/app.ts`, `apps/server/src/standalone-accounts.ts`
  (registration only)
- `apps/editor/src/features/auto-layout/` (new files plus edits to
  `use-auto-layout.ts`, and to `auto-layout-session.ts` only if strictly
  needed; record why)
- `apps/editor/src/accounts/header-account-menu.tsx` (+ its test), and a new
  `apps/editor/src/accounts/layout-engine-setting*.ts(x)` if useful
- `apps/editor/src/app/App.tsx` (wiring only)
- `apps/editor/dev/api-server-proxy.ts` (only if a new path prefix is added)
- CSS next to the touched components, if needed
- `docs/specs/server.md`, `apps/server/README.md`, the editor's Auto Layout
  spec under `docs/specs/` if one describes the engine, `docs/specs/README.md`
  if a contract table lists routes
- Playwright: a new `e2e/*n2s*.spec.ts` only if it can run without Python
  (mock the routes). Otherwise, no e2e changes.

Out of scope (do not change):

- `apps/server/src/netlist2schematic-jobs.ts` and the bridge package, beyond
  what the setting route needs to read availability. If you need anything
  more, stop and report.
- The existing engine's algorithms, `auto-layout.worker.ts`, `auto-layout-core.ts`.
- The offline notebook package and the desktop app. Phone-width layouts.

## Steps

1. **Server storage.** Add migration `011-layout-engine-setting.sql`. It
   creates a small key/value settings table, for example `app_settings (key
   text primary key, value jsonb not null, updated_at timestamptz not null
   default now(), updated_by text)`. It inserts nothing: a missing row means
   `"existing"`. Follow the style of the earlier migrations, including
   `IF NOT EXISTS`.
2. **Server routes** in `layout-engine-setting.ts`, as
   `registerLayoutEngineSetting(app, db, jobs)`:
   - `GET /api/layout-engine`, for any signed-in user. It returns
     `{engine, netlist2schematic: {available, reason?}}`, with
     `Cache-Control: private, no-store`. Take availability from the T233
     manager's health/availability API; reuse it, do not probe again.
   - `PUT /api/admin/layout-engine`, for admins only. Use the same guard
     behaviour as the analytics routes: 401 when not signed in, 403
     `forbidden`. The body is exactly `{engine}` with one of the three values,
     otherwise 400 `invalid-fields`. It returns the same shape as GET.
     Choosing an engine that needs Netlist2schematic while it is unavailable
     is allowed, because the editor falls back to the built-in engine.
   - Register it in all three modes, next to `registerNetlist2schematicJobs`.
     In accounts mode, the `/api/admin` path must keep its account-binding
     requirement. In local mode, apply the same loopback-host rule as the job
     routes.
   - Add `/api/layout-engine` to the dev proxy list.
3. **Server tests.** Cover:
   - the default, an admin change, a non-admin 403, an unauthenticated 401
     and invalid bodies 400;
   - in accounts mode, `X-Canvas-Account` is required on the admin route;
   - the value survives an app restart on the same database;
   - availability is reported both with and without the job manager enabled.

   Use the existing server test harness and the lane database (see
   Acceptance).
4. **Server-job adapter** (`n2s-server-worker.ts`, new). It is a main-thread
   object that implements `AutoLayoutWorker` and is a port of upstream
   `planWithPython`:
   - `postMessage(request)` submits `{type, runId, project, documentIds}` with
     `fetch(apiUrl("netlist2schematic/jobs"), {method:"POST", …})`. It then
     polls `GET …/jobs/:id` every 1 s, which must stay well inside the 8 s
     lease.
   - Each view's `progress` is forwarded as a `progress` message.
   - On `succeeded`, check the results as upstream does, then post `result`.
   - On `failed` or `cancelled`, post `failed` with the server message.
   - Network or HTTP errors become `failed` with a readable message. Include
     429 `queue-full` ("Netlist2schematic is busy, try again shortly") and
     507 `storage-full`. A submit that answers 503 is reported as a distinct
     error, so the caller can apply decision 3.
   - `terminate()` stops polling. If a job exists and is not terminal, it
     sends DELETE, and it ignores errors.
   - No message is delivered after `terminate()`.
   - Deliver messages asynchronously (as a Worker would), through
     `onmessage({data})`.
   - Inject `fetch`, timers and `apiUrl` so the adapter can be unit-tested
     with fake timers.
5. **Engine selection** in `use-auto-layout.ts`. When no
   `binding.createWorker` override is given, each run reads the setting and
   picks the existing Worker, the server-job adapter or the "both" composite.
   `createWorker` is synchronous, so use a wrapper worker that does the
   async setting fetch inside `postMessage` and then delegates. Keep
   `binding.createWorker` taking precedence, because tests use it. Apply the
   fallbacks in decisions 3 and 6. The status note must reach the
   user-visible status or report without breaking the session's own status
   text. Investigate how best to add it, and report what you did.
6. **Both mode** (`both-engines-worker.ts` plus a chooser dialog component).
   - The composite worker starts both delegates with the same request.
     Forward progress from the server job, since it is the slower one, and
     label the progress "Comparing engines".
   - When both results are in, it calls a `choose(request, existing, n2s)`
     callback that returns a promise of `"existing" | "netlist2schematic" |
     null`. It then posts the chosen result as the single `result` message,
     or `failed` with "Auto Layout cancelled" when the user closes the dialog
     without choosing (or posts nothing if the session has already
     terminated it).
   - Apply the one-failed and both-failed rules of decision 5.
   - The dialog is rendered by React from state that the hook owns. For each
     Cell it shows the two previews, which are made by applying each engine's
     edits to a copy of that Document from the request's Project and calling
     `renderDocumentSvg`. A Cell whose edits fail to apply shows "Could not
     preview".
   - Match the look of the existing dialogs in the editor, and make it
     keyboard accessible: focus is trapped and Escape closes it.
   - `terminate()` closes the dialog and stops both delegates.
7. **Admin control** in `header-account-menu.tsx`, following decision 2. It
   reads `GET /api/layout-engine` when the menu opens and saves with `PUT`.
8. **Editor tests.** Cover:
   - the adapter with a fake fetch: success, progress, polling cadence,
     failed, cancelled, 429, 507, 503, mismatched results, and terminate
     during submit and during polling (DELETE sent, no later message);
   - engine selection and every fallback;
   - the both composite: choose either engine, dismiss, one side failing,
     both failing, terminate while the dialog is open;
   - a `use-auto-layout` test, showing that a Netlist2schematic run applies
     its edits through `transactAtRevision` and that an import run writes one
     undo step;
   - the menu control: admin sees it, non-admin does not, saving, error, and
     unavailable options disabled.
9. **Docs.**
   - `docs/specs/server.md`: add the two routes to the contract table, add a
     short "Layout engine setting" section, and add `/api/layout-engine` to
     the proxy sentence.
   - `apps/server/README.md`: one line.
   - The editor Auto Layout spec, if one exists: the three modes and the
     fallback. Keep the wording short and factual.

## Acceptance

Run from the repository root; all must pass.
`<venv>` = `/private/tmp/claude-501/s/931121252636/scratchpad/n2s/.venv/bin/python`.

```bash
pnpm --filter "@icm/netlist2schematic-bridge..." build && pnpm --filter @icm/server build   # expected: 0
AUTO_CANVAS_TEST_DATABASE_URL=postgresql:///auto_canvas_test_2 pnpm vitest run apps/server   # expected: pass (lane 2)
pnpm vitest run apps/editor/src/features/auto-layout apps/editor/src/accounts   # expected: pass
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck   # expected: 0
pnpm test:local                                                              # expected: 0
pnpm --filter @icm/editor build                                             # expected: 0
```

Behavioral checks. Run these on lane 2 (port 4321, `postgresql:///auto_canvas_test_2`)
with the built server, `AUTO_CANVAS_N2S_PYTHON=<venv>`, and the built editor
served by it. Describe in the report how you exercised each one:

- In the default setting, Auto Layout uses the built-in engine and no job
  request is made.
- An admin sets "Netlist2schematic" from the menu. Auto Layout on the RC
  fixture then submits a job, shows progress, and applies edits. Undo
  restores the previous drawing.
- "Both": the dialog shows two previews, keeping either one applies only that
  result, and dismissing applies nothing.
- A non-admin account does not see the control, and `PUT` answers 403.
- Without `AUTO_CANVAS_N2S_PYTHON`, the setting still reads and saves, and a
  run in Netlist2schematic mode falls back to the built-in engine with the
  note.

If a browser is not available to you, cover these checks through the hook
and component tests plus an HTTP-level script against the built server, and
say so in the report. The reviewer will drive the browser.

## Notes for the implementer

- Read `AGENTS.md` first. Commit nothing; the reviewer commits.
- Copy upstream's adapter behaviour. Record any deviation in the report.
- Do not move existing Auto Layout behaviour, status texts or tests around.
  The built-in path must behave exactly as on `main` when the setting is
  `"existing"`.
- Keep the adapter free of React. The hook owns React state for the dialog.
- Do not add dependencies.
- Known limit, to keep: Netlist2schematic ignores `presentation: "netlist"`
  and `search`. A netlist-only import laid out by it does not get the rail
  symbols. Record this in the spec text.
