# T204 review

## Round 1 — accepted

Reviewer: Task lead. Implementer: Codex (`gpt-6.2-astra`, `scripts/codex-task.sh` round 1).

Acceptance commands rerun independently by the reviewer on `mcp_token_integration_silicon`:

| Command                                                                                                                                                                                                                                                    | Result                                                                         |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `pnpm format:check`                                                                                                                                                                                                                                        | exit 0                                                                         |
| `pnpm docs:check`                                                                                                                                                                                                                                          | exit 0                                                                         |
| `pnpm agent-docs:generated:check`                                                                                                                                                                                                                          | exit 0                                                                         |
| `pnpm components:check`                                                                                                                                                                                                                                    | exit 0                                                                         |
| `pnpm typecheck`                                                                                                                                                                                                                                           | exit 0                                                                         |
| `pnpm lint`                                                                                                                                                                                                                                                | exit 0 (0 errors)                                                              |
| `pnpm deadcode`                                                                                                                                                                                                                                            | exit 0                                                                         |
| `pnpm build`                                                                                                                                                                                                                                               | exit 0                                                                         |
| `pnpm exec vitest run apps/mcp-server/src/protocol.test.ts apps/server/src/notebook-mcp-identity.test.ts apps/server/src/notebook-mcp.test.ts apps/server/src/notebook-auth.test.ts apps/server/src/notebook-identity.test.ts apps/server/src/app.test.ts` | 6 files, 122/122 passed                                                        |
| `pnpm exec vitest run scripts/package-notebook-canvas.test.mjs`                                                                                                                                                                                            | 24/24 passed (single offline server bundle passed strict `scanBundle`)         |
| `node scripts/server-mode-check.mjs`                                                                                                                                                                                                                       | exit 0 (all mode, proxy bypass, token-log, and built-server MCP checks passed) |

Diff and security boundaries verified against `plan.md`:

- Silicon-Notebook `snm_` MCP token verification uses direct loopback HTTP (`GET /api/agent-mcp/me`), dual-clock 60s SHA-256 cache, 32 in-flight cap, and never logs tokens or response bodies.
- `/mcp` and `/mcp/` are registered only in notebook mode, enforce `Cache-Control: private, no-store`, reject `Sec-Fetch-Site: cross-site`, bind `Mcp-Session-Id` strictly to `(userId, tokenId)`, exclude local-disk (`export_file`/`import_file`) and browser-pairing/gallery tools, and apply live Silicon-Notebook permission scopes on both `tools/list` and tool/resource execution.
- Cloud project edits run through the real headless editor (`apps/editor/src/headless`) and persist back to PostgreSQL via optimistic `revision` locking (clearing stale in-memory state on `CLOUD_REVISION_CONFLICT`).
- Reviewer 1-line fix: single-quoted `'Authorization: Bearer ${SILICON_NOTEBOOK_AGENT_TOKEN}'` in `apps/server/src/mcp/http-routes.ts` onboarding command so Claude Code interpolates the environment variable at connect time instead of expanding the secret into `~/.claude.json`.

## Round 2 — changes requested (codex PR review round 1 on `3df7b649`)

Codex (`gpt-6.2-sol`) reported 0 P0/P1 and 5 P2 findings on `3df7b649`. All 5 are valid, concise, and should be fixed before merge (`must-fix`):

1. **must-fix (P2) — Keep project names in sync between MCP and the browser (`apps/server/src/mcp/cloud-session.ts`).**
   - In `cloud_projects` `rename`: mirror the browser rename flow (`apps/editor/src/features/editor-shell/cloud-projects.ts:314-321`) — require a non-empty trimmed name (1–120 chars), update `project.name` inside the Project model itself before serializing and saving to PostgreSQL, and keep the active in-memory editor in sync (re-binding or committing the updated project name and updating `active.lastText` and `active.summary`).
   - In `cloud_projects` `create`: when `args.name` is supplied alongside `projectText` or `spiceText`, also align `project.name` inside the saved Project model if appropriate so DB summary and `projectText` agree.
   - In `persist()`: pass the Project model's current name (trimmed, capped to 120 chars, falling back to `active.summary.name` if empty) to `save()` so a `project_code` replace that changes `project.name` keeps the DB summary in sync with `projectText`.
   - Tests: rename via `cloud_projects`, then fetch via `GET /canvas/api/projects/:id` and assert both `project.name` and `parseProject(project.projectText).name` equal the new name (both when open and when not open); also edit `project.name` via `project_code` replace and assert DB summary `name` updates to match.

