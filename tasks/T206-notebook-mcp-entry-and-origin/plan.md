# T206 — Notebook MCP UI entry button & automatic public origin derivation

- Branch: `task/T206-notebook-mcp-entry-and-origin`
- Base: `main` at `6efa3fc8`
- Status: approved
- Plan review: self-checked against the code (user confirmed icon placement between Auto Layout and File, system-matched modal style, and intranet plain-HTTP support)

## Goal

Give Silicon-Notebook users a discoverable Agent MCP entry right in the Canvas top bar (between `Auto Layout` and `File`) that opens a system-styled modal showing the onboarding link, MCP endpoint, token guidance, and Claude Code setup command using the actual browser origin (including trusted intranet plain HTTP); and automatically derive `AUTO_CANVAS_PUBLIC_ORIGIN` from `silicon-notebook/.env` (`AUTO_CANVAS_PUBLIC_ORIGIN`, `PUBLIC_WEB_BASE_URL`, or `MCP_PUBLIC_URL`) when `AUTO_CANVAS_PUBLIC_ORIGIN` is unset in the process environment, so `GET /canvas/api/mcp/onboarding` no longer falls back to `http://127.0.0.1:4310` behind Silicon-Notebook's Next.js `/canvas` rewrite.

## Context

- `apps/editor/src/app/editor-app-chrome.tsx:466-503` renders `<AutoLayoutButton />`, then `<ProjectMenu label="File" ...>`, then standalone `{agentAction ? <button className="app-action app-action-agent" ...>}` and `<HeaderAccountMenu />`.
- `apps/editor/src/styles/editor-entry.css` imports all editor CSS in deterministic cascade order before `dialog-close-button.css`; lazy dialog chunks must not import CSS directly.
- `apps/editor/src/styles/editor-agent.css` defines `.agent-panel`, `.agent-dialog`, `.agent-connect-dialog`, `.agent-panel-header`, `.agent-panel-heading`, and `.agent-copy-button` using `--icm-*` design tokens.
- `apps/editor/src/components/dialog-close-button.tsx` provides `<DialogCloseButton />` with `.dialog-header-with-close`.
- `apps/server/src/guarded-database.ts` already parses `AUTO_CANVAS_NOTEBOOK_ENV_FILE` in `guardedStart` (`apps/server/src/server-main.ts:270-308`) with strict literal `.env` grammar.
- `apps/server/src/auth-config.ts:52-64` reads `AUTO_CANVAS_PUBLIC_ORIGIN` when explicitly set in process env.
- `scripts/lib/notebook-integration/managed-clone.mjs:475-526` replaces the 5 active lines of `integrations/silicon-notebook/extensions.example.toml` and verifies no default values remain outside comments; commented lines are ignored.

## Scope

Owned paths (may be created, edited or deleted):

- `tasks/T206-notebook-mcp-entry-and-origin/plan.md`
- `apps/editor/src/notebook/notebook-mcp-dialog.tsx`
- `apps/editor/src/notebook/notebook-mcp-dialog.test.tsx`
- `apps/editor/src/app/lazy-editor-dialogs.ts`
- `apps/editor/src/app/editor-dialog-layer.tsx`
- `apps/editor/src/app/editor-dialogs.tsx`
- `apps/editor/src/app/editor-menus.tsx`
- `apps/editor/src/app/editor-app-chrome.tsx`
- `apps/editor/src/app/editor-app-chrome.test.tsx`
- `apps/editor/src/app/use-editor-shortcuts.ts`
- `apps/editor/src/app/use-editor-shortcuts.test.tsx`
- `apps/editor/src/app/App.tsx`
- `apps/editor/src/styles/editor-chrome.css`
- `apps/editor/src/styles/editor-agent.css`
- `apps/server/src/guarded-database.ts`
- `apps/server/src/guarded-database.test.ts`
- `apps/server/src/server-main.ts`
- `apps/server/src/server-main.test.ts`
- `apps/server/src/migration-guard.test.ts`
- `integrations/silicon-notebook/extensions.example.toml`
- `integrations/silicon-notebook/extensions.external.example.toml`
- `integrations/silicon-notebook/README.md`
- `docs/specs/server.md`

Out of scope (do not change):

