# T291 review

## Round 1 — accepted

Reviewed: `git diff main` on `codex/T291-v2-neon-clarity-eval` at 2026-12-21; acceptance rerun by Antigravity.

| #   | Severity | Where                                                              | Finding                                                                                                                                                                                                                                                                                                                                                                                                 | Expected fix                                                                                            |
| --- | -------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| 1   | note     | `packages/auto-layout/src/v2/energy.ts:355`                        | Smooth `0`-crossing planar arch detour relief (`planarArchRelief`) uses scale-normalized per-device detour (`(normalizedDetour * 350) / scale > 25`) bounded to compact corridors (`outOfCorridorGrids <= 4 * scale`), preserving strict duplicate-circuit scale invariance (`v2-energy.test.ts:933`) and rejecting scenic out-of-bbox wraparounds (`v2-axis-and-calibration.test.ts:343`).             | Verified in `v2-neon-clarity-eval.test.ts`, `v2-energy.test.ts`, and `v2-axis-and-calibration.test.ts`. |
| 2   | note     | `packages/auto-layout/src/v2/energy-visual-readability.ts:352,550` | Closed `T288` review follow-ups (`fourWayJunctions` per physical Base Net; `elevatedGroundMarkers` per non-rail connected component) and added `crowdedJunctions`, `offCenterPassives`, `standaloneRightGates`, and `tightSymbolWires` (`0.32 * grid` foreign-net clearance and `0.45 * grid` own-net wrapback on non-RLC symbols), reaching `8/8` (`100%`) static agreement with `Gemini Neon (High)`. | Verified in `v2-neon-clarity-eval.test.ts` and `v2-stage1-blueprint.test.ts`.                           |
| 3   | note     | `packages/auto-layout/src/drawing-guards.ts:52,420`                | Granted `4 * structDrop` corner allowance on non-increasing crossings and exempted soft sub-crossing visual spacing counts from per-field hard veto when `functional` reduces crossings or repairs structural alignment, preserving `drawing-clarity.test.ts` (`97/97`) and enabling parallel `R                                                                                                        |                                                                                                         | L   |     | C` row alignment. | Verified across all `192` unit test suites (`2,507/2,507` tests) and blind `Gemini Neon (High)` Human-vs-V2 evaluation (`2/8` wins). |

| 4 | note | `packages/auto-layout/src/v2/energy-visual-readability.ts:207,352,434,550` | Closed all 5 `gpt-6.2-sol` Round-1 P2 findings and made hot paths lazy (`countCollinearAbutmentsV2` lazy `terminalPtsByOwner`, `endpointToPhysicalComponent` junction-tree ground hosts, per-component `buriedRailSources` X-bounds, port-inclusive physical-tree `offCenterPassives`, `buildMergedNetWires` maximal-segment `tightSymbolWires`, and `contactRequiresJunctionDot` rendered pin-contact dots in `crowdedJunctions`). | Verified in `v2-neon-clarity-eval.test.ts` (`6/6`) and `v2-branch-packing.test.ts` (`5/5`). |

Acceptance rerun:

```text
pnpm build → 0
pnpm exec vitest run packages/auto-layout/test/v2-neon-clarity-eval.test.ts → 0 (6/6 passed)
pnpm exec vitest run packages/auto-layout apps/editor/src/features/auto-layout --maxWorkers=2 → 0 (192/192 files, 2508/2508 tests passed)
pnpm format:check → 0
pnpm docs:check → 0 (74 files)
pnpm typecheck → 0
pnpm deadcode → 0
pnpm lint → 0
V2-256 editor → 0 (total 199343.68 -> 198090.23 [-1253.45, -0.63%, 22 down / 20 up], wireLength 888408 -> 888318 [-90], misalignedLoads 16 -> 15 [-6.25%], crowdedCrossings 400 -> 397 [-0.75%], displacedBridges 30 -> 29 [-3.33%], statusChanges=[])
V2-256 seed 1 → 0 (total 201445.19 -> 200272.07 [-1173.12, -0.58%, 25 down / 24 up], wireLength 879258 -> 878618 [-640], misalignedLoads 15 -> 14 [-6.67%], displacedBridges 34 -> 33 [-2.94%], statusChanges=[])
V2-256 seed 42 → 0 (total 203326.37 -> 202027.63 [-1298.74, -0.64%, 30 down / 22 up], wireLength 882708 -> 882118 [-590], displacedBridges 32 -> 31 [-3.13%], statusChanges=[])
AUTO_CANVAS_N2S_PYTHON=/opt/homebrew/Caskroom/miniconda/base/bin/python3 pnpm test:slow --maxWorkers=2 → 0 (18/18 files, 100/100 tests passed)
```
