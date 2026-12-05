# T239 — Why Algorithm B refuses half the gallery (analysis)

- Branch: `task/T239-algorithm-b-coverage-causes`
- Base: `main` at `a98e7fb9`
- Status: approved. On 2026-12-05 the owner asked: "同步看一下3的原因是什么", that is, "find out why item 3 happens". This is analysis only, with no product change.
- Plan review: self-checked against the code

## Goal

Explain, with counts, why Algorithm B (the vendored engine through the bridge, in the web job's settings: result policy editable, adaptive budget) completes 328 of the 661 gallery drawings, drafts 1 and refuses 332. The result is a ranked list of root causes:

- what each cause is, in the engine's or the bridge's terms;
- how many cases it explains;
- one or two example IDs for each;
- where in the code it happens;
- what fixing it would take and how many cases the fix would gain, measured with a prototype where that is cheap.

The owner uses this list to choose the next coverage tasks.

## Context

- **Earlier analysis.** T230 (`tasks/T230-n2s-gallery-coverage/`, report and `stats/`) measured refusal reasons at 74/661 valid, before the later fixes:
  - T231 fixed split supplies and separate groups, reaching 333/661 complete.
  - T232 added editable mode, measured as 328 complete, 1 draft and 332 refused. See `tasks/T232-n2s-editable-mode/report.md:63-83` and `stats/editable.json`.
  - T232 named open families:
    - the marker-seat loop (`sda9kxhddy`, with `NATIVE_SIGNAL_LOOP_ADDED`, plus 8 audit refusals from T231);
    - 15 cases that candidates 2 and 3 cannot place;
    - binding inference, which fixed 31/92 in the T230 what-if;
    - labels and aliases (split `0`/VEE refused, formal VSS mixed artwork).
  - T231 kept multi-Base-Net groups that upstream refuses. Label-only `0` and VEE splits are refused on purpose, for consistency with upstream. That was the owner's decision.
- **Corpus runner.** `pnpm n2s:corpus` (`scripts/netlist2schematic-corpus.mjs`). T232 ran it like this:
  ```bash
  gallery=(--input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json)
  pnpm n2s:corpus --result-policy editable --layout-budget adaptive "${gallery[@]}" --out-dir tmp/t239-adaptive
  ```
  Each case directory holds `adapter-report.json`, `native-validation.json` and the engine report. Python comes from `AUTO_CANVAS_N2S_PYTHON`.
- **Inputs.** The lead stages the 661 gallery projects and the catalog in `tmp/inputs/gallery/` of this worktree. Never commit gallery drawings. Statistics derived from them may be committed (owner-approved).

## Scope

Owned paths:

- `tasks/T239-algorithm-b-coverage-causes/`: `report.md` and `stats/*.json` (IDs, counts, reason codes; no drawings)
- `tmp/` for runs and prototypes (not committed)

Out of scope: any change to product code, the engine, the bridge, scripts or docs. Prototypes live only under `tmp/`, as patches against a copy, and are described in the report.

## Steps

1. Run the corpus with the web job's settings, as in the Context command. Confirm that the totals match T232 (328/1/332, give or take engine time-outs). Rerun time-outs alone if needed.
2. Classify every non-complete case by its first failing stage and reason code:
   - adapter input refusal;
   - engine failure (no candidate, routing budget, time);
   - native validation;
   - electrical equivalence;
   - visible routing or supply checks;
   - and so on.
   Then group them into root causes that a fix would target. A cause is a mechanism, not a message. Read the engine and bridge code for the largest groups, and give paths and line numbers.
3. For each of the five largest causes:
   - estimate the gain from fixing it;
   - where a prototype is cheap (under about half a day), apply it in `tmp/` and rerun the affected cases to measure the gain;
   - say whether the fix belongs in the bridge (TypeScript) or needs an engine change (vendored Python, which departs from upstream);
   - flag any owner decision involved, such as reversing an upstream-consistent refusal.
4. Note any overlap between causes: cases that need several fixes.
5. Write `report.md`:
   - a table of causes with count, share, examples, code location, fix sketch, measured or estimated gain, and whether the fix is in the bridge or the engine;
   - then a recommended order.
   Write `stats/causes.json` with the case-to-cause mapping.

## Acceptance

```bash
test -f tasks/T239-algorithm-b-coverage-causes/report.md   # expected: exists
node -e 'const s=require("./tasks/T239-algorithm-b-coverage-causes/stats/causes.json"); console.log(Object.keys(s).length)'   # expected: every non-complete case mapped
git status --short   # expected: only tasks/T239-algorithm-b-coverage-causes/ changed
```

- The totals reconcile: the complete, draft and refused counts add up to 661, and every non-complete ID has exactly one primary cause.
- Every measured gain names the command and the output directory under `tmp/`.

## Notes for the implementer

- Read `AGENTS.md`. Commit nothing. Change no product code.
- Python with networkx: `AUTO_CANVAS_N2S_PYTHON=$PWD/tmp/n2s-venv/bin/python` (Python 3.13, networkx 3.7, created by the lead).
- The full corpus takes a long time. Do not run `pnpm test:local` at the same time; it skews engine time-outs, which happened in T232.
