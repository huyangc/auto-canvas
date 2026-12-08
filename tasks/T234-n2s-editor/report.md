# T234 report — round 1

## Summary

Administrators can set the server-wide Auto Layout engine from the account menu. Manual and import runs read that setting on launch. Both mode previews each Cell and lets the user keep one engine’s results for the whole run. The existing session applies the selected edits and owns revision checks and Undo.

## Steps

| Step | Status | Notes |
| --- | --- | --- |
| 1 | done | Migration 011 creates `app_settings`. An absent `layoutEngine` row selects Built-in. |
| 2 | done | Registered GET and admin PUT in all three identity modes, reused the job manager’s availability, and added the read route to the Vite proxy. |
| 3 | done | Lane 2 server tests exercised persistence, validation, loopback host restrictions, account binding, authorization and availability. |
| 4 | done | The main-thread adapter submits one job, renews its lease every second, forwards progress, checks results and cancels unfinished work. |
| 5 | done | Per-run selection respects the worker override. Unavailable engines and submit-time 503 responses fall back to Built-in. |
| 6 | done | Both delegates run concurrently. A native modal shows SVG previews, edit counts, warnings and refusals. Closing the chooser cancels the run. |
| 7 | done | The admin select reads on menu open, saves immediately, shows saving and error states, and explains disabled options. Visibility follows User Analytics. |
| 8 | done | Editor tests cover adapter timing and cancellation, ordered results, comparison choices, failures, fallbacks, the admin control, fenced manual writes and single-step import Undo. |
| 9 | done | Updated the server contract and README and the Automatic layout section of the editor interaction spec. |

## Review findings addressed

The owner authorized adding migration 011 to the two release manifests in `review.md`. Added its filename to the migration-order assertion and its SHA-256 to the digest assertion. All earlier entries and assertions remain in place.

## Acceptance results

Commands ran from the task worktree. Database-backed checks used `AUTO_CANVAS_TEST_DATABASE_URL=postgresql:///auto_canvas_test_2`.

```text
pnpm --filter "@icm/netlist2schematic-bridge..." build && pnpm --filter @icm/server build → 0, bridge built and server headless workspace bundled
AUTO_CANVAS_TEST_DATABASE_URL=postgresql:///auto_canvas_test_2 pnpm vitest run apps/server → 0, 33 files and 526 tests passed
pnpm vitest run apps/editor/src/features/auto-layout apps/editor/src/accounts → 0, 16 files and 124 tests passed
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck → 0, format passed, links validated in 74 files, lint reported 0 errors and 4567 warnings, both Knip passes and TypeScript completed
pnpm test:local → 0, 931 files passed and 2 skipped, 10,627 tests passed and 7 skipped
pnpm --filter @icm/editor build → 0, Vite completed with its chunk-size warning
```

### Browser checks

Headless system Chrome exercised the built accounts-mode editor and server at `127.0.0.1:4321` with a temporary schema in lane 2, the plan’s Python interpreter, and the bridge’s `native-rc-filters/project.icproj.json` fixture. The checks used the real setting and job routes.

| Scenario | Observed result |
| --- | --- |
| Default | Auto Layout changed the RC drawing and issued zero job POSTs. Undo restored the original geometry. |
| Netlist2schematic | Setting the menu option sent a successful PUT. The next run issued one job POST, showed “Cell 1 / 1” and applied edits. Undo restored the original drawing. |
| Both | Both SVG previews decoded in Chrome. Across three runs, each Keep button produced the same geometry as its engine’s standalone run, and Escape retained the original drawing. |
| Ordinary account | The open menu had no engine select. A PUT with the user’s cookie and matching account header returned 403. |
| Python unset | Restarting the server on the same schema preserved the selection. GET reported unavailable and PUT succeeded. The next run matched Built-in geometry, issued zero job POSTs and displayed the specified fallback note. |

## Investigation results

Engine progress is displayed alongside the session status. When a surviving engine delivers a result, the hook appends the fallback explanation after the session writes its outcome. The import headline and revision or refusal text remain visible.

Engine selection can discover a missing browser Worker after the setting fetch. The session handles that case explicitly to retain the original manual message and restore the import headline. Its revision fences, transaction paths, report generation and history logic are unchanged.

## Deviations and open questions

- The adapter uses the existing deployment URL and identity-aware fetch, submits the four T233 fields and polls at the specified one-second cadence. It verifies result IDs in request order. It sends DELETE for unfinished jobs, including a job whose submit response arrives after cancellation. Terminal jobs need no further cleanup.
- The initial server build required building the fresh worktree’s internal package dependencies. The server tests then exposed the two explicit migration manifests addressed above. The sandbox denied the first PostgreSQL connection with `EPERM`; database-backed acceptance used approved loopback access.
- Browser comparisons used device coordinates, rotations and route geometry. Independent runs at different revisions can allocate different route IDs.
- Netlist2schematic ignores search and netlist presentation, including rail-symbol insertion. The editor interaction spec records this limitation.
