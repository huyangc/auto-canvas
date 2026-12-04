# T226 — Netlist2schematic bridge, part 1: Document to engine wire plan (TypeScript)

- Branch: `task/T226-n2s-bridge-snapshot-engine`
- Base: `task/T225-vendor-netlist2schematic` at `354aa7cf` (stacked; PR base is that branch until T225 merges, then `main`)
- Checkout: task-created worktree `.claude/worktrees/T226-n2s-bridge`
- Status: approved
- Plan review: self-checked against the code; no codex plan review requested

## Goal

Run the vendored Netlist2schematic engine (T225, `engines/netlist2schematic/`)
on one Document of an auto-canvas Project from TypeScript, and get back the
engine's verified **wire plan**: every device's position, rotation and mirror,
its pins' world coordinates and escapes, the signal routes and the power
marker records. The owner chose to **rewrite in TypeScript** the bridge that
upstream already has in Python on branch `adapt/auto-canvas-huyangc`
(`c7cdc221`, `integrations/auto_canvas_huyangc/`). This task covers the input
half of its "complete" mode: snapshot → engine input → unchanged `run_flow.py`
→ wire plan. Turning the wire plan into `SchematicEdit`s and applying them is
T227. The TS rewrite must give **the same engine input as the Python adapter**
on the same Document; parity fixtures prove it.

Series (each its own task and PR, stacked):

| Task | Content |
| --- | --- |
| T226 (this) | snapshot, netlist/geometry profile, engine staging and run, wire-plan export; `complete` mode |
| T227 | wire plan → typed edits (`native_plan.py`, `supply_glyphs.py`), apply and verify (`native.mjs apply`, marker seats, visible routing/supplies), CLI writes an editable `.icproj.json` + SVG |
| T228 | `editable` mode: 300 s schedule over candidates 2/3, safe drafts (`engine_runner.py`, `candidate_schedule.py`, `drafts.py`, `editable_adapter.py`) |
| T229 | web entry: server job API + Auto Layout engine switch |
| T230+ | compare engines on the corpus, merge |

## Context

Upstream adapter (read with `git -C /Users/huzhifeng/workspace/Netlist2schematic show c7cdc221:integrations/auto_canvas_huyangc/<file>`):

- `cli.py:run` (complete mode) is the pipeline this task ports:
  `native.mjs snapshot` → `profile.compile_snapshot` → `profile.stage_engine`
  → `run_flow.py <stage>/layout-input.cir --out-dir <out> --iterations
  --seed --time-seconds --formal-output off` → `engine_export.py` reads
  `<out>/layout-input-placement.json` and writes the wire plan. Budgets:
  engine `--engine-seconds` default 720 (+10 s process margin), export 30 s.
  Defaults `--iterations 20000`, `--seed 20261029`.
- `native.mjs` snapshot (lines ~55–100): resolver
  `createProjectSymbolResolver(project, builtInSymbols)`; for each instance,
  `symbolSnapshot` places it at the origin unrotated and lists the drawn pins
  (`drawnPinNames`) that `isVisibleEndpoint`, with `contactPoint` as `at`,
  `gridLanding` as `landing` and the outward vector as a compass direction;
  plus `builtInSubcircuit` (`subcircuitDescriptor`) when the definition has a
  built-in subcircuit interface. Also `markerSymbols` for `ground` and
  `vdd-port`, `logicalNets` = `resolveCommittedDocumentLogicalNets(document).groups`,
  `netRoles` = `classifyNets(document, resolver).byNet`,
  `nativeModelVersion` = `CURRENT_MODEL_SCHEMA_VERSION`, and `source`
  `{path, sha256}` of the input file.
