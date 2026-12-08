# T225 report — round 3

## Summary

Re-synced the 593 Netlist2schematic files at `e19aad8` as UTF-8 without a BOM
and with LF line endings. The manifest records the normalized SHA-256 and
upstream Git blob ID for each path. Sync validates every incoming blob before
mutating the target and uses the previous manifest to protect local files.

## Steps

| Step | Status | Notes |
| --- | --- | --- |
| 1 | done | Removed the root vendor-specific Git attribute rule. The vendored upstream `.gitattributes` is byte-identical to its upstream blob. |
| 2 | done | Added normalization, manifest provenance, and independent format validation in `--check`. Sync can migrate the raw manifest using its original hashes to detect local edits. |
| 3 | done | Re-synced from the supplied checkout at `e19aad8`. The vendor tree differs from round 2 only by normalization and the manifest. |
| 4 | done | Ran 15 vendor CLI tests covering normalization, migration, refusal, and the round 2 safeguards. |
| 5 | done | Verified formatting and that engine outputs are ignored. |
| 6 | done | Ran the Python test suite through the package command and the direct Node command used by CI. |
| 7 | done | Documented normalization in `engines/README.md`. The third-party source entry is in `UPSTREAM.md`. |
| 8 | done | Compared example placements from a pinned upstream archive and the normalized engine checkout. |

## Review findings addressed

1. Sync normalizes CRLF and strips leading BOMs. Invalid UTF-8, NUL, and lone
   CR fail before any writes or deletions. The manifest records
   `utf8-no-bom-lf`, `sha256`, and `upstreamBlob`. The checker rejects
   files with CRLF or a BOM even if their digest matches the manifest.
2. Tests cover CRLF and mixed endings, BOM removal, both manifest hashes,
   refusal with no disk changes for each invalid text case, and reintroduced
   CRLF and BOM. The migration test also verifies local edit protection
   against the raw manifest.
3. Removed the root override and imported the normalized pinned tree. In a
   disposable clone with the delivered files staged and re-checked out,
   all 594 vendor paths show `i/lf w/lf`, including the manifest. The README
   describes the import and verification rules.

## Acceptance results

```text
node scripts/netlist2schematic-vendor.mjs --sync /Users/huzhifeng/workspace/Netlist2schematic --ref e19aad8 → 0, synced 593 files
pnpm engines:vendor:check → 0, OK: 593 files at e19aad88dd342afddd5ed95529fadfbb92878389
git ls-files --eol engines/netlist2schematic | grep -c 'attr/-text' → 0, printed 594 because the preserved subtree rule still applies
git ls-files --eol engines/netlist2schematic | grep -c i/crlf → task index prints 46, disposable staged index prints 0 (grep exit 1)
git ls-files --eol engines/netlist2schematic | grep -c w/crlf → 1, printed 0 in both worktrees
pnpm vitest run scripts/netlist2schematic-vendor.test.mjs → 0, 15 passed in 4.02 s
AUTO_CANVAS_N2S_PYTHON=<supplied venv>/bin/python pnpm engines:n2s:test → 0, 2714 run, 2 known failures/errors, 15 skipped, 72.06 s wall time
AUTO_CANVAS_N2S_PYTHON=<supplied venv>/bin/python node scripts/netlist2schematic-test.mjs → 0, 2714 run, 2 known failures/errors, 15 skipped, 58.36 s wall time
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck → 0, lint reported 0 errors and 4559 warnings
AUTO_CANVAS_TEST_DATABASE_URL=postgresql://127.0.0.1:56225/auto_canvas_test pnpm test:local → 0, 10492 passed, 7 skipped, 60.79 s wall time
diff -r <upstream archive path list> <git ls-files path list> → 0, no differences
Upstream git cat-file vs current HEAD blobs → all 593 raw pairs byte-identical
Independent upstream normalization vs worktree, staged clone, and re-checkout → all 593 files matched, including both manifest fields
Disposable clone with core.autocrlf=true → 594 i/lf w/lf paths, vendor check passed after re-checkout
Pinned re-sync in the disposable clone → 0, no unstaged diff, vendor check passed
```

Both suite invocations preserved the task worktree's pre-run Git status.
The example flow also preserved Git status in the disposable clone, and
Git confirmed that its placement output was ignored. The temporary
PostgreSQL instance was stopped after the local suite completed.

