# T224 — Rule ablation and coverage audit

- Branch: `task/T224-rule-ablation-audit`
- Base: `main` at `0709fc0f`
- Checkout: session worktree `.claude/worktrees/circuit-diagram-algorithm-optimization-dd0787`, task branch created from `origin/main` for this task
- Implementer: Codex `gpt-6.2-astra` via `scripts/codex-task.sh`
- Status: approved
- Plan review: self-checked against the code; scope confirmed by the owner 2026-12-03

## Goal

Measure what each optional auto-layout rule contributes to the
drawings. For every switchable draft generator and finishing pass, report how
often it runs, how often its candidate is adopted, and how many sampled
documents change when it is switched off and whether each one gets better or
worse. Report dev and val separately, by input mode (drawing and netlist). The
result decides which rules a later task deletes or keeps. This task deletes
nothing. With no ablation requested, the planner's output must stay
byte-identical.

## Context

- Planner entry: `planAutoLayout` at `packages/auto-layout/src/auto-layout.ts:399`. Most optional
  work lives in `planAutoLayoutMeasured` (`auto-layout.ts:2362`–`~4190`):
  - the R63 draft list (`template`, `layered`, `stages`, R163 `feedback-rows`
    at `auto-layout.ts:~2690`, plus R168/R171/R174/R176 drafts gated by their
    own eligibility functions);
  - the `finish` chain: `repair` (`blocker-repair.ts`), `ripUpFinalist` (R96),
    `compact` (R97, columns + rows), `crossCoupled` (R144);
  - later finishers: `finishLocalBranches` (`auto-layout.ts:631`; R177–R179),
    `refineNetlistPlacement` (`:1437`, R170), `refineMirroredDevices` (`:1574`),
    `preserveDrawnSymmetry` (`:1685`), `foldElongatedFinalist` /
    `compactFinalist2D` / `reshapeFinalist` (`:886`–`:914`), branch columns R152
    (`branch-columns.ts`), pin jogs R167 (`pin-jogs.ts`), local rail markers
    R155 (`local-rail-markers.ts`), APR detail placement R173
    (`apr-detail-place.ts`), R180 planned leads/channels
    (`planned-wire-channels.ts`, `cell-port-plan.ts`), crossing polish
    (`crossing-polish.ts`), gap closing (`gap-closing.ts`), drafting follow-up
    R150/R158.
  - `LevelOptions` (`auto-layout.ts:249`) already carries internal toggles such
    as `localLoopDraft`, `attachmentDraft`, `gateRowDraft`.
- Normative rule text: `docs/specs/auto-layout.md` (141 `R` rules, R1–R180).
- Public options type: `AutoLayoutOptions` in `packages/auto-layout/src/types.ts:41`.
  `partition` is an existing evaluation-only field, which is the precedent for a new one.
- Evaluation-only side channels already exist. `planningTiming(result)` in
  `timing.ts` and `refinementMetrics(result)` are WeakMaps keyed by the
  result object and never change the output. The adoption trace must use the
  same pattern.
- Some rules switch on at a document size: 19 source files test 40 instances
  (`> 40`, `<= 40`). Comparison is in `refine.ts:187` (`compareRuns`) and
  `refine.ts:120` (`routedScore`).
- Evaluator: `scripts/auto-layout-eval.mjs` (1452 lines). It reads a folder of
  project JSONs. The dev/val split is `sha256(id) % 3 == 0 → val`
  (`:497`). The default run uses the editor's bounded budget,
  `defaultLayoutSearch`. It records `planHash`, `strategy`, timing and
  readability metrics per case. `--presentation netlist --reference <drawings>`
  evaluates netlist input against the drawings it came from. It imports
  the built `packages/*/dist`, so run `pnpm build` first.
- Netlist conversion: `node scripts/netlist-input.mjs <corpus> --form global --out <dir> --jobs <n>`.
- Corpus (outside the repo, read-only, never commit its contents):
  `/Users/huzhifeng/workspace/auto-canvas-cases/library/gallery/projects/`
  has 661 Gallery project JSONs. `by-size/` holds per-size views: 0-4: 184,
  5-10: 444, 11-20: 19, 21-plus: 14. The owner allows statistics derived
  from the Gallery to be committed, but not the drawings themselves.