- `profile.py` (300 lines): `compile_snapshot` refuses constraints,
  inductor couplings, conflicting or multi-base logical nets, bus members,
  off-grid contacts (`at != landing`), unsupported device classes; maps nets
  to engine aliases (supply vocabularies `POSITIVE_ALIASES`, `LOW_ALIASES`,
  `vee`, `0`, else a hint or `n_<digest[:12]>`); maps devices to SPICE lines
  (`M` nmos/pmos with bulk, `Q`, `D`, `R/C/L/V/I`, `E` opamp/VCVS) with
  layout-only `.model` names; collects power markers and formal ports;
  builds canonical symbol definitions from the real native geometry.
  `stage_engine` copies the engine's `netlist2schematic/**.py|json` and root
  `*.py` into a fresh folder, rewrites `symbol-geometry.json` and
  `analog-canvas-main/packages/components/definitions/*.json` from those
  definitions (`canonical_geometry`), writes `layout-input.cir` and
  `engine-snapshot.json` (source hashes).
- `engine_export.py` (95 lines) is Python that calls engine internals
  (`load_placement`, `saved_routing_options`, `validate_final_routes`,
  `build_scene`, `symbol_definition`); it must stay Python. Port it unchanged
  except for imports/paths.
- `runtime.py:run_bounded`: new session/process group, `SIGKILL` the group on
  timeout or cancel, exit codes 124/130.
- Hashing that ids depend on: `digest(v)` = sha256 of
  `json.dumps(v, sort_keys=True, separators=(',',':'))` (Python defaults:
  `ensure_ascii=True`, so non-ASCII is `\uXXXX`; tuples are lists). The TS
  port needs a `pythonJsonDumps` that reproduces this byte for byte; it is
  the main parity trap.

auto-canvas (this repository; the adapter was written against it):

- APIs exist on `main` (verified): `parseProject`
  (`packages/project-protocol/src/load.ts`), `createProjectSymbolResolver`,
  `drawnPinNames` (`packages/symbols/src/resolver.ts`), `builtInSymbols`
  (`builtins.ts`), `isVisibleEndpoint`, `resolveEndpointConnection`
  (`packages/derived/src/endpoint.ts`), `resolveCommittedDocumentLogicalNets`
  (`logical-net.ts`), `CURRENT_MODEL_SCHEMA_VERSION`
  (`packages/model/src/schema/common.ts`), `subcircuitDescriptor`,
  `hasBuiltInSubcircuitInterface` (`packages/devices/src/registry.ts`),
  `classifyNets` (`packages/auto-layout/src/net-roles.ts`, not exported from
  the package index; `scripts/netlist-input.mjs:35` imports
  `packages/auto-layout/dist/net-roles.js` directly).
- Package conventions: `packages/agent-routing/{package.json,tsconfig.json}`
  (exports `development` → `src/index.ts`, `default` → `dist/index.js`,
  `build: tsc -p tsconfig.json`); `tsconfig.check.json` lists each package
  under `paths`; `knip.config.js` covers `packages/*`; scripts import
  `../packages/<name>/dist/*.js`.
- The editor's SPICE import as a Node module:
  `scripts/lib/import-display-bundle.mjs` (`bundleImportDisplay`, used by
  `scripts/netlist-input.mjs`). Use it to build fixture Projects from
  `netlists/*/circuit.spi`; do not reimplement import.
- Corpus for the wider local check: `/Users/huzhifeng/workspace/auto-canvas-cases/library/gallery`
  (`catalog.json`, `by-size/{0-4,5-10,11-20,21-plus}`). Stage what the
  check needs into the worktree's ignored `tmp/` first.
- Python for the engine: `$AUTO_CANVAS_N2S_PYTHON` (T225), else `python3`.

## Scope

Owned paths:

- `packages/netlist2schematic-bridge/**` (new package `@icm/netlist2schematic-bridge`):
  `src/` TS, `python/engine_export.py`, `test/`, `test/fixtures/`
- `packages/auto-layout/src/index.ts` (export `classifyNets` only, if the
  package import is used instead of a deep `dist` path; pick one and say which)
- `scripts/netlist2schematic-plan.mjs` (CLI) and
  `scripts/netlist2schematic-parity.mjs` (golden generator)
- `package.json` (scripts), `pnpm-lock.yaml` (workspace importer only, via
  `pnpm install --offline`), `tsconfig.check.json`, `knip.config.js` if needed
