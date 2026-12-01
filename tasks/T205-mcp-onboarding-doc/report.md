# T205 Report

## Summary

- Extracted `apps/server/src/mcp/onboarding.ts` (`renderNotebookMcpOnboarding`) modeled on Silicon-Notebook's `agent_mcp_onboarding.py`, prioritizing **Claude Code** (single-quoted `${SILICON_NOTEBOOK_AGENT_TOKEN}` header interpolation, `-s user`/`-s project` scope guidance, parent-process environment/restart rules, undefined-variable silent-401 warning, live verification via `cloud_projects({ "action": "list" })`, plus Codex CLI and generic Streamable HTTP setup, browserless workflow, permission mapping, live tool list, and failure handling).
- Exported `cloudToolNames()` from `apps/server/src/mcp/cloud-handler.ts` using the live `cloudCatalog()` so the onboarding tool list can never drift from `tools/list`.
- Wired `GET /api/mcp/onboarding` in `apps/server/src/mcp/http-routes.ts` to `renderNotebookMcpOnboarding`, returning `text/plain` 400 on query strings or `Authorization` headers without echoing secrets.
- Added operator/client setup guide `docs/agent/mcp/notebook-onboarding.md` and linked it from `integrations/silicon-notebook/README.md` and `docs/specs/server.md`.
- Added unit tests in `apps/server/src/mcp/onboarding.test.ts` and expanded HTTP onboarding assertions in `apps/server/src/notebook-mcp.test.ts`.

## Verification

| Command                                                                                                | Result                |
| ------------------------------------------------------------------------------------------------------ | --------------------- |
| `pnpm format:check`                                                                                    | exit 0                |
| `pnpm docs:check`                                                                                      | exit 0                |
| `pnpm agent-docs:generated:check`                                                                      | exit 0                |
| `pnpm typecheck`                                                                                       | exit 0                |
| `pnpm lint`                                                                                            | exit 0 (0 errors)     |
| `pnpm deadcode`                                                                                        | exit 0                |
| `pnpm build`                                                                                           | exit 0                |
| `pnpm exec vitest run apps/server/src/mcp/onboarding.test.ts scripts/package-notebook-canvas.test.mjs` | 2 files, 27/27 passed |
| `pnpm exec vitest run apps/server/src/notebook-mcp.test.ts`                                            | 15/15 passed          |
| `node scripts/server-mode-check.mjs`                                                                   | exit 0                |