2. **must-fix (P2) — Validate `Origin` on Streamable HTTP requests (`apps/server/src/mcp/http-routes.ts`).**
   - On `/mcp` and `/mcp/`, in addition to rejecting `Sec-Fetch-Site: cross-site`, validate any supplied `Origin` header against the expected origin (`publicOrigin ?? new URL(c.req.url).origin`): if `Origin` is present and does not match, return HTTP 403 `{ error: "forbidden" }` with `Cache-Control: private, no-store`. Requests without an `Origin` header (CLI/non-browser MCP clients) continue to be allowed.
   - Update `docs/specs/server.md` to record the `Origin` check.
   - Tests: untrusted `Origin` (without `Sec-Fetch-Site`) → 403; matching `Origin` → allowed; omitted `Origin` → allowed.

3. **must-fix (P2) — Reject unsupported `MCP-Protocol-Version` headers (`apps/server/src/mcp/http-routes.ts`).**
   - On non-`initialize` requests (and `DELETE`), if the `MCP-Protocol-Version` header is present and is not in `SUPPORTED_PROTOCOL_VERSIONS` (exported from `@icm/mcp-server`), reject with HTTP 400 (`{ error: "unsupported-protocol-version" }`) before dispatching. Preserve compatibility when the header is omitted.
   - Tests: unsupported `MCP-Protocol-Version` after initialize (including on a mutation tool call) → 400 and no mutation; supported `MCP-Protocol-Version` → 200; omitted `MCP-Protocol-Version` → 200.

4. **must-fix (P2) — Bound each session's pending request queue (`apps/server/src/mcp/cloud-session.ts`, `apps/server/src/mcp/http-routes.ts`).**
   - Cap pending work per `CloudMcpSession` (e.g. max 8 total active + queued requests, configurable for tests) so a burst of concurrent POSTs behind a slow call cannot retain unbounded parsed 4 MiB request bodies in memory. Reject excess concurrent requests immediately with HTTP 429 (`{ error: "session-busy" }`) before queuing them onto the promise chain, and verify the counter decrements cleanly on both success and failure.
   - Tests: deterministic concurrency test proving requests past the per-session queue cap immediately receive 429 while in-flight requests complete cleanly and subsequent requests succeed after the queue drains.

5. **must-fix (P2) — Use the cloud tool catalog for `describe_tool` discovery (`apps/server/src/mcp/cloud-handler.ts`).**
   - Build `describe_tool` discovery from the cloud tool catalog filtered by the caller's live scopes (including `cloud_projects`, excluding `export_file`, `import_file`, `connect`, `disconnect`, `connection_status`, and `gallery_circuits`).
   - Calling `describe_tool` with no `tool` argument must list only tools in the caller's live cloud catalog (matching `tools/list`).
   - Calling `describe_tool` targeting an excluded or unlisted tool (e.g. `export_file`, `connect`, or an edit tool with a read-only token) must fail cleanly rather than recommending or exposing unavailable stdio tools. Calling `describe_tool` on `cloud_projects` or any listed cloud circuit tool (including `operations`/`field`/`editKind` queries for allowed tools) continues to work.
   - Tests: `describe_tool({})` with read-only and contribute tokens agrees with `tools/list`, includes `cloud_projects`, excludes `export_file`/`connect`, and rejects `describe_tool({ tool: "export_file" })` and `describe_tool({ tool: "connect" })`.