## Investigation results

- The supplied venv used Python 3.14.6 on macOS with `networkx==3.7`. Each
  run had 2697 passes, 15 skips, one known error for omitted `test_data`
  inputs, and one known failure for the legacy SVG hash.
- Ran `python -B run_flow.py examples/3.cir --out-dir output/t225-3` with
  `PYTHONHASHSEED=0` and the default layout seed in both copies. The raw
  upstream archive took 7.15 s and the normalized checkout took 7.24 s.
  Both reported wirelength 1988, two crossings, nine bends, and zero body
  penalties, overlaps, and proximity penalties.
- The two `3-placement.json` files differed in `source_netlist`,
  `analog_canvas_root`, and timing and time-budget fields. Every other
  parsed value matched.

### Exact vendored byte changes versus `3915d448`

Each of the 46 upstream files listed below had CRLF converted to LF.
`netlist2schematic/netlist/parse_netlist.py` also lost its UTF-8 BOM.
The first path is the regenerated manifest. Paths are relative to
`engines/netlist2schematic/`.

```text
VENDOR.json
net_labels.py
netlist2schematic/__init__.py
netlist2schematic/common/__init__.py
netlist2schematic/flow/__init__.py
netlist2schematic/flow/run_flow.py
netlist2schematic/layout/__init__.py
netlist2schematic/layout/place_and_route.py
netlist2schematic/netlist/__init__.py
netlist2schematic/netlist/parse_netlist.py
netlist2schematic/plugins/__init__.py
netlist2schematic/plugins/attachment/__init__.py
netlist2schematic/plugins/attachment/attachment_control_shunts.py
netlist2schematic/plugins/attachment/attachment_stages.py
netlist2schematic/plugins/layout_shared/__init__.py
netlist2schematic/plugins/layout_shared/layout_evidence.py
netlist2schematic/plugins/net_labels/__init__.py
netlist2schematic/plugins/preflight/__init__.py
netlist2schematic/plugins/readability/__init__.py
netlist2schematic/plugins/region/__init__.py
netlist2schematic/plugins/structure/__init__.py
netlist2schematic/plugins/symmetry/__init__.py
netlist2schematic/postprocess/__init__.py
netlist2schematic/recognition/__init__.py
netlist2schematic/recognition/device_leveling.py
netlist2schematic/recognition/vf2_match.py
netlist2schematic/recovery/__init__.py
netlist2schematic/rendering/__init__.py
netlist2schematic/rendering/render_clean.py
netlist2schematic/routing/__init__.py
netlist2schematic/routing/sa_routing.py
netlist2schematic/source_map.json
parse-netlist.py
place-and-route.py
place-layered.py
render-clean.py
run_flow.py
symbol-geometry.json
tests/fixtures/aesthetic-baseline/1-placement.json
tests/fixtures/aesthetic-baseline/2-placement.json
tests/fixtures/aesthetic-baseline/3-placement.json
tests/fixtures/aesthetic-baseline/4-placement.json
tests/fixtures/aesthetic-baseline/manifest.json
tests/fixtures/fixed-2-placement.json
tests/fixtures/fixed-3-placement.json
tests/test_layout_evidence.py
tests/test_negative_supply_markers.py
```

The other implementation paths changed versus `3915d448` are
`.gitattributes`, `engines/README.md`, `scripts/netlist2schematic-vendor.mjs`,
`scripts/netlist2schematic-vendor.test.mjs`, and
`tasks/T225-vendor-netlist2schematic/report.md`. The pre-existing dispatch
commit `01574b88` accounts for the `plan.md` and `review.md` differences from
`3915d448`.

## Deviations and open questions

- Round 3's expected zero `attr/-text` matches conflict with the plan's
  requirement to keep the upstream subtree's `.gitattributes` unchanged.
  Its `* -text` rule still applies to all 594 vendor paths after removing
  the root override. The actual checkout and projected index both contain
  only LF files.
- The task worktree index still references the raw HEAD blobs. To exercise
  checkout with the uncommitted changes, staged the normalized files in a
  disposable clone and checked them out from that index with
  `core.autocrlf=true`. The fresh upstream archive kept the source
  checkout clean during the example comparison.
- The new job's Linux and Python 3.12 execution remains for CI. Local Node
  was 26.7.0.
