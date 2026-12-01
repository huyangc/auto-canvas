# T204 report — round 1

## Summary

Implemented notebook-mode HTTP MCP on branch `mcp_token_integration_silicon`. A Silicon-Notebook Agent token can open or create a personal Cloud Project, edit it through the headless editor, and retrieve a browser link. A real PostgreSQL integration test verified that the web API sees the new revision and preview immediately, and that a stale MCP edit preserves the browser save.

## Steps

| Step | Status | Notes |
| --- | --- | --- |
| 1 | done | Extracted the JSON-RPC dispatcher and shared method handling with stdio. Added direct-dispatch tests. |
| 2 | done | Extracted owner-scoped project persistence, optimistic updates and version retention. Web saves retain their HTTP contract. |
| 3 | done | Agent token introspection shares the existing direct transport, size and time limits, dual-clock cache and guarded profile upsert with web identity. Tests cover malformed credentials, malformed principals, cache expiry, deduplication and failures. |
| 4 | done | Added a typed headless package import, a headless bundle for the workspace build, and a single self-contained offline server bundle. |
| 5 | done | Added serialized cloud sessions, the cloud project tool, circuit tools and resources. Project Cell import uses the editor's existing import planner. Component list, read and insert use the PostgreSQL component catalog. |
| 6 | done | Added notebook-only POST, DELETE, authenticated method rejection, public onboarding, and a bounded session registry. Each request uses its own resolved principal for scope checks. |
| 7 | done | Exercised scope changes and expiry, token and user isolation, prohibited tools, browser interoperability, conflict recovery, inline SPICE and cross-project Cell import. The built CLI also created, edited and rendered a project through the integration mount. |
| 8 | done | Documented token introspection, client onboarding, public URLs, scope mapping and revision conflicts in the server spec and integration guide. |

## Review findings addressed

Round 1 had no prior review findings.

## Acceptance results

All commands ran from the repository root. The database-backed checks used an isolated PostgreSQL 16 instance and loopback notebook stub. The database was stopped after verification.

```text
pnpm format:check → 0. All matched files use Prettier code style.
pnpm docs:check → 0. Validated local Markdown links in 73 files.
pnpm agent-docs:generated:check → 0. 6 outputs, 0 stale.
pnpm components:check → 0. Validated 110 components, 38 electrical descriptors, 66 subcircuit descriptors, 106 Razavi symbol assets and 1 semantic primitive.
pnpm typecheck → 0. TypeScript completed without diagnostics.
pnpm lint → 0. oxlint reported 0 errors and 4,262 warnings across 2,188 files.
pnpm deadcode → 0. Both Knip passes completed. Knip printed an unused @internal tag hint for previewPlannerTransaction.
pnpm build → 0. Workspace packages built, including the server and its headless module. Vite reported the editor chunk-size advisory.
pnpm exec vitest run apps/mcp-server/src/protocol.test.ts apps/server/src/notebook-mcp-identity.test.ts apps/server/src/notebook-mcp.test.ts apps/server/src/notebook-auth.test.ts apps/server/src/notebook-identity.test.ts apps/server/src/app.test.ts → 0. 6 files, 122 tests passed.
pnpm exec vitest run scripts/package-notebook-canvas.test.mjs → 0. 24 tests passed, including the actual server bundle's single output and strict import scan.
node scripts/server-mode-check.mjs → 0. Local and accounts behavior, notebook mount, MCP circuit editing, proxy bypass and token-log checks passed.
```

## Investigation results

The offline build emitted one JavaScript file. As a separate runtime check, the server-mode harness was run against that bundle in a temporary directory containing its migrations. It passed, including circuit placement and SVG rendering. The PostgreSQL integration suite also observed two saved versions after placement and wiring, verified the rejected stale write, then reopened and successfully edited the browser's revision.

## Deviations and open questions

- Node package import targets must reside inside the package. The development mapping uses a local re-export of the editor source. A declaration describes the runtime boundary without compiling editor sources into the server.
- The headless editor exposes the staged project and accepts optional project lookup and component fetch callbacks. These hooks reuse the existing SPICE import, Cell import and component placement implementations.
- The repository's PostgreSQL component library uses `components` and its catalog tables. The MCP component tool supports list, read and insert through that existing library. Other component actions direct the caller to the browser.
- The offline bundle inlines font assets and stores generated MCP reference documents as compressed data, so the existing scanner can inspect emitted JavaScript without interpreting Markdown examples as module calls. The scanner and its allowlist were preserved.
- Session expiry is checked on access and insertion, with an LRU capacity of 128. This needs no cleanup timer. The optional `AUTO_CANVAS_PUBLIC_ORIGIN` supplies browser-facing links when a notebook proxy rewrites Host.
- Production interoperability still depends on Silicon-Notebook deploying `GET /api/agent-mcp/me`. This round verified the paired HTTP contract against a loopback stub.