- `engines/README.md` (one paragraph on the bridge), `README.md` package list line
- `tasks/T226-n2s-bridge-snapshot-engine/report.md`

Out of scope:

- Anything under `engines/netlist2schematic/` (vendored, byte-locked).
- Editing a Document, `SchematicEdit`s, SVG output (T227); editable mode (T228);
  server, editor, worker (T229).
- Changing the engine's options or defaults; the bridge passes them through.

## Steps

1. Package skeleton `packages/netlist2schematic-bridge` modeled on
   `packages/agent-routing`; dependencies on the `@icm/*` packages it
   imports. `pnpm install --frozen-lockfile=false --offline` to register it
   (lockfile change limited to the new importer). Add the `paths` entry.
2. `src/python-json.ts`: `pythonJsonDumps(value, {sortKeys, separators})`
   matching CPython's `json.dumps` (ensure_ascii escaping, key sort by code
   point, integer vs float rendering for the values that occur: integers,
   strings, booleans, null, arrays, objects). `digest`, `stableId` on top.
   Unit-test against strings produced by CPython (commit the expected
   strings; include non-ASCII, nested, `1.0` vs `1`).
3. `src/snapshot.ts`: `snapshotDocument(project, documentId, sourceBytes)` →
   the same JSON object `native.mjs snapshot` writes (field names and
   shapes identical, so the Python adapter can read it in step 7).
4. `src/profile.ts`: `compileSnapshot(snapshot)` — a line-by-line port of
   `compile_snapshot` with the same refusals (same messages), same alias
   rules, same SPICE text, same `definitions`. `canonicalGeometry` and
   `transform` likewise.
