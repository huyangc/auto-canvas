# T225 report — round 1

## Summary

Imported 593 Netlist2schematic files from upstream commit
`e19aad88dd342afddd5ed95529fadfbb92878389`. Added the SHA-256 manifest,
sync and check commands, Python test runner, CI coverage, and source and
license documentation. Auto-canvas runtime integration remains a later task.

## Steps

| Step | Status | Notes |
| --- | --- | --- |
| 1 | done | Set byte-preserving Git attributes before importing the engine. |
| 2 | done | The sync imports Git blobs from a clean checkout. The check reports missing, unexpected, and changed files. |
| 3 | done | Imported the pinned commit from the supplied upstream checkout. |
| 4 | done | Three vendor CLI tests cover CRLF and mixed line endings, exclusions, tampering, dirty checkout refusal, and re-sync. |
| 5 | done | Added the requested Git and Prettier ignore entries. |
| 6 | done | Wired both pnpm commands into CI and added the Python 3.12 job with the eight recorded upstream test IDs. |
| 7 | done | Added `engines/README.md` and linked it from `UPSTREAM.md`, which already identifies the repository's original source. |
| 8 | done | Ran the upstream Python suite and compared the example flow between the vendored tree and an upstream archive. |

## Review findings addressed

The round 1 review contained no must-fix findings.

## Acceptance results

```text
pnpm engines:vendor:check → 0; OK, 593 files at e19aad88dd342afddd5ed95529fadfbb92878389
git ls-files --eol engines/netlist2schematic | grep -c 'attr/-text' → 0; 594 including VENDOR.json
pnpm vitest run scripts/netlist2schematic-vendor.test.mjs → 0; 3 passed
AUTO_CANVAS_N2S_PYTHON=<supplied venv>/bin/python pnpm engines:n2s:test → 0; 2714 run, 2697 passed, 1 failure, 1 error, 15 skipped
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck → 0
pnpm test:local (default sandbox) → 1; loopback connections were denied with EPERM
AUTO_CANVAS_TEST_DATABASE_URL=postgresql://127.0.0.1:56225/auto_canvas_test pnpm test:local → 0; 10480 passed, 7 skipped, 161.83 s
diff -r <upstream archive path list> <temporary index path list> → 0; identical lists
Upstream git cat-file blobs vs temporary index git show blobs → 0; all 593 files matched
Fresh clone with the temporary tree and core.autocrlf=true → 0; all 593 hashes matched and recognition/__init__.py retained CRLF
```

The vendored tests and both example runs left the Git status of the engine
path unchanged. A scratch runner probe returned exit 1 for a new failing test
and for discovery that ran zero tests.

The full local test rerun used a fresh PostgreSQL 16 instance on loopback
outside the sandbox. The instance was stopped after the suite finished.

## Investigation results

- The local interpreter was Python 3.14.6 with `networkx==3.7` in the supplied
  external venv. The test runner took 62.01 s wall time, with 60.991 s reported
  by unittest. The missing `test_data` input and the upstream legacy SVG hash
  assertion reproduced. Six baseline IDs passed with test scratch directories
  rooted in the engine's ignored `output/` directory.
- Both copies completed `python -B run_flow.py examples/3.cir --out-dir output/t225-3`
  with the default layout seed `20261029`. Wall times were 8.47 s upstream
  and 9.16 s vendored. Both reported wirelength 1988, two crossings, nine
  bends, and zero body penalties, overlaps, or proximity penalties.
- The placements differed in `source_netlist` and `analog_canvas_root`, in
  elapsed times and time budgets, and in two pairs of member IDs listed in
  opposite order under `layout_branch_rows.columns[].members` and
  `passive_skeleton.layout_branch_rows.columns[].members`. A repeat with
  `PYTHONHASHSEED=0` on both copies took 13.74 s upstream and 11.23 s vendored.
  Only the absolute paths and timing fields differed in that repeat.
- The vendor tree contains four JavaScript assets in `tools/blind_review/`.
  Lint, Knip, Vitest, and TypeScript scope their inputs outside the tree.
  The format script passes its globs to Prettier's CLI, and Prettier's
  `--file-info` confirmed it ignores a vendored JavaScript asset.

## Deviations and open questions

- Used a temporary Git index and object directory to check every staged blob.
  A fresh clone checked out that temporary tree over the task branch for
  checkout validation. The implementation remains uncommitted.
- The upstream smoke run used a fresh archive of the pinned commit to keep
  the supplied upstream checkout and baseline archive read-only.
- Linux and Python 3.12 execution remain to be verified by CI. The eight IDs
  from the recorded baseline are retained for the lead to assess after CI.
