# T229 report — round 1

## Summary

The complete-mode bridge converts a verified wire plan to native schematic edits, applies them to the selected Document, and publishes the editable project and SVG after verification. All five supported fixture projects match the upstream plan, project and SVG bytes. Their validation reports match after excluding the absolute output path.

Work took place on `task/T229-n2s-bridge-apply` in the designated T226 worktree. HEAD is the dispatch commit `305a9846`, with `503b6788` as the implementation baseline.

## Steps

| Step | Status | Notes |
| --- | --- | --- |
| 1 | done | Ported component placement, same-net route splitting, formal port seating, supply glyphs and stable IDs. Saved Python wire plans retain integral-float spelling through `parseWirePlan`. |
| 2 | done | Added the in-memory apply API and the marker-seat, electrical, roundtrip, pin, routing and supply checks. Electrical inequivalence carries the upstream diagnostic in the error cause. |
| 3 | done | Added `layoutDocument` to the existing planning pipeline. The supervisor bounds native apply to 60 seconds, verifies the source hashes, and publishes the validated files. |
| 4 | done | Added `pnpm n2s:layout` with the existing planning flags and the seven requested JSON summary fields. Updated the bridge documentation. |
| 5 | done | Added 25 fixture files across five cases. Tests cover oracle bytes, refusal boundaries, marker seat repair and rollback, supply artwork, conductor topology, and the complete RC pipeline. |
| 6 | done | Compared both implementations on all seven gallery wire plans and the supported Sky130 OTA fixture. Results appear below. |

## Review findings addressed

The dispatch review lists no must-fix findings for round 1.

## Acceptance results

The engine commands below used `AUTO_CANVAS_N2S_PYTHON=/private/tmp/claude-501/s/931121252636/scratchpad/n2s/.venv/bin/python`. The full local suite used an isolated PostgreSQL 16 cluster on loopback.

```text
pnpm install --frozen-lockfile --offline → 0, all 22 workspace projects up to date
pnpm --filter @icm/netlist2schematic-bridge... build → 0, 12 packages built
pnpm vitest run packages/netlist2schematic-bridge → 0, 8 files and 55 tests passed
pnpm vitest run --mode slow --project slow packages/netlist2schematic-bridge/test/plan.slow.test.ts → 0, all 3 tests passed
rm -rf tmp/t229-rc && pnpm n2s:layout --input packages/netlist2schematic-bridge/test/fixtures/native-rc-filters/project.icproj.json --out-dir tmp/t229-rc --iterations 2000 → 0, valid, candidate 2, normal, 1.452042 s
node scripts/netlist2schematic-parity.mjs --adapter tmp/lead-adapter/integrations/auto_canvas_huyangc && git status --short packages/netlist2schematic-bridge/test/fixtures → 0, 25 new fixture files awaiting commit
shasum -a 256 -c tmp/t229-fixtures-before.sha → 0, all 49 fixture files byte-identical before and after regeneration
pnpm engines:vendor:check → 0, 593 files OK at e19aad88dd342afddd5ed95529fadfbb92878389
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck → 0, formatting clean, 74 docs checked, both Knip passes and typecheck clean
pnpm test:local → 0, 10,545 passed, 7 skipped, 134.37s
git diff --check → 0
```

Lint reported zero errors and 4,557 repository-wide warnings. Its output contains no warning on a T229 path. The frozen lockfile differs by nine added lines for the three workspace dependencies. Vendored sources and the Python engine exporter are unchanged.

The saved RC project parses with all five instances placed and all four planned routes present. Its 13,068-byte SVG exactly matches a fresh render of the saved Document. The file-input run and an additional in-memory run with cell selection both preserved the input bytes and produced the upstream project bytes. Changing a staged engine file during native apply caused the post-apply integrity check to fail, recorded the error in `adapter-report.json`, and left no success artifacts in the output or its private staging directory.

## Investigation results

Times measure plan construction and apply for an existing wire plan, in seconds. Upstream time includes starting Python and Node. TypeScript ran in process. Both implementations returned the status or error shown in each row.

| Case | Identical plan bytes | Output project comparison | Status or error code | Upstream s | TypeScript s |
| --- | --- | --- | --- | ---: | ---: |
| am2bbdtcq2 | yes | neither emitted a project | `NATIVE_ELECTRICAL_EQUIVALENCE_FAILED` | 0.472 | 0.112 |
| 296p9s5vn2 | yes | neither emitted a project | `NATIVE_SUPPLY_TERMINAL_WRONG_NET` | 0.503 | 0.054 |
| 2b6xxwhh59 | yes | neither emitted a project | `NATIVE_SUPPLY_TERMINAL_WRONG_NET` | 0.463 | 0.034 |
| 2bqpr5kx5c | yes | neither emitted a project | `NATIVE_SUPPLY_TERMINAL_WRONG_NET` | 0.466 | 0.037 |
| 2effzpvkdq | yes | neither emitted a project | `NATIVE_SUPPLY_TERMINAL_WRONG_NET` | 0.440 | 0.026 |
| 2fth4gkqvw | yes | neither emitted a project | `NATIVE_SUPPLY_TERMINAL_WRONG_NET` | 0.446 | 0.032 |
| 2gyc7hhwm4 | yes | neither emitted a project | `NATIVE_SUPPLY_TERMINAL_WRONG_NET` | 0.447 | 0.028 |
| sky130-ota-5t-gain40-pm60-noise50uv-pvt | yes | identical project bytes | `valid` | 0.462 | 0.036 |

The gallery refusals reproduce upstream behavior on the same wire plans. The Sky130 OTA also matches the upstream SVG and validation report. The gallery inputs and investigation outputs reside under the worktree's ignored `tmp/` directory.

## Deviations and open questions

- The plan's route-net tampering example depends on what changes electrically. On RC, changing only the first route's `netId` while preserving both endpoints produces a valid, byte-identical project in upstream and TypeScript. The edit engine resolves the conductor's membership from the endpoints. The rejection test moves the start endpoint to a different net as well, which produces `NATIVE_ELECTRICAL_EQUIVALENCE_FAILED`, writes its diagnostic, and leaves no drawing. A separate test verifies the stale-revision refusal.
- `SchematicEdit` is exported by `@icm/edit-engine` in this checkout. The bridge imports it from that package.
- The fixture generator retains real timing telemetry from the captured wire plan when reruns differ only in candidate clock fields. All geometry, metrics, candidate decisions and numeric spellings participate in the comparison. The Python edit-plan and native project/SVG goldens come directly from upstream. Validation reports retain the oracle's absolute output path from their generating checkout.
- Because this round is uncommitted, the literal fixture status command lists the 25 additions. The before/after digest check covers those files and all pre-existing fixtures.
