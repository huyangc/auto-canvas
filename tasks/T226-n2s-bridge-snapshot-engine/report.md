# T226 report — round 2

## Summary

Fixed all five review findings. The bridge rejects fallback aliases that would merge distinct native nets, preserves Python float types through staged geometry calculations, resolves relative Python paths from the caller's directory, falls back to killing the direct child on Windows, and rejects timeouts above Node's limit before launching a process.

## Steps

| Step | Status | Notes |
| --- | --- | --- |
| 1 | done | Reused the round 1 workspace package and build wiring. |
| 2 | done | Reused the serializer's JSON number classification and explicit float representation for geometry. |
| 3 | done | Reused the Document snapshot and public `classifyNets` export from `@icm/auto-layout`. |
| 4 | done | Added a final alias uniqueness check before recording each native net. |
| 5 | done | Preserved Python number types through corner arithmetic, orientation, extrema and extent calculation. The staged JSON and its digest use the same values. |
| 6 | done | Fixed relative interpreter resolution, Windows termination fallback and timeout validation. |
| 7 | done | Compared the exporter with upstream `c7cdc221`. Both copies have SHA-256 `a954182a556ec83e758f4a49c4c59c7e7a0f10672ae0bac90a3e7b71bfa18b36`. No lines changed. |
| 8 | done | Verified the existing CLI against the RC fixture and all 20 gallery Projects. |
| 9 | done | Added a fractional resistor view box to the formal-port fixture. Regenerated with the Python adapter and verified byte-for-byte regeneration of all 24 fixture files. |
| 10 | done | Added four regression tests for the colliding alias, relative interpreter and timer limits. Both real-engine slow tests passed. |
| 11 | done | Reran the RC and gallery investigation against the pinned Python oracle. |

## Review findings addressed

| Finding | Fix and verification |
| --- | --- |
| 1. Duplicate fallback alias | The compiler checks the selected alias again after resolving a repeated hint. The RC regression Project gives an earlier net a hint equal to a later net's digest alias. Planning rejects it with `Distinct native nets cannot share a layout alias` before staging. This intentionally diverges from upstream. |
| 2. Integral geometry derived from floats | Typed numbers retain Python's float representation through arithmetic, transforms and extrema. The formal-port fixture has a resistor with `x = -0.5` and `width = 25`. Its staged extent is serialized as `25.0`. All staged geometry goldens are compared as bytes and the fractional case also checks the oracle's `geometry_sha256`. |
| 3. Relative interpreter | Path-like values resolve before either Python stage changes its working directory. Bare interpreter names still use PATH. The regression test observes output and the exit code from a relative executable. |
| 4. Windows termination | The runner invokes `%SystemRoot%\System32\taskkill.exe` with a bounded wait. A missing executable, execution error or nonzero status falls back to `child.kill("SIGKILL")`. A stopped child retains exit status 124 or 130. The Windows branch was inspected on macOS. |
| 5. Timer overflow | The runner rejects a process timeout above 2,147,483,647 ms before opening a log or spawning. The planner applies the limit to the engine budget plus its ten-second process margin before creating output. Separate tests cover both boundaries. |

## Acceptance results

Ran from the task worktree with pnpm 11.16.0. Engine checks used the Python 3.14.6 interpreter from the review, with networkx 3.7.

```text
pnpm --filter @icm/netlist2schematic-bridge build → 0
pnpm vitest run packages/netlist2schematic-bridge → 0 (16 tests passed)
AUTO_CANVAS_N2S_PYTHON=<review venv> pnpm vitest run packages/netlist2schematic-bridge/test/plan.slow.test.ts → 1 (No test files found)
AUTO_CANVAS_N2S_PYTHON=<review venv> pnpm vitest run --mode slow --project slow packages/netlist2schematic-bridge/test/plan.slow.test.ts → 0 (2 tests passed)
AUTO_CANVAS_N2S_PYTHON=<review venv> pnpm n2s:plan --input packages/netlist2schematic-bridge/test/fixtures/native-rc-filters/project.icproj.json --out-dir tmp/t226-rc --iterations 2000 → 0 (validation.valid=true)
pnpm engines:vendor:check → 0 (593 files verified at e19aad88dd342afddd5ed95529fadfbb92878389)
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck → 0 (0 lint errors)
pnpm test:local → 0 (10,508 passed, 7 skipped, 61.06 s)
```

The literal slow command excludes the requested file under the default Vitest configuration. Round 2 review specifies the passing slow-project invocation. The full test suite used a temporary loopback PostgreSQL 16 database, which was stopped and removed after the run.

