# T225 review

## Round 1 — dispatched (Codex round 1, gpt-6.2-sol)

First implementation round; nothing to fix yet. Environment for this round:

- Upstream checkout (read-only, use git objects):
  `/Users/huzhifeng/workspace/Netlist2schematic`, commit `e19aad8`.
- Python with `networkx==3.7` already installed (the sandbox has no network):
  `AUTO_CANVAS_N2S_PYTHON=/private/tmp/claude-501/s/931121252636/scratchpad/n2s/.venv/bin/python`
  (Python 3.14.6; no 3.12 on this machine — record the version in the
  report). That directory also holds an upstream `git archive` copy used for
  the Context baseline; do not modify it.
- `node_modules` is installed in the worktree.
- Do not commit. The lead reviews and commits.

## Round 1 — accepted

Reviewed: `git diff 0709fc0f` on `task/T225-vendor-netlist2schematic` on
2026-12-04 after Codex round 1 (`END exit=0`); acceptance rerun by Opus.

| # | Severity | Where | Finding | Expected fix |
| --- | --- | --- | --- | --- |
| 1 | note (fixed by lead) | `scripts/netlist2schematic-known-failures.json` | Six of the eight seeded ids pass once the runner roots `TMPDIR` in the engine's `output/` (the macOS `/private/var` spelling no longer differs). Leaving them listed would hide a real regression in those tests. | Pruned to the two ids that still fail; Linux CI may add environmental ones after verification. |
| 2 | note | `engines/netlist2schematic/.gitignore` | Upstream's own ignore file is vendored with the tree. Checked it hides no tracked upstream file: 594 paths staged (593 + `VENDOR.json`). | none |

Independent byte check: the git object id of every staged
`engines/netlist2schematic/<p>` equals `git ls-tree e19aad8` upstream for all
593 paths; path lists are identical; 46 CRLF files kept.

Acceptance rerun:

```text
pnpm engines:vendor:check → 0 (OK: 593 files at e19aad88…)
git ls-files --eol engines/netlist2schematic | grep -c 'attr/-text' → 594
pnpm vitest run scripts/netlist2schematic-vendor.test.mjs → 0 (3 passed)
AUTO_CANVAS_N2S_PYTHON=<scratch venv, Python 3.14.6> node scripts/netlist2schematic-test.mjs → 0 (2714 run; 2 known failures; tree left clean)
pnpm format:check / docs:check / lint (0 errors) / deadcode / typecheck → 0
pnpm test:local → 0 (10480 passed, 7 skipped; local PostgreSQL)
```

Known limit: Python 3.12 and Linux are verified only by the new CI job.

## Round 2 — changes-requested (Codex round 2, gpt-6.2-sol)

From the PR #211 codex review round 1 on `354aa7cf`, verified by the lead
against the code. This is the task's round 2.

| # | Severity | Where | Finding | Expected fix |
| --- | --- | --- | --- | --- |
| 1 | must-fix | `scripts/netlist2schematic-vendor.mjs:162-164` (`sync`) | `--sync` unlinks every scanned file that the incoming commit lacks, including files the manifest never owned (for example an ignored local `engines/netlist2schematic/test_data/x.cir`). Local data is silently lost. | Before writing anything: read the existing `VENDOR.json` (if any). Delete only paths listed in the previous manifest that the new commit drops. Refuse (exit 1, list paths, change nothing) when a manifest-owned file's bytes differ from the previous manifest (local edit), or when an incoming upstream path would overwrite a file the previous manifest does not own. Leave other unowned files (ignored local inputs) untouched; `--check` behavior is unchanged. With no previous manifest (first import), refuse if the target directory has any file other than runtime paths. |
| 2 | must-fix | `scripts/netlist2schematic-vendor.test.mjs` | No test covers the cases above. | Tests: an unowned local file survives a re-sync of a commit that removes another file; a removed manifest-owned file is deleted; a locally modified owned file makes sync refuse with no change on disk; an incoming path colliding with an unowned file refuses. |
| 3 | must-fix | `.github/workflows/ci.yml` (`netlist2schematic` job) | `pnpm engines:n2s:test` makes pnpm 11 install the whole workspace first; the runner only needs Node built-ins. | Run `node scripts/netlist2schematic-test.mjs` and drop the `pnpm/action-setup` step from that job (keep `actions/setup-node` 24 and setup-python 3.12). |

