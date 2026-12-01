# T210 — Global search, tiering, taxonomy filters, and pagination UI across all circuit libraries

- Branch: `circuit_library_search_ranking`
- Base: `main` at `f45c0797` (stacked on T209 commit `66d52413`)
- Status: approved
- Plan review: self-checked against the code

## Goal

Wire server-side global search, component-count tiering (`≤ 5`, `6–10`, `11–15`, `16–25`, `26+`), netlistability filtering, taxonomy tag filtering & tag editing, multi-dimensional sorting, cross-facet counts, and pagination into every circuit library UI in `apps/editor` (`GroupProjectsPanel` for public/group/notebook libraries, and `ShelfWall` for personal Cloud Projects). Searching must query the entire library on the server (never just the currently loaded page), and matching search results must be paginated cleanly.

## Context

- T209 (`66d52413`) already implemented the backend endpoints and shared `@icm/project-protocol` taxonomy:
  - `GET /api/projects` (`apps/server/src/projects.ts`) and `GET /api/notebook/{groups|notebooks}/:id/projects` (`apps/server/src/group-libraries.ts`) accept query params:
    - `q` (global metadata search across name, description, author, tags + alias expansion)
    - `parts` (comma-separated component range keys: `0-5`, `6-10`, `11-15`, `16-25`, `26-`)
    - `tags` (comma-separated tag filters, OR semantics)
    - `netlistable` (`1` or `0`)
    - `favorite` (`1`, `/api/projects` only)
    - `author` (`authorId`, group/notebook libraries only when `status !== "mine"`)
    - `order` (`newest` | `oldest` | `parts` | `fewest` | `name` | `name-desc`)
    - `page` (1-based integer), `pageSize` (1..60, default 24), `cursor` (opaque keyset cursor), `includeStats` (`0` to skip facet counts)
  - Responses include `projects`, `total`, `totalPages`, `page`, `pageSize`, `hasMore`, `nextCursor`, optional `search`, `filterCounts` (`{ componentRanges, netlistable, withoutNetlist, favorites? }`), `tags` (`{ tag, count, group }[]`), `tagGroups` (`{ group, count }[]`), and `authors` (for group/notebook). On `/api/projects`, `limit` stays the quota limit and `totalAll` gives the user's total saved count.
  - Tag writes:
    - `PATCH /api/projects/:id` accepts `{ favorite?: boolean, tags?: string[] }`.
    - `POST /api/notebook/{groups|notebooks}/:id/projects` accepts optional `tags?: string[]`.
    - `PATCH /api/notebook/{groups|notebooks}/:id/projects/:projectId/tags` accepts `{ tags: string[] }`.
  - Preview URLs accept `?v=<previewRevision>` (and `?v=<revision>` for `/api/projects`).
- `packages/project-protocol/src/circuit-library-taxonomy.ts` currently keeps `CIRCUIT_LIBRARY_TAG_GROUPS` and `CIRCUIT_LIBRARY_CUSTOM_TAG_GROUP` internal because T209's server only needed `circuitTagGroup`. Export them now for the editor taxonomy UI.
- Existing tests that MUST keep passing without weakening assertions:
  - `apps/editor/src/components/shelf-wall.test.tsx` (tests `loadShelf` and `shelfProjectHref` and `cloudProjectPreviewUrl`)
  - `apps/editor/src/components/shelf-wall-limit.test.tsx` (stubs `fetch` with legacy `{ projects, limit }` lacking `total`/`filterCounts`, asserts `data-testid="shelf-count"` contains `"X of Y saved"`, asserts live search via `input[aria-label="Search cloud projects"]` and `button[aria-label="Clear search"]`, favorite heart, rename, context menu, delete)
  - `apps/editor/src/notebook/group-libraries-client.test.ts` (calls `listGroupProjects("grp-1", "pending", projFetch)` with `fetchLike` as 3rd argument)
  - `apps/editor/src/notebook/group-projects-panel.test.tsx` (tests deep-link scope switching, batch upload, admin review)
- Remember `pnpm deadcode` (`knip` + `knip --production`): every exported symbol must be imported by production code (or tagged `@internal` only if strictly test-only).
- Remember `pnpm build:notebook-editor` also builds `apps/editor` with `VITE_AUTO_CANVAS_AUTH=notebook`.

## Scope

Owned paths (may be created, edited or deleted):

