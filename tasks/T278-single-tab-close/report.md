# T278 report — round 1

## Summary

Added an always-visible subtle `×` close button beside the top-bar project name strictly in single-tab mode (`projectOpen && tabs.length === 1`), wired `Alt+W` (including macOS `Option+W` via `code === "KeyW"`, plus `Cmd/Ctrl+W` on desktop) to the active tab's close pipeline, surfaced the shortcut hint on `File → Close tab`, and updated `docs/specs/editor-interaction.md` along with unit and Playwright E2E coverage.

## Steps

| Step | Status | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ---- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | done   | Added `close-tab` shortcut intent and `closeTabShortcutHint` in `apps/editor/src/interaction/editor-shortcuts.ts` and unit tests in `apps/editor/src/interaction/editor-shortcuts.test.ts`.                                                                                                                                                                                                                                                                      |
| 2    | done   | Wired `canCloseTab`, `desktopCloseShortcut`, and `closeActiveTab` in `apps/editor/src/app/use-editor-shortcuts.ts`, hoisted `closeActiveTabRef` through `apps/editor/src/app/App.tsx` and `apps/editor/src/app/editor-menus.tsx`, and added unit tests in `apps/editor/src/app/use-editor-shortcuts.test.tsx`.                                                                                                                                                   |
| 3    | done   | Wrapped `ProjectNameLabel` in `.app-project-pill` with `[data-testid="project-close-button"]` when `projectOpen && tabCount === 1 && fileCommands.projectTabs` in `apps/editor/src/app/editor-app-chrome.tsx` and `apps/editor/src/styles/editor-chrome.css`; hid `.app-project-name-edit-icon` in closable single-tab pills to eliminate dead spacing and prevent 1024 px title clipping. Added unit tests in `apps/editor/src/app/editor-app-chrome.test.tsx`. |
| 4    | done   | Added right-aligned `<kbd className="command-shortcut">` and `aria-keyshortcuts` to `File → Close tab` while keeping exact `aria-label="Close tab"` in `apps/editor/src/features/editor-shell/file-command-menu.tsx` and unit tests in `apps/editor/src/features/editor-shell/file-command-menu.test.tsx`.                                                                                                                                                       |
| 5    | done   | Updated `docs/specs/editor-interaction.md` for single-tab top-bar `×` and `Alt+W` / desktop `Cmd/Ctrl+W`.                                                                                                                                                                                                                                                                                                                                                        |
| 6    | done   | Added Draw and Auto E2E tests in `apps/editor/e2e/project-tabs.spec.ts`.                                                                                                                                                                                                                                                                                                                                                                                         |
| 7    | done   | Ran formatting, markdown link check, generated docs/components checks, typecheck, lint, deadcode, unit tests, build, and targeted Playwright E2E tests.                                                                                                                                                                                                                                                                                                          |

## Acceptance results

```text
pnpm format:check && pnpm deadcode → 0; All matched files use Prettier code style!
pnpm docs:check → 0; Validated local Markdown links in 74 files
pnpm components:check && pnpm agent-docs:generated:check → 0; 0 stale
pnpm typecheck → 0
pnpm lint → 0; oxlint: 2516 files, 0 errors
pnpm build → 0
pnpm test:local (focused + loopback suites, 13 files) → 0; Test Files 13 passed (13), Tests 120 passed (120)
pnpm exec playwright test apps/editor/e2e/editor-modes.spec.ts:1690 apps/editor/e2e/editor-modes.spec.ts:1791 apps/editor/e2e/project-tabs.spec.ts:1776 → 0; 3 passed
pnpm exec playwright test apps/editor/e2e/project-tabs.spec.ts:1351 apps/editor/e2e/project-tabs.spec.ts:1818 apps/editor/e2e/editor-modes.spec.ts:357 apps/editor/e2e/editor-modes.spec.ts:1561 → 0; 4 passed
```

## Deviations and open questions

- When running the full `apps/editor/e2e/editor-modes.spec.ts` and `apps/editor/e2e/project-tabs.spec.ts` files, pre-existing failures unrelated to this task were observed on `main` (e.g., tests expecting Auto mode `+ New` to add a second tab directly instead of opening the Auto New Project chooser, tests expecting `openEditor(page)` in Auto mode to open an `Untitled` project, and tests expecting a second blank tab to be named `Untitled` instead of `Untitled 2`). Those tests were left untouched as out of scope; all header-layout, menu-table, `File → Close tab`, and new single-tab close / `Alt+W` E2E tests pass.
- Running `pnpm test:local` inside the read-only network sandbox failed only on loopback/PostgreSQL/git tests (`EPERM`); re-running the affected non-server loopback/git tests and focused editor suites outside the sandbox passed 13/13 files (120/120 tests).
