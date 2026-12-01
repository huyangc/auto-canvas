# T209 — Optimize Batch Approval Memory & Large-Library Pagination

- Branch: `optimize_batch_approval_memory`
- Base: `origin/main` at `317a6a5d`
- Status: approved
- Plan review: self-checked against the code

## Goal

Eliminate the browser memory/main-thread freeze when browsing or batch-approving large shared libraries (e.g., ~8,000 pending or approved circuits in the public/group/notebook library), support one-shot server-side approval of all pending submissions (`allPending: true`) without shipping thousands of IDs or returning thousands of rows, eliminate redundant full-panel reloads on group count refresh, and surface actionable diagnostics if `POST .../batch-review` returns `404` (`Not found` / `not-found`).

## Context

- `apps/server/src/group-libraries.ts`:
  - `GET ${prefix}/projects` (lines 296–337) and `GET ${prefix}/components` (lines 521–560) query all rows for the requested filter without `LIMIT`/`OFFSET`. At ~8,000 rows, every tab switch or refresh serializes all 8,000 summaries (and parses `JSON.parse(row.definition)` for every component).
  - `POST ${prefix}/{projects|components}/batch-review` (lines 249–294) only supports explicit `ids` (1..200) and always `RETURNING`s full summary columns. Approving 8,000 pending items requires 40 sequential HTTP requests and 40 `resolveAccess` loopback calls to `silicon-notebook`, accumulating 8,000 summaries in client memory that the UI discards.
  - Existing indexes in `apps/server/src/migrations/007-group-shared-libraries.sql` already index `(group_id, status, updated_at DESC, id DESC)`, `(author_id, updated_at DESC, id DESC)`, `(notebook_id, status, updated_at DESC, id DESC)` on all four tables.
- `apps/editor/src/notebook/group-components-panel.tsx` (`LibraryReviewGrid`, lines 57–186) and `apps/editor/src/notebook/group-projects-panel.tsx` (lines 512–955):
  - Render all returned items simultaneously into `.group-lib-grid`. With 8,000 pending/approved projects, this mounts ~130,000 DOM nodes, 8,000 individual `IntersectionObserver` instances (`ApiImage`), and 8,000 synchronous `getComputedStyle` walks.
  - Clicking "全选" and "批量通过入库" flips `selectedIds` (8,000 entries) and `busyId` (`disabled` across ~48,000 inputs/buttons) in synchronous React commits, freezing the browser/OS.
  - `refreshGroups()` unconditionally sets `setGroupsLoading(true)` (unmounting the entire panel) and recreates `selectedGroup` object references, causing `refreshProjects` / `refreshComponents` to run twice after every mutation.
- `404 Not found` / `not-found` diagnosis:
  - `POST .../batch-review` only returns `404 { error: "Not found" }` when the route is missing on the running server (e.g., `apps/editor/dist-notebook` updated on disk without rebuilding `apps/server/dist/cli.js` and restarting the server process, or a proxy not forwarding the route), and `404 { error: "not-found" }` when `resolveAccess` rejects the group/notebook ID or `silicon-notebook` returns `403`/`404` for `GET /api/groups/:id`.
  - Both panels previously rendered the raw string (`Not found` / `not-found`) directly without guidance, and `handleBatchApprove` did not refresh partial progress if a multi-chunk call failed mid-way.

## Scope

Owned paths (may be created, edited or deleted):

- `tasks/T209-optimize-batch-approval-memory/plan.md`
- `apps/server/src/group-libraries.ts`
- `apps/server/src/group-libraries.test.ts`
- `apps/editor/src/notebook/group-libraries-client.ts`
- `apps/editor/src/notebook/group-libraries-client.test.ts`
- `apps/editor/src/notebook/group-projects-panel.tsx`
- `apps/editor/src/notebook/group-projects-panel.test.tsx`
- `apps/editor/src/notebook/group-components-panel.tsx`
- `apps/editor/src/notebook/group-components-panel.test.tsx`
- `apps/editor/src/notebook/group-libraries.css`
- `docs/specs/server.md`

Out of scope (do not change):

