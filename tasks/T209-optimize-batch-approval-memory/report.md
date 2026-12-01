# T209 report — round 1

## Summary

Optimized batch approval and large-library browsing for ~8,000+ circuit queues by adding server-side `limit`/`offset` pagination (`totalCount`, `hasMore`), a lean atomic `allPending: true` mode on `POST .../batch-review` (no `RETURNING` row payload, 1 HTTP request and 1 SQL `UPDATE`), 24-items-per-page UI pagination in both `GroupProjectsPanel` and `GroupComponentsPanel`, inline-confirmed one-shot **全部通过入库**, elimination of the full-panel unmount and duplicate list fetch in `refreshGroups()`, and actionable diagnostics for `404 Not found` / `not-found` responses.

## Steps

| Step | Status | Notes |
| --- | --- | --- |
| 1 | done | Added `parseListPagination`, `listScopedRows`, and `allPending: true` support in `apps/server/src/group-libraries.ts`. |
| 2 | done | Added PostgreSQL-backed route tests in `apps/server/src/group-libraries.test.ts` covering `allPending: true`, `limit`/`offset` pagination, validation rejections, and `/canvas` `basePath` mounting. |
| 3 | done | Added `GroupLibraryRequestError`, `formatBatchReviewError`, pagination query support, and `batchReviewAllPending*` helpers in `apps/editor/src/notebook/group-libraries-client.ts` and unit tests. |
| 4 | done | Paginated `GroupProjectsPanel` and `GroupComponentsPanel` (`LIBRARY_PAGE_SIZE = 24`), added pagination controls and inline-confirmed `全部通过入库` in `LibraryReviewGrid`, fixed `refreshGroups()` unmount/double-fetch, and expanded panel tests. |
| 5 | done | Updated `docs/specs/server.md` with pagination and `allPending: true` contracts. |

## Review findings addressed

N/A (round 1).

## Acceptance results

```text
pnpm format:check → 0; All matched files use Prettier code style!
pnpm docs:check → 0; Validated local Markdown links in 73 files
pnpm agent-docs:generated:check → 0; Agent documentation: 6 outputs, 0 stale
pnpm components:check → 0; Validated 110 components, 38 electrical descriptors, 66 subcircuit descriptors, 106 Razavi assets and 1 semantic primitive
pnpm typecheck → 0; no TypeScript diagnostics
pnpm lint → 0; oxlint: 2187 files, 0 errors, 4359 warnings
pnpm deadcode → 0; Knip reported only the pre-existing @internal tag hint in packages/edit-engine/src/transaction.ts
pnpm build → 0; workspace build completed
pnpm build:notebook-editor → 0; notebook editor built
AUTO_CANVAS_TEST_DATABASE_URL=postgresql://127.0.0.1:5432/auto_canvas_test pnpm test:local → 0; Test Files 857 passed | 1 skipped (858), Tests 9302 passed | 6 skipped (9308)
```

## Investigation results

- **Freeze / browser memory exhaustion (~8,000 circuits)**:
  - `GET /api/notebook/{groups/:groupId,notebooks/:notebookId}/{projects,components}` returned all rows without pagination.
  - `LibraryReviewGrid` mounted all ~8,000 `<article>` cards simultaneously (~130,000 DOM nodes, 8,000 `ApiImage` `IntersectionObserver` instances, 8,000 `getComputedStyle` walks). Clicking select-all and batch-approve triggered synchronous React commits mutating ~48,000 form controls' `disabled`/checked states, followed by 40 sequential 200-ID HTTP requests accumulating all 8,000 summaries in memory, and `refreshGroups()` unmounted the entire panel and triggered duplicate list fetches.
- **`Not found` / `not-found` on batch approve**:
  - `404 { error: "Not found" }` (`apps/server/src/app.ts:84,87`) happens when the running backend process does not have the `POST .../batch-review` route (e.g. `apps/editor/dist-notebook` was rebuilt on disk and served live by `serveEditor`, while `apps/server/dist/cli.js` was not rebuilt with `pnpm build` and restarted, or a proxy does not forward the route).
  - `404 { error: "not-found" }` (`apps/server/src/group-libraries.ts:800-811` / `notebook-groups.ts:186-203`) happens when `resolveAccess` fails `isValidGroupId` or `silicon-notebook` returns `403`/`404` for `GET /api/groups/:groupId`.

## Deviations and open questions

- None. Kept `apps/editor/src/components/api-image.tsx` untouched as 24-item pagination bounds live `ApiImage` observers and Blob URLs to at most 24 per view while preserving its existing observer contract tests.
