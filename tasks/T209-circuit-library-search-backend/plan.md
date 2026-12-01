# T209 — Circuit library global search, tiering, taxonomy, and pagination backend

- Branch: `circuit_library_search_ranking`
- Base: `main` at `f45c0797`
- Status: approved
- Plan review: self-checked against the code

## Goal

Add server-side global search, component-count tiering (matching `analog-canvas`'s 5 ranges), netlistability marking, tag taxonomy, multi-dimensional sorting, cross-facet counts, pagination, preview revision caching, and idempotent metadata backfill across every circuit project library in `auto-canvas` (`cloud_projects`, `group_projects`, and `notebook_projects`).

## Context

- `auto-canvas` has three circuit project library tables in PostgreSQL:
  - `cloud_projects` (`apps/server/src/migrations/001-single-user.sql`, routes in `apps/server/src/projects.ts`) — personal Cloud Projects ("我的电路库")
  - `group_projects` (`apps/server/src/migrations/007-group-shared-libraries.sql`, routes in `apps/server/src/group-libraries.ts`) — private group & public group circuit libraries ("群组电路库" / "公共电路库")
  - `notebook_projects` (`apps/server/src/migrations/007-group-shared-libraries.sql`, routes in `apps/server/src/group-libraries.ts`) — per-notebook circuit libraries ("当前笔记本电路库")
- Currently:
  - `GET /api/projects` returns all user projects as `{ projects, limit }` where **`limit` is the account project quota (default 200), NOT page size**. Existing tests (`apps/server/src/app.test.ts`, `apps/editor/src/components/shelf-wall.test.tsx`, `apps/editor/src/components/shelf-wall-limit.test.tsx`) and callers (`apps/editor/src/agent/browser-agent-project-host.ts`) depend on `limit` staying the quota limit and on unpaginated calls with no query params returning the user's projects.
  - `GET /api/notebook/groups/:groupId/projects` and `GET /api/notebook/notebooks/:notebookId/projects` return all rows for a status with no search, no filtering, no sorting, and no pagination.
  - `packages/netlist/src/export.ts` already exports `createDesignNetlistExport` and `unfinishedDrawingDiagnostics`, but does not yet export `designExtractsNetlist` or `NETLIST_MARK_RULE_VERSION`.
  - `packages/project-protocol/package.json` already depends on `@icm/model`, `@icm/symbols`, `@icm/netlist`, `@icm/devices`, and `@icm/derived`, and both `apps/server` and `apps/editor` already depend on `@icm/project-protocol`. Therefore shared taxonomy and metadata helpers live cleanly in `@icm/project-protocol` without adding new dependencies or modifying `pnpm-lock.yaml`.
  - Server tests (`apps/server/src/app.test.ts`, `apps/server/src/group-libraries.test.ts`) run inside isolated PostgreSQL schemas via `options: "-c search_path=<schema>"` (without `public`), and `apps/server/src/migration-guard.test.ts` checks `USER_RELATION_COUNT` and shipped migration ordering. Therefore migrations must use pure standard PostgreSQL SQL (no `CREATE EXTENSION` / superuser privileges required).
  - `pnpm deadcode` runs `knip` and `knip --production`, so every export from workspace packages must be consumed by production code (or marked `@internal` only if strictly test-only). Keep T209 exports tightly matched to what `apps/server` consumes in T209 (T210 will add/import any editor-only helpers).

## Scope

Owned paths (may be created, edited or deleted):

- `packages/netlist/src/export.ts`
- `packages/netlist/src/export.test.ts` (if present) or `packages/netlist/src/design-extracts-netlist.test.ts`
- `packages/project-protocol/src/circuit-library-taxonomy.ts`
- `packages/project-protocol/src/circuit-library-taxonomy.test.ts`
- `packages/project-protocol/src/index.ts`
- `apps/server/src/migrations/010-circuit-library-search-ranking.sql`
- `apps/server/src/circuit-library-query.ts`
- `apps/server/src/circuit-library-query.test.ts`
- `apps/server/src/projects.ts`
- `apps/server/src/group-libraries.ts`
- `apps/server/src/server-main.ts`
- `apps/server/src/app.test.ts`
- `apps/server/src/group-libraries.test.ts`

Out of scope (do not change):

- `apps/editor/**` (handled in T210)
- `pnpm-lock.yaml` and any `package.json`
- Component library tables/routes (`components`, `group_components`, `notebook_components`)
- Existing migrations `001` through `009`

## Steps

1. **Add `designExtractsNetlist` and `NETLIST_MARK_RULE_VERSION` to `@icm/netlist`**:
   - In `packages/netlist/src/export.ts`, export `NETLIST_MARK_RULE_VERSION = 15` and `designExtractsNetlist(project: CircuitProject, options?: DesignNetlistAnalysisOptions): boolean`, returning `result.status === "ready" && unfinishedDrawingDiagnostics(result.diagnostics).length === 0` for `createDesignNetlistExport(project, { format: "spice", ...options })`.
   - `packages/netlist/src/index.ts` already does `export * from "./export.js"`, so both are automatically re-exported.
   - Add unit tests verifying ready/blocked/dead-end cases.

2. **Add shared circuit library taxonomy and metadata derivation to `@icm/project-protocol`**:
   - Create `packages/project-protocol/src/circuit-library-taxonomy.ts` and re-export it from `packages/project-protocol/src/index.ts`.
   - Include:
     - `COMPONENT_COUNT_RULE_VERSION = 1`.
     - `CIRCUIT_LIBRARY_COMPONENT_RANGES` matching `analog-canvas`:
       `0-5` (`min: 0, max: 5, label: "≤ 5"`), `6-10` (`min: 6, max: 10, label: "6–10"`), `11-15` (`min: 11, max: 15, label: "11–15"`), `16-25` (`min: 16, max: 25, label: "16–25"`), `26-` (`min: 26, max: null, label: "26+"`).
     - `circuitComponentCount(project: CircuitProject): number`: count instances in the top document (`project.documents.find((d) => d.id === project.topDocumentId) ?? project.documents[0]`) where `instance.placement !== null` and `getRazaviCatalogEntry(instance.symbolId)?.category` is not `"interface"` or `"power"`.
     - `deriveCircuitLibraryMetadata(project: CircuitProject)` returning `{ componentCount, componentCountVersion: COMPONENT_COUNT_RULE_VERSION, netlistable, netlistableVersion: NETLIST_MARK_RULE_VERSION }` (catching any unexpected error from `designExtractsNetlist` as `false`).
     - `CIRCUIT_LIBRARY_TAG_GROUPS`: the 14 taxonomy groups from `analog-canvas` (`Amplifiers`, `Buffers`, `Bias & references`, `Filters`, `Conversion`, `Clock & timing`, `Logic & memory`, `Power`, `RF & communications`, `Sampling`, `Sensors`, `Devices & models`, `Computing`, `Design Attributes`) and `CIRCUIT_LIBRARY_CUSTOM_TAG_GROUP = "Custom & legacy"`.
     - `CIRCUIT_LIBRARY_TAG_ALIASES` (e.g. `bgr -> bandgap`, `op -> operational amplifier`, `osc -> oscillator`, `dcdc -> dc-dc`, `d-latch -> d latch`, `levelshifter -> level shifter`, `sha -> sample and hold`, `switch capacitor -> switched capacitor`, `cts -> charge transfer switch`, `v-i -> voltage to current`, `vtc -> voltage to time`, `tdc -> time to digital`, `gain-boost -> gain boosting`, `low-dropout -> ldo`, `dropout -> ldo`, `linear regulator -> regulator`, `bootstrapped cts -> charge transfer switch`).
     - `circuitTagGroup(tag: string): string`.
     - `sanitizeCircuitTags(value: unknown, limit = 12): string[]`: trim, lowercase, collapse internal whitespace, strip characters outside `[\p{L}\p{N} +/-]` (supporting both English and Chinese tags), cap tag length at 32 chars, deduplicate, cap count at `limit`.
     - `requestedComponentRanges(value: unknown)` and `parseCsvParam(raw: string | undefined): string[]`.
     - `normalizeCircuitSearchText(value: string): string` and `expandCircuitSearchTokens(query: string): string[][]` (splits normalized query into tokens; for each token, includes the token and any matching alias target from `CIRCUIT_LIBRARY_TAG_ALIASES`).
     - `CircuitLibraryOrder` (`"newest" | "oldest" | "parts" | "fewest" | "name" | "name-desc"`) and `parseCircuitLibraryOrder(value: unknown): CircuitLibraryOrder`.
   - Keep exports strictly to symbols imported by `apps/server` (avoid unused exports that fail `pnpm deadcode`).
   - Add thorough unit tests in `packages/project-protocol/src/circuit-library-taxonomy.test.ts`.

3. **Add PostgreSQL migration `apps/server/src/migrations/010-circuit-library-search-ranking.sql`**:
   - Add additive columns to `cloud_projects`, `group_projects`, and `notebook_projects`:
     - `component_count integer NOT NULL DEFAULT 0`
     - `component_count_version integer NOT NULL DEFAULT 0`
     - `netlistable boolean NOT NULL DEFAULT false`
     - `netlistable_version integer NOT NULL DEFAULT 0`
     - `tags text[] NOT NULL DEFAULT '{}'::text[]`
     - `preview_revision text NOT NULL DEFAULT ''`
   - Add pure standard PostgreSQL indexes (no extensions):
     - `cloud_projects`: `(user_id, component_count, updated_at DESC, id DESC)`, `(user_id, lower(name), id)`, `GIN (tags)`
     - `group_projects`: `(group_id, status, component_count, updated_at DESC, id DESC)`, `(group_id, status, lower(name), id)`, `GIN (tags)`
     - `notebook_projects`: `(notebook_id, status, component_count, updated_at DESC, id DESC)`, `(notebook_id, status, lower(name), id)`, `GIN (tags)`

4. **Implement `apps/server/src/circuit-library-query.ts`**:
   - Helper `previewRevisionOf(svg: string): string`: returns `""` if empty, else first 16 hex chars of SHA-256 of `svg`.
   - Shared query parameter parser `parseCircuitLibraryQuery(url: URL, options)`:
     - `q`: string truncated to 200 chars; normalized non-empty query echoed as `search`.
     - `parts`: comma-separated range keys (`0-5`, `6-10`, `11-15`, `16-25`, `26-`), unknown keys ignored.
     - `tags`: comma-separated tags (sanitized up to 64).
     - `netlistable`: `"1"` (true) or `"0"` (false) or `null`.
     - `favorite`: `"1"` (only for `cloud_projects`).
     - `author`: exact `author_id` filter (only for `group_projects` / `notebook_projects`).
     - `order`: `"newest" | "oldest" | "parts" | "fewest" | "name" | "name-desc"` (default `"newest"`).
     - `page`: positive integer (default `1`).
     - `pageSize`: integer clamped `1..60` (default `24`).
     - `cursor`: optional opaque base64url JSON cursor carrying `{ order, key }` (validated against current `order`; invalid cursor returns 400 `invalid-cursor` or gracefully ignored — prefer 400 `invalid-cursor` for explicit invalid cursors).
     - `includeStats`: defaults to `true` unless `includeStats=0`.
   - Shared SQL query builder & executor `queryCircuitLibraryPage<Row>(db, config)`:
     - Builds parameterized `WHERE` clauses (`$1, $2, ...`) with separate toggleable facet exclusions (`excludeParts`, `excludeNetlist`, `excludeTags`, `excludeFavorite`, `excludeAuthor`) so cross-facet counts match `analog-canvas` semantics:
       - `q` matches EVERY expanded token group (AND across tokens, OR across alias variants within a token) against `lower(name)`, `lower(description)` (when table has description), `lower(author_name)` (when table has author), or `EXISTS (SELECT 1 FROM unnest(tags) AS t WHERE lower(t) LIKE ... ESCAPE '\')`. Never scans `project_text` or `preview_svg`.
       - `parts` filters `component_count_version > 0 AND (<range clauses joined by OR>)`.
       - `netlistable` filters `netlistable_version > 0 AND netlistable = true/false`.
       - `tags` filters `tags && $n::text[]` (ANY selected tag, GIN-indexed).
     - Sorting (`ORDER BY`):
       - `newest`: `updated_at DESC, id DESC`
       - `oldest`: `updated_at ASC, id ASC`
       - `parts`: `(CASE WHEN component_count_version > 0 THEN component_count ELSE -1 END) DESC, updated_at DESC, id DESC`
       - `fewest`: `(CASE WHEN component_count_version > 0 THEN component_count ELSE 1000000000 END) ASC, updated_at DESC, id DESC`
       - `name`: `lower(name) ASC, id ASC`
       - `name-desc`: `lower(name) DESC, id DESC`
     - Pagination:
       - Always fetches `pageSize + 1` rows (after global `WHERE` and `ORDER BY`) to determine `hasMore` and emit `nextCursor` from the last returned row.
       - Supports keyset `cursor` resume for all 6 sort orders AND 1-based `page` offset (`OFFSET (page - 1) * pageSize`) so users can both jump to page numbers and step forward/backward seamlessly.
       - When `unbounded: true` (for legacy `/api/projects` calls with no pagination/filter params), skips `LIMIT/OFFSET` so existing callers receive the full list.
     - Statistics (computed when `includeStats` is true):
       - `total`: `COUNT(*)` under all active filters.
       - `totalPages`: `Math.max(1, Math.ceil(total / pageSize))`.
       - `filterCounts`:
         - `componentRanges`: single SQL `COUNT(*) FILTER (WHERE component_count_version > 0 AND ...)` across all 5 ranges with `excludeParts: true`.
         - `netlistable` & `withoutNetlist`: single SQL `COUNT(*) FILTER (...)` with `excludeNetlist: true`.
         - `favorites` (for `cloud_projects`): `COUNT(*) FILTER (WHERE favorite = true)` with `excludeFavorite: true`.
       - `tags` & `tagGroups`: query with `excludeTags: true` returning `tags` arrays (only non-empty `cardinality(tags) > 0`), aggregating per-tag counts and deduplicated per-group counts (`circuitTagGroup`), sorted by count DESC then name ASC.
       - `authors` (for `group_projects` / `notebook_projects`): `GROUP BY author_id` with `excludeAuthor: true`, returning `{ authorId, authorName, count }[]` sorted by count DESC then name ASC.
   - Idempotent batched backfill `backfillCircuitLibraryMetadata(db, options?)`:
     - Processes `cloud_projects`, `group_projects`, `notebook_projects` in batches (`batchSize = 50`, optional `maxBatches`) where `component_count_version < $1 OR netlistable_version < $2 OR (preview_svg <> '' AND preview_revision = '')`.
     - Parses `project_text`, computes `deriveCircuitLibraryMetadata(project)` + `previewRevisionOf(preview_svg)`, updates row. If `parseProject` throws, stamps versions + `preview_revision` so unreadable legacy rows are not looped forever.
   - Unit + PostgreSQL tests in `apps/server/src/circuit-library-query.test.ts` covering all 6 sort orders, global search across >pageSize rows + paginating search results, Chinese & English substrings, alias expansion (`bgr` -> `bandgap`), component range filtering & cross-facet counts, netlistable filter, tag & group deduplicated counts, cursor vs page pagination, and backfill idempotency.

5. **Integrate into `apps/server/src/projects.ts` and `apps/server/src/server-main.ts`**:
   - In `projects.ts` / `cloud-project-store.ts`:
     - On `POST /api/projects` and `PUT /api/projects/:id`: compute and store `component_count`, `component_count_version`, `netlistable`, `netlistable_version`, and `preview_revision`. `tags` is shelf metadata owned by `POST` (initial optional tags) and `PATCH` (updates), matching `favorite`; `PUT /api/projects/:id` preserves existing `tags` and ignores `tags` in the request body so stale schematic saves never overwrite newer `PATCH`ed tags.
     - On `PATCH /api/projects/:id`: allow updating `favorite` (boolean) and/or `tags` (string array, sanitized) — require at least one valid field, preserving 400 `invalid-fields` for invalid payloads.
     - Include `componentCount` (omitted if `component_count_version <= 0`), `netlistable` (boolean), `tags` (`string[]`), and `previewRevision` (`string`) in `summary(row)`.
     - On `GET /api/projects`:
       - Detect whether query params (`q`, `parts`, `tags`, `netlistable`, `favorite`, `order`, `page`, `pageSize`, `cursor`) are present.
       - Run `queryCircuitLibraryPage` (using `unbounded: true` only when none of `page`, `pageSize`, `cursor` are given).
       - Always return `{ projects, limit, total, totalAll, page, pageSize, totalPages, nextCursor, hasMore, ...(search ? { search } : {}), ...(stats) }` where `limit` remains the quota limit and `totalAll` is the user's total saved project count (so UI can still display `X of 200 saved` even on a paginated/filtered view!).
     - On `GET /api/projects/:id/preview.svg`: treat `?v=<revision>` OR `?v=<previewRevision>` (when non-empty) as cacheable immutable private response.
   - In `server-main.ts`: after migrations complete and the server starts listening (not in `--migrate` / `--init-empty-database` / `--grant-admin` exit paths), kick off a non-blocking background `backfillCircuitLibraryMetadata(db)` with `.catch()` logging and clean stop on `close()`.

6. **Integrate into `apps/server/src/group-libraries.ts`**:
   - Add new columns to `ScopedProjectRow`, `projectColumns`, and `projectSummary`: `componentCount` (when `component_count_version > 0`), `netlistable`, `tags`, `previewRevision`.
   - On `POST ${prefix}/projects`: accept optional `tags` (sanitized via `sanitizeCircuitTags`), compute & persist `component_count`, `component_count_version`, `netlistable`, `netlistable_version`, `preview_revision`.
   - Add `PATCH ${prefix}/projects/:id/tags`: allows group/notebook admin or the project's author to update `tags` (`{ tags: string[] }`), returning `{ project: projectSummary(...) }` (404 if missing or unauthorized to see, 403 if neither admin nor author, 400 `invalid-fields` if `tags` is not a string array).
   - On `GET ${prefix}/projects`:
     - Preserve `status` validation (`approved | pending | mine`) and admin check for `pending`.
     - Run `queryCircuitLibraryPage` over the scope (`${scopeColumn} = $1` + status/author condition) with global search (`q`), `parts`, `tags`, `netlistable`, `author` (when `status !== "mine"`), `order`, `page`, `pageSize` (default `24`, max `60`), `cursor`, and `includeStats`.
     - Return `{ [responseKey]: meta, projects, ...(pendingCount !== undefined ? { pendingCount } : {}), total, page, pageSize, totalPages, nextCursor, hasMore, ...(search ? { search } : {}), ...(stats) }`.
   - On `GET ${prefix}/projects/:id/preview.svg`: when `c.req.query("v")` matches stored non-empty `preview_revision`, set `cache-control: private, max-age=31536000, immutable`; otherwise keep `private, no-store`.
   - Extend `apps/server/src/app.test.ts` and `apps/server/src/group-libraries.test.ts` with tests covering `/api/projects`, `/api/notebook/groups/:id/projects`, and `/api/notebook/notebooks/:id/projects` search, component range tiering, netlistable filtering, tags + tag updates, sorting, pagination of search results, preview caching, and backfill.

## Acceptance

Run from the repository root; all must pass.

```bash
pnpm --filter @icm/netlist --filter @icm/project-protocol --filter @icm/server build   # expected: exit 0
pnpm test:local packages/netlist/ packages/project-protocol/ apps/server/src/circuit-library-query.test.ts apps/server/src/group-libraries.test.ts apps/server/src/app.test.ts apps/server/src/migration-guard.test.ts   # expected: all tests pass
pnpm typecheck   # expected: exit 0
pnpm lint   # expected: exit 0
pnpm deadcode   # expected: exit 0
pnpm format:check   # expected: exit 0
```

Behavioral checks:

- Existing tests in `apps/server/src/app.test.ts`, `apps/server/src/group-libraries.test.ts`, and `apps/server/src/migration-guard.test.ts` pass without weakening any assertions.
- Global search on a library with >`pageSize` items finds matches that would be on page 2+ and paginates the search results accurately across `page=1`, `page=2`, and `cursor`.
- `GET /api/projects` preserves `limit` as the project quota limit and returns all projects when called without pagination params.

## Notes for the implementer

- Do not add any npm dependencies or modify `package.json` / `pnpm-lock.yaml`.
- Do not use PostgreSQL extensions (`pg_trgm`, etc.) in migration `010` because test and guarded companion databases run in isolated schemas and may not have superuser privileges.
- Escape `LIKE` wildcards (`\`, `%`, `_`) in search tokens so searching for `_` or `%` matches literally.
- Keep all code formatted with Prettier (`pnpm format`) and check `pnpm deadcode` (both `knip` and `knip --production`).