5. `src/stage.ts`: `stageEngine(engineRoot, folder, profile)` — port of
   `stage_engine` (folder must be new; copies only `.py`/`.json` under
   `netlist2schematic/` plus root `*.py`, skipping `__pycache__`; regenerated
   `symbol-geometry.json` and definitions; `engine-snapshot.json` with source
   SHA-256s). JSON written like Python's `json.dumps(..., ensure_ascii=False,
   indent=2)` + `\n` (the engine hashes and reads these files).
6. `src/run.ts`: `runBounded(command, {seconds, signal, cwd, logFile})`
   (detached process group, kill the group on timeout/abort, 124/130 like
   `runtime.py`); `planDocument({projectPath | project+bytes, documentId |
   cell, engineRoot, outDir, python, engineSeconds, iterations, seed})` runs
   the `cli.py:run` complete-mode stages up to and including the wire plan:
   snapshot → profile → stage → `run_flow.py … --formal-output off` →
   `python/engine_export.py`. Python runs with `-X utf8 -B` and
   `PYTHONHASHSEED=0`: T225 found that without a fixed hash seed the engine
   lists some branch-row members in a different order between runs, and the
   bridge must be reproducible (the adapter did not set it; note this as an
   intended difference). After the run, re-hash the staged sources and
   refuse if they changed; refuse if the input file changed. Writes
   `private/native-snapshot.json`, `private/adapter-profile.json`,
   `private/engine/`, `engine-result/`, `private/engine-wire-plan.json`,
   `logs/<stage>.log`, `adapter-report.json` (same fields as `cli.py` up to
   this point). Output directory must be empty and not contain the input.
7. `python/engine_export.py`: copy of upstream `engine_export.py`
   (c7cdc221) with only the changes needed to run from this path; list each
   changed line in the report.
8. `scripts/netlist2schematic-plan.mjs`: CLI over `planDocument`
   (`--input <.icproj.json> --out-dir <empty dir> [--cell|--document-id]
   [--engine-seconds 720] [--iterations 20000] [--seed 20261029]`);
   `package.json`: `"n2s:plan": "pnpm --filter @icm/netlist2schematic-bridge... build && node scripts/netlist2schematic-plan.mjs"`.
9. Parity fixtures. `scripts/netlist2schematic-parity.mjs --adapter <dir>`:
   for each fixture Project, write the TS snapshot, run the **Python**
   adapter's `compile_snapshot` and `canonical_geometry` (load
   `profile.py` from `<dir>`, an extract of `c7cdc221:integrations/` made with
   `git archive` into the worktree's ignored `tmp/`) and save
   `test/fixtures/<case>/{project.icproj.json,snapshot.json,profile.json,symbol-geometry.json}`.
   Cases: Projects imported from `netlists/native-rc-filters`,
   `native-common-source`, `native-rlc-filter`, `native-ota` (or the nearest
   `.spi` that imports) with `bundleImportDisplay`, plus one with a formal
   port and one the adapter refuses (expect the same message). Vitest
   (`test/parity.test.ts`) asserts the TS profile and staged geometry equal
   the Python goldens exactly, and `snapshot.json` equals `snapshotDocument`.
10. `test/run.test.ts`: `runBounded` kills a sleeping child group on timeout
    and on abort. The full engine run is not in the default vitest run
    (minutes, Python); put it in `test/plan.slow.test.ts` (slow tests are
    excluded from CI per `vitest.config.ts`), skipped when no Python with
    `networkx` is found.
11. Investigate and report: run `pnpm n2s:plan` on the RC filter fixture and
    on 20 gallery drawings from `by-size/5-10` and `11-20` (stage them under
    `tmp/`; import each drawing's netlist the way `scripts/netlist-input.mjs`
    does, or use the drawing Project directly — say which). Report per case:
    refused (message), engine failed, wire plan valid; wall time; and for
    each case whether the Python adapter's `compile_snapshot` and
    `stage_engine` (from the `tmp/` extract, fed the TS `snapshot.json`;
    its `native.mjs` path needs a networked runtime bootstrap and is not
    used) produce the **same** `layout-input.cir` and
    `symbol-geometry.json`, and for valid cases whether its
    `engine_export.py` run on the same placement gives the same wire plan.
    Differences are findings, not things to fix in the engine.

## Acceptance

Run from the worktree root; all must pass.

```bash
pnpm --filter @icm/netlist2schematic-bridge build                        # expected: 0
pnpm vitest run packages/netlist2schematic-bridge                         # expected: pass (parity, python-json, run)
AUTO_CANVAS_N2S_PYTHON=<venv> pnpm vitest run packages/netlist2schematic-bridge/test/plan.slow.test.ts   # expected: pass
AUTO_CANVAS_N2S_PYTHON=<venv> pnpm n2s:plan --input packages/netlist2schematic-bridge/test/fixtures/native-rc-filters/project.icproj.json --out-dir tmp/t226-rc --iterations 2000   # expected: exit 0, tmp/t226-rc/private/engine-wire-plan.json with validation.valid true
pnpm engines:vendor:check                                                  # expected: OK (engine untouched)
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck   # expected: 0
pnpm test:local                                                            # expected: 0
```

Behavioral checks:

- The input `.icproj.json` is byte-identical after a run; a run into a
  non-empty directory refuses before doing anything.
- Aborting `planDocument` (AbortSignal) ends the Python process group within
  a second; no orphan `python` remains (`pgrep -f run_flow.py`).
- `git status` shows nothing under `engines/` after a run.

## Notes for the implementer

- Rewrite, do not transliterate blindly: idiomatic TS with types for the
  snapshot, profile and wire-plan shapes, but **behavior and output bytes
  must equal the Python adapter**. Where Python semantics are subtle
  (`sorted` on tuples, dict insertion order, `str.casefold`, regex
  `fullmatch`, `json.dumps` spacing), match them and add a test.
- Keep the shapes the T227 plan builder will consume (`components`,
  `net_names`, `markers`, `ports`, `definitions`; wire plan `components`,
  `routes`, `power`, `metrics`, `validation`) with the Python key names.
- Do not add the engine's tests or upstream adapter files to the repository;
  `tmp/` extracts are for goldens and comparisons only. The goldens are
  committed; the generator script documents how to regenerate them.
- No network in the sandbox: Python with `networkx` is supplied by the lead
  via `AUTO_CANVAS_N2S_PYTHON`.
