# T226 report — round 1

## Summary

Implemented the TypeScript bridge from a selected Project Document to the independently verified Netlist2schematic wire plan. The RC fixture and seven of twenty gallery drawings produced valid plans. The upstream Python adapter matched all eight successful cases byte for byte and returned the same messages for the thirteen refusals.

## Steps

| Step | Status | Notes |
| --- | --- | --- |
| 1 | done | Added the workspace package, TypeScript path and lockfile importer. The offline install used the existing pnpm store. |
| 2 | done | Implemented CPython-compatible JSON serialization, compact digests and default-spaced stable IDs. Tests include non-BMP key order, escaping, integral floats, negative zero, exponents and numeric-string keys. |
| 3 | done | The snapshot uses the project symbol resolver, native endpoint geometry, committed logical nets and the public package export of `classifyNets` from `@icm/auto-layout`. |
| 4 | done | Ported the native rejection rules, net naming, formal ports and markers, device and model statements, geometry and pose transforms. |
| 5 | done | Each run stages fresh source copies, definitions, geometry, netlist and source hashes. |
| 6 | done | Added bounded execution, file and in-memory inputs, Document/cell selection, per-stage logs, adapter reports and integrity checks. |
| 7 | done | Copied `python/engine_export.py` from upstream commit `c7cdc221`. Changed lines: none. The upstream file and bridge copy both have SHA-256 `a954182a556ec83e758f4a49c4c59c7e7a0f10672ae0bac90a3e7b71bfa18b36`. |
| 8 | done | Added `pnpm n2s:plan`, its CLI options and the README entries. |
| 9 | done | Generated six fixture Projects using the editor import bundle and the pinned Python oracle. Five compile and stage. The constrained RC fixture records the Python refusal in `profile.json`. Regenerating the fixtures reproduced all 23 files byte for byte. |
| 10 | done | Added parity, serializer and process-group tests. Two opt-in tests cover actual engine verification and cancellation. |
| 11 | done | Ran the CLI and compared against the upstream compiler, stager and exporter for every case below. |

## Review findings addressed

The round 1 review supplied the upstream checkout, interpreter and corpus. It listed no must-fix findings.

## Acceptance results

Commands ran from the task worktree with pnpm 11.16.0. Engine checks used Python 3.14.6 with networkx 3.7 from the interpreter in `review.md`.

```text
pnpm --filter @icm/netlist2schematic-bridge build → 0
pnpm vitest run packages/netlist2schematic-bridge → 0 (3 files, 12 tests passed)
AUTO_CANVAS_N2S_PYTHON=<supplied interpreter> pnpm vitest run packages/netlist2schematic-bridge/test/plan.slow.test.ts → 1 (No test files found)
AUTO_CANVAS_N2S_PYTHON=<supplied interpreter> pnpm vitest run --mode slow --project slow packages/netlist2schematic-bridge/test/plan.slow.test.ts → 0 (both tests passed)
AUTO_CANVAS_N2S_PYTHON=<supplied interpreter> pnpm n2s:plan --input packages/netlist2schematic-bridge/test/fixtures/native-rc-filters/project.icproj.json --out-dir tmp/t226-rc --iterations 2000 → 0 (validation.valid=true, candidate 2, normal routing)
pnpm engines:vendor:check → 0 (593 files at e19aad88dd342afddd5ed95529fadfbb92878389)
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck → 0 (0 lint errors, no bridge warnings)
pnpm test:local in the default sandbox → 1 (loopback/database access denied, including connect EPERM)
pnpm test:local with a fresh loopback PostgreSQL 16 test database → 0 (10,492 passed, 7 skipped, 63.12 s)
```

The full-suite rerun used a password-protected temporary database on a dedicated port. The runner stopped PostgreSQL and removed the cluster after the tests.

- The RC input SHA-256 before and after was `be1888da96a96d85a7b9d97ef64fba9abfe3e2380cb4d7028f48934318de6104`. The suite also verified that an occupied output directory retained its original contents and that a destination containing the input was refused.
- The process tests checked both the child and grandchild PIDs after timeout and cancellation. The real-engine slow test checked that the cancelled worker group had disappeared within one second. A separate `pgrep -f '[/]run_flow.py'` returned 1 with no matches.
- Independent scratch runs changed the source Project and a copied Python source during execution. Both runs refused the result and wrote failed reports. Another scratch run passed a parsed Project and bytes in memory, selected its cell by a case-insensitive name, and returned a valid wire plan.
- `git status --short engines/netlist2schematic` was empty. The only change under `engines/` is the planned bridge usage paragraph in `engines/README.md`.

## Investigation results

Used the gallery Projects directly. For each size group, copied the first ten filenames in lexicographic order under `tmp/gallery/`. Each run used the top Document, 2,000 iterations, seed 20261029 and a 720-second engine budget. Wall times include the pnpm build and CLI startup. Up to three gallery runs overlapped.

