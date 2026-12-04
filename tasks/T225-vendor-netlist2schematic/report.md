# T225 report — round 2

## Summary

Sync now uses the previous manifest to decide which files it may replace or
remove. It checks for local edits and path collisions before modifying the tree.
The Netlist2schematic CI job invokes the Python test runner directly with Node.

## Steps

| Step | Status | Notes |
| --- | --- | --- |
| 1 | done | Verified the byte-preserving Git attributes on all 594 tracked vendor paths, including the manifest. |
| 2 | done | Sync validates local state before writing and preserves unowned local files. The standalone check still reports unexpected files. |
| 3 | done | Verified all 593 pinned blobs and re-synced from the real upstream checkout in a disposable clone. |
| 4 | done | Expanded the vendor CLI suite from three to eight tests. |
| 5 | done | Verified the existing runtime ignore rules and formatting check. |
| 6 | done | Removed pnpm setup and invocation from the dedicated engine job. Ran both local package commands. |
| 7 | done | Documented sync and check behavior in `engines/README.md`. The source entry is in `UPSTREAM.md`. |
| 8 | done | Ran the Python suite and compared the example placements from a fresh upstream archive and a clean vendored checkout. |

## Review findings addressed

1. Sync deletes only dropped files owned by the previous manifest. If an owned
   file has changed or an incoming path collides with a local unowned file, sync
   lists the conflicting paths and exits before modifying the tree. First
   import refuses local files outside the ignored runtime directories.
2. CLI tests cover retirement of an owned file, survival of an unowned input,
   first-import protection, and refusal for local edits and incoming file and
   directory collisions. The refusal tests compare the whole target before and
   after, including the manifest.
3. The dedicated engine job calls `node scripts/netlist2schematic-test.mjs`
   with Node 24 and Python 3.12. The job has no pnpm setup.

## Acceptance results

```text
pnpm engines:vendor:check → 0, OK: 593 files at e19aad88dd342afddd5ed95529fadfbb92878389
git ls-files --eol engines/netlist2schematic | grep -c 'attr/-text' → 0, 594 paths
pnpm vitest run scripts/netlist2schematic-vendor.test.mjs → 0, 8 passed in 4.14 s
AUTO_CANVAS_N2S_PYTHON=<supplied venv>/bin/python pnpm engines:n2s:test → 0, 2714 run, 2 known failures/errors, 15 skipped
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck → 0, lint reported 0 errors and 4559 warnings
AUTO_CANVAS_TEST_DATABASE_URL=postgresql://127.0.0.1:56225/auto_canvas_test pnpm test:local → 0, 10485 passed and 7 skipped, 102.92 s wall time
diff -r <upstream archive path list> <git ls-files path list> → 0, no differences
Upstream git cat-file blobs vs task branch HEAD git show blobs → 0, all 593 pairs byte-identical
Fresh task-branch clone with core.autocrlf=true → 0, all 593 hashes matched and recognition/__init__.py retained CRLF
Pinned re-sync in the disposable clone → 0, preserved ignored test_data/x.cir, with no vendor diff
Standalone check with that input present → 1, Unexpected: test_data/x.cir
```

The engine suite left the original worktree's vendor path clean. The example
run also left the fresh clone clean. The temporary PostgreSQL instance used by
the local suite was stopped after the run.

## Investigation results

- The supplied external venv used Python 3.14.6 with `networkx==3.7`.
  Unittest took 115.32 s of the runner's 117.02 s wall time. Results were
  2697 passes, 15 skips, one known error for omitted `test_data` inputs, and
  one known failure for the legacy SVG hash.
- Ran `python -B run_flow.py examples/3.cir --out-dir output/t225-3` with
  `PYTHONHASHSEED=0` and the default layout seed in both copies. The upstream
  archive took 16.79 s and the vendored checkout took 15.22 s. Both reported
  wirelength 1988, two crossings, nine bends, and zero body penalties, overlaps,
  and proximity penalties.
- The two `3-placement.json` files differed in `source_netlist`,
  `analog_canvas_root`, and timing and time-budget fields. All other parsed JSON
  values matched.

## Deviations and open questions

- Used a fresh upstream archive for the example comparison to preserve the
  source checkout. The local engine test used Python 3.14.6 on macOS.
  The Linux and Python 3.12 workflow remains to be verified in CI.
- The current, reviewed baseline has two known IDs. The six IDs pruned after
  round 1 passed under the runner's engine-local temporary directory.
