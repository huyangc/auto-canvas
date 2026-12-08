# T234 review

## Round 1 — in progress: scope clarification

Answer to the implementer's question about the migration manifests:
authorised. You may add the expected entry for migration `011` (file name and
SHA-256) to `apps/server/src/server-main.test.ts` and
`apps/server/src/standalone-mode.test.ts`. Keep every existing assertion
unchanged. These two files are added to the owned paths for this purpose only.

## Round 1 — accepted

Reviewed: the uncommitted diff on `task/T234-n2s-editor` against `origin/main`
(`d1d15fd7`), 2026-12-05; acceptance and browser checks rerun by Opus.

All changed paths are in the owned paths, plus the two migration manifests
authorised above. `plan.md` is unchanged and there is no dependency change.
The one edit to `auto-layout-session.ts` (a `missingWebWorker` flag on
`onerror`) is justified: engine selection learns only after its async setting
fetch that no Web Worker exists, and the flag keeps the original manual and
import messages.

| # | Severity | Where | Finding | Expected fix |
| --- | --- | --- | --- | --- |
| 1 | note | `layout-engine-setting-control.tsx` | The select uses the browser's default styling inside the menu. | None for this task. |

Acceptance rerun:

```text
bridge + server build → 0
AUTO_CANVAS_TEST_DATABASE_URL=postgresql:///auto_canvas_test_2 pnpm vitest run apps/server → 0 (526 passed)
pnpm vitest run apps/editor/src/features/auto-layout apps/editor/src/accounts → 0 (124 passed)
pnpm format:check && docs:check && lint && deadcode && typecheck → 0
pnpm test:local → 0 (10627 passed, 7 skipped)
pnpm --filter @icm/editor build → 0
browser check (built accounts server, lane 2, real Python, RC fixture) → all five behaviours pass

## PR review round 1 — small fixes by Opus

Codex PR review on `a780cccf`: four P2, none blocking.

- Fixed: the setting read now times out after 5 s and falls back to Built-in;
  every job submit (30 s) and poll (6 s, inside the 8 s lease) is bounded,
  response body included, so a stalled request reaches the failure and
  DELETE path. New test: a stalled poll fails and deletes the job.
- Declined: an engine selector in local mode (the owner works in accounts
  mode only; local mode keeps the API), and re-checking admin authority
  inside the write (the analytics admin routes do not either; the setting
  is not a security control, and the window is one request).
