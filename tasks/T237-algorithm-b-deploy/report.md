# T237 report — round 1

## Summary

The offline notebook package ships both Algorithm B workers, the vendored engine runtime, the bridge's Python helpers, and the networkx 3.7 wheel and licence. The server uses the packaged worker when present and resolves the workspace bridge in a checkout. Both deployments can use silicon-notebook's existing interpreter. When `AUTO_CANVAS_N2S_PYTHON` is unset, the health route returns 503 and the editor has Algorithm A available.

## Steps

| Step | Status | Notes |
| --- | --- | --- |
| 1 | done | Selected guarded, self-contained worker bundles in the existing checkout-relative layout. Measured the package size against the pre-change package. |
| 2 | done | Packaged both workers, the required engine and Python files, the pinned wheel, and the licences. Extended the archive checker to verify the runtime files and install both wheels. |
| 3 | done | Added packaged worker resolution before workspace resolution and retained the availability reasons. |
| 4 | done | Documented checkout setup, offline installation, the optional interpreter setting in both TOML examples, and the health check. |
| 5 | done | Updated the server spec and documented Python 3.12 or newer in the engine guide. |
| 6 | done | Added a package tree test and a server test for the packaged worker and configured interpreter. |

## Review findings addressed

Initial implementation round.

## Acceptance results

```text
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck
→ 0. Prettier passed, 74 Markdown files checked, lint reported 0 errors and 4567 warnings, and typecheck completed. Knip reported an unused @internal tag on sourceProject.

pnpm vitest run apps/server/src/netlist2schematic-jobs.test.ts scripts/package-notebook-canvas.test.mjs
→ 0. 2 files passed, 42 tests passed.

AUTO_CANVAS_TEST_DATABASE_URL=postgresql:///auto_canvas_test_3 pnpm test:local
→ First run exited 1. 931 files and 10638 tests passed, with 2 files and 7 tests skipped.
  Vitest reported one unhandled ChunkLoadError: RNL import, from editor-file-commands.test.ts:762.
pnpm vitest run apps/editor/src/features/editor-shell/editor-file-commands.test.ts
→ 0. 37 tests passed.
AUTO_CANVAS_TEST_DATABASE_URL=postgresql:///auto_canvas_test_3 pnpm test:local
→ 0 on rerun. 931 files and 10638 tests passed, with 2 files and 7 tests skipped.

pnpm build && pnpm build:notebook-editor && AUTO_CANVAS_PACKAGE_PYTHON=/private/tmp/T237-package-python/bin/python AUTO_CANVAS_PACKAGE_NETWORKX_WHEEL="$WHEEL" pnpm notebook:package
→ 0. package-notebook-canvas: output/notebook-canvas/auto-canvas-notebook-0.9.2-98426338-dirty (584 files, 77.4 MiB; bundle 33.3 MiB; 46 third-party packages) and output/notebook-canvas/auto-canvas-notebook-0.9.2-98426338-dirty.tar.gz (32.3 MiB)
  Archive SHA-256: c26fe5b761fd44297fc09e55a2974bab6167f59ef83f8c01f9d52b98a8e6dd99

AUTO_CANVAS_TEST_DATABASE_URL=postgresql:///auto_canvas_test_3 AUTO_CANVAS_PACKAGE_PYTHON=/private/tmp/T237-package-python/bin/python node scripts/package-notebook-canvas-check.mjs --tarball output/notebook-canvas/auto-canvas-notebook-0.9.2-98426338-dirty.tar.gz
→ 0. 25 of 25 checks ok, including package layout, the managed launcher with a stub notebook, Chrome, and both offline wheel imports.

PIP_NO_INDEX=1 PIP_FIND_LINKS="$WHEELHOUSE" node scripts/package-notebook-canvas.mjs --python /private/tmp/T237-package-python/bin/python --out /private/tmp/T237-repeat-package
→ 0. The pip download path sourced the same wheel from the local wheelhouse and produced a byte-for-byte identical tarball (cmp exited 0).
```

The build interpreter was a temporary Python 3.13.15 venv with setuptools 84.2.1. `WHEEL` pointed to the locally available `networkx-3.7-py3-none-any.whl`, and `WHEELHOUSE` pointed to its containing directory.

