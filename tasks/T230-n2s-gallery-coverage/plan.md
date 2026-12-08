# T230 — Netlist2schematic bridge: why gallery drawings are refused (analysis)

- Branch: `task/T230-n2s-gallery-coverage`
- Base: `main` at `4d452e18` (T229 merged)
- Checkout: the T226 worktree `.claude/worktrees/T226-n2s-bridge`, reused
  (branch created from `origin/main`)
- Status: approved
- Plan review: self-checked against the code; no codex plan review requested

## Goal

Measure and explain how much of the real gallery corpus the ported
Netlist2schematic pipeline (`pnpm n2s:layout`, merged in T225/T226/T229)
can actually draw, and why it refuses the rest.

On a 20-drawing sample it drew **none**:

- 13 were refused before the engine ran: 10 × "Multiple Base Nets in one
  Logical Net", 2 × unsupported device class, 1 × unsupported binding;
- 7 were refused at apply: 6 × `NATIVE_SUPPLY_TERMINAL_WRONG_NET`,
  1 × electrical equivalence.

The upstream adapter refuses these drawings the same way.

The deliverable is a report, not a product change:

- per-stage, per-reason refusal counts over all 661 gallery drawings;
- a root cause for each major reason;
- for each candidate fix, a **measured** count of drawings it would unlock.

The report ranks the fixes, so the owner can decide what the next
implementation task is. Fixes that move only one or a few drawings are not
worth a rule.

## Context

- Pipeline entry: `layoutDocument` / `pnpm n2s:layout --input <project> --out-dir <empty dir> [--iterations N] [--engine-seconds S]`
  (`scripts/netlist2schematic-layout.mjs`,
  `packages/netlist2schematic-bridge/src/run.ts`). Stages and the report
  fields are in `adapter-report.json`:
  - `native-snapshot`;
  - profile compile (`src/profile.ts`, refusals thrown from `compileSnapshot`);
  - `core-flow` (Python `run_flow.py`; exit 124 on timeout);
  - `core-geometry` (`engine_export.py`; wire-plan `validation.valid`);
  - `native-apply-and-verify` (`src/apply.ts`, `src/visible-routing.ts`,
    `src/visible-supplies.ts`, error codes `NATIVE_*` / `STALE_INPUT`).
- Main refusal sites seen so far:
  - `src/profile.ts:81-85`: any Logical Net with `baseNetIds.length > 1`
    refuses ("need explicit consolidation"). Gallery drawings often join
    separate wire groups by a shared net label, which auto-canvas models as
    several Base Nets in one Logical Net. Also note the `group.conflicts`
    refusal at `:79-80`.
  - `src/profile.ts:173` (instance binding) and `:217` (device class).
  - `src/visible-supplies.ts:173` `NATIVE_SUPPLY_TERMINAL_WRONG_NET`: a planned
    supply endpoint is not a terminal of that Base Net in the applied
    Document.
- The upstream adapter behaves the same way (T226/T229 byte parity). Its
  sources are in `tmp/lead-adapter/integrations/auto_canvas_huyangc/`
  (gitignored), and the parity oracle is
  `scripts/netlist2schematic-parity.mjs --adapter <dir>`.
- Corpus, staged by the lead into this worktree (gitignored; the owner's
  data, never commit drawings or outputs):
  - `tmp/inputs/gallery/projects/<id>.json` holds 661 projects.
  - `tmp/inputs/gallery/catalog.json` holds `id`, `title`, `parts` and
    `bucket`. Bucket sizes: `0-4` 184, `5-10` 444, `11-20` 19, `21-plus` 14.
- The T226 sample runs for 20 cases are in `tmp/gallery-runs/` (with
  `tmp/gallery-run.py`), as an example runner.
- Python with networkx:
  `AUTO_CANVAS_N2S_PYTHON=/private/tmp/claude-501/s/931121252636/scratchpad/n2s/.venv/bin/python`.
- Owner rules that apply here:
  - Statistics learned from Gallery drawings may be committed; the drawings
    may not.
  - A layout rule must be checked for coverage on a sample before anyone
    proposes it.

## Scope

Owned paths (may be created, edited or deleted):

- `scripts/netlist2schematic-corpus.mjs` (new). It runs `layoutDocument`
  over a directory of projects with bounded parallelism and writes one JSON
  line per case: id, bucket, parts, final stage, status, error code or
  message, seconds, and the engine metrics when valid. It is reusable for
  later re-measurement.
- `package.json`: one script entry, `n2s:corpus`.
- `tasks/T230-n2s-gallery-coverage/report.md` and
  `tasks/T230-n2s-gallery-coverage/stats/*.json` (aggregated counts only).

Out of scope (do not change):

- Any product code: `packages/**`, `apps/**`, `engines/**`. Experiments run
  against a throwaway copy (see step 4) and are never committed.
- Gallery projects, their outputs and rendered drawings (stay in `tmp/`).

## Steps

