# T204 — Notebook-mode Streamable HTTP MCP reusing Silicon-Notebook MCP tokens

- Branch: `mcp_token_integration_silicon`
- Base: `main` at `f45c0797`
- Status: approved
- Plan review: self-checked against auto-canvas and silicon-notebook code; Codex model: `gpt-6.2-astra`

## Goal

Expose a browserless, full-tool-granularity Streamable HTTP MCP endpoint at `<basePath>/mcp` (e.g. `/canvas/mcp` under Silicon-Notebook's `/@notebook` integration mount) in `AUTO_CANVAS_AUTH=notebook` mode. External MCP clients (Claude Code, Codex CLI, Cursor) authenticate using the user's existing Silicon-Notebook Agent MCP token (`snm_<token_id>.<secret>`), edit/inspect/verify/render the user's PostgreSQL Cloud Projects directly through the real headless editor engine (`apps/editor/src/headless`) and `@icm/mcp-server` tool catalog without opening a browser, and persist every mutation back to PostgreSQL with optimistic revision protection so the user can open `/canvas/?project=<id>` in a browser at any time to view the latest circuit.

## Context

Verified facts in `auto-canvas`:

- **Notebook mode routing & mount**: `apps/server/src/server-main.ts:109-128` strips `/@notebook` via `stripIntegrationMount` (`apps/server/src/integration-mount.ts:8-13`), so a request to `/@notebook/canvas/mcp` reaches Hono as `/canvas/mcp` (and inside `registerNotebook` as `/mcp` after `basePath`). Silicon-Notebook's `frontend/next.config.mjs:49-53` already rewrites `/canvas/:path*` to `<CANVAS_PROXY_TARGET>/@notebook/canvas/:path*`, so `/canvas/mcp` reaches `auto-canvas` without changing Next.js rewrite rules.
- **Notebook mode identity**: `apps/server/src/notebook-identity.ts` implements direct proxy-free loopback HTTP (`directNotebookGet`, `readNotebookCapped`, `loopbackLookup`), 5s deadline, 64 KiB body cap, 32 in-flight validation cap, deduplication, and 60s dual-clock (monotonic + wall) SHA-256 token cache against `GET /api/me`.
- **Agent relay stays off in notebook mode**: `apps/server/src/app.ts:47-50, 254-257` and `apps/server/src/server-main.ts:83-85, 138-150` keep `/api/agent/*` and WebSocket upgrades returning 404 in notebook mode. Keep that invariant unchanged; the new remote MCP endpoint lives at `/mcp` (and `/mcp/`) and `/api/mcp/onboarding`.
- **Cloud Projects storage**: `apps/server/src/projects.ts` owns PostgreSQL `cloud_projects` and `cloud_project_versions` CRUD, canonical `parseProject`/`serializeProject`, 2 MiB text cap, `renderPreview(project)`, optimistic `revision` locking (`FOR UPDATE` + snapshot newest 3 versions), and `AUTO_CANVAS_PROJECT_LIMIT`.
- **Existing MCP protocol & full tool surface**:
  - `apps/mcp-server/src/protocol.ts` implements zero-dependency JSON-RPC 2.0 MCP dispatch (`initialize`, `ping`, `tools/list`, `tools/call`, `resources/list`, `resources/templates/list`, `resources/read`) for protocol versions `2025-06-18`, `2025-03-26`, `2024-11-05`.
  - `apps/mcp-server/src/operations.ts` + `apps/mcp-server/src/focused-tools.ts` + `apps/mcp-server/src/resources.ts` implement the full tool catalog: `describe_tool`, `get_context`, `inspect`, `search`, `verify`, `render`, `apply_actions`, `advanced_transact`, `circuit_place`, `circuit_wire`, `circuit_transform`, `circuit_selection`, `circuit_view`, `circuit_text`, `circuit_properties`, `project_code`, `netlist_code`, `project_cells`, `user_components`, plus `analog-canvas://*` resources.
  - **Security boundary in `apps/mcp-server/src/file-operations.ts:118-120`**: `export_file` and `import_file` read/write arbitrary local filesystem paths. They MUST NOT be exposed on the remote HTTP MCP server. `connect`, `disconnect`, `connection_status`, and `gallery_circuits` MUST also be excluded in browserless cloud mode.
- **Existing headless editor**: `apps/editor/src/headless/local-editor.ts` (`createLocalEditor`, `LOCAL_AGENT_SCOPES`) runs the real `EditorDocumentController`, `BrowserAgentHost`, `BrowserAgentFileHost`, `BrowserAgentProjectHost`, and `createAgentCircuitService` in Node without a browser. `apps/mcp-server/src/local-mode.ts:221-386` demonstrates wrapping `LocalEditor` inside an `AgentHttpClient` + `ConnectorStore` subclass so every `@icm/mcp-server` operation works verbatim.
- **Bundling & offline package guard**: `scripts/lib/server-bundle.mjs:105-130` (`scanBundle`) scans `apps/server/dist/cli.js` and rejects any non-Node-builtin static import or non-literal `import()`/`require()`. `scripts/lib/headless-bundle.mjs` bundles `apps/editor/src/headless/index.ts` with `define: { __ANALOG_CANVAS_MCP_VERSION__: JSON.stringify(version) }` and `ssr: { noExternal: true }`. Any headless integration in `apps/server` must preserve `scanBundle` cleanliness and work in both `vitest`, `node apps/server/dist/cli.js`, and `scripts/package-notebook-canvas.test.mjs`.
- **Workspace dependencies**: `@icm/mcp-server`, `@icm/agent-client`, and `zod` are already linked in `apps/server/package.json` and `pnpm-lock.yaml`.

Verified facts in Silicon-Notebook (cross-repo contract):

- Silicon-Notebook's `GET /api/me` (`backend/app/api/system_routes.py:96-98`) depends on `get_current_user` (`backend/app/api/deps.py:232-246`), which ONLY resolves web login sessions (`resolve_session`) and **rejects** MCP tokens.
- Silicon-Notebook's MCP tokens have format `^snm_([^.]+)\.(.+)$` (`backend/app/services/memory_service.py:83`) and are authenticated via `resolve_agent_token_status` returning `AgentPrincipal` with `owner_id`, `token_id`, `profile_id`, `profile_name`, `scopes` (subset of `read`, `ask`, `contribute`, `manage`, `delete`), `default_notebook_id`, `notebook_ids`.
- Therefore, `auto-canvas` verifies `snm_` tokens against a dedicated loopback introspection endpoint on `AUTO_CANVAS_NOTEBOOK_API`: **`GET /api/agent-mcp/me`** (sending only `Authorization: Bearer <token>`). Silicon-Notebook will expose that endpoint in a paired change; `auto-canvas` pins and tests the exact HTTP contract with a loopback stub server (mirroring `notebook-auth.test.ts` and `notebook-identity.test.ts`).

## Scope

Owned paths (may be created, edited or deleted):

- `apps/mcp-server/src/protocol.ts`, `apps/mcp-server/src/protocol.test.ts`, `apps/mcp-server/src/index.ts`
- `apps/server/package.json`, `apps/server/tsconfig.json`
- `apps/server/src/**`
- `scripts/lib/server-bundle.mjs`, `scripts/package-headless.mjs`, `scripts/package-notebook-canvas.mjs`, `scripts/package-notebook-canvas.test.mjs`, `scripts/server-mode-check.mjs`
- `docs/specs/server.md`, `integrations/silicon-notebook/README.md`
- `knip.config.js` (only if strictly needed for `#headless` or server entry recognition)

Out of scope (do not change):

- `apps/editor/src/**` (reuse `apps/editor/src/headless` as-is unless a tiny non-breaking type/export tweak is strictly necessary; do not alter browser UI or editor builds)
- `apps/server/src/agent-relay/**` and standalone `accounts`/`local` HTTP contracts
- `apps/server/src/migrations/**` (no schema migration required; existing `users`, `cloud_projects`, `cloud_project_versions`, `user_components` tables suffice)
- `docs/agent/**` generated artifacts (do not drift `pnpm agent-docs:generated:check`)
- `pnpm-lock.yaml` (dependencies are already linked)

## Steps

1. **Extract transport-agnostic MCP JSON-RPC dispatcher in `apps/mcp-server`**:
   - In `apps/mcp-server/src/protocol.ts`, extract an exported helper (e.g. `handleMcpJsonRpcMessage(handler, serverInfo, message)` or `dispatchMcpRequest`) that handles JSON-RPC 2.0 validation, `initialize`, `notifications/initialized`, `ping`, `tools/list`, `tools/call`, `resources/list`, `resources/templates/list`, and `resources/read`, returning either `{ kind: "notification" }` or `{ kind: "response", body: JsonRpcResponse, protocolVersion?: string }`.
   - Keep `McpStdioServer` behavior 100% identical by delegating to the extracted helper; export the helper and response types from `apps/mcp-server/src/index.ts`.
   - Keep `apps/mcp-server/src/protocol.test.ts` passing and add unit coverage for the extracted dispatcher.

2. **Extract reusable Cloud Project persistence store in `apps/server/src/cloud-project-store.ts`**:
   - Factor the PostgreSQL `cloud_projects` / `cloud_project_versions` CRUD operations out of `apps/server/src/projects.ts` into `apps/server/src/cloud-project-store.ts` (`listCloudProjects`, `getCloudProject`, `createCloudProject`, `updateCloudProject`, `deleteCloudProject`), keeping `apps/server/src/projects.ts` thin and preserving 100% of its existing HTTP status codes, JSON shapes, revision conflict handling, version snapshots (retaining newest 3), 2 MiB UTF-8 limit, 120-char name cap, and preview SVG rendering.
   - Ensure `createCloudProject` supports creating an empty default project (using `createEmptyProject` with a single `main` cell, `topDocumentId = "main"`) as well as canonical `projectText`.

3. **Implement Silicon-Notebook MCP token verification in `apps/server/src/notebook-mcp-identity.ts`**:
   - Implement `createNotebookMcpIdentity` reusing the direct proxy-free loopback transport (`directNotebookGet`, `readNotebookCapped`) and security invariants from `apps/server/src/notebook-identity.ts`:
     - Strictly accept only `Authorization: Bearer <token>` matching `/^Bearer (snm_[A-Za-z0-9._~+/=-]{1,508})$/u`. Any missing, non-`snm_`, malformed, whitespace, or control-char header immediately returns `{ ok: false, status: 401 }` without contacting Silicon-Notebook.
     - Request `GET /api/agent-mcp/me` on `notebookApi` (with only `Authorization: Bearer <token>`, `redirect: "manual"`, 5s deadline, 64 KiB body cap).
     - Validate response JSON strictly:
       - `id`: non-empty string ≤ 200 chars, `!== "local"`
       - `display_name`: string (trimmed, well-formed, ≤ 80 code points, fallback to `id`)
       - `role`: string (`isAdmin: role === "admin"`)
       - `token_id`: non-empty string ≤ 200 chars
       - `profile_id`: string ≤ 200 chars
       - `profile_name`: string ≤ 200 chars
       - `scopes`: array of strings; keep recognized Silicon-Notebook tiers (`"read" | "ask" | "contribute" | "manage" | "delete"`) in a deduplicated `ReadonlySet<NotebookMcpScope>`
       - `default_notebook_id`: optional `string | null`
       - `notebook_ids`: optional `string[]` (default `[]`)
     - 401 from Silicon-Notebook → `{ ok: false, status: 401 }`; anything else/timeout/malformed → `{ ok: false, status: 503 }`.
     - Upsert `users` row via `onProfile` (same SQL & 5s timeout/lateWrite guard as `notebook-identity.ts`).
     - Cache validated principals by SHA-256 of raw token for 60s on dual clocks (monotonic + wall), capacity 10,000, max 32 in-flight validations, deduplicating concurrent validations for the same token; never cache failures; never log tokens, Authorization headers, or response bodies.
   - Add thorough unit tests in `apps/server/src/notebook-mcp-identity.test.ts` covering token format rejection (including rejecting regular non-`snm_` session tokens), valid/malformed payloads, scopes parsing, 401/503 handling, 60s dual-clock expiry, concurrency deduplication, and no-secret-logging.

4. **Wire headless editor loading cleanly for `vitest`, `tsc`, `node dist/cli.js`, and `bundleServer`**:
   - Configure `apps/server` to load `createLocalEditor`, `LOCAL_AGENT_SCOPES`, and `NETLIST_PROFILE_IDS` from `apps/editor/src/headless` without any non-literal `import()` and without `tsc` compiling `apps/editor/src/**`:
     - In `apps/server/package.json`, add subpath import `"#headless": { "development": "../editor/src/headless/index.ts", "default": "./dist/headless/analog-canvas-headless.mjs" }` (verify `tsc -p tsconfig.json` with a local `apps/server/src/mcp/headless-types.d.ts` or typed wrapper, and update `apps/server/package.json`'s `build` script to also bundle `apps/server/dist/headless/analog-canvas-headless.mjs` via `node ../../scripts/package-headless.mjs apps/server/dist/headless`).
     - In `scripts/lib/server-bundle.mjs`, pass `define: { __ANALOG_CANVAS_MCP_VERSION__: JSON.stringify(version) }` (matching `scripts/lib/headless-bundle.mjs`, read from `config/agent-mcp-distribution.json`) so `bundleServer` inlines `#headless` cleanly into `apps/server/dist/cli.js` and `scanBundle` passes with zero relaxations!
     - Verify `scripts/package-notebook-canvas.test.mjs` and `pnpm deadcode` pass with this setup.

5. **Build the browserless Cloud MCP runtime (`apps/server/src/mcp/cloud-session.ts` & `apps/server/src/mcp/cloud-handler.ts`)**:
   - Create a per-session cloud editor runtime (`CloudMcpSession`) bound to `{ userId, tokenId, basePath, publicOrigin }`:
     - Holds at most one active in-memory `createLocalEditor({ project, process })` for the currently opened personal Cloud Project (`{ projectId, name, cloudRevision, lastSerializedText, editor, operationSession }`), plus a per-session serialized execution queue so concurrent HTTP calls on one session never race.
     - Subclass `AgentHttpClient` + `ConnectorStore` (following `apps/mcp-server/src/local-mode.ts`'s `LocalAgentHttp` pattern):
       - Routes `circuit`, `files`, and `projects` directly to the active `LocalEditor`.
       - Refuses browser-only figure downloads (`svg`/`png`/`pdf` via `files` download) with a clear hint to use `render` for formal SVG.
       - After any call that changes `serializeProject(editor.project)` compared to `lastSerializedText`, atomically persists back to PostgreSQL via `updateCloudProject(..., { expectedRevision: cloudRevision })` (updating `preview_svg` and `cloud_project_versions` automatically).
       - If PostgreSQL returns `revision-conflict` (concurrent browser edit!), do NOT silently overwrite: revert or mark the in-memory editor stale and throw `AgentSessionError("CLOUD_REVISION_CONFLICT", "Project was modified elsewhere (e.g. in the browser); call cloud_projects with action 'open' to reload the latest revision before retrying.", "request-rejected")`.
       - Implement `project_cells` (`list-projects`, `list-cells`, `import-cell`) against `cloud-project-store.ts` for the caller's own projects (no external HTTP needed) so cross-project Cell reuse works in browserless cloud mode.
     - Define the `cloud_projects` MCP tool (using `zod` input validation, consistent error formatting):
       - `action: "list"`: lists the user's personal Cloud Projects with `id`, `name`, `revision`, `updatedAt`, `favorite`, `isOpen`, and `viewUrl` (`<publicOrigin><basePath>/?project=<id>`).
       - `action: "status"`: reports the currently open Cloud Project in this session (or `null`) with `viewUrl`.
       - `action: "open"`: `{ projectId, process? }` — loads (or reloads) that Cloud Project from PostgreSQL into `createLocalEditor`, sets it as active, and returns `{ project, viewUrl, documentIds, topDocumentId }`.
       - `action: "create"`: `{ name?, process?, projectText?, spiceText? }` — creates a new Cloud Project in PostgreSQL (empty single-`main`-cell project by default, or from canonical `projectText`, or by importing inline `spiceText` through the headless file/SPICE import flow), opens it immediately in the session, and returns `{ project, viewUrl, documentIds, topDocumentId }`.
       - `action: "rename"`: `{ projectId?, name }` — renames the target (or currently open) Cloud Project in PostgreSQL.
       - `action: "delete"`: `{ projectId }` — deletes the Cloud Project from PostgreSQL (unbinding it if currently open).
     - Compose the full MCP tool catalog (`cloud-handler.ts`):
       - Include `cloud_projects` + all full-granularity `@icm/mcp-server` circuit tools: `describe_tool`, `get_context`, `inspect`, `search`, `verify`, `render`, `apply_actions`, `advanced_transact`, `circuit_place`, `circuit_wire`, `circuit_transform`, `circuit_selection`, `circuit_view`, `circuit_text`, `circuit_properties`, `project_code`, `netlist_code`, `project_cells`, `user_components` (backing `user_components` read/list/insert against PostgreSQL `user_components` or cleanly scoping unsupported operations), plus all MCP resources (`listResourceEntries`, `listResourceTemplates`, `readResourceContent`).
       - Explicitly exclude `connect`, `disconnect`, `connection_status`, `export_file`, `import_file`, and `gallery_circuits`.
       - Calling any circuit tool when no Cloud Project is open returns a clear tool error (`NO_ACTIVE_PROJECT`) instructing the agent to call `cloud_projects` (`list`, `open`, or `create`).
       - Enforce live Silicon-Notebook token scopes on both `tools/list` filtering and `tools/call` / `resources/*` execution:
         - Always listed: `describe_tool`; `cloud_projects` is listed whenever the token has any of `read`, `contribute`, `manage`, `delete`.
         - Read tier (`read`): `get_context`, `inspect`, `search`, `verify`, `render`, `netlist_code`, `project_code` (read actions), `project_cells` (`list-projects`, `list-cells`), `user_components` (read/list), `cloud_projects` (`list`, `status`, `open`), and `resources/*`.
         - Edit tier (`contribute` or `manage`): `circuit_place`, `circuit_wire`, `circuit_transform`, `circuit_selection`, `circuit_view`, `circuit_text`, `circuit_properties`, `apply_actions`, `advanced_transact`, `project_code` (write actions), `project_cells` (`import-cell`), `user_components` (write/insert), `cloud_projects` (`create`, `rename`).
         - Delete tier (`delete`): `cloud_projects` (`delete`).
         - Unauthorized calls return a structured MCP tool error (`isError: true`) naming `SCOPE_MISSING` and the required Silicon-Notebook permission tier.
       - Provide cloud-specific MCP `serverInfo` (`name: "analog-canvas"`, `version: MCP_SERVER_VERSION`, concise cloud `instructions` explaining `cloud_projects` workflow, `viewUrl`, full circuit tools, and resources).

6. **Implement Streamable HTTP MCP transport & onboarding endpoint in `apps/server/src/mcp/http-routes.ts` and mount in `apps/server/src/app.ts`**:
   - Register routes inside `registerNotebook` only (so `local` and `accounts` modes are untouched):
     - `GET /api/mcp/onboarding` (public GET only — bypasses `/api/*` session auth, just like `/api/health` and `/api/integration/ready.json`, while `HEAD` still requires auth):
       - Rejects any query string or `Authorization` header with 400 (never accept credentials on the onboarding URL).
       - Returns `text/markdown` with `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, documenting `<publicOrigin><basePath>/mcp`, `Authorization: Bearer <SILICON_NOTEBOOK_AGENT_TOKEN>`, Claude Code & Codex CLI setup snippets, permission tiers, and the `cloud_projects` → edit → browser `viewUrl` workflow.
     - `POST /mcp` and `POST /mcp/` (identical handler, no slash redirect):
       - Always sets `Cache-Control: private, no-store`.
       - Rejects `Sec-Fetch-Site: cross-site` with 403 `forbidden`.
       - Authenticates via `notebookMcpIdentity.resolve(c.req.raw)`: 401 (`WWW-Authenticate: Bearer`) or 503 (`identity-unavailable`).
       - Validates `Content-Type` (`application/json`, else 415) and body size ≤ 4 MiB (else 413).
       - Parses JSON-RPC 2.0 single object (reject batch arrays / invalid JSON with 400).
       - `initialize`: creates a session in `CloudMcpSessionRegistry` (30-min idle TTL, max 128 sessions with LRU eviction, bound to `(userId, tokenId)`), runs `handleMcpJsonRpcMessage`, returns 200 JSON with `Mcp-Session-Id` and `MCP-Protocol-Version` headers.
       - Non-`initialize`: requires `Mcp-Session-Id` header (400 if missing); looks up session and verifies `session.userId === principal.id && session.tokenId === principal.tokenId` (404 if missing/expired/different owner or token). Updates `session.principal` with the latest live principal (so live scope changes apply after cache TTL without restarting), dispatches JSON-RPC, returns 202 (empty body) for notifications or 200 JSON with `Mcp-Session-Id` header for requests.
     - `DELETE /mcp` and `DELETE /mcp/`: authenticates token, deletes caller's own `Mcp-Session-Id` if owned (204), else 404.
     - `GET /mcp` and `GET /mcp/`: authenticates token (or returns 405 with `Allow: POST, DELETE` after auth, `Cache-Control: private, no-store`).
     - Ensure `registerNotebook`'s `Cache-Control: private, no-store` middleware covers `/mcp` and `/mcp/` responses as well as `/api/*` (including 401/403/404/405/503).
     - Ensure any cleanup timer in `CloudMcpSessionRegistry` is `.unref()`'d so `server.close()` and tests exit promptly without hanging.

7. **End-to-end integration tests with real PostgreSQL, real headless editor, and stub Silicon-Notebook**:
   - Add `apps/server/src/notebook-mcp.test.ts` using real PostgreSQL (isolated schema) and a loopback stub Silicon-Notebook server serving both `GET /api/me` and `GET /api/agent-mcp/me`:
     - Auth & isolation:
       - Missing token, non-`snm_` session token, invalid/revoked `snm_` token → 401 with `Cache-Control: private, no-store`.
       - `Sec-Fetch-Site: cross-site` → 403.
       - Session hijacking test: Alice's `Mcp-Session-Id` presented with Bob's `snm_` token (or Alice's other `snm_` token) → 404.
       - `GET /mcp` → 405; `DELETE /mcp` terminates session → subsequent request gets 404.
       - `GET /api/mcp/onboarding` works unauthenticated, returns `/canvas/mcp` URL, rejects `?token=...` or `Authorization` header with 400.
       - Standalone `local` and `accounts` modes return 404 for `/mcp` and `/api/mcp/onboarding`.
       - `/api/agent/*` still returns 404 in notebook mode.
     - Scope enforcement:
       - Read-only token (`["read"]`): `tools/list` hides edit tools (`circuit_place`, `apply_actions`, etc.) and `export_file`/`import_file`/`connect`/`gallery_circuits` are never listed; calling `circuit_place` or `cloud_projects({ action: "create" })` fails with `SCOPE_MISSING`; `list`/`open`/`inspect`/`verify`/`render`/`netlist_code` succeed.
       - Contribute token (`["read", "contribute"]`): `cloud_projects({ action: "create" })` + `circuit_place` + `circuit_wire` + `verify` + `render` + `netlist_code` succeed end-to-end; `cloud_projects({ action: "delete" })` fails with `SCOPE_MISSING`.
       - Delete token (`["read", "delete"]`): `cloud_projects({ action: "delete" })` deletes the project.
     - Real persistence & browser interoperability:
       - Create a project via MCP (`cloud_projects`), place a transistor/resistor with `circuit_place`, wire or set properties, verify with `verify`, render SVG with `render`, export SPICE with `netlist_code`.
       - Immediately read the project through the normal web API `GET /canvas/api/projects/:id` and `GET /canvas/api/projects/:id/preview.svg` using Alice's web session token (`GET /api/me`) — verify the placed components, incremented `revision`, non-empty `preview.svg`, and version snapshot exist in PostgreSQL, and verify `viewUrl` matches `/canvas/?project=<id>`.
       - Concurrent edit protection: mutate the project via `PUT /canvas/api/projects/:id` (simulating a browser save), then attempt an MCP edit on the stale session → verify `CLOUD_REVISION_CONFLICT` without clobbering the browser save, then `cloud_projects({ action: "open" })` reloads the new revision and subsequent MCP edits succeed.
       - Inline SPICE import via `cloud_projects({ action: "create", spiceText })` creates a valid cloud project.
   - Extend `scripts/server-mode-check.mjs` (or verify it still passes cleanly on the built `apps/server/dist/cli.js`, including hitting `/@notebook/canvas/mcp` against the built binary!).

8. **Update documentation**:
   - Update `docs/specs/server.md` (under `Notebook identity mode`): document `/mcp` (Streamable HTTP), `GET /api/agent-mcp/me` loopback contract, Silicon-Notebook scope mapping, excluded local-disk/pairing tools, headless cloud persistence, and `GET /api/mcp/onboarding`.
   - Update `integrations/silicon-notebook/README.md`: document `/canvas/mcp` token reuse and the paired Silicon-Notebook `GET /api/agent-mcp/me` endpoint contract.

## Acceptance

Run from the repository root; all must pass.

```bash
pnpm format:check                                                                  # expected: exit 0
pnpm docs:check                                                                    # expected: exit 0
pnpm agent-docs:generated:check                                                    # expected: exit 0
pnpm components:check                                                              # expected: exit 0
pnpm typecheck                                                                     # expected: exit 0
pnpm lint                                                                          # expected: exit 0
pnpm deadcode                                                                      # expected: exit 0
pnpm build                                                                         # expected: exit 0
pnpm exec vitest run apps/mcp-server/src/protocol.test.ts apps/server/src/notebook-mcp-identity.test.ts apps/server/src/notebook-mcp.test.ts apps/server/src/notebook-auth.test.ts apps/server/src/notebook-identity.test.ts apps/server/src/app.test.ts  # expected: exit 0
pnpm exec vitest run scripts/package-notebook-canvas.test.mjs                      # expected: exit 0
node scripts/server-mode-check.mjs                                                 # expected: exit 0
```

Behavioral checks:

- Built `apps/server/dist/cli.js` in notebook mode serves `/@notebook/canvas/mcp` without needing `vite` or a browser, and `bundleServer` (`scripts/package-notebook-canvas.test.mjs`) passes `scanBundle` with zero non-builtin/dynamic imports.
- A circuit created and edited purely through `/canvas/mcp` (using `circuit_place` / `circuit_wire` / `verify` / `render`) is immediately visible via `GET /canvas/api/projects/:id` and `GET /canvas/api/projects/:id/preview.svg` for the same user, with no browser session needed during editing.
- No `export_file`, `import_file`, `connect`, `disconnect`, `connection_status`, or `gallery_circuits` tool is listed or callable on `/canvas/mcp`.

## Notes for the implementer

- Do not install packages or modify `pnpm-lock.yaml` — `@icm/mcp-server`, `@icm/agent-client`, and `zod` are already linked in `apps/server/package.json`.
- Never log Bearer tokens, `Authorization` headers, or Silicon-Notebook response bodies.
- Never allow a remote MCP tool to read or write server filesystem paths.
- Keep `scripts/lib/server-bundle.mjs`'s `scanBundle` strict: do not whitelist non-literal dynamic `import()`. Inline `#headless` via Vite SSR bundling during `bundleServer`.
- Keep `pnpm agent-docs:generated:check` passing (do not modify generated Agent docs unless their generator is intentionally run and consistent).
- Keep all timers (session sweepers, deadlines) `.unref()`'d and cleaned up on server shutdown so Vitest and `server-mode-check.mjs` exit cleanly.
- Record all command results and any nuances in `tasks/T204-notebook-mcp-http/report.md` following `tasks/_template/report.md`.