### Offline install and RC job

The smoke harness ran `/private/tmp/T237-behavior.sh "$PWD/output/notebook-canvas/auto-canvas-notebook-0.9.2-98426338-dirty.tar.gz" "$PWD"`. It ran the following commands with temporary paths and a disposable database, and dropped the database after both server starts.

```bash
tar -xzf "$archive" -C "$canvas" --strip-components=1
/opt/homebrew/bin/python3.13 -m venv "$scratch/venv"
python="$scratch/venv/bin/python"
PIP_CONFIG_FILE=/dev/null "$python" -m pip --isolated install --no-index --find-links "$canvas/wheels" "$canvas"/wheels/*.whl
"$python" -I -c 'import networkx; assert networkx.__version__ == "3.7"'
createdb -h 127.0.0.1 "$db"
cd "$canvas"
env -u AUTO_CANVAS_N2S_PYTHON AUTO_CANVAS_N2S_PYTHON="$python" \
  DATABASE_URL="postgresql://127.0.0.1/$db" HOST=127.0.0.1 PORT=4331 \
  AUTO_CANVAS_AUTH=local AUTO_CANVAS_BASE_PATH=/canvas AUTO_CANVAS_N2S_JOBS_ROOT="$scratch/jobs" \
  node apps/server/dist/cli.js
```

The harness used Node `fetch` to read health and submit `{ type: "plan", runId: 1, project, documentIds: [project.topDocumentId] }` to `/canvas/api/netlist2schematic/jobs`. It obtained `project` through `parseProject` on `packages/netlist2schematic-bridge/test/fixtures/native-rc-filters/project.icproj.json` and polled the job once per second. It stopped the server with SIGTERM, repeated the launch with `env -u AUTO_CANVAS_N2S_PYTHON` and no assignment for that variable, and checked health again.

```text
Successfully installed networkx-3.7 silicon-notebook-auto-canvas-0.4.0
Python 3.13.15 networkx 3.7
GET /canvas/api/netlist2schematic/health → 200 {"available":true,"running":0,"unfinished":0,"leaseSeconds":8,"totalSeconds":300,"layoutBudgetPolicy":"adaptive"}
POST /canvas/api/netlist2schematic/jobs → 202, status queued
GET /canvas/api/netlist2schematic/jobs/<id> → 200 {"status":"succeeded","stage":"verified","results":[{"documentId":"document-8ee94dca21eca1f0","resultKind":"complete","milliseconds":1402.21,"edits":17,"diagnostics":[]}]}
GET /canvas/api/netlist2schematic/health (unset) → 503 {"available":false,"reason":"AUTO_CANVAS_N2S_PYTHON is unset","running":0,"unfinished":0,"leaseSeconds":8,"totalSeconds":300,"layoutBudgetPolicy":"adaptive","error":"netlist2schematic-unavailable"}
```

## Investigation results

Selected option (a). `web-job.ts` starts a separate `apply-worker` process to take the native snapshot and apply the layout, so the package builds a guarded, self-contained bundle for each process. Their placement under `packages/netlist2schematic-bridge/dist/` preserves the bridge's existing `import.meta.url` paths to the apply worker, the Python helpers, and the vendored engine. The packaged web worker's filename distinguishes it from the compiled workspace worker. The Vite bundle guard passed for all three Node entries. The engine payload uses the vendor manifest and includes the Python and JSON files staged by the bridge, the symbol geometry and the fallback component definitions. An independent file listing found all 283 eligible Python sources, JSON files and fallback definitions.

| Size | Before | After | Increase |
| --- | ---: | ---: | ---: |
| Unpacked files | 69,828,668 bytes | 81,119,306 bytes | 11,290,638 bytes (10.8 MiB) |
| Gzip archive | 30,063,613 bytes | 33,830,901 bytes | 3,767,288 bytes (3.6 MiB) |

## Deviations and open questions

The RC job ran through the packaged CLI in local auth mode on test lane 3, as allowed by the plan. The package build used a local networkx wheel through `AUTO_CANVAS_PACKAGE_NETWORKX_WHEEL`.
