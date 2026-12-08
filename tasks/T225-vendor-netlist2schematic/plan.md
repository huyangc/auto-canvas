# T225 — Vendor the Netlist2schematic engine unchanged

- Branch: `task/T225-vendor-netlist2schematic`
- Base: `main` at `0709fc0f`
- Checkout: session worktree `.claude/worktrees/netlist2schematic-migration-plan-442afc` (supplied); task branch created in it
- Status: approved
- Plan review: self-checked against both repositories; no codex plan review requested

## Goal

Bring the Netlist2schematic layout engine (a separate Python repository,
`../Netlist2schematic` next to the main checkout, upstream `main` at
`e19aad8`) into auto-canvas **byte for byte**, as a vendored tree under
`engines/netlist2schematic/`, with a manifest that proves the bytes still match
the pinned upstream commit, a script that re-imports a newer upstream commit,
and a command that runs the engine's own test suite in place. Nothing in
auto-canvas calls the engine yet. This is the first of a series (see
[Roadmap](#roadmap)): first an unchanged copy, then a bridge, then a web
entry, then gradual merging.

## Context

Netlist2schematic (verified in `../Netlist2schematic` at `e19aad8`):

- Python 3.12, one dependency: `requirements.txt` = `networkx==3.7`. About
  41k lines in `netlist2schematic/` (largest:
  `plugins/attachment/attachment_integration.py` 2144,
  `layout/place_and_route.py` 1514, `flow/run_flow.py` 1399).
- The engine locates its resources from its own repository root, so the root
  layout must be kept as is:
  - `netlist2schematic/common/sa_common.py:16` `ROOT = Path(__file__).resolve().parents[2]`;
    `:17` resource root `ROOT / "analog-canvas-main"`, overridable by the env
    var `ANALOG_CANVAS_ROOT` (`:65`).
  - `layout/place_and_route.py:22` and `common/sa_geometry.py:24` read
    `ROOT/symbol-geometry.json`.
  - `netlist2schematic/source_map.json` maps the root compatibility scripts
    (`run_flow.py`, `place-and-route.py`, `parse-netlist.py`,
    `place-layered.py`, `render-clean.py`, `net_labels.py`,
    `build_evaluation.py`) to package modules; `net_labels.py:70` hashes those
    source files.
  - Default output goes to `ROOT/output/...` (`formal_output.py:145`,
    `net_labels.py:178`, `power_rails.py:234`); upstream `.gitignore`
    ignores `output/`.
- **Byte identity matters.** Upstream `.gitattributes` is `* -text`
  ("Netlists and saved placements contain hashes of exact source bytes").
  185 files are CRLF and 17 mixed; outside `agent-rsi-demo/` these include
  core modules (`netlist2schematic/recognition`, `routing`, `layout`, …) and
  `tests/fixtures/aesthetic-baseline`. auto-canvas's `.gitattributes` starts
  with `* text=auto eol=lf`, which would rewrite them. The repository already
  uses `-text !eol` overrides for pinned bytes (`.agents/skills/**`,
  `analog-canvas-extensions-*.rnl`); add the same for the vendored tree.
- Tests: 180+ `tests/test_*.py`, run with
  `python -B -m unittest discover -s tests -q` from the engine root. They read
  `examples/*.cir` (`tests/test_attachment_flow.py:142`,
  `test_reroute_acceptance.py:216`, `test_region_placement.py:49`) and import
  `tools/` (`test_run_dataset.py`, `test_blind_review.py`,
  `test_compare_*.py`, `test_evaluation_script.py`). So `examples/` and
  `tools/` come along. Baseline (lead, `git archive e19aad8` into a scratch
  directory, macOS, Python 3.14.6, `networkx==3.7`): **2714 tests in 77 s,
  6 failures, 2 errors, 15 skipped**. All eight are already present upstream
  and come from the environment, not the copy:
  - `test_attachment_sources…test_actual_data14_chain_and_data15_shared_source`
    (ERROR: reads `test_data/11-15/*.cir`, which upstream does not track)
  - `test_net_labels_flow…test_symbol_changes_are_checked_using_copied_resources` (ERROR)
  - `test_clean_presentation…test_legacy_bytes_remain_exact_for_both_styles`
  - `test_compare_symmetry_layouts…test_batch_freeze_includes_empty_invalid_sources_and_detects_queue_change`
  - `test_compare_symmetry_layouts…test_signature_freezes_recursive_models_reference_and_actual_parameters`
  - `test_default_delivery…test_default_saves_verified_formal_svg_at_the_top_level`
  - `test_netlist…test_nested_model_includes_continuations_and_source_locations`
  - `test_opamp_parsing…test_legacy_e_proxy_keeps_exact_canonical_fields`
    (macOS: `/private/var/…` vs `/var/…` temp path)
  Upstream targets Python 3.12 on Windows; Linux CI may fail a different set.
- `agent-rsi-demo/` is an independent research project the upstream README
  excludes from the main flow; it is not vendored. Everything else tracked
  upstream comes: 593 files, 6.3 MiB.
- `analog-canvas-main/` holds component definitions and four netlists copied
  from upstream Analog Canvas (AGPL-3.0-only, the same upstream as
  auto-canvas); `THIRD_PARTY_NOTICES.md` and `analog-canvas-main/LICENSE.md`
  record it. Netlist2schematic itself has no LICENSE file; the owner confirms
  the right to bring it in (decision below).
- Branch `origin/adapt/auto-canvas-huyangc` upstream adds only
  `integrations/` (a Python web server and a Node bridge for a different
  auto-canvas fork); `git diff main origin/adapt/auto-canvas-huyangc --
  netlist2schematic tests symbol-geometry.json` is empty. It is reference
  material for T226, not vendored here.

auto-canvas checks that would trip over vendored files:

- `scripts/format.mjs` runs Prettier on changed files; there is no
  `.prettierignore` today. Vendored `.md`/`.json` must be excluded or they
  would be rewritten or fail `pnpm format:check`.
- `scripts/check-markdown-links.mjs:6` scans only `README.md` and `docs/`;
  vendored docs are outside, nothing to do.
- `oxlint`, `knip`, `vitest` and `tsc` see no `.py`; the vendored tree has no
  `.js/.ts`. Verify, do not assume (`tools/` might contain `.mjs`).
- CI (`.github/workflows/ci.yml`) is Node-only; no Python is set up.

## Scope

Owned paths:

- `engines/netlist2schematic/**` (new; the vendored copy plus `VENDOR.json`)
- `engines/README.md` (new; what `engines/` is, the update procedure)
- `scripts/netlist2schematic-vendor.mjs` and its test
  `scripts/netlist2schematic-vendor.test.mjs` (new)
- `scripts/netlist2schematic-test.mjs`,
  `scripts/netlist2schematic-known-failures.json` (new)
- `.gitattributes`, `.prettierignore` (new), `.gitignore`
- `package.json` (scripts only)
- `.github/workflows/ci.yml` (Python job, step 6)
- `UPSTREAM.md` or `docs/` one entry pointing at `engines/README.md`
  (whichever already lists third-party sources; investigate)
- `tasks/T225-vendor-netlist2schematic/report.md`

Out of scope:

- Any byte under `engines/netlist2schematic/` other than `VENDOR.json`
  differing from upstream `e19aad8`. No reformatting, no line-ending changes,
  no fixes, even of obvious problems; record them in the report instead.
- Calling the engine from any package, app, worker or server (T226/T227).
- `agent-rsi-demo/`, the adapter branch's `integrations/`.
- `packages/auto-layout` and the editor.

## Steps

1. `.gitattributes`: append
   `engines/netlist2schematic/** -text !eol whitespace=-blank-at-eol,-blank-at-eof,-space-before-tab`
   with a comment (upstream hashes exact source bytes). Do this **before**
   adding any vendored file, then `git add --renormalize` is not needed.
2. `scripts/netlist2schematic-vendor.mjs` (Node 24, no dependencies):
   - `--sync <upstream-checkout> [--ref <commit>]`: refuses a dirty upstream
     worktree; lists files with `git -C <src> ls-tree -r --name-only <ref>`,
     drops `agent-rsi-demo/**`, writes each blob from `git cat-file blob`
     (exact bytes, not the working tree) into `engines/netlist2schematic/`,
     deletes vendored files no longer upstream, and writes `VENDOR.json`:
     `{ upstream: "Netlist2schematic", commit, excluded: ["agent-rsi-demo/"],
     files: { "<path>": "<sha256>" } }` with sorted keys, LF, trailing newline.
   - `--check` (default): every file under `engines/netlist2schematic/` except
     `VENDOR.json` is listed with a matching SHA-256, and every listed file
     exists; no upstream checkout needed. Exit 1 with the differing paths.
   - Ignore engine run output (`output/`, `__pycache__/`, `.venv/`) when
     checking, matching step 5's `.gitignore`.
3. Run `node scripts/netlist2schematic-vendor.mjs --sync ../Netlist2schematic --ref e19aad8`
   (path relative to the main checkout; inside a worktree pass the absolute
   path `/Users/huzhifeng/workspace/Netlist2schematic`). Commit nothing; the
   lead commits.
4. `scripts/netlist2schematic-vendor.test.mjs` (vitest, like other
   `scripts/*.test.mjs`): sync from a temporary git repository with a CRLF
   file, a mixed file and an excluded directory; `--check` passes; flipping
   one byte or adding a stray file fails with that path.
5. `.gitignore`: `engines/netlist2schematic/output/`,
   `engines/netlist2schematic/**/__pycache__/`, `engines/netlist2schematic/.venv/`.
   `.prettierignore`: `engines/netlist2schematic/` (check that
   `scripts/format.mjs` passes ignore files to Prettier; if it filters paths
   itself, add the exclusion there instead and say so in the report).
6. Test runner and known failures (the vendored tests are not edited):
   - `scripts/netlist2schematic-test.mjs`: runs
     `<python> -B -m unittest discover -s tests -v` with cwd
     `engines/netlist2schematic` (`<python>` = `$AUTO_CANVAS_N2S_PYTHON`,
     else `python3`), parses the `FAIL:`/`ERROR:` test ids, and compares them
     with `scripts/netlist2schematic-known-failures.json`
     (`{ "<test id>": "<reason>" }`, seeded with the eight ids in Context).
     Exit 0 when every failing id is known; exit 1 listing new failures.
     Print known ids that now pass (stale entries) without failing. It must
     not write outside the engine's ignored `output/` and `__pycache__/`.
   - `package.json`: `engines:vendor:check` → the step 2 check;
     `engines:n2s:test` → the runner.
   - CI: add `pnpm engines:vendor:check` to the existing `check` job. Add a
     `netlist2schematic` job: checkout, pnpm/node as in `check`,
     `actions/setup-python@v5` with 3.12, `pip install -r
     engines/netlist2schematic/requirements.txt`, `pnpm engines:n2s:test`.
     Linux ids that fail beyond the list are expected on the first CI run;
     the lead verifies each is environmental and extends the list. Do not
     add entries you have not seen fail.
7. `engines/README.md`: what is vendored, from where and at which commit;
   "do not edit — change upstream and re-sync"; the sync and check commands;
   how to run the engine
   (`cd engines/netlist2schematic && python3 run_flow.py examples/3.cir`,
   output under its ignored `output/`); the license note pointing at the
   vendored `THIRD_PARTY_NOTICES.md`. Add one line to wherever the repository
   lists third-party sources (Investigate: `UPSTREAM.md`, `docs/`; report
   which).
8. Investigate and report: with Python 3.12 (or the local `python3`, giving
   its version) and `networkx==3.7` in a venv outside the repository, run
   `pnpm engines:n2s:test` and
   `cd engines/netlist2schematic && python -B run_flow.py examples/3.cir --out-dir output/t225-3`;
   compare `3-placement.json` with the same command in the upstream checkout
   (same seed and options). Record pass/fail counts, wall times, and whether
   the placements are byte-identical; if not, which fields differ (timings,
   absolute paths). Do not change engine code to make them equal.

## Acceptance

Run from the repository root; all must pass.

```bash
pnpm engines:vendor:check            # expected: OK, 593 files at e19aad8
git ls-files --eol engines/netlist2schematic | grep -c 'attr/-text'   # expected: 593 (+VENDOR.json if covered)
pnpm vitest run scripts/netlist2schematic-vendor.test.mjs           # expected: pass
AUTO_CANVAS_N2S_PYTHON=<venv>/bin/python pnpm engines:n2s:test      # expected: exit 0; 2714 tests, only the 8 known ids fail
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck   # expected: pass, unchanged from main
pnpm test:local                       # expected: pass (baseline on main)
```

Byte identity against upstream, independent of the script:

```bash
diff -r <(cd /Users/huzhifeng/workspace/Netlist2schematic && git archive e19aad8 | tar -t | grep -v '^agent-rsi-demo/' | grep -v '/$' | sort) \
        <(git ls-files engines/netlist2schematic | sed 's#^engines/netlist2schematic/##' | grep -v '^VENDOR.json$' | sort)
# expected: no output; then for each file `git cat-file blob e19aad8:<p>` (upstream) equals `git show HEAD:engines/netlist2schematic/<p>`
```

Behavioral checks:

- A fresh clone of the task branch reproduces the exact bytes (check one CRLF
  file such as a `netlist2schematic/recognition/*.py` with `file`/`od`).
- Running the engine leaves `git status` clean (outputs ignored).

## Roadmap

Later tasks, each planned and confirmed separately:

- **T226 bridge (offline).** A TypeScript package that turns an auto-canvas
  Document and its resolver into the engine's inputs (netlist and real symbol
  geometry), runs the vendored engine as a subprocess with explicit
  budget/seed, and turns its placement JSON into `SchematicEdit`s checked by
  the edit engine (electrical equivalence, exact pins). Reference: the
  adapter branch's `native_plan.py`, `engine_export.py`, `native.mjs`,
  `supply_glyphs.py`, `candidate_schedule.py`, rewritten against our APIs
  instead of its virtual-module patching. Ends in a CLI over `.icproj.json`.
- **T227 web entry.** A server job endpoint (Python on the server) and an
  engine choice for Auto Layout behind a switch, default unchanged; results
  go through the existing fenced transaction. Deployment of Python and
  networkx for the notebook package is decided there.
- **T228+ merge.** Compare both engines on the case corpus with the blind
  reviewer, then move proven pieces into `packages/auto-layout` (or retire
  ones) one at a time.

## Notes for the implementer

- "Unchanged" is the point of this task. If a vendored file seems wrong,
  report it; do not touch it.
- Write blobs from git objects, not from the upstream working tree, so local
  edits or line-ending conversion upstream cannot leak in.
- Do not run `pnpm format` over the tree.
- Do not install anything into the repository; the Python venv lives outside
  it (for example `tmp/` ignored, or the scratch directory the lead gives).

## Plan change (2026-12-04, owner request): UTF-8 and LF

The owner asked for every vendored file to be UTF-8 with Linux (LF) line
endings. Measured on `e19aad8` (Python decode of all 593 files): every file
is already valid UTF-8 (`iconv` on macOS reported false positives); one file
has a UTF-8 BOM (`netlist2schematic/netlist/parse_netlist.py`); 46 files
contain CRLF. A scratch copy with the BOM stripped and CRLF → LF ran the
upstream suite with the same result as before (2714 tests, only the 2 known
failures). So the vendored copy becomes "upstream after a fixed text
normalization" instead of byte-identical:

- Sync normalizes every incoming blob: refuse (change nothing) if a blob is
  not valid UTF-8 or contains NUL (no binaries are expected; a future binary
  needs a decision); strip a leading UTF-8 BOM; replace CRLF with LF; refuse
  a lone CR. Write the normalized bytes.
- `VENDOR.json` records, per file, the normalized SHA-256 that `--check`
  verifies **and** the upstream git blob id, plus a top-level
  `"normalization": "utf8-no-bom-lf"`. `--check` is otherwise unchanged; it
  also fails on any file with CRLF or a BOM.
- `.gitattributes`: drop the `engines/netlist2schematic/** -text …` line so the
  repository default (`* text=auto eol=lf`) applies. The vendored upstream
  `.gitattributes` (`* -text`) only affects that subtree and stays as is.
- Re-sync `e19aad8`; the diff against the T225 commit must be exactly: BOM
  removed from one file, CRLF → LF in 46 files, the manifest and
  `.gitattributes`. `engines/README.md` states the normalization.
