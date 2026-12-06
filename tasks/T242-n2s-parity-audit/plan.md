# T242 — What Algorithm A handles that Algorithm B does not (parity audit)

- Branch: `task/T242-n2s-parity-audit`
- Base: `main` at `a82dbe48`
- Status: approved. On 2026-12-06 the owner set the goal: "我希望netlist2schematic支持的功能应该要和auto-canvas里面的一致" (Algorithm B should support what Algorithm A supports). The owner accepted that the vendored engine will diverge from upstream for this, and asked to start with an audit ("可以，开始审计"). This task is analysis only, with no product change.
- Plan review: self-checked against the code

## Goal

Produce a measured parity list between Algorithm A (the built-in planner, `planAutoLayout`) and Algorithm B (the vendored engine through the bridge). For every capability where A succeeds and B does not, the list gives:

- what the capability is, in user terms (a device kind, an input form, a net or label feature, an output feature, a limit);
- how many gallery cases it blocks for B while A completes them, in drawing input and in netlist-only input;
- example IDs;
- where B refuses or fails, with paths and line numbers;
- what supporting it would take: bridge (TypeScript), bridge Python sidecar or vendored engine, with a size estimate.

The owner uses the list to order the implementation tasks that bring B to parity.

## Context

- **Algorithm A.** `planAutoLayout(document, resolver, { presentation?, search })` in `packages/auto-layout/src/auto-layout.ts`. The editor runs it in a worker through `runAutoLayout` (`apps/editor/src/features/auto-layout/auto-layout-core.ts`), with the resolver `createProjectSymbolResolver(project, builtInSymbols)`, so hierarchical Cell symbols resolve from the Project's other Documents. A refuses through diagnostics, for example more than 120 instances (`auto-layout.ts:4506`) and R10's delivery gate (`docs/specs/auto-layout.md`, Contract). A refused Document is a result with error diagnostics, not a throw.
- **Algorithm B.** The server job runs the bridge's `run.ts` per Cell (`packages/netlist2schematic-bridge/src/web-job.ts`), with result policy editable and an adaptive budget. Its refusals start in `profile.ts` (`deviceFor`, around lines 165–240: device classes, bindings, drawn pin interfaces), `native-plan.ts`, the engine (`engines/netlist2schematic/`) and native apply/verify (`apply.ts`).
- **Editor engine selection.** `apps/editor/src/features/auto-layout/engine-selection-worker.ts` falls back to A when B is unavailable, for more than 32 Cells (`MAX_JOB_DOCUMENTS`) or a request over 8 MiB (`MAX_JOB_BYTES`, `n2s-server-worker.ts:10-11`). Netlist-only Documents (`netlist-layout.ts`, `netlistOnly`) are planned with `presentation: "netlist"`; B received the same presentation in T238 (rail symbols first, plain retry).
- **What is already known about B.** `tasks/T239-algorithm-b-coverage-causes/report.md` (including its addendum) and `stats/causes.json` classify B's non-complete gallery cases on main `781c9d7c`: 410 complete, 2 drafts, 249 refused. Current blockers: switches 56, explicit subcircuit bindings 30, unbound built-in blocks 30, MOS pin interface 26, electrical equivalence 46, `no_legal_slot` 15, split-label hosts 15, and smaller groups. T239 did not measure A. This task adds A's side, the netlist-only input and the non-device capabilities.
- **Runners.**
  - B: `pnpm n2s:corpus` (`scripts/netlist2schematic-corpus.mjs`), as in T239's addendum:
    ```bash
    export AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python"
    gallery=(--input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json)
    pnpm n2s:corpus --result-policy editable --layout-budget adaptive "${gallery[@]}" --out-dir tmp/t242-b-drawing
    ```
  - A: `pnpm build` then `node scripts/auto-layout-eval.mjs <folder> --jobs <n> --out <dir>` (`scripts/auto-layout-eval.mjs`). It reads every `<id>.json` in the folder. `--presentation netlist` with `--reference <drawing folder>` evaluates netlist-only input.
  - Netlist-only inputs: `node scripts/netlist-input.mjs <corpus> --form vss --out <dir>` converts each drawing to the Project the editor opens after a netlist import (T128). Cases that do not convert are recorded in `<id>.meta.json`.