Acceptance: rerun every command in `tasks/T204-notebook-mcp-http/plan.md`. Record results in `tasks/T204-notebook-mcp-http/report.md` (round 2).

## Round 2 — accepted

Reviewer: Task lead. Implementer: Codex (`gpt-6.2-sol`, `scripts/codex-task.sh` round 2).

All 5 P2 findings from PR #189 Codex review round 1 were verified in the diff and covered by new regression tests.

Acceptance commands rerun independently by the reviewer:

| Command                                                                                                                                                                                                                                                    | Result                  |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| `pnpm format:check`, `pnpm docs:check`, `pnpm agent-docs:generated:check`, `pnpm components:check`, `pnpm typecheck`, `pnpm lint`, `pnpm deadcode`, `pnpm build`                                                                                           | all exit 0              |
| `pnpm exec vitest run apps/mcp-server/src/protocol.test.ts apps/server/src/notebook-mcp-identity.test.ts apps/server/src/notebook-mcp.test.ts apps/server/src/notebook-auth.test.ts apps/server/src/notebook-identity.test.ts apps/server/src/app.test.ts` | 6 files, 127/127 passed |
| `pnpm exec vitest run scripts/package-notebook-canvas.test.mjs`                                                                                                                                                                                            | 24/24 passed            |
| `node scripts/server-mode-check.mjs`                                                                                                                                                                                                                       | exit 0                  |

## Round 3 — changes requested (codex PR review round 2 on `08d30d05`)

Codex (`gpt-6.2-sol`) reported 0 P0/P1 and 4 P2 findings on `08d30d05`. All 4 are valid, concise, and non-redundant (`must-fix`):

1. **must-fix (P2) — Revalidate token permissions when queued work starts (`apps/server/src/mcp/http-routes.ts`).**
   - Inside the `session.tryRun(...)` callback, immediately before calling `handleMcpJsonRpcMessage`, re-resolve the request's token via `identity.resolve(c.req.raw)` (cheap on a cache hit, and enforces revocation/scope downgrade if the queue waited past the 60s cache window).
   - Verify `fresh.ok` (if `!fresh.ok`, return the same 401/503 HTTP response with `WWW-Authenticate: Bearer` on 401), verify `fresh.profile.id === session.userId && fresh.profile.tokenId === session.tokenId` (else 404), and dispatch `cloudHandler(session, fresh.profile)` with the fresh principal!
   - Tests: hold an earlier queued operation while advancing the injected clock past 60s and revoking or downgrading the token on the stub, then release — assert the queued mutation gets 401 (revoked) or `SCOPE_MISSING` (downgraded) without executing the mutation.

2. **must-fix (P2) — Preserve the open editor's undo history when renaming (`apps/server/src/mcp/cloud-session.ts`, `apps/editor/src/headless/local-editor.ts`, `apps/server/src/mcp/headless-types.d.ts`).**
   - Instead of constructing a new `createLocalEditor` when renaming an open project (or normalizing the name after `project_code` replace), apply the existing `rename_project` project transaction on the bound editor (via `editor.controller` / a clean helper on `createLocalEditor`), persist the resulting serialized project through the revision-checked PostgreSQL `save()`, and keep the same bound `editor` + `operationSession` so undo/redo history is preserved.
   - Note: if `save()` fails (e.g. `CLOUD_REVISION_CONFLICT`), `this.active` is still cleared to `null` as before so stale state is never retained.
   - Tests: place a component via `circuit_place`, rename the open project via `cloud_projects({ action: "rename", name })`, then undo through the active editor (`apply_actions` `undo`) and verify undo history still works instead of failing or doing nothing!

