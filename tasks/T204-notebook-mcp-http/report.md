# T204 report — round 2

## Summary

Addressed all five round 2 findings on `mcp_token_integration_silicon`. Cloud project names stay aligned across MCP and the browser API. Both MCP paths check origins and protocol headers, sessions cap pending work, and `describe_tool` uses the live cloud catalog. All 11 acceptance commands passed.

## Steps

| Step | Status | Notes |
| --- | --- | --- |
| 1 | done | Verified the existing shared JSON-RPC dispatcher and stdio behavior. Exported the shared tool contract schema, registry and edit lookup for cloud discovery. |
| 2 | done | Reused the existing Cloud Project store for canonical text, optimistic saves, previews and version snapshots. |
| 3 | done | Reran the notebook identity and authentication suites against the loopback stubs. |
| 4 | done | Built the headless workspace and verified the offline bundle with the existing strict import scan. |
| 5 | done | Synchronized names in the saved model, summary and active editor. Added per-session queue limits and scoped discovery. |
| 6 | done | Added origin, protocol-version and queue admission checks to both MCP paths. |
| 7 | done | Added regression coverage for the five findings and reran the PostgreSQL integration and built-server checks. |
| 8 | done | Documented the origin check, protocol header handling and queue limit in the server spec. The integration guide continues to document the paired introspection contract. |

## Review findings addressed

1. **Project names.** Rename validates a trimmed name of 1–120 characters and saves it in both the Project model and database summary. Named Project text and SPICE imports use the supplied name in both places. Project Code replacement trims and caps the name and falls back to the saved summary name when blank. Browser API regression tests verify the summary and parsed Project text after open and closed renames, named imports and code replacements. A read through the active editor also verifies the open rename.
2. **Origin.** Both MCP paths return 403 with `private, no-store` for an origin mismatch or a cross-site fetch. Tests cover an omitted origin, an exact match, a mismatch and an explicit public origin behind a Host-rewriting proxy.
3. **Protocol version.** POST after initialization and DELETE return 400 `unsupported-protocol-version` for values outside the shared list. Tests verify that an invalid header leaves the project list and session intact and that a supported or omitted header is accepted.
4. **Queue capacity.** Each session admits eight active and queued operations in total. Excess POSTs get 429 `session-busy` before entering the promise chain. A real PostgreSQL row lock holds the queue while the test observes the ninth request fail, then releases the lock so eight requests finish and a subsequent request succeeds. A scheduler test verifies capacity recovery when an operation rejects.
5. **Cloud discovery.** `describe_tool` matches `tools/list` under the current token scopes. It rejects excluded and unlisted tool targets and uses the canonical tool schemas for operation and field lookups. Tests cover read and contribute tokens, a live scope change, the cloud tool contract and a low-level edit contract.

## Acceptance results

Commands ran from the repository root. Database-backed checks used a temporary PostgreSQL 16 instance with isolated test schemas and loopback notebook stubs.

```text
pnpm format:check → 0. All matched files use Prettier code style.
pnpm docs:check → 0. Validated local Markdown links in 73 files.
pnpm agent-docs:generated:check → 0. 6 outputs, 0 stale.
pnpm components:check → 0. Validated 110 components, 38 electrical descriptors, 66 subcircuit descriptors, 106 Razavi symbol assets and 1 semantic primitive.
pnpm typecheck → 0. No TypeScript diagnostics.
pnpm lint → 0. oxlint reported 0 errors and 4,262 warnings across 2,188 files.
pnpm deadcode → 0. Both Knip passes completed with an unused @internal tag hint for previewPlannerTransaction.
pnpm build → 0. Built the workspace, including the server headless module. Vite emitted its config, browser compatibility and chunk-size advisories.
pnpm exec vitest run apps/mcp-server/src/protocol.test.ts apps/server/src/notebook-mcp-identity.test.ts apps/server/src/notebook-mcp.test.ts apps/server/src/notebook-auth.test.ts apps/server/src/notebook-identity.test.ts apps/server/src/app.test.ts → 0. 6 files, 127 tests passed.
pnpm exec vitest run scripts/package-notebook-canvas.test.mjs → 0. 24 tests passed, including the single offline bundle and its strict import scan.
node scripts/server-mode-check.mjs → 0. Mode boundaries, mounted MCP circuit operations, direct identity lookup and token-log checks passed.
```

## Investigation results

The acceptance suite confirmed that the built CLI serves `/@notebook/canvas/mcp`. Circuit placement and wiring through MCP persisted to PostgreSQL and were visible through the browser project and preview APIs. The browser's concurrent save survived a stale MCP write, and edits succeeded after reopening. Excluded stdio tools were absent from discovery and rejected when called.

## Deviations and open questions

- When a save changes the live model's name, the session rebinds the editor after the revision-checked write and retains the selected Process. The rebind starts fresh transient editor state.
- Validation of the paired Silicon-Notebook introspection route used a loopback stub. Deployment still depends on the paired endpoint.
