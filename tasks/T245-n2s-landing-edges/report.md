# T245 report — round 1

## Summary

Formal supply ports now place their selected contact at the engine anchor even when the Document grid changes. A trunkless shared landing retains the authored MOS body lead and any peer MOS default binding. Algorithm B also stages each device variant's visible artwork in its own resource when necessary.

## Steps

| Step | Status | Notes |
| --- | --- | --- |
| 1. Formal supply landing | Done | The OTA reproduction starts on grid 20 with a fractional contact, snaps local x = 10 to 20 in the snapshot, and verifies on grid 2 after placement. The saved drafting strokes attach to the resolved landing. |
| 2. Trunkless body lead | Done | The bridge draws the peer's escape from the authored body. The two-contact reproductions verify a visible dashed span from (120, 100) to (122, 100) with a resistor or a default-bound four-contact MOS as the peer. |
| 3. Variant artwork | Done | Staging tests read the engine's on-disk symbol definitions for round and diamond VCCS footprints and current-source family resources. They check the complete primitive lists and retention of the first current-source family name. |
| 4. Gallery | Done | All 475 baseline completions and all three baseline drafts retained their status. One baseline refusal became a draft. Saved-wire cross-application accounts for every differing publication. |

## Review findings addressed

Round 1 implements the three findings carried into the approved plan from PRs #230 and #231. There was no round-specific review file.

## Acceptance results

| Command | Exit | Result |
| --- | ---: | --- |
| `pnpm engines:vendor:check` | 0 | 594 files at `e19aad88dd342afddd5ed95529fadfbb92878389`, 46 recorded local changes. |
| `pnpm vitest run packages/netlist2schematic-bridge scripts` | 0 | 40 files, 395 tests passed. The initial sandboxed run failed 25 launcher and notebook tests because local listeners were denied. The exact command passed with loopback and process access. |
| `AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python" pnpm vitest run --config vitest.config.ts --mode slow --project slow --maxWorkers=1 packages/netlist2schematic-bridge` | 0 | Both files and all 25 tests passed, including the existing native rejection cases. The first run passed 24 and failed the process-cleanup test with `spawnSync ps EPERM`. The exact rerun had process-inspection access. |
| `pnpm engines:n2s:test` | 0 | Using the pinned interpreter, 2,718 engine tests ran with the two listed exceptions. All 21 bridge Python tests passed. |
| `pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck` | 0 | Prettier passed, 74 Markdown files checked, oxlint reported zero errors and 4,576 warnings. Both Knip runs and TypeScript passed. |
| `pnpm test:local` | 0 | 935 files passed and two skipped. 10,698 tests passed and seven skipped. |
| `pnpm n2s:corpus --result-policy editable --layout-budget adaptive --input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json --out-dir tmp/t245-after` | 0 | Processed 661, skipped 0 in 905.96 seconds using Python 3.13 and NetworkX 3.7. |

## Investigation results

### Formal supply placement

The endpoint resolver transforms the selected variant's preferred landing and snaps it outward, using the Document grid for standard-pitch pins and the electrical subgrid for fine-pitch pins. A source-grid landing can therefore move when the grid is refined.

The planner resolves the rotated port at the origin on the one-unit grid and subtracts that landing from the engine anchor. It includes both the anchor and the resulting placement in the final grid's greatest-common-divisor calculation, including when the placement needs no edit. Both positions lie on the final lattice. Any closer outward lattice point would also have been an integer candidate for the one-unit resolver. This keeps the engine anchor stable through subsequent grid refinement. The glyph and its label use that placement and the original engine anchor.

### Shared landing and body binding

With no incident trunk, a body already at the landing needs an actual branch to the other artwork contact. The planner uses the body as the endpoint of the escape. When the peer is a default-bound MOS body, the dashed lead ends at a junction anchored to that peer's contact. A logical join keeps the peer on the conductor. The saved branch thus follows the peer's escape without converting its default binding to an explicit override.

### Staged resources

The snapshot already captures visible pin names and the selected variant. The compiler combines base and additional primitives in renderer order and filters hidden parts. Footprints distinguish nondefault variant IDs in the key. Other families include the resulting primitives alongside pin geometry and view box in their resource digest. Stable native instance order still assigns the unsuffixed family name to the first resource. The two captured MOS profile goldens now contain the textbook variant's source-arrow artwork. Their geometry and native-output goldens still pass unchanged.

### Baseline reproductions

The new tests run against `3f7a4765` reproduced `NATIVE_SUPPLY_ARTWORK_DETACHED` for the coarse-grid OTA and `NATIVE_MOS_BODY_HIDDEN: M1.B` for both trunkless peer types. Round and diamond variants shared a single resource ID in both the VCCS and current-source cases. The original OTA control with preferred landing x = 0 passed on the baseline.

### Gallery comparison

The baseline ran on the build from `3f7a4765`. Both searches used the editable result policy, the adaptive layout budget, 2,000 iterations and a 300-second case budget. The baseline completed all 661 inputs with zero skips in 865.18 seconds.

| Run | Complete | Editable draft | Refused |
| --- | ---: | ---: | ---: |
| Fresh baseline | 475 | 3 | 183 |
| Round 1 | 475 | 4 | 182 |

For baseline-complete cases, 948 of 950 published files were byte-identical. Both exceptions belong to `p7mrh78gjj`. For the three baseline drafts, four of six files matched. The two differences belong to `8pvqfhsxqr`. The only status change was the additional draft for `4fb59zv76m`.

The updated bridge also rebuilt and applied all 478 published baseline wire plans. All 956 project and SVG files matched the original publications byte for byte. For the five named variance cases, each bridge compiled the other run’s snapshot, rebuilt the native plan from the saved engine wire plan, applied it and compared the resulting bytes or refusal diagnostic.

| Drawing | Baseline search | Worktree search | Cross-apply result |
| --- | --- | --- | --- |
| `p7mrh78gjj` | Complete, candidate 3, wire length 6,520 | Complete, candidate 3, wire length 6,440 | Each bridge reproduced both files for the other geometry. |
| `m7jcwrpkex` | Complete, candidate 2, wire length 5,986 | Same | Published bytes matched in both searches and both replays. |
| `7aevq3rx4z` | Complete, candidate 3, wire length 1,538 | Same | Published bytes matched in both searches and both replays. |
| `4fb59zv76m` | Candidate 2 refused with `NATIVE_ELECTRICAL_EQUIVALENCE_FAILED` | Editable draft, candidate 3, wire length 5,922 | The updated bridge reproduced the full baseline refusal diagnostic. The baseline bridge reproduced both draft files. |
| `8pvqfhsxqr` | Editable draft, candidate 3, wire length 4,758 | Editable draft, candidate 2, wire length 3,586 | Each bridge reproduced both files for the other draft. |

The per-case results are in `tmp/t245-{baseline,after}/results.jsonl`. Opposite-bridge replays are recorded in `tmp/t245-cross.jsonl` and `tmp/t245-baseline-replay.jsonl`.

## Deviations and open questions

Temporary builds and comparison data are under `tmp/`. The baseline was built from a clean `git archive 3f7a4765`. After the build, the new regression tests were run against that source and the archive's test directory was moved out of the slow suite's discovery path. The temporary source archive was removed after the comparisons.