- **Inputs.** The lead stages the 661 gallery projects and the catalog in `tmp/inputs/gallery/` of this worktree, and the Python environment in `tmp/n2s-venv/`. Never commit gallery drawings. Derived statistics may be committed (owner-approved).

## Scope

Owned paths:

- `tasks/T242-n2s-parity-audit/`: `report.md` and `stats/*.json` (IDs, counts, codes; no drawings)
- `tmp/` for runs, scripts and prototypes (not committed)

Out of scope: any change to product code, the engine, the bridge, scripts, specs or docs. Prototypes, if any, live only under `tmp/` and are described in the report.

## Steps

1. **Run A on the drawings.** Run `auto-layout-eval.mjs` on `tmp/inputs/gallery/projects` with the editor's default search. Record per ID: complete, refused (with the diagnostic codes) or threw. Investigate: if the eval script plans a different Document or uses a different search from the editor's `runAutoLayout`, say so, and use a small `tmp/` driver that calls `runAutoLayout`'s logic instead.
2. **Run B on the drawings.** Run `pnpm n2s:corpus` as in Context into `tmp/t242-b-drawing`. Confirm 410 / 2 / 249 within engine time-out noise.
3. **Netlist-only input.** Convert the gallery with `netlist-input.mjs --form vss`. Run A with `--presentation netlist`. Run B on the same Projects with the presentation the web job uses (T238). Investigate: whether `n2s:corpus` can pass the netlist presentation; if not, drive `web-job.ts`'s logic or the bridge directly from a `tmp/` script, and describe it.
4. **Cross-tabulate.** For each input form, count the four outcomes per ID: both complete, A only, B only, neither. Treat a B draft as not complete, and report drafts separately.
5. **Classify the A-only cases** by the capability B lacks. A capability is a mechanism a fix would target, not a message. Reuse T239's primary causes where they still hold, and re-derive the current blocker from B's report on this run. Give each class its count, examples, B's refusal location and a fix sketch (bridge, sidecar or engine).
6. **Non-device capabilities.** From the code and specs, compare what A and B do for:
   - multi-Cell Projects and hierarchical Cell symbols;
   - instance and size limits (A: 120 instances; B: 32 Cells, 8 MiB, engine limits);
   - netlist presentation (rail and ground symbols);
   - net names, labels, split nets and global rails;
   - group records and block boxes;
   - preservation of non-electrical content (text, annotations, bound labels) and of parameters;
   - results: refusal, editable draft, diagnostics and status text;
   - time, progress and cancellation.
   For each, state A's behavior, B's behavior and whether a gap affects users, with code references. Measure where the gallery allows it.
7. **B-only cases.** List the cases B completes and A does not, briefly, so parity work does not regress them.
8. **Write the report.** `report.md`:
   - totals per input form and the four-way table;
   - a ranked table of A-only capability classes with counts, examples, location, fix layer and size;
   - the non-device capability table;
   - a recommended implementation order, grouping capabilities that share a mechanism (for example one generic multi-pin device interface for switches, subcircuits and built-in blocks).
   Write `stats/parity.json`: per ID and input form, A's outcome, B's outcome and the capability class for A-only cases.

## Acceptance

```bash
test -f tasks/T242-n2s-parity-audit/report.md   # expected: exists
node -e 'const s=require("./tasks/T242-n2s-parity-audit/stats/parity.json"); console.log(Object.keys(s).length)'   # expected: 661
git status --short   # expected: only tasks/T242-n2s-parity-audit/ changed
```

- For each input form, the four outcomes add up to the cases run, and every A-only case has exactly one capability class.
- Every count names the command and the output directory under `tmp/` it came from.
- The report quotes diagnostics as emitted where it groups by message, and states which classes were confirmed by replay.

## Notes for the implementer

- This is analysis. Do not change product code, scripts or the vendored engine, even for a fix that looks small.
- B is slow (several minutes per run with `--jobs`). Run each corpus once, then work from its results.
- Keep T239's wording discipline: a cohort grouped by an earlier cause is not a current blocker; say which one a table shows.
- Where a fix would change engine behavior, say whether it keeps B's existing completions byte-identical.