- `packages/project-protocol/src/circuit-library-taxonomy.ts`
- `apps/editor/src/features/editor-shell/cloud-projects.ts`
- `apps/editor/src/features/editor-shell/cloud-projects.test.ts`
- `apps/editor/src/notebook/group-libraries-client.ts`
- `apps/editor/src/notebook/group-libraries-client.test.ts`
- `apps/editor/src/components/circuit-library-filters.tsx`
- `apps/editor/src/components/circuit-library-filters.css`
- `apps/editor/src/components/circuit-library-filters.test.tsx`
- `apps/editor/src/components/circuit-library-pagination.tsx`
- `apps/editor/src/components/circuit-library-tag-editor.tsx`
- `apps/editor/src/components/shelf-wall.tsx`
- `apps/editor/src/components/shelf-wall.css`
- `apps/editor/src/components/shelf-wall-limit.test.tsx`
- `apps/editor/src/notebook/group-projects-panel.tsx`
- `apps/editor/src/notebook/group-libraries.css`
- `apps/editor/src/notebook/group-projects-panel.test.tsx`

Out of scope (do not change):

- `apps/server/**` (already completed in T209)
- `pnpm-lock.yaml` and any `package.json`
- Component library UI (`group-components-panel.tsx`, `editor-component-library.tsx`)

## Steps

1. **Export taxonomy constants for editor UI in `@icm/project-protocol`**:
   - In `packages/project-protocol/src/circuit-library-taxonomy.ts`, export `CIRCUIT_LIBRARY_TAG_GROUPS` and `CIRCUIT_LIBRARY_CUSTOM_TAG_GROUP` (keep `pnpm deadcode` clean since `circuit-library-filters.tsx` and `circuit-library-tag-editor.tsx` will import them).

2. **Upgrade `apps/editor/src/notebook/group-libraries-client.ts` (backward-compatible)**:
   - Define and export `CircuitLibraryQueryParams`, `CircuitLibraryFilterCounts`, `CircuitLibraryTagCount`, `CircuitLibraryTagGroupCount`, `CircuitLibraryAuthorCount`, and `CircuitLibraryPageMetadata`.
   - Extend `GroupProjectSummary` with optional `componentCount?: number`, `netlistable?: boolean`, `tags?: string[]`, `previewRevision?: string`.
   - Update `groupProjectPreviewUrl(groupId, projectId, previewRevision?)` and `notebookProjectPreviewUrl(notebookId, projectId, previewRevision?)` to append `?v=<encodeURIComponent(previewRevision)>` when `previewRevision` is a non-empty string.
   - Update `listGroupProjects` and `listNotebookProjects` so they accept either `(id, status, fetchLike)` (preserving existing callers/tests) OR `(id, status, params, fetchLike)` where `params: CircuitLibraryQueryParams` appends `q`, `parts` (comma-joined), `tags` (comma-joined), `netlistable` (`"1"`/`"0"`), `author`, `order`, `page`, `pageSize`, `cursor` to the query string and returns `{ group/notebook, projects, pendingCount?, total?, page?, pageSize?, totalPages?, hasMore?, nextCursor?, search?, filterCounts?, tags?, tagGroups?, authors? }`.
   - Extend `submitGroupProject` / `submitNotebookProject` payloads with optional `tags?: string[]`.
   - Add `updateGroupProjectTags(groupId, projectId, tags, fetchLike?)` and `updateNotebookProjectTags(notebookId, projectId, tags, fetchLike?)` calling `PATCH .../projects/:id/tags`.
   - Add unit tests in `group-libraries-client.test.ts` verifying query string construction, response metadata, preview revision URL, and tag updates.

3. **Upgrade `apps/editor/src/features/editor-shell/cloud-projects.ts` (backward-compatible)**:
   - Extend `CloudProjectSummary` with optional `componentCount?: number`, `netlistable?: boolean`, `tags?: string[]`, `previewRevision?: string` and parse them in `summaryOf`.
   - Keep `listCloudProjects(fetchLike)` signature and return shape intact for existing callers.
   - Add `queryCloudProjects(params, fetchLike?)` calling `GET /api/projects?...` with `q`, `parts`, `tags`, `netlistable`, `favorite`, `order`, `page`, `pageSize`, `cursor`. Parse server pagination/facet fields and set `serverFiltered: typeof payload?.total === "number"`.
   - Add `setShelfTags(id, tags, fetchLike?)` calling `PATCH /api/projects/:id` with `{ tags }`.
   - Add unit tests in `cloud-projects.test.ts` covering `queryCloudProjects` query serialization, facet parsing, legacy response fallback (`serverFiltered: false`), and `setShelfTags`.

