# T278 — Single-tab top-bar close button and close-tab shortcut

- Branch: `task/T278-single-tab-close`
- Base: `main` at `b6d56844`
- Status: approved
- Plan review: self-checked against the code; user confirmed options 1A (always-visible subtle `×` on single-tab top-bar project pill), Draw/Auto consistency with `File → Close tab`, and `Alt+W` (plus desktop `Cmd/Ctrl+W`) shortcut.

## Goal

Make closing the active project effortless when only one project tab is open (and the project tab strip is hidden) without adding a new chrome row: place an always-visible subtle `×` close button beside the top-bar project name strictly in single-tab mode (`projectOpen && tabs.length === 1`), and add a keyboard shortcut (`Alt+W` on web; `Cmd/Ctrl+W` and `Alt+W` on desktop) surfaced beside `File → Close tab`.

## Context

- `apps/editor/src/features/editor-shell/project-tabs.tsx` hides the tab strip when `tabs.length <= 1` (`stripShown = tabs.length > 1`), while keeping `ProjectTabs` mounted for `closeActiveTab` and the `.project-tab-close-decision` `InlineConfirm` popover (anchored at `top: 100%; left: 0`).
- `apps/editor/src/app/editor-app-chrome.tsx` renders `ProjectNameLabel` in `.app-brand` whenever `projectOpen` is true, and already receives `fileCommands.projectTabs` (`busy`, `onClose(trigger)`).
- `apps/editor/src/styles/editor-chrome.css` styles `.app-chrome-main .app-brand > .app-project-name` and hides it below `720px` (leaving `.project-unsaved-indicator--compact`). Header overflow and responsive geometry are tested at `721, 761, 800, 860, 900, 901, 1024px` in `apps/editor/e2e/editor-modes.spec.ts` (including no `(min-width: 721px)` gap rule).
- `apps/editor/src/interaction/editor-shortcuts.ts` resolves pure shortcut intents (`resolveEditorShortcut`) and `apps/editor/src/app/use-editor-shortcuts.ts` dispatches them at window level. On macOS, `Option+W` emits `event.key === "∑"` with `event.code === "KeyW"`, so matching `key === "w" || event.code === "KeyW"` is required.
- `apps/editor/src/app/editor-menus.tsx` currently creates `closeActiveTab` ref locally; hoisting it to `App.tsx` (or passing it in) lets `useEditorShortcuts` reuse the exact same close/save/confirm pipeline as `File → Close tab` and the tab strip's `×`.
- `apps/editor/src/features/editor-shell/file-command-menu.test.tsx` asserts `>Close tab<` in markup and matches the button by `aria-label ?? textContent`, and E2E helpers query `getByRole("button", { name: "Close tab", exact: true })`.

## Scope

Owned paths (may be created, edited or deleted):

- `tasks/T278-single-tab-close/plan.md`
- `tasks/T278-single-tab-close/report.md`
- `apps/editor/src/interaction/editor-shortcuts.ts`
- `apps/editor/src/interaction/editor-shortcuts.test.ts`
- `apps/editor/src/app/use-editor-shortcuts.ts`
- `apps/editor/src/app/use-editor-shortcuts.test.tsx`
- `apps/editor/src/app/editor-app-chrome.tsx`
- `apps/editor/src/app/editor-app-chrome.test.tsx`
- `apps/editor/src/app/editor-menus.tsx`
- `apps/editor/src/app/App.tsx`
- `apps/editor/src/features/editor-shell/file-command-menu.tsx`
- `apps/editor/src/features/editor-shell/file-command-menu.test.tsx`
- `apps/editor/src/styles/editor-chrome.css`
- `apps/editor/e2e/project-tabs.spec.ts`
- `docs/specs/editor-interaction.md`

Out of scope (do not change):