- Past cost: a default-budget eval of 515 netlist cases took 41–99 CPU
  minutes in total (`/Users/huzhifeng/workspace/auto-canvas/tmp/*/report.json`).
- Owner's readability priorities, for the verdict: visible connection
  integrity comes first, then crossings, then corners/bends, then shape
  (square preferred over long and narrow), then area last.

## Scope

Owned paths:

- `packages/auto-layout/src/**` (ablation switches and trace only, no
  behavior change by default) and new tests next to them
- `packages/auto-layout/src/index.ts` exports for the trace
- `scripts/auto-layout-eval.mjs` (new flags only), new `scripts/auto-layout-ablation.mjs`,
  and `scripts/auto-layout-ablation.test.mjs`
- `docs/specs/auto-layout.md`: one new section, "Evaluation-only rule ablation"
- `tasks/T224-rule-ablation-audit/report.md`
- git-ignored `tmp/t224/**`

Out of scope:

- Deleting, reweighting or reordering any rule, or changing any default output
- Editor UI, editor worker and persisted model fields
- `readability-*-weights.ts` (generated files)

## Steps

1. **Investigate: inventory.** List every optional unit whose removal still
   leaves a complete planning path. A unit is a draft generator that can be
   left out of the candidate list, or a pass that can return its input
   unchanged. Exclude core recognition, routing (R11–R16), the transaction
   and electrical checks, and anything whose removal would refuse layouts by
   construction. In `report.md`, record one table row per unit: unit id (use
   the rule id, e.g. `R97`; join several rules with `+` if they form one gate),
   file:line of the gate, its eligibility condition (including any 40/24
   instance limits), and what "off" means. Expect about 25–45 units. If a pass
   cannot be switched off without editing its internals, list it as
   "not ablatable" with the reason, and do not refactor it.
2. **Switches.** Add evaluation-only `ablate?: ReadonlySet<string>` to
   `AutoLayoutOptions`. Each unit from step 1 checks it at its existing gate.
   An unknown id throws before any planning work, so a typo cannot become a
   silent no-op. Export the list of valid ids (`ABLATABLE_UNITS`). When
   `ablate` is absent or empty, no code path may change.
3. **Adoption trace.** Add `ruleTrace(result)`, a WeakMap side channel like
   `planningTiming`. For each unit, count `eligible` (gate passed), `ran`, and
   `adopted` (its candidate or edit was kept in the returned result). If a unit
   cannot tell adopted from ran without changing control flow, record
   `adopted: null` and list it in the report.
4. **Evaluator flags.** In `scripts/auto-layout-eval.mjs`, add
   `--ablate <id[,id]>` (passed to `planAutoLayout`). Add per-case
   `ruleTrace`, and add aspect ratio (`max(w,h)/min(w,h)` of the final drawing
   bounds) to the per-case measurement. Leave existing fields unchanged.
5. **Orchestrator** `scripts/auto-layout-ablation.mjs`:
   - Input: the staged sample folders (below), not the full corpus. Drawing
     mode evaluates `tmp/t224/inputs/drawing`. Netlist mode evaluates
     `tmp/t224/inputs/netlist` with
     `--presentation netlist --reference tmp/t224/inputs/drawing`.
   - Trace-pruned ablation (revised in task round 2 at the owner's request
     to cut run time; it replaces running every unit on every case). Use the
     default run's per-case `ruleTrace` (the `tmp/t224/check-default/` reports):
     a. **Never eligible on a case:** the unit is not run on that case.
        Its gate is not reached, so ablation cannot change the output.
        Record it as unchanged without planning.
     b. **Per-case grouped check:** for each case, ablate together every
        unit that ran there with `adopted === 0`. The result must have the
        default's `planHash`. If it differs, bisect that set on that case until
        each unit that changes the output is isolated. Treat those units as
        adopted on that case (an attribution miss; count them per unit in the
        report).
     c. **Leave-one-out:** for each unit, ablate it alone on every case where
        it was adopted (`adopted > 0`, including those added in b) or where
        `adopted === null` and it ran. These are the only per-unit runs.
     The evaluator may gain `--cases <file>` and a per-case ablation mapping
     (or the orchestrator may call the built planner directly with the same
     measurement code); either way each run's measurement must match
     `auto-layout-eval.mjs`. Use `--jobs` and resume per run directory, so a
     killed run restarts where it stopped. Print the planned case-run count and
     projected wall time before starting. The owner's estimate is about 3,000
     case-runs, under 1.5 h at `--jobs 8`.
   - Summary per unit × mode × split: eligible, ran and adopted counts from the
     default trace; changed cases (`planHash` differs); verdict counts among
     changed cases (below); median deltas for crossings, bends, wire length,
     aspect ratio and area; refusals/`threw`; wall-time delta.
   - Verdict for each changed case, ablated against default, in lexicographic
     order. Missing or floating connections and refusals decide first. Then
     crossings (any difference), then bends (difference ≥ 2), then aspect ratio
     (relative difference ≥ 10%), then area (relative difference ≥ 10%). The
     result is `default better`, `ablated better` or `tie`. Also count Pareto
     outcomes (all metrics no worse, all no better, mixed).
   - Classification per unit: `inert` (changes < 1% of sample), `helps`
     (default better in ≥ 2/3 of changed cases on both splits), `hurts`
     (ablated better in ≥ 2/3 on both splits), otherwise `mixed`.
   - Output: `tmp/t224/summary.json`, `tmp/t224/summary.md` and
     `tmp/t224/index.html`. For each unit, the page shows up to 6 changed cases
     (the 3 worst and 3 best for the ablation), each as human | default |
     ablated SVGs at the same scale.