3. **must-fix (P2) — Close pending queues when MCP sessions are removed (`apps/server/src/mcp/session-registry.ts`, `apps/server/src/mcp/cloud-session.ts`, `apps/server/src/mcp/http-routes.ts`).**
   - Add a `close()` method (and `closed` state) on `CloudMcpSession`, called by `CloudMcpSessionRegistry` whenever a session is removed via `remove()` (`DELETE /mcp`) or evicted (idle expiry or 128-session LRU eviction).
   - Once closed: `tryRun` rejects new work immediately, and any queued callback that has not started yet checks `session.isClosed` when its turn arrives and aborts without executing the tool (returning HTTP 404 in `http-routes.ts`), while letting an already-running operation finish settling cleanly. Also clear `active = null` once drained/closed so evicted sessions release editor memory promptly.
   - Tests: hold an in-progress call on a session, enqueue a second mutation call, issue `DELETE /mcp` (returns 204), release the first call — assert the queued second mutation does NOT run and returns 404 (and no second write lands in PostgreSQL).

4. **must-fix (P2) — Normalize imported names before creating cloud projects (`apps/server/src/mcp/cloud-session.ts`).**
   - Extract one shared `normalizeProjectName(raw, fallback)` helper (trimmed, ≤ 120 chars, `.toWellFormed().trimEnd()`, fallback when empty) and apply it consistently in both `persist()` AND `cloud_projects` `create` (when importing `projectText` or `spiceText` without an explicit `args.name` override), updating `project = { ...project, name: normalized }` before constructing/serializing/saving so `cloud_projects.name` and `parseProject(projectText).name` always agree — including for valid imported projects with leading/trailing whitespace or names > 120 characters.
   - Tests: import `projectText` with surrounding whitespace (`"  Padded Name  "`) and with a >120-char name (no `args.name`) → both succeed and produce identical normalized names in DB summary, `parseProject(projectText).name`, and the active editor.

Acceptance: rerun every command in `tasks/T204-notebook-mcp-http/plan.md`. Record results in `tasks/T204-notebook-mcp-http/report.md` (round 3).

## Round 3 — accepted

Reviewer: Task lead. Implementer: Codex (`gpt-6.2-sol`, `scripts/codex-task.sh` round 3).

All 4 P2 findings from PR #189 Codex review round 2 were verified in the diff and covered by new regression tests.

Acceptance commands rerun independently by the reviewer:

| Command                                                                                                                                                                                                                                                    | Result                  |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| `pnpm format:check`, `pnpm docs:check`, `pnpm agent-docs:generated:check`, `pnpm components:check`, `pnpm typecheck`, `pnpm lint`, `pnpm deadcode`, `pnpm build`                                                                                           | all exit 0              |
| `pnpm exec vitest run apps/mcp-server/src/protocol.test.ts apps/server/src/notebook-mcp-identity.test.ts apps/server/src/notebook-mcp.test.ts apps/server/src/notebook-auth.test.ts apps/server/src/notebook-identity.test.ts apps/server/src/app.test.ts` | 6 files, 131/131 passed |
| `pnpm exec vitest run scripts/package-notebook-canvas.test.mjs`                                                                                                                                                                                            | 24/24 passed            |
| `node scripts/server-mode-check.mjs`                                                                                                                                                                                                                       | exit 0                  |

## Reviewer fix after codex PR review round 3

Codex (`gpt-6.2-sol`) round 3 on `48e26158` reported 0 P0/P1, 1 P2, and 1 P3. Both were concise and fixed directly by the task lead:

1. **P2 — Normalize browser-saved padded names before establishing MCP undo history (`apps/server/src/mcp/cloud-session.ts`)**: `cloud_projects.open` now normalizes `parsed.name` before creating the editor baseline so the first edit never adds a separate rename transaction that blocks `undo`/`redo`. Covered by a browser-to-MCP regression test in `apps/server/src/notebook-mcp.test.ts`.
2. **P3 — Resolve tool-contract resources through the scoped cloud catalog (`apps/server/src/mcp/cloud-handler.ts`)**: `resources/read` for `analog-canvas://contract/tools/{name}` (with optional `operations`/`field`) and `analog-canvas://contract/edits/{kind}` now enforces the same scope-filtered cloud catalog as `describe_tool` (including `cloud_projects`, excluding stdio-only and unauthorized tools). Covered by a regression test in `apps/server/src/notebook-mcp.test.ts`.

