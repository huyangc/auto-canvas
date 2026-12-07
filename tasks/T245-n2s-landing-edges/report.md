# T245 report — round 2

> **Lead note (review):** the bridge-local audit view for the inset peer (item 1 below, "Routing audit and contact ownership", and the inset row of the table) was removed by owner decision. `apply.ts` uses the shared `auditRouting` unchanged, and the inset default-bound peer is refused with `NATIVE_ROUTE_AUDIT_FAILED`. See `review.md`, round 2 result.

## Summary

Formal supply ports now use the grid required by the other edits. Each authored MOS body at a trunkless shared landing retains a visible dashed lead. The bridge can audit an inset peer's outward escape while preserving the peer's saved default binding.

## Steps

| Step                     | Status                      | Evidence                                                                                                                                                                                                          |
| ------------------------ | --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Formal supply landing | Done                        | A one-resistor Cell with a preferred supply landing at local x = 10 retains grid 20. Adding a formal signal port requires grid 4 and the same supply still verifies. The fractional OTA still verifies on grid 2. |
| 2. Trunkless body leads  | Done                        | The saved two-body fixture gives M1.B and M3.B each a dashed route along the two-unit escape. The inset four-contact peer keeps its cell-default binding.                                                         |
| 3. Variant artwork       | Done in round 1, reverified | The existing round/diamond footprint and family-resource staging tests pass.                                                                                                                                      |
| 4. Gallery               | Done                        | All 661 statuses and all 956 published files match the baseline. Bidirectional replay accounts for each difference from round 1.                                                                                  |

## Review findings addressed

1. **Inset default-bound peer.** The bridge passes the peer's physical terminal to the shared routing audit for a single-leg dashed escape when the saved junction anchors to that pin, the pin belongs to the route's Base Net, and the lead starts at the pin's resolved landing. The saved route ends at the junction. The regression checks the actual two-unit span, retained binding, electrical equivalence and visibility after save/load. A control with M2.G on the span still refuses with a foreign-Net pin touch.
2. **Several authored bodies.** The planner collects the authored bodies at the landing in stable instance order. Each additional body gets a dashed route ending on a peer escape. Bodies coincident at an off-grid contact can likewise own their escape. The saved two-body regression checks the presentation and centerline of each lead.
3. **Unnecessary grid refinement.** The first pass resolves the rotated formal supply on the candidate Document grid derived from the engine geometry. If the placements and junctions require a finer grid, the planner recomputes the port, glyph and routes together. Each retry uses a strictly smaller positive divisor of the previous grid. The edit engine consequently resolves the saved landing at the engine anchor.

## Acceptance results

| Command                                                                                                                                                                           | Exit | Result                                                                                                                                                 |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---: | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm engines:vendor:check`                                                                                                                                                       |    0 | 594 files, 46 recorded local changes at `e19aad88dd342afddd5ed95529fadfbb92878389`.                                                                    |
| `pnpm vitest run packages/netlist2schematic-bridge scripts`                                                                                                                       |    0 | 40 files, 400 tests passed. Launcher tests needed loopback access after the sandbox denied the listeners.                                              |
| `AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python" pnpm vitest run --config vitest.config.ts --mode slow --project slow --maxWorkers=1 packages/netlist2schematic-bridge`     |    0 | Both files and all 25 tests passed, including the existing native refusal cases.                                                                       |
| `AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python" pnpm engines:n2s:test`                                                                                                     |    0 | 2,718 vendored tests with the two recognized exceptions in `test_attachment_sources` and `test_clean_presentation`. All 21 bridge Python tests passed. |
| `pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck`                                                                                            |    0 | Formatting, 74 Markdown files, both Knip passes and TypeScript passed. Lint reported zero errors and 4,577 warnings.                                   |
| `pnpm test:local`                                                                                                                                                                 |    0 | 935 files passed and two skipped. 10,703 tests passed and seven skipped.                                                                               |
| `pnpm n2s:corpus --result-policy editable --layout-budget adaptive --input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json --out-dir tmp/t245-after-r2` |    0 | Processed 661 drawings, skipped 0 in 822.82 seconds with Python 3.13.15 and NetworkX 3.7.                                                              |

## Investigation results

### Routing audit and contact ownership

