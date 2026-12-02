# T206 — Implementation Report

## Summary

1. **Notebook-mode Agent MCP top-bar icon and onboarding modal**:
   - Added `NotebookMcpDialog` (`apps/editor/src/notebook/notebook-mcp-dialog.tsx`) styled with the editor's `.agent-panel` / `.agent-connect-dialog` / `<DialogCloseButton />` and `--icm-*` tokens in `apps/editor/src/styles/editor-agent.css` (imported via `editor-entry.css` to keep CSS cascade deterministic).
   - Displays the onboarding URL (`{origin}/canvas/api/mcp/onboarding`) with Copy & Open buttons, MCP endpoint (`{origin}/canvas/mcp`) with Copy button, Silicon-Notebook `/agents` token page link, and single-quoted Claude Code setup command preserving `${SILICON_NOTEBOOK_AGENT_TOKEN}` — working seamlessly on both trusted intranet plain HTTP (with selection + `execCommand` fallback when `navigator.clipboard` is restricted) and HTTPS.
   - Placed the compact square Agent icon trigger (`data-testid="open-notebook-mcp"`) to the right of `Auto Layout` and to the left of `File` in `apps/editor/src/app/editor-app-chrome.tsx`, enabled only in Notebook mode (`notebookUser`).
   - Guarded `LazyNotebookMcpDialog` behind `import.meta.env.ICM_NOTEBOOK` in `apps/editor/src/app/lazy-editor-dialogs.ts` so the standard standalone/local editor build excludes all `src/notebook/*` modules.
   - Guarded window-level editor shortcuts in `apps/editor/src/app/use-editor-shortcuts.ts` while `notebookMcpOpen` is true so `Delete`/`Ctrl+Z`/etc. cannot edit behind the modal and `Escape` dismisses cleanly.
2. **Automatic `AUTO_CANVAS_PUBLIC_ORIGIN` derivation from Silicon-Notebook `.env`**:
   - Added `notebookPublicOrigin(envFileText)` in `apps/server/src/guarded-database.ts` checking `AUTO_CANVAS_PUBLIC_ORIGIN` (strict HTTP(S) origin) and `PUBLIC_WEB_BASE_URL` (valid non-loopback/non-wildcard HTTP(S) URL normalized to `.origin`). Never infers from `MCP_PUBLIC_URL` so split-origin deployments keep `/canvas` aligned with the Web origin.
   - Wired it into `apps/server/src/server-main.ts` so guarded Notebook starts (`--require-canvas-database`) automatically populate `auth.publicOrigin` when `AUTO_CANVAS_PUBLIC_ORIGIN` is unset in the process environment, while explicit process-env `AUTO_CANVAS_PUBLIC_ORIGIN` always wins.
   - Documented `AUTO_CANVAS_PUBLIC_ORIGIN` and `.env` fallback in `integrations/silicon-notebook/extensions.example.toml`, `extensions.external.example.toml`, `integrations/silicon-notebook/README.md`, and `docs/specs/server.md`.

## Verification

- `pnpm format:check` — passed
- `pnpm typecheck` — passed
- `pnpm lint` — passed
- `pnpm deadcode` — passed
- `pnpm docs:check` — passed
- `pnpm agent-docs:generated:check` — passed
- `pnpm build` — passed
- `pnpm build:notebook-editor` — passed
- `pnpm exec vitest run apps/editor/src/notebook/notebook-mcp-dialog.test.tsx apps/editor/src/app/editor-app-chrome.test.tsx apps/server/src/guarded-database.test.ts apps/server/src/mcp/onboarding.test.ts scripts/notebook-launcher.test.mjs scripts/package-notebook-canvas.test.mjs scripts/notebook-editor-build.test.mjs` — 7/7 files, 171/171 tests passed
- `pnpm exec vitest run apps/editor/src/app/ apps/editor/src/notebook/` — 31/31 files, 310/310 tests passed
- `pnpm exec vitest run apps/server/src/migration-guard.test.ts apps/server/src/server-main.test.ts apps/server/src/notebook-mcp.test.ts` — 3/3 files, 101/101 tests passed
- `node scripts/server-mode-check.mjs` — 7/7 checks passed