Acceptance: rerun every command in plan.md's Acceptance, plus
`pnpm vitest run scripts/netlist2schematic-vendor.test.mjs`. Do not commit;
continue on the existing commit (the round's diff stays uncommitted).
Python: `AUTO_CANVAS_N2S_PYTHON=/private/tmp/claude-501/s/931121252636/scratchpad/n2s/.venv/bin/python`.

## Round 2 — accepted

Reviewed the uncommitted Codex round 2 diff on `354aa7cf`; acceptance rerun by
Opus. All three must-fix findings are fixed: sync deletes only paths owned by
the previous manifest, refuses locally modified owned files, unowned
collisions and a non-empty first-import target, and leaves other local files
alone (lead reproduced: an ignored `test_data/x.cir` survives a re-sync of
`e19aad8`); the Python CI job runs the runner with `node` and no pnpm.

| # | Severity | Where | Finding | Expected fix |
| --- | --- | --- | --- | --- |
| 1 | note | `scripts/netlist2schematic-vendor.mjs` (`check`) | With a local unowned file present (e.g. ignored `test_data/`), `--check` reports it as unexpected. Intended: the check describes the tracked tree; CI has no such files. | none |

Acceptance rerun:

```text
pnpm engines:vendor:check → 0 (OK: 593 files at e19aad88…)
pnpm vitest run scripts/netlist2schematic-vendor.test.mjs → 0 (8 passed)
node scripts/netlist2schematic-test.mjs (Python 3.14.6 venv) → 0 (2 known failures)
pnpm format:check / docs:check / lint (0 errors) / deadcode / typecheck → 0
```

## Round 3 — changes-requested (Codex round 3, gpt-6.2-sol)

Owner request after round 2: all vendored files UTF-8 with LF line endings.
plan.md gained "Plan change (2026-12-04, owner request): UTF-8 and LF";
implement it. This is the task's round 3.

| # | Severity | Where | Finding | Expected fix |
| --- | --- | --- | --- | --- |
| 1 | must-fix | `scripts/netlist2schematic-vendor.mjs` | Sync writes raw upstream bytes. | Normalize per the plan change (refuse non-UTF-8, NUL or lone CR; strip BOM; CRLF → LF) before any delete or write; manifest gains `normalization` and per-file upstream blob id beside the normalized SHA-256; `--check` also fails on CRLF or BOM. Keep all round 2 safeguards. |
| 2 | must-fix | `scripts/netlist2schematic-vendor.test.mjs` | No normalization tests. | Tests: CRLF and mixed files land as LF; a BOM is stripped; a non-UTF-8 blob and a lone-CR blob refuse with no change; the manifest records both hashes; `--check` fails on a reintroduced CRLF. Replace the round 1 test that expected CRLF bytes to be preserved. |
| 3 | must-fix | `.gitattributes`, `engines/netlist2schematic/**`, `engines/README.md` | The tree is pinned to raw bytes. | Remove the `-text` line; re-sync `e19aad8` with the normalizing sync; `git ls-files --eol engines/netlist2schematic` shows `i/lf` for every file; README documents the normalization. |

Acceptance: plan.md Acceptance (the `attr/-text` count is now 0, and
`git ls-files --eol engines/netlist2schematic | grep -c i/crlf` → 0), the
vendor tests, and the Python suite via
`AUTO_CANVAS_N2S_PYTHON=/private/tmp/claude-501/s/931121252636/scratchpad/n2s/.venv/bin/python node scripts/netlist2schematic-test.mjs`
(still only the 2 known failures). Report the exact list of files whose
bytes changed versus `3915d448`. Do not commit.

## Round 3 — accepted

Reviewed the uncommitted Codex round 3 diff on `01574b88`; acceptance rerun by
Opus. All three must-fix findings fixed. Lead check against the round 2 tree
(`git archive 3915d448`): identical path set; 46 files changed, each exactly
"strip leading BOM, CRLF → LF" of its old bytes (the BOM file is also a CRLF
file); 547 unchanged; 0 other differences; no CR or BOM remains; 0 `i/crlf`
staged. `VENDOR.json` has `normalization: utf8-no-bom-lf` and per-file
`sha256` + `upstreamBlob`.

| # | Severity | Where | Finding | Expected fix |
| --- | --- | --- | --- | --- |
| 1 | note | plan acceptance | "attr/-text count 0" was wrong: the vendored upstream `.gitattributes` (`* -text`) still applies inside the subtree. The contents are LF and `--check` enforces it, which is what the owner asked for. | none |
| 2 | note (fixed by lead) | `scripts/netlist2schematic-known-failures.json` | First Linux/Python 3.12 CI run (PR #211, run 47243648159) failed `test_layout_budget…test_scale_retries_share_both_ledgers_and_keep_the_core`. Verified environmental: the test hands `packing_budget.resume` a fake-clock deadline of 110, but the unpatched `packing_search.resume_failed` compares it with the real `perf_counter()` (time since boot), so on a long-running Mac the deadline has passed and the expected failure happens, on a fresh CI VM it has not. | Added with that reason. |

Acceptance rerun:

```text
pnpm engines:vendor:check → 0 (OK: 593 files at e19aad88…)
pnpm vitest run scripts/netlist2schematic-vendor.test.mjs → 0 (15 passed)
node scripts/netlist2schematic-test.mjs (Python 3.14.6) → 0 (2 known failures fail; others known pass)
git ls-files --eol engines/netlist2schematic | grep -c i/crlf → 0
pnpm format:check / docs:check / lint (0 errors) / deadcode / typecheck → 0
```