The shared audit already treats an active contact anchor as the pin when comparing touching routes. Its symbol-envelope check requires the actual terminal's identity and outward direction. In the inset fixture the peer envelope extends to the shared landing. Subdividing that span would still put part of the dashed lead inside the envelope. The bridge supplies the terminal identity in a geometry-only view for this check. The anchor resolver draws the junction at that exact terminal contact, so both endpoints, the segment and every surrounding obstacle occupy the same coordinates. The full audit still checks the direction, instance crossings and foreign pin contacts. Electrical, body-binding and visibility checks run on the round-tripped Document.

### Regression evidence

Running the new reproductions against the archived round-1 implementation at `838fa590` produced the following outcomes. The original two trunkless controls passed, as did the foreign-pin refusal control. The log is in `tmp/t245-r2-red.log`.

| Case                                                                    | Round 1                                       | Round 2                             |
| ----------------------------------------------------------------------- | --------------------------------------------- | ----------------------------------- |
| Default-bound peer two units inside its landing                         | `NATIVE_ROUTE_AUDIT_FAILED`, route crosses M2 | Complete, binding retained          |
| Two authored bodies plus an off-grid resistor                           | `NATIVE_MOS_BODY_HIDDEN: M3.B`                | Complete, both dashed leads visible |
| Formal supply at a coarse-grid anchor                                   | Saved grid 10                                 | Complete on grid 20                 |
| Signal-port placement refines the candidate grid after supply placement | Saved grid 2                                  | Complete on grid 4                  |

### Gallery comparison

The comparison uses the retained 661-input baseline from `3f7a4765` and the round-1 gallery from `838fa590`.

| Run      | Complete | Editable draft | Refused |
| -------- | -------: | -------------: | ------: |
| Baseline |      475 |              3 |     183 |
| Round 1  |      475 |              4 |     182 |
| Round 2  |      475 |              3 |     183 |

All three runs cover the same 661 drawing IDs. Round 2 matches every baseline status, all 950 baseline-complete files and all six baseline-draft files. Relative to round 1, the single status change was the adaptive search for `4fb59zv76m`. Of the cases published by both revisions, 948 of 950 complete files and four of six draft files match. The two differing pairs belong to `p7mrh78gjj` and `8pvqfhsxqr`. The refusal codes match for every drawing refused in both runs.

Cross-application rebuilt each native plan from the other run's saved snapshot and engine wire plan, then applied it to the original source project bytes.

| Drawing      | Baseline                                 | Round 1                             | Round 2                             | Cross-application                                                                                                            |
| ------------ | ---------------------------------------- | ----------------------------------- | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `p7mrh78gjj` | Complete, candidate 3, wire length 6,520 | Complete, candidate 3, length 6,440 | Complete, candidate 3, length 6,520 | Each bridge reproduced the other run's project and SVG bytes.                                                                |
| `m7jcwrpkex` | Complete, candidate 2, length 5,986      | Same                                | Same                                | All replays reproduced both files.                                                                                           |
| `7aevq3rx4z` | Complete, candidate 3, length 1,538      | Same                                | Same                                | All replays reproduced both files.                                                                                           |
| `4fb59zv76m` | Refused, candidate 2                     | Draft, candidate 3, length 5,922    | Refused, candidate 2                | Round 2 reproduced both round-1 draft files. Both older bridges reproduced the exact round-2 electrical-equivalence refusal. |
| `8pvqfhsxqr` | Draft, candidate 3, length 4,758         | Draft, candidate 2, length 3,586    | Draft, candidate 3, length 4,758    | All replays reproduced both files for their input geometry.                                                                  |

The round-2 bridge also replayed every earlier publication. All 956 baseline files from 478 plans and all 958 round-1 files from 479 plans matched byte for byte. Evidence is in `tmp/t245-r2-baseline-replay.jsonl`, `tmp/t245-r2-round1-replay.jsonl`, `tmp/t245-r2-on-{baseline,r1}.jsonl` and `tmp/t245-{baseline,r1}-on-r2.jsonl`.

## Deviations and open questions

The ownership adjustment is local to the bridge. Calling the unmodified shared `auditRouting` directly on the saved inset fixture still reports the junction-ended route crossing the peer. Other callers would need the same active-anchor ownership support to recognize this geometry.

The comparison bridges were built from archived sources at the two recorded commits with the same workspace dependencies. The temporary source archives were removed after replay.
