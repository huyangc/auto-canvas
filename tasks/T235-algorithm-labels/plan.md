# T235 — Neutral algorithm labels in the editor's Auto Layout

- Branch: `task/T235-algorithm-labels`
- Base: `main` at `a658463d`
- Status: approved (the owner's request, 2026-12-05: "两版做对比的话，我不想让你体现Netlist2Schematic，就叫不同的算法就好了，不用单独体现，显得像是两个项目一样")
- Plan review: self-checked against the code

## Goal

No user-visible text in the editor names "Netlist2schematic" or presents it as a
separate product. The two Auto Layout engines appear as two algorithms of the same
product: **Algorithm A** (the existing built-in planner) and **Algorithm B** (the
server-job engine). Behaviour does not change. Server routes, API error codes, setting
values (`existing` / `netlist2schematic` / `both`), file names, identifiers and code
comments stay as they are.

## Context

T234 (PR #220, merged) added these user-visible strings. They are all in
`apps/editor/src`:

- `features/auto-layout/both-engines-worker.ts:18`. The note
  `unavailableNote` is "Netlist2schematic unavailable — used the built-in engine".
- `both-engines-worker.ts:77,80,87`. These are the messages for a run where
  one engine or both fail, and they use "Built-in" and "Netlist2schematic".
- `features/auto-layout/engine-comparison-dialog.tsx:119,145,148`. These are
  the column headings "Built-in" / "Netlist2schematic", the buttons
  "Keep Built-in" / "Keep Netlist2schematic", and the preview `alt` text built
  from the heading.
- `features/auto-layout/engine-selection-worker.ts:71`. The progress text is
  "Comparing engines · Cell i / n" or "Netlist2schematic · Cell i / n".
- `features/auto-layout/n2s-server-worker.ts:56,76,78,81,104,126,133,136`.
  These are the adapter's error messages. They are shown in the status line
  when a run fails.
- `accounts/layout-engine-setting-control.tsx:45,59,65` and the "Both"
  option. These are the admin select options "Built-in",
  "Netlist2schematic", "Both (choose per run)", and the default reason
  "Netlist2schematic is unavailable".
- The server's diagnostic codes `NETLIST2SCHEMATIC_REFUSED` and
  `NETLIST2SCHEMATIC_EDITABLE_DRAFT` reach the Details report. There
  `auto-layout-report.tsx:47` renders `diagnostic.code`.
- The server can also put the engine's name in a job's `message` or in a
  `reason`. One example is the unavailability reason that comes from
  `GET /api/layout-engine`.
- Tests asserting these texts: `engine-selection-worker.test.ts`,
  `n2s-server-worker.test.ts`, `use-auto-layout.test.tsx`,
  `header-account-menu.test.tsx`, and any other test that
  `grep -rn "Netlist2schematic\|Built-in\|Comparing engines" apps/editor/src`
  finds.
- Docs: `docs/specs/editor-interaction.md:650-665`, "Engine selection",
  describes the modes with these names.

## Scope

Owned paths:

- `apps/editor/src/features/auto-layout/` (the T234 files listed above and their tests)
- `apps/editor/src/accounts/layout-engine-setting-control.tsx`, `header-account-menu.test.tsx`
- `docs/specs/editor-interaction.md` (the Engine selection paragraph only)

Out of scope: the server, the bridge, `docs/specs/server.md`, the API and setting values,
identifiers, file names, comments, and the existing component property text
"Built-in ideal comparator" in `features/properties/`.

## Steps

1. Use the exact wording below. Keep the English UI style.
   - Engine names: **Algorithm A** (existing) and **Algorithm B** (netlist2schematic).
   - Comparison dialog: the title stays "Compare Auto Layout results". The
     column headings are "Algorithm A" and "Algorithm B". The buttons are
     "Keep Algorithm A" and "Keep Algorithm B".
   - Admin select options: "Algorithm A", "Algorithm B" and "Compare A and B
     (choose per run)". The label "Auto Layout engine" becomes "Auto Layout
     algorithm". The default unavailable reason is "Algorithm B is unavailable".
   - Progress: "Comparing algorithms · Cell i / n" and "Algorithm B · Cell i / n".
   - Notes:
     - `unavailableNote`: "Algorithm B unavailable — used Algorithm A".
     - One engine failed: "Algorithm A failed: … — used Algorithm B" and
       "Algorithm B failed: … — used Algorithm A".
     - Both failed: "Algorithm A: …; Algorithm B: …".
   - Adapter errors: replace "Netlist2schematic" with "Algorithm B" in each
     message. Examples: "Algorithm B is busy, try again shortly", "Algorithm B
     did not answer in time", "Algorithm B job storage is full".
2. Neutralise what the server sends. Do this in `n2s-server-worker.ts`, the
   single entry point for server results.
   - Before posting `result`, map diagnostic code `NETLIST2SCHEMATIC_REFUSED`
     to `AUTO_LAYOUT_REFUSED` and `NETLIST2SCHEMATIC_EDITABLE_DRAFT` to
     `AUTO_LAYOUT_EDITABLE_DRAFT`.
   - In diagnostic messages and in job `message` text, replace the word
     `Netlist2schematic` (case-insensitive) with `Algorithm B`.
   - Leave `rule` unchanged.
   - Apply the same word replacement to the `reason` shown by the admin
     select.
3. Update every test that asserts the old texts. Add one adapter test for the
   code and message mapping.
4. Update the Engine selection paragraph in `docs/specs/editor-interaction.md`:
   - Name the user-facing labels: Algorithm A is the built-in planner, and
     Algorithm B is the server job engine described in
     [server.md](server.md#netlist2schematic-jobs).
   - Say that the editor maps the server's diagnostic codes to the neutral
     `AUTO_LAYOUT_*` codes.
5. Check the result. After the change, this command must print no
   user-visible string, only identifiers, imports, comments and paths:

   ```bash
   grep -rn "Netlist2schematic\|netlist2schematic" apps/editor/src
   ```

   Record the remaining hits in the report.

## Acceptance

```bash
pnpm vitest run apps/editor/src/features/auto-layout apps/editor/src/accounts   # expected: pass
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck   # expected: 0
pnpm test:local                                                              # expected: 0
pnpm --filter @icm/editor build                                             # expected: 0
```

The reviewer checks the comparison dialog and the admin menu in a browser.

## Notes for the implementer

- Read `AGENTS.md`. Commit nothing.
- Change text only; no behaviour, layout or API changes.