- Database migrations (`apps/server/src/migrations/*`) — existing indexes already cover `LIMIT`/`OFFSET` and `WHERE scope = $1 AND status = 'pending'`.
- `apps/editor/src/components/api-image.tsx` — keeping at most 24 cards per page bounds `ApiImage` observers and Blob URLs to O(1) without changing its tested observer contract.

## Steps

1. **Server pagination & `allPending` batch review (`apps/server/src/group-libraries.ts`)**:
   - Add `parseListPagination(c)` supporting optional `limit` (`1..200`) and `offset` (`>= 0`, default `0`); return `400 { error: "invalid-fields" }` for invalid values.
   - Update `GET ${prefix}/projects` and `GET ${prefix}/components` to compute `totalCount`, apply `LIMIT`/`OFFSET` when provided, and return `{ ..., totalCount, hasMore }` (reusing `totalCount` as `pendingCount` when `filter === "pending"` and `meta.isAdmin`).
   - Extend `parseBatchReviewBody` to support `{ allPending: true, decision: "approve" | "reject", note? }` (mutually exclusive with `ids`). For `allPending: true`, execute one lean `UPDATE ${table} SET ... WHERE ${scopeColumn} = $5 AND status = 'pending'` without `RETURNING` and return `{ [resource]: [], reviewedCount: result.rowCount ?? 0, skippedIds: [] }`.
2. **Server tests (`apps/server/src/group-libraries.test.ts`)**:
   - Test `limit`/`offset` pagination, `totalCount`/`hasMore`, invalid pagination parameters (`400`), `allPending: true` approval/rejection (scoped strictly to the target group/notebook, admin-only, idempotent retry returning `reviewedCount: 0`, mutually exclusive with `ids`), and `/canvas` `basePath` mounting for `POST .../batch-review`.
3. **Frontend client (`apps/editor/src/notebook/group-libraries-client.ts` & tests)**:
   - Add `GroupLibraryRequestError` (preserving `status` and `code` while keeping `.message` identical).
   - Add optional `pagination?: { limit?: number; offset?: number }` to `listGroupProjects`, `listNotebookProjects`, `listGroupComponents`, `listNotebookComponents`, returning `totalCount` and `hasMore`.
   - Add `batchReviewAllPendingGroupProjects`, `batchReviewAllPendingNotebookProjects`, `batchReviewAllPendingGroupComponents`, `batchReviewAllPendingNotebookComponents`.
   - Avoid holding unused full summaries when chunking or allow clean aggregation without leaking memory; update unit tests.
4. **Paginated UI, one-click approve-all, double-fetch fix, and clearer 404 errors (`group-components-panel.tsx`, `group-projects-panel.tsx`, `group-libraries.css`, panel tests)**:
   - Paginate both `GroupProjectsPanel` and `GroupComponentsPanel` at `PAGE_SIZE = 24` items per page across `approved`, `pending`, and `mine` tabs with `首页` / `上一页` / `下一页` / `末页` controls and automatic page clamping when mutations empty the last page.
   - In `LibraryReviewGrid`, keep current-page selection (`全选` + `批量通过入库 (N)`) and when `totalCount > items.length`, display an inline-confirmed **`全部通过入库 (共 M 个)`** action that calls the server-side `allPending: true` endpoint in a single request.
   - Fix `refreshGroups()` so background count refreshes never set `groupsLoading(true)` (unmounting the panel) and never trigger a duplicate list fetch via unstable `selectedGroup` object identity.
   - Translate `404 Not found` and `404 not-found` errors on batch review into clear, actionable Chinese diagnostics while preserving the error code.
   - Update and expand panel unit tests for pagination, page clamping, `allPending` confirmation & submission, and `404 Not found` / `not-found` error messaging.
5. **Docs (`docs/specs/server.md`)**:
   - Document `limit`/`offset`/`totalCount`/`hasMore` pagination and `allPending: true` on `POST .../batch-review`.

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
AUTO_CANVAS_TEST_DATABASE_URL=postgresql://127.0.0.1:5432/auto_canvas_test pnpm test:local
```
