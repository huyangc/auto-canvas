# T232 — Netlist2schematic bridge: editable mode (300 s budget, candidates 2/3, safe drafts)

- Branch: `task/T232-n2s-editable-mode`
- Base: `main` at `4fb23432` (T231 merged)
- Checkout: task-created worktree `.claude/worktrees/T232-n2s-editable`
- Status: approved
- Plan review: self-checked against the code; no codex plan review requested

## Goal

Add the upstream adapter's **editable** result policy to
`@icm/netlist2schematic-bridge`. After this task:

```bash
pnpm n2s:layout --input <p.icproj.json> --out-dir <empty> --result-policy editable
```

does the following:

- runs the upstream web schedule within one total budget (default 300 s);
- normally runs candidates 2 and 3, and recovers jointly only when both fail;
- writes either a **complete** drawing or an **editable draft**:
  - every device is placed;
  - only independently checked nets are wired;
  - real pin stubs stay, and the remaining connections are left for the user;
  - nothing is short-circuited, crosses a body, or comes off a pin.

`layoutDocument({ resultPolicy: "editable", ... })` returns the same result
to TypeScript callers. The web entry (T233 server job, T234 editor and admin
setting) will call this API. Complete mode (`--result-policy complete`, the
default) stays byte-identical.

The port reproduces the upstream adapter, branch `adapt/auto-canvas-huyangc`
at `c7cdc221`, directory `integrations/auto_canvas_huyangc/`:

- `engine_runner.py`, `candidate_schedule.py` and `drafts.py` run inside
  Python and call the vendored engine's own functions. They are copied with
  only their import lines changed.
- `editable_adapter.py` (the supervisor) and the draft branches of
  `native_plan.py`, `native.mjs apply` and `visible-routing.mjs` are
  rewritten in TypeScript, as T226/T229 did for complete mode.

Series:

| Task | Content |
| --- | --- |
| T232 (this) | editable policy in the bridge and CLI |
| T233 | server job API (submit / poll / cancel) running T232, with a deadline and process-tree kill |
| T234 | editor: admin online setting with three values — existing engine / Netlist2schematic / both side by side and the user keeps one (default: existing engine) |

## Context

### Upstream sources

Read-only extract, gitignored: `tmp/lead-adapter/integrations/auto_canvas_huyangc/`.
The lead stages it before dispatch. The bytes are the same as
`git -C /Users/huzhifeng/workspace/Netlist2schematic show c7cdc221:integrations/auto_canvas_huyangc/<file>`.

- **`editable-drafts.md` (60 lines):** the behaviour contract, in Chinese.
  - Order:
    - candidate 2 normal, then candidate 3 normal;
    - if either is complete: shared 5 s cleanup, then the original selection;
    - if both fail: shared recovery — primary repair → local rescue → 1.5×
      spacing — stopping at the first complete recovery;
    - otherwise the best safe draft.
  - Time:
    - 300 s total, including snapshot, export and native validation;
    - the engine subprocess gets at most 240 s, with 6 s of finishing
      reserve inside it;
    - normal share per candidate is `min(120, (engine − 6) / 2) × 0.72`.
  - Draft rules: all devices in one statically valid pose, and completed
    nets each re-validated. A draft never wins over a complete result.
    Report fields: `resultKind: editable_draft`, `complete: false`,
    `geometryValid: true`.
