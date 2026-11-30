# T204 review

## Round 1

Verdict: **Approved with minor CSS layout fix applied**

### Reviewed scope & findings

- **Server (`apps/server/src/group-libraries.ts`, `apps/server/src/group-libraries.test.ts`)**:
  - `POST .../projects/batch-review` and `POST .../components/batch-review` are registered before `/:id` routes for both group and notebook scopes.
  - Strict admin gate (`meta.isAdmin` -> `403 forbidden`), outsider gate (`404 not-found`), full batch validation (`1..200` trimmed non-empty strings, valid `decision`, `note <= 500`), single conditional SQL `UPDATE ... WHERE id = ANY($5::text[]) AND ${scopeColumn} = $6 AND status = 'pending'`, request-ordered summaries, and accurate `skippedIds` without leaking or mutating cross-scope rows.
- **Client (`apps/editor/src/notebook/group-libraries-client.ts`, `group-libraries-client.test.ts`)**:
  - Clean 4-endpoint wrapper with trimming, deduplication, sequential 200-ID chunking, aggregation, and fail-fast error propagation.
- **UI (`apps/editor/src/notebook/group-projects-panel.tsx`, `group-components-panel.tsx`, `group-libraries.css`, panel tests)**:
  - Both panels share `LibraryReviewGrid` with `全选` (including `indeterminate` state), per-card checkboxes, selected counter, shared note input, `批量通过入库 (N)`, scope/filter-keyed reset, refresh pruning without dropping remaining selections on single-item review, and proper busy disabling.
  - **Minor fix applied directly (6 lines in `apps/editor/src/notebook/group-libraries.css`)**: `.group-lib-card-head` uses `justify-content: space-between`, so adding the checkbox as a third flex child floated `.group-lib-card-title` into the center of the card header. Added `flex: 1; min-width: 0;` to `.group-lib-card-head .group-lib-card-title` and `flex-shrink: 0; margin-top: 2px;` to `.group-lib-card-select` so the checkbox stays flush with the title while keeping the status badge right-aligned.
- **Docs (`docs/specs/server.md`)**:
  - Accurately documents the batch review endpoint contract and UI behavior.
