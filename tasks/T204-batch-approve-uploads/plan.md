# T204 — Batch Approve Pending Library Uploads

- Branch: `batch_approve_uploads`
- Base: `main` at `f45c0797`
- Status: approved
- Plan review: self-checked against the code; scope and UI interaction confirmed with the user

## Goal

Enable administrators reviewing pending submissions in notebook-mode shared libraries (public circuit library, private group circuit libraries, per-notebook circuit libraries, and group/public/notebook component libraries) to select multiple or all pending items and batch-approve them in one action instead of clicking "通过入库" one by one, while preserving existing single-item approve/reject behavior and strict admin/scope authorization boundaries.

## Context

- `apps/server/src/group-libraries.ts`:
  - `registerScopedRoutes` (lines 198–700) registers both group-scoped (`/api/notebook/groups/:groupId/...`, tables `group_projects` / `group_components`, column `group_id`) and notebook-scoped (`/api/notebook/notebooks/:notebookId/...`, tables `notebook_projects` / `notebook_components`, column `notebook_id`) routes.
  - Single-item review routes are `POST ${prefix}/projects/:id/review` (lines 390–419) and `POST ${prefix}/components/:id/review` (lines 639–671). Both verify `resolveAccess`, require `meta.isAdmin` (`403 forbidden`), validate `decision` (`"approve" | "reject"`) and `note` (`normalizeText(body?.note, MAX_REVIEW_NOTE_LENGTH)` where `MAX_REVIEW_NOTE_LENGTH = 500`), and update rows where `id = $5 AND ${scopeColumn} = $6 AND status = 'pending'`.
  - Schema (`apps/server/src/migrations/007-group-shared-libraries.sql`) indexes `(group_id, status, updated_at DESC, id DESC)` and `(notebook_id, status, updated_at DESC, id DESC)` on all four tables. No schema migration is needed.
- `apps/editor/src/notebook/group-libraries-client.ts`:
  - Exposes `reviewGroupProject` (lines 179–196), `reviewGroupComponent` (lines 267–284), `reviewNotebookProject` (lines 351–368), and `reviewNotebookComponent` (lines 439–456).
- `apps/editor/src/notebook/group-projects-panel.tsx`:
  - Renders public (`groupVisibility="public"`), private group (`groupVisibility="private"`), and per-notebook (`notebookId`) circuit libraries.
  - When `filter === "pending" && canAdmin`, each card currently shows an individual `审核备注` input and individual `通过入库` / `驳回` buttons (lines 850–899).
  - Uses `isBusy = busyId !== null || batchState.running` (line 305) and refreshes both the project list (`setReloadTick((v) => v + 1)`) and group counts (`await refreshGroups()`) after mutations.
- `apps/editor/src/notebook/group-components-panel.tsx`:
  - Renders group/public and per-notebook component libraries with the same `filter === "pending" && canAdmin` per-card review UI (lines 628–673).
- `apps/editor/src/notebook/group-libraries.css`:
  - Shared stylesheet for both `GroupProjectsPanel` and `GroupComponentsPanel`.
- `docs/specs/server.md`:
  - Documents `/api/notebook/groups/:groupId/...` and `/api/notebook/notebooks/:notebookId/...` review endpoints in lines 342–388.

## Scope

Owned paths (may be created, edited or deleted):

- `apps/server/src/group-libraries.ts`
- `apps/server/src/group-libraries.test.ts`
- `apps/editor/src/notebook/group-libraries-client.ts`
- `apps/editor/src/notebook/group-libraries-client.test.ts`
- `apps/editor/src/notebook/group-projects-panel.tsx`
- `apps/editor/src/notebook/group-projects-panel.test.tsx`
- `apps/editor/src/notebook/group-components-panel.tsx`
- `apps/editor/src/notebook/group-components-panel.test.tsx` (new)
- `apps/editor/src/notebook/group-libraries.css`
- `docs/specs/server.md`

Out of scope (do not change):

- Database migrations (`apps/server/src/migrations/*`) — no schema changes required.
- Batch reject UI controls — UI only exposes batch approve (`批量通过入库`) plus existing single-item approve/reject; the backend endpoint accepts `decision: "approve" | "reject"` for symmetry with single-item review.
- `integrations/silicon-notebook/group-page-entry.patch` (legacy external repo patch).
- Standalone / local server modes (all `/api/notebook/*` routes remain unavailable outside notebook mode).

## Steps