1. **Corpus runner.** Write `scripts/netlist2schematic-corpus.mjs`.
   - Options: `--input-dir`, `--out-dir`, `--catalog` (optional, for
     bucket/parts), `--jobs` (default 3), `--iterations` (default 2000) and
     `--engine-seconds` (default 120). The cap keeps a stuck case from taking
     720 s.
   - It imports the built bridge (`packages/netlist2schematic-bridge/dist`).
   - It records the stage that failed by reading each case's
     `adapter-report.json` (`steps`, `message`), not by parsing stderr.
   - It resumes, skipping cases that already have a result line.
   - Add `"n2s:corpus"` to `package.json`, built like `n2s:layout`.
2. **Full run.** Run all 661 projects into `tmp/t230-runs/`, with results in
   `tmp/t230-runs/results.jsonl`. Then:
   - aggregate by stage × reason × bucket into
     `tasks/T230-n2s-gallery-coverage/stats/refusals.json`;
   - put a readable table in the report;
   - record wall time and how many cases hit the engine time cap;
   - check that the 20 T226 sample cases give the same outcome as before.
3. **Root causes.** For every reason that covers ≥ 3 % of the corpus (and
   the top 5 reasons regardless), explain the cause in the report:
   - **Mechanism:** what in the project triggers it. Name the code line, and
     the auto-canvas model concept involved (Base Net vs Logical Net, net
     labels, power markers, device bindings).
   - **Examples:** 2–3 cases (ids only) and the smallest structure that
     reproduces the refusal.
   - **Class**, one of:
     - (a) an adapter safety policy that could be relaxed while keeping the
       electrical checks;
     - (b) a mismatch between what auto-canvas imports produce and what the
       adapter expects;
     - (c) a real engine or device-model limit;
     - (d) a bug in the port or upstream.

   For `NATIVE_SUPPLY_TERMINAL_WRONG_NET`, find which stage loses or moves the
   terminal: `buildNativePlan` power markers, marker seats, or a
   Logical-vs-Base Net mix-up.
4. **What-if measurements.** For each class (a), (b) or (d) cause with a
   plausible fix:
   - Prototype the fix in a throwaway copy of the bridge
     (`tmp/t230-whatif/<fix>/`, copied from `packages/netlist2schematic-bridge`
     and built there), or as a local patch that is reverted before the round
     ends.
   - Rerun the affected cases with the corpus runner, and report how many
     **become `valid`** and how many move to a different refusal.
   - All electrical and visible-routing checks stay on. A fix that "unlocks"
     drawings by skipping a check does not count.
   - Describe each prototype in the report: what it changes and where it
     diverges from upstream. Its code is not committed.
   - Example for "Multiple Base Nets": map every Base Net of a Logical Net to
     one engine net, then let the engine route them as one net. Or keep the
     label-joined groups separate and draw a net label per group. Measure
     both if feasible.
5. **Visual sample.** For up to 12 cases that end `valid` (after the what-if
   fixes if needed), render the human drawing and the Netlist2schematic
   output side by side into `tmp/t230-visual/` (PNG or SVG pairs, plus an
   index). Name them in the report but do not commit them. The lead sends
   these to the owner.
6. **Report.** Write `report.md` with these sections:
   - corpus result table by bucket;
   - refusal reasons with root causes;
   - the what-if table: fix, class, upstream divergence, cases unlocked,
     remaining refusals, effort (S/M/L);
   - a recommended order of fixes;
   - what remains out of reach (class c).

## Acceptance

Run from the worktree root.

```bash
pnpm --filter @icm/netlist2schematic-bridge... build                       # expected: 0
AUTO_CANVAS_N2S_PYTHON=<venv> pnpm n2s:corpus --input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json --out-dir tmp/t230-runs   # expected: 0; results.jsonl has 661 lines (rerun skips all)
node -e 'const l=require("fs").readFileSync("tmp/t230-runs/results.jsonl","utf8").trim().split("\n");console.log(l.length)'   # expected: 661
git status --short                                                          # expected: only scripts/netlist2schematic-corpus.mjs, package.json, tasks/T230-n2s-gallery-coverage/**
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck   # expected: 0
```

Behavioral checks:

- The counts in `stats/refusals.json` sum to 661 and match `results.jsonl`.
- Every what-if number in the report comes with the command that produced it,
  and the lead can rerun it.
- No file under `packages/`, `apps/` or `engines/` changes (`git diff --stat`).

## Notes for the implementer

- This is an analysis task. The report's value is in measured numbers and
  precise mechanisms, not in recommendations without numbers.
- Keep the gallery data and any rendered drawing out of git. Aggregated
  counts and case ids are fine.
- The engine is the vendored upstream; do not tune it. If a refusal is an
  engine limit, say so and move on.
- Long runs: run the corpus in the background, and keep the default 3 jobs
  so the machine stays usable.
- Do not commit. The lead reviews and commits. Never push, merge, rebase or
  switch branches.
