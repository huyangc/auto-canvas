# T204 — Analytics UI polish, Auto-mode no-project landing, and unsaved indicator dot reinforcement

- Branch: `optimize_user_analytics_ui`
- Base: `main` at `f45c0797`
- Status: approved
- Plan review: self-checked against code and confirmed with user (4 product decisions locked)

## Goal

1. Polish the User Analytics dashboard (`/analytics` and `/canvas/analytics`):
   - Style the `Back to Editor` link to match the page's design system and top toolbar controls (both main header and access-denied view).
   - Add column sorting and pagination to **every** statistics table (Overview weekly retention cohorts, Features adoption, User Detail actions, and Users table) with a unified sortable-header and pagination component; extend `/api/admin/analytics/users` server-side sorting to cover all data columns (`role`, `status`, `components`, `activeDays` in addition to `firstSeen`, `lastActive`, `projects`, `actions`, `name`).
   - Redesign user management and administrator permission controls (both Notebook Canvas-admin controls and standalone Accounts controls) with clear role/status badges, structured grant forms, distinct primary/danger button hierarchy, and inline confirmation for revoking admin privileges and destructive actions.
2. Optimize the default editor landing experience in Auto mode:
   - Do not open a default `Untitled` project on initial load when in Auto mode (unless an explicit project/example/new/import link, restored workspace, or Draw mode is active). Hide the top-bar project name and disable project-specific actions until a project is actually opened (by switching to Draw, importing a netlist, opening a project/example/cloud/group circuit, or creating one).
   - Opening the first project from the Auto landing state replaces the hidden placeholder cleanly (no phantom `Untitled` tab), and closing the last open project while in Auto mode returns to the Auto landing state.
   - Clicking `+ New` or `File → New Project` in Auto mode opens a clean chooser dialog letting the user pick between importing a netlist (Auto layout) or drawing manually (creates a blank project and switches to Draw mode).
3. Reinforce the unsaved blue dot indicator beside the project name (never on `File`):
   - Make `.project-unsaved-indicator` more legible and flex-safe (`flex: 0 0 auto`) next to the top-bar project name, and apply the same blue indicator style to dirty project tabs in `ProjectTabs`.

## Context

- `apps/server/src/user-analytics.ts`: `sortColumns` currently whitelists `firstSeen`, `lastActive`, `projects`, `actions`, `name`. Extending the constant whitelist with `role`, `status`, `components`, `activeDays` enables full-column server sorting on `/api/admin/analytics/users`.
- `apps/editor/src/features/analytics/`: Lazy-loaded dashboard (`analytics-dashboard.tsx`, `analytics-dashboard.css`, `analytics-overview.tsx`, `analytics-features.tsx`, `analytics-users.tsx`, `analytics-client.ts`). Must use **zero** browser storage APIs (`scripts/notebook-editor-build.test.mjs`) and **zero** new npm dependencies (`scripts/editor-bundle-budget.mjs --check`).
- `apps/editor/src/app/App.tsx`, `editor-menus.tsx`, `editor-app-chrome.tsx`, `use-project-tab-sessions.ts`, `use-project-tabs.ts`: Currently initialize with an open `Untitled` project even on Auto empty landing, persist it as a workspace, and keep it as a first tab when opening a cloud/group project.
- `apps/editor/src/app/editor-app-chrome.tsx` & `apps/editor/src/features/editor-shell/project-tabs.tsx`: T201 removed the duplicate blue dot from `File` (`project-menu.tsx`) and kept `.project-unsaved-indicator` in `ProjectNameLabel`, but it lacked `flex: 0 0 auto` and was small (`0.62rem`), while `ProjectTabs` rendered a plain uncolored `●`.

## Scope

Owned paths (may be created, edited or deleted):

