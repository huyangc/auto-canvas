# T205 — Auto-Canvas Notebook MCP Onboarding Document

- Status: approved
- Branch: `task/T205-mcp-onboarding-doc`
- Worktree: `/Users/huzhifeng/.gemini/antigravity/worktrees/auto-canvas/T205-mcp-onboarding-doc`
- Base: `origin/main`

## Goal

Provide complete, agent-executable onboarding documentation for `auto-canvas`'s browserless Notebook MCP (`/canvas/mcp`) modeled after Silicon-Notebook's `GET /api/agent-mcp/onboarding` and `docs/agent-mcp-memory-sop*.md`, so a user can hand an Agent (primarily Claude Code) only **the onboarding URL + their existing Silicon-Notebook `snm_` token** and have the Agent configure and verify the MCP connection cleanly and safely.

## Scope & Editable Paths

- `apps/server/src/mcp/onboarding.ts` (new): machine-readable Markdown renderer `renderNotebookMcpOnboarding(mcpPublicUrl, cloudToolNames)` prioritizing Claude Code, with Codex CLI and generic Streamable HTTP instructions, live cloud tool catalog, permission tiers, browserless workflow, verification steps, and failure handling.
- `apps/server/src/mcp/cloud-handler.ts`: export `cloudToolNames()` derived directly from the live `cloudCatalog()`.
- `apps/server/src/mcp/http-routes.ts`: wire `GET /api/mcp/onboarding` to `renderNotebookMcpOnboarding` + `cloudToolNames()`, preserving `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, and HTTP 400 rejection of query strings or `Authorization` headers without echoing secrets.
- `apps/server/src/mcp/onboarding.test.ts` (new): regression tests covering Claude Code single-quoted `${SILICON_NOTEBOOK_AGENT_TOKEN}` command, parent-process restart/env-var rules, live cloud tool catalog parity (excluding stdio-only/gallery tools), permission tiers, failure handling, and 400 credential/query rejection.
- `docs/agent/mcp/notebook-onboarding.md` (new): human/operator SOP for configuring Claude Code and Codex CLI against `/canvas/mcp` using the onboarding URL + Silicon-Notebook token.
- `integrations/silicon-notebook/README.md` & `docs/specs/server.md`: link to `docs/agent/mcp/notebook-onboarding.md` and note live tool-list rendering in `/api/mcp/onboarding`.
- `tasks/T205-mcp-onboarding-doc/plan.md` & `tasks/T205-mcp-onboarding-doc/report.md` & `tasks/T205-mcp-onboarding-doc/review.md`.

## Out of Scope

- Editor Web UI changes.
- Changes to MCP authentication, session handling, or tool semantics.

## Acceptance Commands

1. `pnpm format:check`
2. `pnpm docs:check`
3. `pnpm agent-docs:generated:check`
4. `pnpm typecheck`
5. `pnpm lint`
6. `pnpm deadcode`
7. `pnpm build`
8. `pnpm exec vitest run apps/server/src/mcp/onboarding.test.ts scripts/package-notebook-canvas.test.mjs`
9. `pnpm exec vitest run apps/server/src/notebook-mcp.test.ts`
10. `node scripts/server-mode-check.mjs`