Acceptance rerun: all static/lint/deadcode/build checks exit 0; `vitest` 6 files 133/133 passed; `scripts/package-notebook-canvas.test.mjs` 24/24 passed; `node scripts/server-mode-check.mjs` exit 0.

## Reviewer fix after codex PR review round 4

Codex (`gpt-6.2-sol`) round 4 on `d3feb812` reported 0 P0/P1, 1 P2, and 2 P3s. Fixed the P2 directly:

1. **P2 — Preserve saved Cloud Project summary name on schematic edits (`apps/server/src/mcp/cloud-session.ts`)**: `cloud_projects.open` now prefers a non-empty `summary.name` over an older embedded `parsed.name` when normalizing the editor baseline, so reopening a browser-renamed project and placing a component preserves the saved summary name. Pinned with an assertion in `apps/server/src/notebook-mcp.test.ts`.
2. **P3s deferred** (sub-action schema pruning in `describe_tool` and custom cloud quickstart resource): non-blocking polish; runtime scope/action guards and `cloudServerInfo.instructions` already enforce and guide the browserless workflow.

## Reviewer fix after codex PR review round 5 (owner's decision)

Codex (`gpt-6.2-sol`) round 5 on `9c451a67` reported 0 P0/P1 and 2 P2s. Per the owner's decision:

1. **P2 fixed — Refresh default cell roster after Project Code replacement (`apps/server/src/mcp/cloud-session.ts`)**: Added `EditorHttp.status()` (matching `LocalAgentHttp.status()`) and updated `EditorClient.refreshProjectStructure(project)` to call `updateDocumentRoster` with `project.topDocumentId` so subsequent calls omitting `documentId` (`get_context`, `verify`, etc.) immediately target the new top cell. Covered by a regression test in `apps/server/src/notebook-mcp.test.ts`.
2. **P2 declined — Raw `advanced_transact` padded `rename_project`**: Standard cloud rename (`cloud_projects.rename`) validates trimmed 1–120 character names and `project_code.replace` folds normalization into its single undo step; rewriting raw low-level `advanced_transact` payloads adds coupling for an extreme corner case. Recorded inline and on the PR.

## Reviewer fix after codex PR review round 6

Codex (`gpt-6.2-sol`) round 6 on `022d3cfb` reported 0 P0/P1 and 1 P2. Fixed directly by the task lead:

1. **P2 — Target the current top Cell when `documentId` is omitted (`apps/server/src/mcp/cloud-session.ts`)**: Added `documentIdsOf(project)` so `project.topDocumentId` is always ordered first in `documentIds` across `EditorHttp.resumeConnector()`, `EditorHttp.status()`, and `EditorClient.refreshProjectStructure()`. Updated `apps/server/src/notebook-mcp.test.ts` to pin both replacing `project_code` with a multi-Cell project (`[main, amp_top]`, `topDocumentId: "amp_top"`) and reopening that project in a fresh MCP session.

## Reviewer fix after codex PR review round 7

Codex (`gpt-6.2-sol`) round 7 on `82103cba` reported 0 P0/P1 and 2 P2s in `apps/server/src/mcp/session-registry.ts`. Fixed both directly:

1. **P2 — Per-owner session quota (`apps/server/src/mcp/session-registry.ts`)**: Bounded each owner to 8 active MCP sessions (evicting that owner's oldest session first) while retaining the 128-session global LRU cap so a single reconnecting client cannot displace unrelated users' sessions.
2. **P2 — Periodic idle-expiry sweep & shutdown cleanup (`apps/server/src/mcp/session-registry.ts`, `apps/server/src/mcp/http-routes.ts`, `apps/server/src/app.ts`, `apps/server/src/server-main.ts`)**: Added an `.unref()`'d periodic sweep that closes expired sessions and clears itself automatically when the registry empties, plus `dispose()` wired into `startServer().close()`. Covered by unit tests in `apps/server/src/mcp/session-registry.test.ts`.
