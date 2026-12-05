# T238 — Algorithm B draws rail symbols on netlist-only imports

- Branch: `task/T238-algorithm-b-rail-symbols`
- Base: `main` at `a98e7fb9`
- Status: approved. On 2026-12-05 the owner asked for "2. rail symbols for Algorithm B". When the version with symbols is refused, Algorithm B retries without them in the same job. The owner chose this option: "去掉符号重画一次", meaning "remove the symbols and draw once more".
- Plan review: self-checked against the code

## Goal

Auto Layout runs on a netlist-only Cell, either after an import or on a Cell the user has not wired yet. When it runs with Algorithm B, the result gets the same rail symbols that Algorithm A adds under rule R165: Ground markers on node-0 nets, and Cell Pins redrawn as supply symbols. If Algorithm B refuses the Cell with the symbols, the same job lays out the Cell again without them. In that case no Cell that Algorithm B completes today becomes a refusal. The UI never names Netlist2schematic.

## Context

- **R165 in Algorithm A.**
  - `packages/auto-layout/src/auto-layout.ts:415-485`: `plan()` calls `planNetlistPresentation()` when `options.presentation === "netlist"`. That function:
    - computes `netlistPresentation(document, resolver)` from `packages/auto-layout/src/netlist-presentation.ts:117`, which returns `{edits, document, grounds, supplies, diagnostics}`;
    - plans the presented document;
    - falls back to the plain document and adds a warning `AUTO_LAYOUT_NETLIST_PRESENTATION_DROPPED` on a refusal, on an empty plan, or when the combined edits exceed `MAX_SCHEMATIC_EDITS_PER_TRANSACTION`;
    - on success prepends the presentation edits to the plan's edits.
  - The rule can be ablated (`runRule("R165")`, `retainedRule`).
  - `netlistPresentation` is not exported from `packages/auto-layout/src/index.ts`.
- **Editor.**
  - `apps/editor/src/features/auto-layout/use-auto-layout.ts:243-282` sets `presentation: "netlist"` on the worker request when every requested Document is `netlistOnly()`. The definition is in `apps/editor/src/features/auto-layout/netlist-layout.ts:11`: an import reference and no routes.
  - The protocol field is in `auto-layout-protocol.ts:25-26`.
  - `n2s-server-worker.ts` `serializeJobRequest()` sends only `{type, runId, project, documentIds}`. The limit check in `engine-selection-worker.ts` measures that same body.
  - `docs/specs/editor-interaction.md`, Engine selection paragraph, says Algorithm B "ignores search and netlist presentation, so it does not add rail symbols to netlist-only imports". That sentence must change.
- **Server.** `apps/server/src/netlist2schematic-jobs.ts:40-70`, the request parser, returns only `{type, runId, project, documentIds}`. The job writes `worker-request.json` for the worker.
- **Worker.** `packages/netlist2schematic-bridge/src/web-job.ts`, `run()`:
  - It serializes the project once to `source.icproj.json`.
  - For each Document it calls `layoutDocument({projectPath, documentId, outDir, resultPolicy: "editable", layoutBudget: "adaptive", totalSeconds, signal})`.
  - It then calls `browserResult({project, bytes, documentId, plan, validation, expected, allowDraft})` from `web-result.ts`, which turns the native result into edits on the browser's Document.
  - The per-Cell time is `totalSeconds` from a shared 300 s deadline.
  - The bridge already depends on `@icm/auto-layout`.
- **Bridge supply handling.** The bridge already handles supply symbols that are present in the input:
  - `supply-glyphs.ts` handles marker glyphs;
  - `visible-supplies.ts` verifies supply conductors;
  - `marker-seats.ts` seats markers.
  - T232 recorded a "marker-seat loop" refusal family. Markers in the input may therefore refuse more often than plain netlists.

## Scope

Owned paths:

- `packages/netlist2schematic-bridge/src/web-job.ts`, `web-result.ts` and a new module there if useful, plus their tests
- `packages/auto-layout/src/index.ts`, only to export `netlistPresentation` or a small wrapper; R165 behaviour stays unchanged
- `apps/server/src/netlist2schematic-jobs.ts` (request parsing and passing `presentation` to the worker) and its test
- `apps/editor/src/features/auto-layout/n2s-server-worker.ts`, `engine-selection-worker.ts` and their tests
- `docs/specs/editor-interaction.md` (the Engine selection paragraph), `docs/specs/server.md` (the job request fields)
- `scripts/` measurement helpers you add under `tmp/`; these are not committed
- `tasks/T238-algorithm-b-rail-symbols/`