4. **Build shared modular circuit library UI components**:
   - `apps/editor/src/components/circuit-library-filters.tsx` + `circuit-library-filters.css`:
     - Reusable filter sidebar (`CircuitLibraryFilterSidebar`) with:
       - Component-count tiering (`CIRCUIT_LIBRARY_COMPONENT_RANGES`: `≤ 5`, `6–10`, `11–15`, `16–25`, `26+`), multi-select toggle buttons with cross-facet counts from `filterCounts.componentRanges`, plus a clear button when any range is selected.
       - Netlistability filter (`全部` / `可导出网表` / `无网表`, with counts from `filterCounts.netlistable` and `filterCounts.withoutNetlist`).
       - Optional Author selector (shown when `authors` is provided and non-empty, displaying `authorName (count)`).
       - Collapsible Taxonomy Tag Groups (`CIRCUIT_LIBRARY_TAG_GROUPS` + `CIRCUIT_LIBRARY_CUSTOM_TAG_GROUP`) showing group deduplicated counts and per-tag counts from `tags` / `tagGroups` (hiding empty groups except groups containing currently selected tags so users can always deselect). Clicking a group checkbox toggles all visible tags in that group; clicking a tag button toggles that tag.
     - Reusable sort selector (`CircuitLibrarySortSelect`) with options: `最新更新 (newest)`, `最早更新 (oldest)`, `器件数从多到少 (parts)`, `器件数从少到多 (fewest)`, `名称 A→Z (name)`, `名称 Z→A (name-desc)`.
     - Responsive layout styles that fit cleanly inside `cloud-shelf-dialog` (`min(1100px, 92vw)`): 2-column grid (compact collapsible sidebar ~215px + main content area) that collapses cleanly into a toggleable panel on narrower widths (`<= 760px`).
   - `apps/editor/src/components/circuit-library-pagination.tsx`:
     - `CircuitLibraryPagination`: renders pagination controls whenever `totalPages > 1 || hasMore || page > 1`, showing `上一页`, smart page number buttons (with `…` ellipsis for large page counts), `下一页`, summary `第 N / M 页 · 共 T 条`, and `pageSize` selector (`12` / `24` / `48`).
   - `apps/editor/src/components/circuit-library-tag-editor.tsx`:
     - Compact reusable tag editor (`CircuitLibraryTagEditor`) for adding/removing tags (text input supporting Enter/comma + quick-pick chips from taxonomy groups, sanitized with `sanitizeCircuitTags`, capped at 12 tags) used both in the group/notebook upload form and inline tag editing on cards.
   - Add unit/jsdom tests in `apps/editor/src/components/circuit-library-filters.test.tsx`.

5. **Integrate into `apps/editor/src/notebook/group-projects-panel.tsx` + `group-libraries.css`**:
   - Covers all 3 shared library scopes: **当前笔记本电路库** (`notebookId`), **群组电路库** (`groupVisibility="private"`), and **公共电路库** (`groupVisibility="public"`).
   - Add global search input (with clear button, immediate submit on Enter, 180ms debounce while typing — note: keep immediate synchronous fetch when pressing Enter or clicking search/filter/page so UX is snappy and tests are deterministic), sort selector, filter sidebar toggle, `CircuitLibraryFilterSidebar`, and `CircuitLibraryPagination`.
   - Every search, component-range, netlistable, tag, author, sort, status tab, or group change resets `page` to `1` and fetches from the server across the full library (using `listRequestSeq` to drop stale responses).
   - Paginating (`page` / `pageSize`) sends the active `q`, `parts`, `tags`, `netlistable`, `author`, `order`, `page`, `pageSize` to the server so search results themselves are cleanly paginated!
   - Show result count summary (e.g., `共 N 条结果` / `搜索“...”找到 N 条`) and a one-click `清空筛选` button when any filter/search is active.
   - On each circuit card:
     - Pass `item.previewRevision` to `groupProjectPreviewUrl` / `notebookProjectPreviewUrl`.
     - Display compact metadata badges: component count (when `item.componentCount !== undefined`, e.g. `${item.componentCount} 器件`), netlistable mark (`可出网表`), and clickable tag pills (clicking a tag filters by that tag).
     - Add an inline `编辑标签` action (visible to `canAdmin` or when editing allowed; handle 403 gracefully) backed by `updateGroupProjectTags` / `updateNotebookProjectTags` + `CircuitLibraryTagEditor`.
   - In the submit form (`submitOpen`): add optional tag editing via `CircuitLibraryTagEditor`, sending `tags` in `submitGroupProject` / `submitNotebookProject`.
   - Preserve all existing deep-link, batch upload, review, and delete behaviors and tests.
   - Add tests in `apps/editor/src/notebook/group-projects-panel.test.tsx` proving:
     - Global search sends `q` to the server and paginates search results (`page=1` → `page=2`) while preserving `q` and filters.
     - Component range tiering (`parts`), netlistable (`netlistable`), tags (`tags`), author (`author`), and sort (`order`) trigger server requests and reset to `page=1`.
     - Submitting with tags and editing tags on an existing card work and refresh metadata.