6. **Run it** on the full default sample and copy the summary table (counts
   and classifications only, no drawings) into `report.md`. Also record the
   sample ids' hash, seed, wall time and any reduction.
7. **Tests.** Unit tests: an unknown ablation id throws; an empty `ablate`
   gives byte-identical edits on fixtures already used by
   `packages/auto-layout` tests; each unit id in `ABLATABLE_UNITS` is accepted
   and its planning completes on one small fixture; trace counts are
   consistent (`adopted ≤ ran ≤ eligible`). The orchestrator's verdict and
   classification functions get a small `.test.mjs` with synthetic
   measurements.

## Acceptance

Run from the repository root.

```bash
pnpm build                                   # expected: exit 0
pnpm typecheck                               # expected: exit 0
pnpm lint && pnpm format:check && pnpm deadcode && pnpm docs:check   # expected: exit 0
pnpm exec vitest run packages/auto-layout scripts/auto-layout-ablation.test.mjs   # expected: all pass
pnpm test:slow                               # expected: same pass/fail set as base 0709fc0f
git diff --check                             # expected: no output
```

Default must be byte-identical (behavioral):

```bash
node scripts/auto-layout-eval.mjs tmp/t224/inputs/drawing --jobs 8 --out tmp/t224/check-default/drawing
node scripts/auto-layout-eval.mjs tmp/t224/inputs/netlist --presentation netlist --reference tmp/t224/inputs/drawing --jobs 8 --out tmp/t224/check-default/netlist
# then compare per-case planHash against tmp/t224/base-default/{drawing,netlist}/report.json
# expected: every case has the same planHash and status as the base report
```

The task owner staged the inputs and made the base reports from the
unmodified base build `0709fc0f`, before dispatch:
`tmp/t224/inputs/drawing` has 200 Gallery projects (seeded stratified sample:
0-4: 50, 5-10: 117, 11-20: all 19, 21-plus: all 14; ids in
`tmp/t224/sample.txt`, list hash `0e7f926977ed`). `tmp/t224/inputs/netlist` has
the 167 of them that `netlist-input.mjs --form global` converts. The base
reports are in `tmp/t224/base-default/{drawing,netlist}/`. Use them; do not
regenerate them.

Report checks:

- `report.md` has the unit inventory table, the per-unit summary for both
  modes and both splits, the sample size, seed and wall time.
- In the ablation runs, the status histogram has no `threw` beyond the default's own.

## Notes for the implementer

- Do not delete or simplify any rule, even one that looks dead; the
  owner decides deletions from this report.
- Do not refactor passes to make them switchable. "Not ablatable" with a
  reason is an acceptable answer.
- No paid API calls. Gallery drawings and SVGs stay under git-ignored `tmp/`.
- Inputs are already staged in `tmp/t224/inputs/`. Do not read the corpus
  folder or other worktrees.
- Leave-one-out only; no combinations of ablations.
