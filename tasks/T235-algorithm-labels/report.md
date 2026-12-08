# T235 report — round 1

## Summary

The editor presents the built-in planner as Algorithm A and the server job engine
as Algorithm B in the comparison dialog, admin menu, and run status. The server
adapter maps the two job diagnostic codes and replaces the engine name in messages
before the editor displays them.

## Steps

| Step | Status | Notes |
| --- | --- | --- |
| 1 | done | Updated comparison headings, preview alt text, buttons, admin labels, progress, fallback notes, and adapter errors. |
| 2 | done | Mapped the two server diagnostic codes at the adapter boundary, preserved diagnostic rules, and neutralized server messages and admin unavailability reasons. |
| 3 | done | Updated worker and admin menu assertions. Added an adapter test covering both diagnostic codes, case-insensitive replacement, and preservation of other diagnostics. |
| 4 | done | Updated the Engine selection paragraph in `docs/specs/editor-interaction.md`. |
| 5 | done | Reviewed all 36 matches from the prescribed source search. |

## Review findings addressed

No prior review for round 1.

## Acceptance results

```text
pnpm vitest run apps/editor/src/features/auto-layout apps/editor/src/accounts → 0; 16 files and 126 tests passed
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck → 0; Prettier passed, validated local Markdown links in 74 files, oxlint reported 0 errors, Knip and TypeScript completed
pnpm test:local → 0; 931 files and 10629 tests passed, 2 files and 7 tests skipped
pnpm --filter @icm/editor build → 0; Vite transformed 1639 modules and built in 950 ms
```

Built the editor's workspace dependencies with
`pnpm --filter '@icm/editor^...' --if-present build` before running the editor
build. The database-backed suite ran with approved local PostgreSQL access
after the workspace sandbox denied the database socket connection.

## Investigation results

`grep -rn "Netlist2schematic\|netlist2schematic" apps/editor/src` returned these
matches. Each is an internal setting or protocol reference, a replacement
pattern, a route, or a test input. The search found zero user-visible strings.

| File under `apps/editor/src/` | Lines | Matches |
| --- | --- | --- |
| `features/auto-layout/engine-selection-worker.test.ts` | 38, 91, 105, 133, 149, 168 | Setting values and result keys |
| `features/auto-layout/both-engines-worker.ts` | 7, 11, 91 | Comparison keys and choice value |
| `features/auto-layout/use-auto-layout.test.tsx` | 397, 398, 400, 452 | Setting values and job route |
| `features/auto-layout/n2s-server-worker.test.ts` | 23, 74, 75, 135 | Job route, diagnostic rule, and raw server message fixtures |
| `features/auto-layout/engine-comparison-dialog.tsx` | 117, 147 | Engine iteration and choice values |
| `features/auto-layout/engine-selection-worker.ts` | 33, 41, 53 | Setting property and engine value comparisons |
| `features/auto-layout/n2s-server-worker.ts` | 15, 103 | Replacement pattern and job route |
| `accounts/layout-engine-setting-control.tsx` | 43, 45, 46, 64 | Setting properties, replacement pattern, and option value |
| `accounts/header-account-menu.test.tsx` | 345, 356, 358, 402 | Setting fixtures, raw server reason, and option value |
| `accounts/layout-engine-setting.ts` | 3, 6, 30, 31 | Setting types and response validation |

## Deviations and open questions

The plan assigns the browser check of the comparison dialog and admin menu to
the reviewer.
