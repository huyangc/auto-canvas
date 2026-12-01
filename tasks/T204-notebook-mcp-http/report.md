# T204 report — round 3

## Summary

Fixed all four round 3 findings on `mcp_token_integration_silicon`. Queued requests recheck authorization before dispatch and stop when their session closes. Open-project renames retain editor history, and imported names are normalized before the first save. All 11 acceptance commands passed.

## Steps

| Step | Status | Notes |
| --- | --- | --- |
| 1 | done | Reran the shared JSON-RPC dispatcher and stdio protocol tests. |
| 2 | done | Reused the Cloud Project store for revision-checked saves, previews and version snapshots. |
| 3 | done | Reused the Notebook MCP identity resolver when queued requests start. Reran the token and session identity suites. |
| 4 | done | Built the headless module and verified the offline server bundle with the strict import scan. |
| 5 | done | Applied the editor's rename transaction in place and normalized names on import and save. |
| 6 | done | Rechecked identity and scopes at queue dispatch. Closed sessions on DELETE, idle expiry and LRU eviction. |
| 7 | done | Added PostgreSQL-backed regressions for all four findings and reran the mounted built-server check. |
| 8 | done | Updated the server spec for authorization at dispatch and closure of queued work. The integration guide already documents the paired introspection contract. |

## Review findings addressed

1. **Authorization when work starts.** The route resolves the bearer credential again immediately before dispatch and checks the returned owner and token ID against the bound session. It keeps the usual HTTP error format for 401 and 503. PostgreSQL-backed tests hold an earlier write, expire the cached identity, then verify that revocation returns 401 with the bearer challenge and a scope downgrade returns `SCOPE_MISSING`. Only the earlier write reaches the database.
2. **Open editor history.** The bound editor applies `rename_project` and the same operation session retains its client. After a structural save, the client discards cached snapshots and revision hints so the next history action uses the current structure revision. Project Code replacement and its name normalization form one undo step. The tests undo the rename and the preceding component placement, redo both, then undo and redo a normalized Project Code replacement. The browser API confirms each persisted state. Failed saves still clear the active editor.
3. **Session closure.** The registry closes sessions on deletion, idle expiry and LRU eviction. A closed session refuses new work and queued callbacks skip dispatch. The running operation can settle before the editor is released. The DELETE regression verifies 204 on deletion, 404 for the queued mutation and exactly one committed write.
4. **Imported names.** A shared normalization function trims names, caps them at 120 UTF-16 code units, replaces unpaired surrogates and uses a fallback for empty names. Creation applies it to Project text and inline SPICE before serialization, and persistence uses the same function. The import regression checks padded and oversized names in the database summary, saved Project text and active editor.

## Acceptance results

Commands ran from the repository root. Database-backed checks used isolated schemas in the local `auto_canvas_test` PostgreSQL database and loopback Notebook stubs.

```text
pnpm format:check → 0. All matched files use Prettier code style.
pnpm docs:check → 0. Validated local Markdown links in 73 files.
pnpm agent-docs:generated:check → 0. 6 outputs, 0 stale.
pnpm components:check → 0. Validated 110 components, 38 electrical descriptors, 66 subcircuit descriptors, 106 Razavi symbol assets and 1 semantic primitive.
pnpm typecheck → 0. No TypeScript diagnostics.
pnpm lint → 0. 0 errors and 4,262 warnings across 2,188 files.
pnpm deadcode → 0. Knip reported one existing unused @internal tag hint for previewPlannerTransaction.
pnpm build → 0. Built the workspace and server headless module. Vite emitted build advisories, including the chunk-size advisory.
pnpm exec vitest run apps/mcp-server/src/protocol.test.ts apps/server/src/notebook-mcp-identity.test.ts apps/server/src/notebook-mcp.test.ts apps/server/src/notebook-auth.test.ts apps/server/src/notebook-identity.test.ts apps/server/src/app.test.ts → 0. 6 files, 131 tests passed.
pnpm exec vitest run scripts/package-notebook-canvas.test.mjs → 0. 24 tests passed, including the offline bundle and strict import scan.
node scripts/server-mode-check.mjs → 0. Built-server mode, mounted MCP, direct identity lookup and token-log checks passed.
```

## Investigation results

The built CLI served MCP at `/@notebook/canvas/mcp`. PostgreSQL integration tests verified that MCP placement and wiring appeared immediately in the browser project and preview APIs. The browser's concurrent save survived a stale MCP write. Reopening restored the ability to edit. The tests also verified that excluded tools were absent from discovery and rejected when called.

## Deviations and open questions

- Project Code name normalization shares the replacement's undo step so undo restores the full prior Project in one call.
- The paired Silicon-Notebook introspection contract was verified against a loopback stub. Deployment depends on the paired endpoint.