- Multi-tab strip visibility (`tabs.length > 1`) or `ProjectTabs` close/save-and-close state machine.
- Narrow-viewport (`<= 720px`) header hiding behavior (`File → Close tab` remains the narrow fallback).
- Unrelated menus, toolbars, or project session persistence.

## Steps

1. Add `close-tab` shortcut intent and `closeTabShortcutHint` helper in `apps/editor/src/interaction/editor-shortcuts.ts` (`Alt+W` via `key === "w" || code === "KeyW"` when `canCloseTab`, plus `Cmd/Ctrl+W` when `desktopCloseShortcut`), and unit tests in `editor-shortcuts.test.ts`.
2. Wire `closeActiveTab` and `canCloseTab` into `apps/editor/src/app/use-editor-shortcuts.ts` (ignoring while typing, renaming, or behind a modal dialog, and dismissing open command menus first), hoist `closeActiveTabRef` in `apps/editor/src/app/App.tsx` and pass through `apps/editor/src/app/editor-menus.tsx`, and add tests in `use-editor-shortcuts.test.tsx`.
3. Update `EditorAppChrome` / `ProjectNameLabel` in `apps/editor/src/app/editor-app-chrome.tsx` and `apps/editor/src/styles/editor-chrome.css` to wrap the project name in `.app-project-pill` with an always-visible subtle `×` button (`data-testid="project-close-button"`) strictly when `projectOpen && tabCount === 1 && fileCommands.projectTabs` (hidden while renaming inline, hidden when `tabCount > 1`, hidden at `<= 720px`), passing `event.currentTarget` to `fileCommands.projectTabs.onClose`. Add unit tests in `editor-app-chrome.test.tsx`.
4. Add the right-aligned shortcut hint (`<kbd className="command-shortcut" aria-hidden="true">`) and `aria-keyshortcuts` to `File → Close tab` in `apps/editor/src/features/editor-shell/file-command-menu.tsx` while keeping `aria-label="Close tab"` and `<span>Close tab</span>`. Update `file-command-menu.test.tsx`.
5. Update `docs/specs/editor-interaction.md` to document the single-tab top-bar close button and `Alt+W` / desktop `Cmd/Ctrl+W` close-tab shortcut.
6. Add E2E coverage in `apps/editor/e2e/project-tabs.spec.ts` proving single-tab top-bar `×` visibility/hiding (single vs multi-tab, Auto landing return, Draw dirty confirm + Keep open focus return) and `Alt+W` shortcut closing.
7. Run focused unit tests, `pnpm check`, `pnpm deadcode`, and Playwright E2E (`project-tabs.spec.ts` and `editor-modes.spec.ts`).

## Acceptance

Run from the repository root; all must pass.

```bash
pnpm check
pnpm deadcode
pnpm test:e2e:local apps/editor/e2e/project-tabs.spec.ts apps/editor/e2e/editor-modes.spec.ts
```

Behavioral checks:

- Single open tab (both Auto and Draw): top bar displays subtle `×` beside the project name; clicking it closes clean tabs immediately (Auto returns to landing; Draw opens fresh blank project) and opens `InlineConfirm` for dirty unbound tabs (returning focus to `×` on Keep open).
- Two or more tabs: top-bar `×` is hidden so only the tab strip's `×` buttons appear.
- Inline project rename: top-bar `×` hides while the input is active and returns when editing finishes.
- `Alt+W` (including macOS `Option+W` with `code: "KeyW"`) closes the active tab when a project is open and no text input or modal owns focus; `File → Close tab` displays the shortcut hint.
- Responsive header widths (`721–1024px`) keep `.app-chrome-main` non-overflowing with no overlap, and `<= 720px` hides the project pill while keeping `.project-unsaved-indicator--compact`.

## Notes for the implementer

- Do not introduce `(min-width: 721px)` media queries in header CSS.
- Keep `.app-project-name` as the rename button and `.app-project-name-edit-icon` inside it so existing tests and click-to-rename stay intact.
- Keep `File → Close tab` accessible name exact (`"Close tab"`).