6. **Integrate into `apps/editor/src/components/shelf-wall.tsx` + `shelf-wall.css`**:
   - Covers **我的电路库 / Cloud Projects** (both inside `CloudProjectsDialog` and standalone).
   - Fetch via `queryCloudProjects({ q, parts, tags, netlistable, favorite, order, page, pageSize })` (default `pageSize = 24`).
   - **Backward-compatibility with legacy/mock responses**:
     - When `outcome.serverFiltered` is `true` (real server): all search, favorites, component range, netlistable, tag filtering, sorting, and pagination are server-driven across the user's entire library (`total`, `totalAll`, `totalPages`, `filterCounts`, `tags`, `tagGroups`), with `CircuitLibraryFilterSidebar` (toggleable/responsive) + `CircuitLibrarySortSelect` + `CircuitLibraryPagination`.
     - When `outcome.serverFiltered` is `false` (legacy mock in existing unit tests): fall back seamlessly to local filtering on `state.projects` (keeping synchronous live search on `input[aria-label="Search cloud projects"]`, `button[aria-label="Clear search"]`, favorites filter, and `data-testid="shelf-count"` displaying `X of Y saved`!).
   - Keep `input[aria-label="Search cloud projects"]`, `button[aria-label="Clear search"]`, `data-testid="shelf-filter-favorites"`, `data-testid="shelf-count"` (always including `${totalAll} of ${state.limit} saved`), `loadShelf`, inline rename, heart favorite, Grid/List view switch, Version history, Duplicate, Export, and Delete intact.
   - Show component count, netlistable badge, and clickable tag pills on cards/list rows (when present), and add `"Edit tags"` in the card context menu backed by `setShelfTags` + `CircuitLibraryTagEditor`.
   - After mutations (rename, duplicate, delete, favorite, tag edit, version restore) when `serverFiltered` is true, refresh the current server page/counts cleanly (or fall back if page became empty).
   - Add tests in `apps/editor/src/components/shelf-wall-limit.test.tsx` (without weakening existing tests!) proving server-side global search, component-range/netlistable/tag/sort filtering, pagination across pages of search results, and tag editing when the server returns full metadata.

## Acceptance

Run from the repository root; all must pass.

```bash
pnpm --filter @icm/project-protocol --filter @icm/editor build   # expected: exit 0
pnpm build:notebook-editor   # expected: exit 0
pnpm test:local apps/editor/src/components/circuit-library-filters.test.tsx apps/editor/src/components/shelf-wall.test.tsx apps/editor/src/components/shelf-wall-limit.test.tsx apps/editor/src/features/editor-shell/cloud-projects.test.ts apps/editor/src/notebook/group-libraries-client.test.ts apps/editor/src/notebook/group-projects-panel.test.tsx   # expected: all tests pass
pnpm typecheck   # expected: exit 0
pnpm lint   # expected: exit 0
pnpm deadcode   # expected: exit 0
pnpm format:check   # expected: exit 0
```

Behavioral checks:

- All four circuit library surfaces (`我的电路库`, `当前笔记本电路库`, `群组电路库`, `公共电路库`) perform server-side global search (`q`), component-count tiering (`parts`), netlistable filtering (`netlistable`), taxonomy tag filtering (`tags`), sorting (`order`), and paginate the filtered/searched result set.
- Changing search/filter/sort resets pagination to page 1; navigating to page 2+ preserves the active search query and filters.
- Every existing test in `shelf-wall.test.tsx`, `shelf-wall-limit.test.tsx`, `cloud-projects.test.ts`, `group-libraries-client.test.ts`, and `group-projects-panel.test.tsx` passes without weakening assertions.

## Notes for the implementer

- Do not modify `apps/server/**`, `package.json`, or `pnpm-lock.yaml`.
- Keep `shelf-wall.tsx` and `group-projects-panel.tsx` modular by placing shared filter sidebar, pagination, and tag editor UI in the new `apps/editor/src/components/circuit-library-*.tsx` files.
- Ensure `pnpm format` and `pnpm deadcode` (both `knip` and `knip --production`) are completely clean before finishing.