Out of scope:

- the vendored Python engine;
- Algorithm A and the behaviour of R165;
- the limits (32 Cells, 8 MiB);
- the comparison dialog;
- coverage work on refusals (that is T239).

## Steps

1. **Request.**
   - The editor job body carries `presentation: "netlist"` when the run request has it. `serializeJobRequest` includes the field only when it is set, so the limit check still measures the real body.
   - The server parser accepts an optional `presentation` that must equal `"netlist"`. It returns 400 `invalid-request` for any other value and forwards the field to `worker-request.json`.
2. **Worker.** When `presentation === "netlist"`, the worker does this for each requested Document:
   - It computes `netlistPresentation(document, resolver)` on the validated project. Use the same resolver the bridge already builds for that project.
   - If there are no presentation edits, it runs exactly as today.
   - Otherwise it lays out the presented Document, which means writing a presented copy of the project for that Cell. If the result is refused, it lays out the plain Document again in the same job. The retry uses the time that remains for that Cell. Record how the budget is split.
   - A successful presented result returns the presentation edits followed by the layout edits, in one result per Cell. The editor applies these in one transaction, as Algorithm A does. The edits must verify against the browser's original Document (`browserResult` and its checks). Investigate how to verify against the original: compose the edits, or verify against the presented project and prepend. Record the choice.
   - When the plain retry runs, add a warning diagnostic with code `AUTO_LAYOUT_NETLIST_PRESENTATION_DROPPED` and a message that does not name Netlist2schematic.
   - Keep the transaction edit limit as R165 does.
3. **Measure** before finishing, and record the results in the report. Use netlist-only inputs:
   - every netlist under `netlists/` that imports as a single Cell;
   - and a random sample of at least 60 gallery cases from `tmp/inputs/gallery/projects/` (staged by the lead), converted to netlist-only Documents. Export SPICE and re-import with the editor's import code, or find the existing tool for this from the netlist-only work: `rg -n "importReference" scripts packages/*/test`.
   - For each input, run the web job worker twice, without and with presentation. Report:
     - the number of complete, draft and refused results;
     - how many Cells used the plain retry;
     - the median and maximum time per Cell.
   - No Cell may go from complete without presentation to refused with presentation plus retry.
4. **Tests.**
   - The server parser: accepts `presentation`, rejects a wrong value.
   - The editor: the body carries the field, and the limit check includes it.
   - The worker, on the RC fixture made netlist-only: presentation edits come first, and the result applies and verifies. A forced refusal of the presented Document falls back to plain with the warning.
5. **Spec.** Replace the "ignores … netlist presentation" sentence: Algorithm B adds the same rail symbols, and falls back to a plain layout when it cannot place them. Add `presentation` to the job request fields in `server.md`.

## Acceptance

```bash
pnpm vitest run apps/editor/src/features/auto-layout apps/server/src/netlist2schematic-jobs.test.ts packages/netlist2schematic-bridge   # expected: pass
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck   # expected: 0
pnpm test:local                                                              # expected: 0
pnpm --filter @icm/editor build                                             # expected: 0
AUTO_CANVAS_N2S_PYTHON=<python with networkx> pnpm vitest run --config <slow config used by packages/netlist2schematic-bridge/test/*.slow.test.ts>   # expected: pass
```

Behavioral checks:

- The measurement table from step 3 is in the report.
- In the browser, against the built accounts server with Python on a lane port and the setting on Algorithm B: import a netlist with a ground and a VDD Cell Pin, then run Auto Layout. The result shows Ground symbols and supply symbols, and a single Undo removes the whole layout.

## Notes for the implementer

- Read `AGENTS.md`. Commit nothing.
- Python with networkx: `AUTO_CANVAS_N2S_PYTHON=$PWD/tmp/n2s-venv/bin/python` (Python 3.13, networkx 3.7, created by the lead). Use test lane 2 (API port 4321).
- Never use ports 3000, 8000 or 4310. Export `AUTO_CANVAS_API_URL` for your lane in any Playwright command.
- If the measurement shows the retry makes typical runs much slower, say more than 1.5× the median, stop after step 3 and report it. The owner decides then.