For each snapshot, used the extracted `c7cdc221` adapter's `compile_snapshot`. On success, ran its `stage_engine` in a separate directory, compared `layout-input.cir` and `symbol-geometry.json`, and re-exported the same saved placement with its original `engine_export.py` and the Python-compiled profile. The table compares bytes. The definition files and `engine-snapshot.json` also matched for every successful case. Every refusal occurred before staging, with identical Python and TypeScript messages.

| Case | Gallery size | Wall (s) | CLI outcome or exact refusal | Netlist / geometry | Wire plan |
| --- | --- | ---: | --- | --- | --- |
| `native-rc-filters` | RC fixture | 2.58 | Valid | Identical / identical | Identical |
| `23wahmw6b2` | 5-10 | 2.41 | `Multiple Base Nets in one Logical Net need explicit consolidation; input left unchanged` | Refused before staging | — |
| `296p9s5vn2` | 5-10 | 3.13 | Valid | Identical / identical | Identical |
| `29hn4q6qbk` | 5-10 | 2.20 | `Multiple Base Nets in one Logical Net need explicit consolidation; input left unchanged` | Refused before staging | — |
| `2adejzy693` | 5-10 | 2.26 | `Multiple Base Nets in one Logical Net need explicit consolidation; input left unchanged` | Refused before staging | — |
| `2b6xxwhh59` | 5-10 | 4.43 | Valid | Identical / identical | Identical |
| `2bgg3pxz64` | 5-10 | 2.24 | `Multiple Base Nets in one Logical Net need explicit consolidation; input left unchanged` | Refused before staging | — |
| `2bqpr5kx5c` | 5-10 | 5.11 | Valid | Identical / identical | Identical |
| `2effzpvkdq` | 5-10 | 3.28 | Valid | Identical / identical | Identical |
| `2fth4gkqvw` | 5-10 | 3.30 | Valid | Identical / identical | Identical |
| `2gyc7hhwm4` | 5-10 | 2.96 | Valid | Identical / identical | Identical |
| `2rmm2vb45f` | 11-20 | 2.49 | `Unsupported native device class: None` | Refused before staging | — |
| `4as9q55bq4` | 11-20 | 2.46 | `Unsupported native instance binding: CH1` | Refused before staging | — |
| `5jvc96bjrx` | 11-20 | 2.48 | `Multiple Base Nets in one Logical Net need explicit consolidation; input left unchanged` | Refused before staging | — |
| `am2bbdtcq2` | 11-20 | 9.33 | Valid | Identical / identical | Identical |
| `bsvsx7bmns` | 11-20 | 2.48 | `Multiple Base Nets in one Logical Net need explicit consolidation; input left unchanged` | Refused before staging | — |
| `dxeky39qvp` | 11-20 | 2.49 | `Multiple Base Nets in one Logical Net need explicit consolidation; input left unchanged` | Refused before staging | — |
| `f7r5apxvfx` | 11-20 | 2.34 | `Multiple Base Nets in one Logical Net need explicit consolidation; input left unchanged` | Refused before staging | — |
| `j528438392` | 11-20 | 2.32 | `Multiple Base Nets in one Logical Net need explicit consolidation; input left unchanged` | Refused before staging | — |
| `m7jcwrpkex` | 11-20 | 2.38 | `Unsupported native device class: None` | Refused before staging | — |
| `mcbrza282w` | 11-20 | 2.41 | `Multiple Base Nets in one Logical Net need explicit consolidation; input left unchanged` | Refused before staging | — |

The RC plan contains three components, two signal routes and two power records. The engine reported wirelength 246, two bends, zero crossings and zero body penalties. All eight runs reaching the engine completed verification.

## Deviations and open questions

- The repository's default Vitest projects exclude every `*.slow.test.ts`. The literal slow-test acceptance command therefore exits 1. The documented slow project collected and passed both tests.
- `netlists/native-ota` has a saved Project and simulation files. Used the nearest available OTA SPICE netlist, `netlists/sky130-ota-5t-gain40-pm60-noise50uv-pvt/circuit.spi`, for the imported six-transistor fixture.
- Python processes run with `PYTHONHASHSEED=0` for deterministic member ordering. The bridge sets the engine's existing `NETLIST2SCHEMATIC_BUDGET_WORKER=1` on the flow invocation so the worker stays in the bridge-owned process group. The engine receives its ordinary time budget and the bridge enforces the planned ten-second process margin.
- The TypeScript snapshot executes in process. Its report step records an empty command array. File runs record the resolved input path, in-memory runs use `<memory>`, and golden fixtures use repository-relative paths so that a checkout can reproduce them.