1. **Server batch review endpoints (`apps/server/src/group-libraries.ts`)**:
   - Define `MAX_BATCH_REVIEW_IDS = 200` and a shared helper `parseBatchReviewBody(body: unknown)` that validates:
     - `body` is a non-null, non-array object;
     - `decision` is `"approve"` or `"reject"`;
     - `note = normalizeText(body.note, MAX_REVIEW_NOTE_LENGTH)` is not `null`;
     - `ids` is a non-empty array with length `<= MAX_BATCH_REVIEW_IDS`, every item is a string whose `.trim()` is non-empty; deduplicate trimmed IDs while preserving first-seen order.
     - Return `null` on any validation failure so callers return `400 { error: "invalid-fields" }`.
   - Inside `registerScopedRoutes`, register `POST ${prefix}/projects/batch-review` BEFORE `GET ${prefix}/projects/:id` and `POST ${prefix}/components/batch-review` BEFORE `GET ${prefix}/components/:id`:
     - Call `resolveAccess(c, c.req.param(paramName)!)`; require `meta.isAdmin` (`403 { error: "forbidden" }`).
     - Validate body with `parseBatchReviewBody`; return `400 { error: "invalid-fields" }` if invalid.
     - Execute one atomic `UPDATE`:
       ```sql
       UPDATE ${table}
       SET status = $1, reviewer_id = $2, reviewer_name = $3, review_note = $4,
           reviewed_at = now(), updated_at = now()
       WHERE id = ANY($5::text[]) AND ${scopeColumn} = $6 AND status = 'pending'
       RETURNING ${columns}
       ```
       (For projects, `projectColumns` suffices since summaries omit `project_text` and `preview_svg`; for components, use `componentColumns`.)
     - Order returned rows by the deduplicated request `ids` order, compute `skippedIds = ids.filter((id) => !reviewedById.has(id))`.
     - Return `200`:
       - Projects: `{ projects: orderedRows.map((row) => projectSummary(row, idField)), reviewedCount: orderedRows.length, skippedIds }`
       - Components: `{ components: orderedRows.map((row) => componentSummary(row, idField, componentIdPrefix)), reviewedCount: orderedRows.length, skippedIds }`

2. **Server contract tests (`apps/server/src/group-libraries.test.ts`)**:
   - Add tests covering:
     - Batch approving multiple pending group projects (and public-group/group-admin permission boundary: regular member gets `403`, outsider gets `404`).
     - Validation rejections (`400 invalid-fields` for empty `ids`, non-array `ids`, blank ID entry, `ids.length > 200`, invalid `decision`, overlong `note`).
     - Partial/concurrent handling: deduplicating duplicate IDs, updating still-pending items while returning already-approved/rejected/missing/cross-scope IDs in `skippedIds` without modifying items in another scope.
     - Batch reviewing group components (`POST /api/notebook/groups/:groupId/components/batch-review`) and per-notebook projects/components (`POST /api/notebook/notebooks/:notebookId/{projects|components}/batch-review`), including `decision: "reject"` symmetry.

3. **Editor API client & unit tests (`apps/editor/src/notebook/group-libraries-client.ts`, `apps/editor/src/notebook/group-libraries-client.test.ts`)**:
   - Add `BATCH_REVIEW_CHUNK_SIZE = 200` (internal or exported only if imported elsewhere — keep `pnpm deadcode` clean) and 4 functions:
     - `batchReviewGroupProjects(groupId, ids, decision, note?, fetchLike?)`
     - `batchReviewNotebookProjects(notebookId, ids, decision, note?, fetchLike?)`
     - `batchReviewGroupComponents(groupId, ids, decision, note?, fetchLike?)`
     - `batchReviewNotebookComponents(notebookId, ids, decision, note?, fetchLike?)`
   - Each sends `POST .../batch-review` with `{ ids, decision, note }`. If `ids.length > 200`, chunk sequentially into slices of 200 and aggregate `{ projects/components, reviewedCount, skippedIds }` (preserve deduplicated order, stop on error and propagate).
   - Add unit tests in `group-libraries-client.test.ts` verifying request URLs, payload, response handling, and multi-chunk aggregation when `ids.length > 200`.