- **`editable_adapter.py` (145 lines), `run_editable`.** This is the
  supervisor to port.
  - `limit = total_seconds or 300`, `deadline = start + limit`.
  - Snapshot step: cap 20 s, `reserve = min(40, limit*.2)`.
  - `finishing = min(40, max(4, limit*.15))`.
  - Engine: `seconds = min(240, remaining(finishing))`; error
    "No time remains for either primary candidate" if `<= 0`.
  - The `engine_runner.py` command gets
    `--engine-root <stage> --profile <profile> --out-dir <out>/engine-result --seconds --iterations --seed --layout-budget`.
    It is bounded at `seconds+1` with `reserve=max(2, finishing-1)`, and
    exit 124 (timeout) is **allowed**: the last atomically written
    candidate files are used.
  - On another nonzero exit, `engine-result/editable-engine-report.json`
    is read; when its `status` is `failed`, its `message` becomes the
    error.
  - `choose_payloads(core, digest)`. If its `editable-engine-report.json`
    names a `wire_plan`, that file overrides the choice:
    - refuse a path outside `engine-result/` ("Candidate output escaped
      its directory");
    - refuse a `source_hash` mismatch ("Stale candidate selection").
  - `build_plan(..., allow_draft=True)`, then `native.mjs apply` with
    `--allow-draft true` for drafts, cap 60 s, `reserve=1`.
  - Then recheck the input hash and the staged source hashes.
  - Report fields, lines 128–132: `status` (= validation status),
    `complete`, `engine_metrics`/`draft_metrics`, `draft`,
    `selected_candidate`, `layout_budget`, `routing_stage`, `native_grid`,
    `original_grid`. Plus `result_policy:'editable'`,
    `layout_budget_policy` and
    `budget:{total_seconds, includes:'snapshot_candidates_export_and_native_validation'}`.
  - `validate_layout_budget_capability` checks that the engine accepts
    `layout_budget`. The vendored engine
    (`engines/netlist2schematic/netlist2schematic/common/layout_budget.py`
    exists) always does, so this check is not ported.
- **`cli.py`, lines 38–42 and 158–160:**
  - `--result-policy complete|editable`, default `complete`;
  - `--layout-budget legacy|adaptive`, default `legacy`;
  - `--total-seconds`, default 300;
  - an `adaptive` budget without `editable` → error "Adaptive layout budget
    requires the editable result policy".
  - The web passes `adaptive` (WEB.md); the CLI default stays `legacy`.
- **`engine_runner.py` (154 lines):**
  - imports `integrations.auto_canvas_huyangc.{drafts,engine_export,candidate_schedule}`
    after putting the adapter repository and `--engine-root` on `sys.path`;
  - calls `flow._normal_result`, `_clean_primary_results` and
    `select_results`;
  - publishes `candidate-<id>-wire-plan.json` atomically, and writes
    `editable-engine-report.json`.
- **`candidate_schedule.py` (207 lines):** `run_candidates`,
  `failure_rows`, `POLICY='normal-2-3-then-shared-recovery-v1'`.
- **`drafts.py` (122 lines):** `write_atomic`, `selection_key`,
  `choose_payloads`, `connection_progress`, `make_draft`. It uses
  `from .engine_export import export_context`.
- **`native_plan.py`, `build_plan`:**
  - lines 143–150: the `allow_draft` gate (`validation.geometry_valid is True and validation.complete is False`);
  - lines 420–421: `resultKind='editable_draft'|'complete'` and
    `draft=deepcopy(wire_plan['draft'])`.
- **`native.mjs`, lines 107–108, 191 and 202:**
  - a draft without `--allow-draft true` → `EDITABLE_DRAFT_POLICY_REQUIRED`;
  - `verifyVisibleRouting(..., {allowIncomplete: draft})`;
  - report `status: draft ? 'editable_draft' : 'valid'`, `complete: !draft`.
- **`visible-routing.mjs`, lines 50–84:** `allowIncomplete` skips only the
  `NATIVE_VISIBLE_SIGNAL_DISCONNECTED` throw. The result is
  `{status: remaining ? 'incomplete' : 'valid', ..., remainingConnections}`.
- **Upstream tests to port:**
  - `tests/test_drafts.py` (47 lines);
  - `tests/test_candidate_schedule.py` (270 lines; uses `unittest.mock` and
    engine exception types);
  - `tests/draft-checkpoint.py` and `tests/failed-candidates.py` are
    manual probes and are not ported.

### auto-canvas side (`main` `4fb23432`)

- **`packages/netlist2schematic-bridge/src/run.ts`:**
  - `runDocument`, lines 186–506: complete mode;
  - `runBounded`, line 85: process-group kill, `signal`, exit 124 on
    timeout;
  - `execute`, line 265: env `PYTHONHASHSEED=0`, `ANALOG_CANVAS_ROOT`, and
    `NETLIST2SCHEMATIC_BUDGET_WORKER=1` for `core-flow`. That variable is
    only read by `run_flow.py`'s CLI wrapper
    (`netlist2schematic/flow/process_budget.py:13`);
  - `WirePlan` type, lines 35–69, has `result_kind?`;
  - `LayoutReport`, line 166, has `status: "valid"`.
- **`src/native-plan.ts`:**
  - lines 111–114 refuse every draft;
  - line 702 always emits `resultKind: "complete"` and `draft: null`.
- **`src/apply.ts`:**
  - lines 93–94 refuse every draft;
  - line 273 calls `verifyVisibleRouting(saved, savedResolver, plan)`;
  - the report at line 282 says `status: "valid"`.
- **`src/visible-routing.ts`:**
  - `verifySignalConductors` (line 76) always throws on more than one
    component;
  - `verifyVisibleRouting` (line 123) returns
    `legacy-plan-without-geometry` when `signalGeometry` is absent.
- **`src/apply-worker.ts`:**
  - `applyFiles(args)` reads the plan with an unchecked type annotation.
  - Deferred finding from PR #215 (lead reply, item 1): "requiring
    `signalGeometry`/`powerGeometry` comes with the editable-mode task,
    which reworks the plan file boundary for drafts". It is done in this
    task.
- **`python/engine_export.py`:** byte-identical to upstream
  (`diff` is empty), with `export_context(..., *, scene=None)` as
  `make_draft` needs.
- **CLI:** `scripts/netlist2schematic-plan.mjs` `runCli(layout)`.
  `scripts/netlist2schematic-layout.mjs` is two lines.
- **Corpus:**
  - `scripts/netlist2schematic-corpus.mjs` (options at lines 15–24:
    `--jobs 3 --iterations 2000 --engine-seconds 120`);
  - outcome stage classification at lines 81–90.
- **Parity:**
  - `scripts/netlist2schematic-parity.mjs` with
    `scripts/netlist2schematic-oracle/build-plan.py` and `dist-loader.mjs`;
  - goldens in `packages/netlist2schematic-bridge/test/fixtures/<case>/`;
  - `test/parity.test.ts` runs every fixture folder.
- **Python tests:** `scripts/netlist2schematic-test.mjs` runs the engine's
  `unittest` suite with a known-failures list. CI job "Netlist2schematic"
  (`.github/workflows/*.yml`, line 65) runs it with networkx installed.
- **Docs:** `engines/README.md`, lines 45–60, describe `n2s:plan` and
  `n2s:layout`.
- **T231 corpus, last lead run** (gallery, 661 drawings, complete mode,
  2000 iterations, 120 s):
  - 333 valid; the median valid case takes 0.8 s and all valid cases take
    490 s in total;
  - only 12 cases fail inside the engine (`core-flow`): `3brrjxvweb`
    `6xrx9wwkh9` `8nfxbjkaa5` `8ws52x9256` `at7pdcq4ea` `jhratny58g`
    `k6bybqnz4b` `mthfqxzyk8` `qdpj73362b` `qzsf6ba2ne` `wyabv9t3jz`
    `y85mjncra8`;
  - every other failure is an adapter refusal that editable mode does not
    change.
  - The lead stages that whole run directory (with `results.jsonl` and
    every `case-*/` output) as `tmp/t231-complete/`, and the gallery as
    `tmp/inputs/gallery/`.

## Scope

Owned paths:

- `packages/netlist2schematic-bridge/python/engine_runner.py`,
  `candidate_schedule.py`, `drafts.py` (new)
- `packages/netlist2schematic-bridge/python/tests/` (new: ported upstream
  tests)
- `packages/netlist2schematic-bridge/src/run.ts`, `native-plan.ts`,
  `apply.ts`, `apply-worker.ts`, `visible-routing.ts`, `index.ts`, and a new
  `src/drafts.ts`
- `packages/netlist2schematic-bridge/test/` (new tests; new fixture folder
  `test/draft-fixtures/`; existing goldens must not change)
- `scripts/netlist2schematic-plan.mjs`, `scripts/netlist2schematic-corpus.mjs`,
  `scripts/netlist2schematic-test.mjs`, `scripts/netlist2schematic-parity.mjs`,
  `scripts/netlist2schematic-oracle/` (draft oracle and fixture generator)
- `engines/README.md` (bridge section only)
- `tasks/T232-n2s-editable-mode/report.md`, `tasks/T232-n2s-editable-mode/stats/`

Out of scope:

- `engines/netlist2schematic/` stays byte-identical (`pnpm engines:vendor:check`).
- `python/engine_export.py` stays byte-identical to upstream.
- Complete-mode outputs stay byte-identical: the existing fixtures and
  goldens, and every T231 corpus artifact.
- No server, editor or web work (T233/T234). No `layout_budget`
  capability probe.
- The T231 follow-ups are not reopened: label-only split `0` and split VEE
  stay refused.
- No gallery drawing, and nothing derived from one beyond counts and ids,
  is committed.

## Steps

1. **Python sidecar.**
   - Copy upstream `engine_runner.py`, `candidate_schedule.py` and
     `drafts.py` into `packages/netlist2schematic-bridge/python/`.
   - Change only import lines: the `integrations.auto_canvas_huyangc.X`
     imports and the relative imports become imports of sibling modules in
     that directory. `engine_runner.py` puts its own directory and
     `--engine-root` on `sys.path` instead of the adapter repository.
   - Record `diff -u` of each file against upstream in the report. Only
     import and `sys.path` lines may differ.
2. **Python tests.**
   - Copy `test_drafts.py` and `test_candidate_schedule.py` into
     `python/tests/`, changing only import lines.
   - Make `scripts/netlist2schematic-test.mjs` also run
     `python -B -m unittest discover -s packages/netlist2schematic-bridge/python/tests`.
     The engine root and the bridge `python/` directory go on
     `PYTHONPATH`.
   - These new tests get no known-failures entries: they must pass.
3. **`src/drafts.ts`.**
   - Port `selection_key` and `choose_payloads` exactly, with
     lexicographic tuple comparison and the same refusal messages
     ("Stale or foreign editable candidate artifact", "Unverified editable
     candidate artifact").
   - Read the candidate JSON with `parseWirePlan`, so that integral floats
     keep their Python type.
   - Add unit tests mirroring `test_drafts.py`.
4. **`buildNativePlan`.**
   - Add `buildNativePlan(snapshot, profile, wire, { allowDraft = false } = {})`
     with exactly upstream's gate (lines 143–150, same messages).
   - Emit `resultKind` and `draft` (a copy of `wire.draft`) as at lines
     420–421.
   - Widen the `NativePlan` type: `resultKind: "complete" | "editable_draft"`
     and `draft: unknown | null`.
5. **Apply.**
   - `applyNativePlan({..., allowDraft = false})`: a draft plan without
     `allowDraft` → `EDITABLE_DRAFT_POLICY_REQUIRED`.
   - `verifyVisibleRouting(saved, resolver, plan, { allowIncomplete })`
     and `verifySignalConductors(..., { allowIncomplete })` follow
     `visible-routing.mjs` lines 50–84: only the disconnected throw is
     skipped. Status is `incomplete`/`valid`, with `remainingConnections`
     summed.
   - Report: `status: draft ? "editable_draft" : "valid"`,
     `complete: !draft`.
   - Every other check runs unchanged for drafts:
     - electrical equivalence;
     - pin geometry;
     - route audit;
     - `verifyAuthoredDivisions`;
     - visible supplies.
6. **Plan file boundary** (`apply-worker.ts`).
   - Before applying, require `signalGeometry` and `powerGeometry` to be
     objects; otherwise throw `NATIVE_PLAN_GEOMETRY_MISSING`. This applies
     to both policies.
   - Take an explicit sixth argument `--allow-draft` that sets
     `allowDraft`.
   - Add a test: a plan with `signalGeometry` deleted is refused.
7. **Supervisor** (`run.ts`).
   - New options:
     - `resultPolicy: "complete" | "editable"` (default `complete`);
     - `totalSeconds` (default 300, editable only, positive and finite);
     - `layoutBudget: "legacy" | "adaptive"` (default `legacy`; `adaptive`
       with `complete` → upstream's error message).
   - `planDocument` with `editable` → error
     "The editable result policy requires layout".
   - The editable path follows `run_editable` step by step, with the same
     budget formulas, error messages, allowed exit 124, override of the
     selected `wire_plan` and its two refusals, and the same report
     fields.
   - It reuses `takeSnapshot`, `compileSnapshot`, `stageEngine`,
     `execute`, the apply worker and the publication and rollback logic.
   - `execute` must accept a timeout cap and a reserve against the shared
     deadline, and optionally allow exit 124.
   - Do not set `NETLIST2SCHEMATIC_BUDGET_WORKER` for `engine_runner.py`.
   - Widen `LayoutReport` to `status: "valid" | "editable_draft"` and add
     `complete`, `draft`, `draft_metrics` and `result_policy`.
   - Export the new option and result types from `index.ts`.
8. **CLI.**
   - `n2s:layout` accepts `--result-policy`, `--total-seconds` and
     `--layout-budget`, and prints `complete` and the `draft` summary
     (`connected_terminal_fraction`, `remaining_connections`).
   - `n2s:plan` refuses `--result-policy editable`.
   - Document the options in `engines/README.md`.
9. **Draft fixture and parity.** All of this is deterministic, with no
   timing dependence.
   - **Investigate:** how `python/engine_export.py` rebuilds the engine
     context from `layout-input-placement.json`. Record it in the report.
   - Write `scripts/netlist2schematic-oracle/make-draft-fixture.py`. Using
     the vendored engine and the copied `drafts.make_draft(par, context, None, profile, RoutingOptions(), '2')`,
     it turns one existing fixture's engine placement (start with
     `native-rc-filters`) into a real draft wire plan.
     - With no checkpoint, only fixed pin stubs are kept, so every
       multi-pin net is incomplete.
     - Write it to `test/draft-fixtures/<case>/draft-wire-plan.json`,
       together with the upstream `build_plan(..., allow_draft=True)`
       output from the oracle (`native-plan.json`) and the source project
       and snapshot it needs.
     - Record the exact generator command in the report.
   - Tests:
     - TS `buildNativePlan(..., {allowDraft:true})` equals the upstream
       golden byte for byte (`pythonJsonDumps`, as the existing parity
       does);
     - without `allowDraft` it throws upstream's message;
     - `applyNativePlan` with `allowDraft` returns
       `status: "editable_draft"`, `complete: false`,
       `visibleSignals.status: "incomplete"` and
       `remainingConnections > 0`, and the project stays electrically
       equivalent;
     - without `allowDraft` it throws `EDITABLE_DRAFT_POLICY_REQUIRED`.
   - Extend `netlist2schematic-parity.mjs` so that rerunning it regenerates
     the draft golden identically.
10. **Slow end-to-end test** (`test/*.slow.test.ts`).
    - `layoutDocument({resultPolicy:"editable"})` on
      `native-rc-filters` returns `status: "valid"`, `complete: true`, and
      an `adapter-report.json` with `result_policy: "editable"` and
      `budget.total_seconds: 300`.
    - Cancelling through `signal` kills the Python tree, mirroring the
      existing complete-mode cancellation test in `plan.slow.test.ts`.
11. **Corpus measurement** (local, not CI).
    - `n2s:corpus` gains `--result-policy` and `--total-seconds`, and
      records `complete` and `draft` progress per row.
    - Run the whole gallery in editable mode (command under Acceptance).
    - Write `stats/editable.json` with counts and ids only:
      - complete, draft, failed and outcome breakdown;
      - for the 12 engine-failure ids, each one's result;
      - for the complete-mode valid ids: how many stay complete, how many
        became drafts or failures, with ids.
    - Put a short table in the report.

## Acceptance

Run from the worktree root; all must pass.
`<venv>` = `/private/tmp/claude-501/s/931121252636/scratchpad/n2s/.venv/bin/python`
(Python 3.14, `networkx==3.7`).

```bash
pnpm --filter @icm/netlist2schematic-bridge... build                         # expected: 0
pnpm vitest run packages/netlist2schematic-bridge                            # expected: pass, incl. drafts, plan-boundary and draft parity tests
AUTO_CANVAS_N2S_PYTHON=<venv> pnpm vitest run --mode slow --project slow packages/netlist2schematic-bridge/test   # expected: pass, incl. the editable end-to-end and cancellation tests
AUTO_CANVAS_N2S_PYTHON=<venv> pnpm engines:n2s:test                          # expected: engine suite as on main + new bridge Python tests all OK
AUTO_CANVAS_N2S_PYTHON=<venv> node scripts/netlist2schematic-parity.mjs --adapter tmp/lead-adapter/integrations/auto_canvas_huyangc && git status --short packages/netlist2schematic-bridge/test   # expected: no changes after regeneration
for f in engine_runner candidate_schedule drafts; do diff -u tmp/lead-adapter/integrations/auto_canvas_huyangc/$f.py packages/netlist2schematic-bridge/python/$f.py; done   # expected: only import / sys.path lines differ
diff tmp/lead-adapter/integrations/auto_canvas_huyangc/engine_export.py packages/netlist2schematic-bridge/python/engine_export.py   # expected: no output
rm -rf tmp/t232-complete && AUTO_CANVAS_N2S_PYTHON=<venv> pnpm n2s:corpus --input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json --out-dir tmp/t232-complete   # expected: same 333 valid ids as tmp/t231-complete/results.jsonl; every -layout.icproj.json / .svg / native-plan.json byte-identical to tmp/t231-complete, reports equal after run-directory substitution
rm -rf tmp/t232-editable && AUTO_CANVAS_N2S_PYTHON=<venv> pnpm n2s:corpus --result-policy editable --input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json --out-dir tmp/t232-editable   # expected: 661 rows; no row reports a wrong-net, short or off-pin error; stats/editable.json written
pnpm engines:vendor:check                                                    # expected: OK
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck   # expected: 0
pnpm test:local                                                              # expected: 0
```

Behavioral checks:

- **Every editable row is either:**
  - `complete: true` with the same checks as complete mode;
  - `status: editable_draft` with `complete: false`, all devices placed and
    `remainingConnections > 0`;
  - or a failure that leaves no `-layout.icproj.json` behind.
- **Opening one draft output** (pick a draft id from the corpus) with
  `parseProject` and `projectElectricalGraph` gives a graph equal to its
  input's. The unrouted connections are still Base Net memberships, so the
  editor shows them as flightlines.
- **Inputs stay byte-identical.** `git status` shows nothing under
  `engines/` or the existing `test/fixtures/`.
- **Complete-mode default unchanged:** `pnpm n2s:layout` without the new
  flags gives byte-identical output on the existing fixtures.

## Notes for the implementer

- **Port, do not redesign.** Budget numbers, ordering, selection keys, error
  messages and report field names follow upstream. Where TypeScript needs a
  different shape (process supervision, file layout under `out-dir`), keep
  the behaviour and say so in the report.
- **Product decisions (owner, 2026-12-04):**
  - editable mode is ported as upstream has it;
  - the CLI default stays `complete` / `legacy`;
  - the web (T234) will pass `editable` + `adaptive`;
  - T231's split-group support stays as merged.
- **A draft is never a fallback for refusals.** Profile refusals, stale
  input, electrical inequivalence and audit failures still fail. Only the
  engine's own "no complete route" outcome can become a draft, and only
  through `make_draft`'s checks.
- **Python and the corpus.** Use `<venv>` for every Python run. The gallery
  under `tmp/inputs/gallery/` is the only corpus. Never commit anything from
  it except counts and ids.
- **Commits and branches.** Do not commit, push, rebase or switch branches;
  the lead reviews and commits.
