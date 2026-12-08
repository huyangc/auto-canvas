# T237 review

## Round 1 — accepted

Reviewed: the uncommitted diff on `task/T237-algorithm-b-deploy` against
`origin/main` (`a98e7fb9`), 2026-12-05. Opus reran the acceptance commands and
the offline smoke check.

Every changed path is in the owned paths. `plan.md` is unchanged.

The diff matches the steps:

- The package bundles the web job worker and the apply worker as guarded,
  self-contained entries under `packages/netlist2schematic-bridge/dist/`. It
  copies the engine runtime files listed in `VENDOR.json`, the bridge's Python
  helpers and the networkx 3.7 wheel, and adds their notices.
- The server prefers the packaged worker and otherwise resolves the workspace
  bridge as before. The availability reasons are unchanged.
- The README and both TOML examples document `AUTO_CANVAS_N2S_PYTHON`, which
  points to silicon-notebook's interpreter. The existing offline wheel install
  now also installs networkx.

No finding.

Acceptance rerun:

```text
pnpm format:check && docs:check && lint && deadcode && typecheck → 0
pnpm vitest run apps/server/src/netlist2schematic-jobs.test.ts scripts/package-notebook-canvas.test.mjs → 0 (42 passed)
pnpm build && pnpm build:notebook-editor → 0
pnpm notebook:package → 0, tarball sha256 c26fe5b7… (identical to the implementer's build)
package-notebook-canvas-check --tarball … → 25 of 25 checks ok
pnpm test:local → 0 (10638 passed, 7 skipped)
offline smoke: wheel install --no-index installs networkx 3.7; health 200 available; RC job succeeded (complete, 17 edits); unset → 503 "AUTO_CANVAS_N2S_PYTHON is unset"
```

## PR review round 1 fixes (lead)

codex PR review on `dcb7424a`: no blocking finding. Opus fixed both items:

- **P2.** The package preflight now refuses Python 3.14.1, which the bundled
  networkx 3.7 wheel excludes (`Requires-Python: !=3.14.1,>=3.12`). The engine
  guide and the package README state the exclusion.
- **P3.** The README's health check now uses an authenticated fetch from the
  open canvas page. Opening the route directly in the browser returns 401.
  The admin menu remains the first check: it is shown to notebook admins too,
  as `header-account-menu.tsx` shows.

Rerun: format, docs and lint pass; the package tests pass (25); the package
builds.

Round 2 (`9b331587`), P2: the package now checks the networkx wheel against PyPI's published SHA-256 (`e3fd2c13…`) before including it. A wheel with the right name but wrong bytes now fails the build. Checked: a one-byte-appended wheel was refused; the package test covers the refusal (25 passed); the real build still succeeds.

Round 3 (`e618cc35`), P3: the package writes the exact bytes it hashed, so the wheel cannot be swapped between the check and the copy.

Round 4 (`a3811b5e`), P2: the networkx download runs `python -I`, which ignores PYTHONHOME, PYTHONPATH and the user site, as the preflight does. pip's PIP_* index settings still apply. Checked: the download succeeds with PYTHONHOME=/nonexistent and the digest matches.

Round 5 (`1d28845c`), P2: `-I` also disabled the user site, where pip may be installed. Switched to `-E`, which ignores only the caller's PYTHON* variables. Checked: the download succeeds with PYTHONHOME and PYTHONPATH broken, and the digest matches.