- Standalone/local/desktop Agent relay UI (`ConnectAgentPanel`, `agentAction`).
- `apps/server/src/mcp/*` protocol or tool behavior.
- Generated files owned by doc generators (`*.generated.*`).

## Steps

1. Add `NotebookMcpDialog` (`apps/editor/src/notebook/notebook-mcp-dialog.tsx`) styled via `apps/editor/src/styles/editor-agent.css` (using `.agent-panel`, `.agent-dialog`, `.dialog-header-with-close`, `<DialogCloseButton />`, and `--icm-*` tokens). Display the onboarding URL (`{origin}/canvas/api/mcp/onboarding`) with Copy & Open actions, MCP endpoint (`{origin}/canvas/mcp`) with Copy action, Silicon-Notebook `/agents` token link, and single-quoted Claude Code `${SILICON_NOTEBOOK_AGENT_TOKEN}` command with Copy action and plain-HTTP clipboard fallback.
2. Wire `LazyNotebookMcpDialog` through `lazy-editor-dialogs.ts`, `editor-dialog-layer.tsx`, `editor-dialogs.tsx`, `App.tsx`, `editor-menus.tsx`, and `editor-app-chrome.tsx`, placing the compact Agent icon button (`data-testid="open-notebook-mcp"`) to the right of `Auto Layout` and to the left of `File` in Notebook mode only.
3. Add `notebookPublicOrigin(envFileText)` in `apps/server/src/guarded-database.ts` checking `AUTO_CANVAS_PUBLIC_ORIGIN` (strict HTTP(S) origin), then `PUBLIC_WEB_BASE_URL` and `MCP_PUBLIC_URL` (valid non-loopback/non-wildcard HTTP(S) URLs, normalized to `.origin`). Apply it in `apps/server/src/server-main.ts` when `auth.mode === "notebook"` and `auth.publicOrigin === undefined`.
4. Document `AUTO_CANVAS_PUBLIC_ORIGIN` and `.env` fallback in `integrations/silicon-notebook/extensions.example.toml`, `extensions.external.example.toml`, `integrations/silicon-notebook/README.md`, and `docs/specs/server.md`.
5. Add unit/component/integration tests in `notebook-mcp-dialog.test.tsx`, `editor-app-chrome.test.tsx`, `guarded-database.test.ts`, and `server-main.test.ts`, then run all verification checks.

## Acceptance

Run from the repository root; all must pass.

```bash
pnpm format:check
pnpm docs:check
pnpm agent-docs:generated:check
pnpm typecheck
pnpm lint
pnpm deadcode
pnpm build
pnpm build:notebook-editor
pnpm exec vitest run apps/editor/src/notebook/notebook-mcp-dialog.test.tsx apps/editor/src/app/editor-app-chrome.test.tsx apps/server/src/guarded-database.test.ts apps/server/src/mcp/onboarding.test.ts scripts/notebook-launcher.test.mjs scripts/package-notebook-canvas.test.mjs scripts/notebook-editor-build.test.mjs
pnpm exec vitest run apps/server/src/server-main.test.ts apps/server/src/notebook-mcp.test.ts
node scripts/server-mode-check.mjs
```

Behavioral checks:

- In Notebook mode, a small Agent icon button appears between `Auto Layout` and `File`; clicking it opens the MCP onboarding modal with the browser's current HTTP/HTTPS origin, copy buttons (with plain-HTTP fallback), link to `/agents`, and Escape/backdrop/× close.
- In standalone/local/desktop modes, `data-testid="open-notebook-mcp"` does not render and standalone bundle budget remains green.
- When `AUTO_CANVAS_PUBLIC_ORIGIN` is unset in process env, guarded Notebook startup derives `publicOrigin` from `silicon-notebook/.env` (`AUTO_CANVAS_PUBLIC_ORIGIN` > `PUBLIC_WEB_BASE_URL` > `MCP_PUBLIC_URL`, skipping loopback/wildcard hosts on the latter two), while explicit process env `AUTO_CANVAS_PUBLIC_ORIGIN` always wins.

## Notes for the implementer

- Trusted intranet plain HTTP is a first-class production environment; never require HTTPS in UI, docs, or origin derivation.
- Keep all new CSS in `apps/editor/src/styles/editor-agent.css` and `apps/editor/src/styles/editor-chrome.css` (imported by `editor-entry.css`), never inside the lazy dialog module.