- `tasks/T204-analytics-ui-and-auto-landing/plan.md`
- `apps/server/src/user-analytics.ts`
- `apps/server/src/user-analytics.test.ts`
- `apps/editor/src/features/analytics/analytics-client.ts`
- `apps/editor/src/features/analytics/analytics-table-controls.tsx` (new)
- `apps/editor/src/features/analytics/analytics-dashboard.tsx`
- `apps/editor/src/features/analytics/analytics-dashboard.css`
- `apps/editor/src/features/analytics/analytics-overview.tsx`
- `apps/editor/src/features/analytics/analytics-features.tsx`
- `apps/editor/src/features/analytics/analytics-users.tsx`
- `apps/editor/src/features/analytics/analytics-dashboard.test.tsx`
- `apps/editor/src/app/App.tsx`
- `apps/editor/src/app/App.test.tsx`
- `apps/editor/src/app/editor-menus.tsx`
- `apps/editor/src/app/editor-app-chrome.tsx`
- `apps/editor/src/app/editor-app-chrome.test.tsx`
- `apps/editor/src/app/use-project-tab-sessions.ts`
- `apps/editor/src/app/use-project-tab-sessions.test.ts`
- `apps/editor/src/document/use-project-tabs.ts`
- `apps/editor/src/features/editor-shell/file-command-menu.tsx`
- `apps/editor/src/features/editor-shell/file-command-menu.test.tsx`
- `apps/editor/src/features/editor-shell/project-tabs.tsx`
- `apps/editor/src/features/editor-shell/project-tabs.css`
- `apps/editor/src/features/editor-shell/project-tabs.test.tsx`
- `apps/editor/src/features/editor-shell/auto-new-project-dialog.tsx` (new)
- `apps/editor/src/styles/editor-chrome.css`
- `docs/specs/server.md`
- `docs/specs/editor-interaction.md`

Out of scope (do not change):

- Database schema / migrations (`apps/server/src/migrations/*`)
- `package.json`, `pnpm-lock.yaml`, `scripts/notebook-editor-build.test.mjs`, `fixtures/editor-bundle-budget/report.json`

## Steps

1. Extend `sortColumns` in `apps/server/src/user-analytics.ts` (`role`, `status`, `components`, `activeDays`) and add test coverage in `apps/server/src/user-analytics.test.ts`.
2. Build shared `SortableHeader`, `TablePagination`, and `useClientTable` in `apps/editor/src/features/analytics/analytics-table-controls.tsx` (zero browser storage).
3. Redesign `analytics-dashboard.tsx`, `analytics-dashboard.css`, `analytics-overview.tsx`, `analytics-features.tsx`, and `analytics-users.tsx`:
   - Style `Back to Editor` to match page design language and align header controls.
   - Add column sorting + pagination to Weekly retention cohorts, Feature adoption, User Detail actions, and Users table.
   - Redesign Notebook Canvas-admin and Accounts user management controls with clear badges, structured add-admin card, distinct primary/danger actions, and inline confirmation on revoking admin or disabling/resetting/deleting accounts.
   - Expand `analytics-dashboard.test.tsx`.
4. Implement Auto-mode no-project landing state and `AutoNewProjectDialog`:
   - Track `hasOpenedProject` in `App.tsx`, hide top-bar project name & disable project-only File/chrome commands while in Auto landing, keep browser title as `Auto Canvas`, and skip persisting empty landing placeholder as workspace tabs.
   - Replace the hidden landing placeholder when opening the first project (cloud/group/file/netlist/example/draw), and return to Auto landing when closing the last project in Auto mode.
   - Add `AutoNewProjectDialog` when clicking `+ New` or `File → New Project` in Auto mode (choices: import netlist for Auto layout vs. draw manually in Draw mode).
5. Reinforce `.project-unsaved-indicator` beside top-bar project name (`flex: 0 0 auto`, crisp legible blue dot) and apply consistent blue unsaved dot styling to dirty tabs in `ProjectTabs`, while keeping `File` menu dot-free.
6. Update `docs/specs/server.md` and `docs/specs/editor-interaction.md` and run full verification suite.

## Acceptance

Run from the repository root; all must pass.

```bash
pnpm format:check
pnpm docs:check
pnpm agent-docs:generated:check
pnpm components:check
pnpm typecheck
pnpm lint
pnpm deadcode
pnpm build
pnpm build:notebook-editor
node scripts/editor-bundle-budget.mjs --check
pnpm test:local
```

Behavioral checks:

- `/analytics` and `/canvas/analytics` show styled `Back to Editor`, sortable+paginated tables across Overview/Features/Users/User Detail, and polished admin grant/revoke + account management controls with inline confirmation.
- Opening the editor in default Auto mode with no restored workspace or project URL shows no `Untitled` project name in the top bar; switching to Draw or importing a netlist or opening a project enters active project state without creating a stray `Untitled` tab; closing the last project in Auto mode returns to the landing state; `+ New` in Auto mode opens the netlist-vs-draw chooser.
- Unsaved blue dot is clearly visible beside the top-bar project name and on dirty project tabs, and absent from the `File` button.