4. **Batch approve UI in `GroupProjectsPanel` and `GroupComponentsPanel` (`apps/editor/src/notebook/group-projects-panel.tsx`, `apps/editor/src/notebook/group-components-panel.tsx`, `apps/editor/src/notebook/group-libraries.css`)**:
   - When `filter === "pending" && canAdmin`:
     - Track `selectedIds: string[]` (or `Set<string>`) and `batchReviewNote: string`.
     - Reset `selectedIds` and `batchReviewNote` whenever `filter`, `selectedGroupId`, or `notebookId` changes.
     - Prune `selectedIds` whenever the loaded `projects` / `components` list updates so IDs no longer in the list are removed.
     - Render a batch review bar (`.group-lib-batch-bar`) above `.group-lib-grid` whenever `!loading && items.length > 0`:
       - `全选` checkbox (sync `indeterminate` via ref when `0 < selectedCount < items.length`), accessible label (`全选待审核电路工程` / `全选待审核器件`), plus counter `已选 ${selectedCount} / ${items.length}`.
       - Optional shared note input (`placeholder="批量审核备注（可选）"`, `aria-label="批量审核备注"`, `maxLength={500}`).
       - Primary button: `批量通过入库` (showing count `批量通过入库 (${selectedCount})` when `selectedCount > 0`, or `批量审核中…` while `busyId === "batch-review"`), disabled when `selectedCount === 0 || isBusy` (or `busyId !== null` in `GroupComponentsPanel`).
     - On each pending card (only when `filter === "pending" && canAdmin`), render a checkbox in `.group-lib-card-head` (`aria-label={`选择 ${item.name}`}`, disabled while busy) and apply `.group-lib-card-selected` when checked.
     - Preserve existing per-card `审核备注` input and `通过入库` / `驳回` buttons; disable them while `busyId !== null` (and while `isBusy` in `GroupProjectsPanel`).
     - On batch approve click (`handleBatchApprove`):
       - Set `busyId("batch-review")`, clear `error` and `notice`.
       - Call `batchReviewNotebookProjects`/`batchReviewGroupProjects` (or component equivalents) with the currently selected IDs in visible order, `"approve"`, and `batchReviewNote.trim()`.
       - Clear `selectedIds` and `batchReviewNote`.
       - Set a clear status `notice`:
         - If `reviewedCount > 0 && skippedIds.length === 0`: `已批量审核通过 ${reviewedCount} 个电路工程并入库。` (for components: `已批量审核通过 ${reviewedCount} 个器件并入库。`)
         - If `reviewedCount > 0 && skippedIds.length > 0`: `已批量审核通过 ${reviewedCount} 个电路工程并入库，另有 ${skippedIds.length} 个已被处理或已撤回。` (and equivalent for components)
         - If `reviewedCount === 0`: `所选提交均已被处理或已撤回，列表已刷新。`
       - Trigger `setReloadTick((v) => v + 1)` and `await refreshGroups()` so both the pending list and group/tab badges refresh immediately.
   - Add minimal, theme-consistent CSS rules in `apps/editor/src/notebook/group-libraries.css` for `.group-lib-batch-bar`, `.group-lib-batch-select`, `.group-lib-batch-actions`, `.group-lib-card-select`, and `.group-lib-card-selected`.

5. **UI tests (`apps/editor/src/notebook/group-projects-panel.test.tsx`, `apps/editor/src/notebook/group-components-panel.test.tsx`)**:
   - In `group-projects-panel.test.tsx`:
     - Verify admin in `待审核` tab can select individual pending projects, toggle `全选` (including indeterminate state on partial selection), enter a batch note, click `批量通过入库`, send a single `POST .../projects/batch-review` request, display the summary notice (including partial-skip notice when `skippedIds` is non-empty), clear selection, and refresh the pending list & group badge counts.
     - Verify checkboxes and the batch bar do NOT render in `已入库` / `我的提交` tabs or for non-admin users, and single-item `通过入库` / `驳回` still works.
     - Verify per-notebook scope (`notebookId`) calls `POST .../notebooks/:notebookId/projects/batch-review`.
   - In `group-components-panel.test.tsx` (new):
     - Verify admin in `待审核` tab can select all / subset of pending components and batch-approve via `POST .../components/batch-review` (both group scope and notebook scope), updates notice and refreshes list, and does not render batch bar in `approved` tab or for non-admins.

6. **Spec update (`docs/specs/server.md`)**:
   - Document `POST …/{projects|components}/batch-review` (`{ids, decision: "approve" | "reject", note?}`) and the batch-approve workflow alongside the existing single-item review documentation in `### Notebook group-shared libraries`.

## Acceptance

Run from the repository root; all must pass.

```bash
pnpm format:check                                                                  # expected: exit 0
pnpm docs:check                                                                    # expected: exit 0
pnpm agent-docs:generated:check                                                    # expected: exit 0
pnpm components:check                                                              # expected: exit 0
pnpm typecheck                                                                     # expected: exit 0
pnpm lint                                                                          # expected: exit 0
pnpm deadcode                                                                      # expected: exit 0
pnpm build                                                                         # expected: exit 0
pnpm build:notebook-editor                                                         # expected: exit 0
AUTO_CANVAS_TEST_DATABASE_URL=postgresql://127.0.0.1:5432/auto_canvas_test pnpm test:local  # expected: all tests pass
```

Behavioral checks:

- Opening the `公共电路库` / `群组电路库` / `当前笔记本电路库` or `群组/公共/笔记本器件库` as an admin and switching to `待审核` shows per-card checkboxes, a `全选` toggle with selected count, an optional batch review note input, and a `批量通过入库` button.
- Selecting some or all pending submissions and clicking `批量通过入库` approves them in a single backend call, reports the approved/skipped count, clears selection, and refreshes both the pending list and badge counts.
- Non-admins cannot see the `待审核` tab or batch controls and receive `403` if calling `/batch-review` directly; cross-scope IDs cannot be approved.
- Single-item `通过入库` / `驳回` and per-card `审核备注` continue to work unchanged.

## Notes for the implementer

- Do not export unused helpers or types from `group-libraries-client.ts` or panels — `pnpm deadcode` (`knip`) runs in CI and fails on unused exports.
- Run `pnpm format` if formatting differs before final verification.
- In `apps/server/src/group-libraries.ts`, keep `POST .../batch-review` registered before `/:id` routes and never modify rows outside the caller's authorized scope or rows whose `status <> 'pending'`.
- In `GroupProjectsPanel`, keep `isBusy = busyId !== null || batchState.running` and ensure per-card buttons and batch-review controls stay disabled during both batch upload and batch review operations.