The RC input had SHA-256 `be1888da96a96d85a7b9d97ef64fba9abfe3e2380cb4d7028f48934318de6104` before and after the CLI run. The occupied-directory test verified that the sentinel and source bytes were preserved. The real-engine abort test observed the worker group disappear within a second. A separate `pgrep -f '[/]run_flow.py'` returned 1 with no matching processes. `git status --short -- engines/` returned no entries.

## Investigation results

Used the same 20 staged gallery Projects as round 1, ten per size group. The CLI read each project's top Document directly and ran with 2,000 iterations, seed 20261029 and a 720-second engine budget. Wall times include building and starting the CLI. The RC time comes from a second run with those settings. The two RC runs agreed on the layout and metrics and differed in engine timing fields.

Compiled the TypeScript snapshots with `c7cdc221`'s Python adapter. For successful compilations, staged the Python profile and compared netlist and geometry bytes, then exported the same placement with the original Python exporter. Definitions and stage reports were also byte-identical for all eight successful cases. Both implementations refused the other thirteen cases before staging with identical messages.

| Case | Gallery size | Wall (s) | CLI outcome or exact refusal | Netlist / geometry | Wire plan |
| --- | --- | ---: | --- | --- | --- |
| `native-rc-filters` | RC fixture | 1.85 | Valid | Identical / identical | Identical |
| `23wahmw6b2` | 5-10 | 1.94 | `Multiple Base Nets in one Logical Net need explicit consolidation; input left unchanged` | Refused before staging | — |
| `296p9s5vn2` | 5-10 | 2.79 | Valid | Identical / identical | Identical |
| `29hn4q6qbk` | 5-10 | 1.92 | `Multiple Base Nets in one Logical Net need explicit consolidation; input left unchanged` | Refused before staging | — |
| `2adejzy693` | 5-10 | 1.69 | `Multiple Base Nets in one Logical Net need explicit consolidation; input left unchanged` | Refused before staging | — |
| `2b6xxwhh59` | 5-10 | 4.13 | Valid | Identical / identical | Identical |
| `2bgg3pxz64` | 5-10 | 2.33 | `Multiple Base Nets in one Logical Net need explicit consolidation; input left unchanged` | Refused before staging | — |
| `2bqpr5kx5c` | 5-10 | 5.16 | Valid | Identical / identical | Identical |
| `2effzpvkdq` | 5-10 | 3.10 | Valid | Identical / identical | Identical |
| `2fth4gkqvw` | 5-10 | 2.77 | Valid | Identical / identical | Identical |
| `2gyc7hhwm4` | 5-10 | 2.88 | Valid | Identical / identical | Identical |
| `2rmm2vb45f` | 11-20 | 1.54 | `Unsupported native device class: None` | Refused before staging | — |
| `4as9q55bq4` | 11-20 | 1.54 | `Unsupported native instance binding: CH1` | Refused before staging | — |
| `5jvc96bjrx` | 11-20 | 1.64 | `Multiple Base Nets in one Logical Net need explicit consolidation; input left unchanged` | Refused before staging | — |
| `am2bbdtcq2` | 11-20 | 6.78 | Valid | Identical / identical | Identical |
| `bsvsx7bmns` | 11-20 | 1.52 | `Multiple Base Nets in one Logical Net need explicit consolidation; input left unchanged` | Refused before staging | — |
| `dxeky39qvp` | 11-20 | 1.52 | `Multiple Base Nets in one Logical Net need explicit consolidation; input left unchanged` | Refused before staging | — |
| `f7r5apxvfx` | 11-20 | 1.82 | `Multiple Base Nets in one Logical Net need explicit consolidation; input left unchanged` | Refused before staging | — |
| `j528438392` | 11-20 | 2.17 | `Multiple Base Nets in one Logical Net need explicit consolidation; input left unchanged` | Refused before staging | — |
| `m7jcwrpkex` | 11-20 | 1.65 | `Unsupported native device class: None` | Refused before staging | — |
| `mcbrza282w` | 11-20 | 1.97 | `Multiple Base Nets in one Logical Net need explicit consolidation; input left unchanged` | Refused before staging | — |

All runs that reached the engine verified successfully. The RC plan contained three components, two signal routes and two power records, with wirelength 246, two bends and zero crossings.

## Deviations and open questions

- Geometry fixture files use `symbol-geometry.json.golden` to keep the Python output verbatim through the repository formatting check. Staging still writes `symbol-geometry.json`.
- The bridge's fallback alias refusal is a deliberate difference from the upstream compiler. The RC fixture still uses the existing importer, and the OTA fixture remains based on the available `sky130-ota-5t-gain40-pm60-noise50uv-pvt` SPICE netlist.
- The engine still receives `PYTHONHASHSEED=0` and runs in its existing budget worker mode within the bridge-owned process group.
- Windows termination could not be exercised on this macOS worktree.
