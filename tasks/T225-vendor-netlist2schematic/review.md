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
