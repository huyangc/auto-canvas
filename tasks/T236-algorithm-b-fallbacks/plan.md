# T236 — Algorithm B: fall back before oversized jobs, neutral 503 text, bounded admin save

- Branch: `task/T236-algorithm-b-fallbacks`
- Base: `main` at `c4a51bef`
- Status: approved (the owner chose these follow-ups on 2026-12-05: "先做第 2 项小修")
- Plan review: self-checked against the code

## Goal

These are three small follow-ups from the T234 and T235 PR reviews:

1. A Project that exceeds the job API's limits uses Algorithm A, with a status
   note, instead of failing. The limits are at most 32 Documents per job and a
   request body of 8 MiB.
2. A poll answered with 503 `netlist2schematic-unavailable` shows "Algorithm B
   is unavailable". Today the editor shows the raw code.
3. The admin "Auto Layout algorithm" select cannot stay stuck on "Saving…".
   The PUT is bounded. After a failed save, the select re-reads the setting,
   so it shows what the server actually stored.

User-visible text never names Netlist2schematic. The owner's rule from T235 is
that the two engines are "Algorithm A" and "Algorithm B".

## Context

- `apps/server/src/netlist2schematic-jobs.ts` sets the limits.
  - `:52` and `:62` accept 1–32 distinct Document ids. Anything else gets
    400 `invalid-request`.
  - `:671-672` sets a body limit of 8 MiB (`8 * 1024 * 1024` bytes), and a
    larger body gets 413 `too-large`.
  - The editor submits
    `JSON.stringify({type, runId, project, documentIds})`; see
    `apps/editor/src/features/auto-layout/n2s-server-worker.ts`, `run()`.
  - `:663-665`: once the engine becomes unavailable, every route answers 503
    `{error: "netlist2schematic-unavailable"}` with no `message`.
- `apps/editor/src/features/auto-layout/engine-selection-worker.ts:29-36`.
  `select()` reads the setting and falls back to `"existing"` with
  `unavailableNote` when Algorithm B is unavailable. It is the place for the
  limit check, and it covers both `"netlist2schematic"` and `"both"`.
- `n2s-server-worker.ts`, `answer()` (`:82-95`), maps HTTP errors to text.
  Today a 503 without a message uses `body.error` as the text.
- `apps/editor/src/accounts/layout-engine-setting.ts:19-23`. The PUT has no
  timeout, but the GET has a 5 s `AbortSignal.timeout`.
- `apps/editor/src/accounts/layout-engine-setting-control.tsx`:
  - `save()` sets `saving` until the PUT settles.
  - The open effect awaits `pending.current` before it re-reads.
- Tests:
  - `engine-selection-worker.test.ts` and `n2s-server-worker.test.ts` (fake
    timers, injected fetch);
  - `apps/editor/src/accounts/header-account-menu.test.tsx`, which covers the
    admin select.
- Spec: `docs/specs/editor-interaction.md`, the paragraph "Engine selection"
  (around line 653). It lists the fallbacks.

## Scope

Owned paths:

- `apps/editor/src/features/auto-layout/engine-selection-worker.ts` (+ test)
- `apps/editor/src/features/auto-layout/n2s-server-worker.ts` (+ test)
- `apps/editor/src/features/auto-layout/both-engines-worker.ts` (only if a shared note constant belongs there)
- `apps/editor/src/accounts/layout-engine-setting.ts`, `layout-engine-setting-control.tsx`, `header-account-menu.test.tsx`
- `docs/specs/editor-interaction.md` (the Engine selection paragraph)

Out of scope:

- the server and its limits;
- the bridge;
- rail symbols for Algorithm B (a separate task);
- any other behaviour.

## Steps

1. **Limit check.**
   - Export the two limits as named constants from `n2s-server-worker.ts`:
     `MAX_JOB_DOCUMENTS = 32` and `MAX_JOB_BYTES = 8 * 1024 * 1024`. Add a
     comment that names the server lines they mirror.
   - In `select()`, when the chosen engine is not `"existing"`, check
     `request.documentIds.length` and the UTF-8 byte length of the exact body
     the adapter would send. Use
     `new TextEncoder().encode(JSON.stringify({type, runId, project, documentIds})).length`.
     Do the check only when Algorithm B would run, so Algorithm A runs pay
     nothing.
   - If either limit is exceeded, use `"existing"` and set the note:
     - more than 32 Cells: "Algorithm B handles at most 32 Cells — used
       Algorithm A";
     - too large: "Project too large for Algorithm B — used Algorithm A".
   - Deliver the note the same way `unavailableNote` is delivered today.
2. **Neutral 503 text.** In `answer()`, when `body.error ===
   "netlist2schematic-unavailable"` and the body has no `message`, use
   "Algorithm B is unavailable". The submit-time 503 fallback must keep
   working exactly as it does today, including its `code:
   "submit-unavailable"`.
3. **Bounded admin save.**
   - Give the PUT in `layoutEngineSetting(engine)` a 10 s
     `AbortSignal.timeout`, which also covers reading the body. On a timeout,
     the error text is "Saving the Auto Layout algorithm timed out".
   - In the control, after a failed save, re-read the setting with GET and
     show the stored value. Keep the error message visible. If the re-read
     also fails, keep the previous value and show the error.
   - `saving` must always clear.
4. **Tests.**
   - Selection: 33 Documents → Algorithm A with the note, for both
     `"netlist2schematic"` and `"both"`, and no server worker is created. A
     body over 8 MiB → the same. A Project exactly at the limits still uses
     Algorithm B.
   - Adapter: a poll that returns 503 `netlist2schematic-unavailable` → a
     `failed` message with "Algorithm B is unavailable". Submit 503 still
     carries `code: "submit-unavailable"`.
   - Admin control: a PUT that rejects → the select re-reads, shows the
     stored value and the error, and is enabled again. A timeout produces the
     timeout text. This can use a fake fetch that rejects with a
     `TimeoutError`.
5. **Spec.** Add the limit fallback to the Engine selection paragraph in one
   sentence.

## Acceptance

```bash
pnpm vitest run apps/editor/src/features/auto-layout apps/editor/src/accounts   # expected: pass
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck   # expected: 0
pnpm test:local                                                              # expected: 0
pnpm --filter @icm/editor build                                             # expected: 0
grep -rn "Netlist2schematic" apps/editor/src --include="*.tsx" --include="*.ts" | grep -v test   # expected: no user-visible string added
```

## Notes for the implementer

- Read `AGENTS.md`. Commit nothing.
- Keep the change small. Do not refactor the T234 files beyond what the steps need.
