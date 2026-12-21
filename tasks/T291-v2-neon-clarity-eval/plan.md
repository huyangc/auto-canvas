# T291 — Cycle 2 Round 3 Neon-calibrated visual, readability, and structural-clarity evaluation (`computeEnergyV2`)

- Branch: `codex/T291-v2-neon-clarity-eval`
- Base: `main` at `29bff11219f8524eccd1aef56b99ee35d23b95a2` (stacked on merged `T290` PR #298)
- Status: approved
- Plan review: self-checked against 2 blind `Gemini Neon (High)` visual evaluation subagent reports (`HDEV-1..8` Human-vs-V2 and `DCAND-1..6` Stage-4 candidate trade-offs) and `T288` review follow-ups

## Goal

Execute Cycle 2 Round 3 (Evaluation Method Optimization #2) by calibrating `computeEnergyV2` (`functionalEnergy`) and structural-reroute corner allowances directly from blind `Gemini Neon (High)` visual judgments on **Aesthetics (美观度)**, **Readability (可读性)**, and **Circuit Structural Clarity (电路结构清晰度)**, closing all false numerical wins over textbook human schematics (`HDEV-1..4`) and reaching `6/6` candidate agreement on `DCAND-1..6`.

## Context

Two independent blind `Gemini Neon (High)` visual evaluation subagents audited `28` rendered `1600px` `DEV` PNG schematics (`HDEV-1..8` and `DCAND-1..6`) and revealed 6 concrete, generalizable evaluation gaps:

1. **Under-priced staggered parallel `R || L || C` passive banks (`HDEV-2`, Neon `9/8/9` Human vs `5/6/6` V2)**: `misalignedLoads` in `energy.ts:366` was weighted at `300` (= 1 corner), whereas row-aligning a 3-element parallel `R||L||C` bank onto a shared horizontal row requires 2–3 T-branch corners (`600..900`), and `checkedDrawing` (`drawing-guards.ts:421`, `route-span.ts:319`) only granted `extraCorners` when `crossings` decreased — causing V2 to reject its own `align-parallel-passive-bank` candidate and falsely score V2 `157.5` points better than Human.
2. **False `collinearAbutments` penalty on opposite-direction sibling-pin elbows (`HDEV-1`, Neon `10/10/10` Human vs `7/8/9` V2)**: `countCollinearAbutmentsV2` (`energy-routing.ts:940`) only exempted collinear runs starting directly at two pins of the same symbol (`0px`), charging `+360` when two sibling side-exiting pins of the same op-amp/block (`IN-` and `IN+`) stepped out to a shared vertical column and turned in opposite directions (feedback riser UP, ground stem DOWN).
3. **Uncapped planar perimeter-arch detour cost exceeding a wire crossing (`HDEV-1`, `HDEV-3`)**: On `0`-crossing planar drawings, `normalizedDetour * 350 + outOfCorridorGrids * 18` could reach `700..1,200`, punishing clean overhead feedback/bypass arches more severely than a `1`-crossing tangle (`840`) and blocking `T290`'s `perimeterBypass` trials.
4. **Unpriced off-center feedback/compensation bridges & lopsided inline series passives (`HDEV-1 B`, `HDEV-4 A`, `HDEV-5 B`)**: Shoving a feedback resistor (`R_1` in `HDEV-1`) or Miller capacitor (`C_C` in `HDEV-4`) far off-center from its bridged active stage span — or shoving an inline series resistor (`R_sig` in `HDEV-5`) against one end of a long unbranched wire — went unpenalized when its midpoint barely touched one edge of the pin span.
5. **Unpriced standalone backwards gate-right transistors (`DCAND-1 B`), tight foreign-symbol wire hugging (`HDEV-3 B`), and `<= 1.5 * grid` clumped double solder dots (`HDEV-4 A`, `HDEV-6 B`, `HDEV-8 B`)**: Only `DCAND-1` disagreed between `computeEnergyV2` and `Gemini Neon (High)` (`5/6` -> `6/6`) because mirroring a lone non-symmetric MOSFET gate-right paid `0` penalty.
6. **Logical-net vs base-net `fourWayJunctions` and sheet-wide vs component-scoped `elevatedGroundMarkers` (`T288` `gpt-6.2-sol` P2 follow-ups)**: `fourWayJunctions` merged by `"logical"` instead of `"base"` net, and `elevatedGroundMarkers` / `buriedRailSources` measured `coreBoxes` sheet-wide instead of per non-rail connected component.

## Scope

Owned paths (may be created, edited or deleted):

- `packages/auto-layout/src/drawing-guards.ts`
- `packages/auto-layout/src/v2/energy.ts`
- `packages/auto-layout/src/v2/energy-routing.ts`
- `packages/auto-layout/src/v2/energy-visual-readability.ts`
- `packages/auto-layout/src/v2/plan-v2.ts`
- `packages/auto-layout/src/v2/post-topology-steiner.ts`
- `packages/auto-layout/src/v2/route-span.ts`
- `packages/auto-layout/src/v2/types.ts`
- `packages/auto-layout/test/v2-neon-clarity-eval.test.ts`
- `docs/specs/auto-layout.md`
- `tasks/T291-v2-neon-clarity-eval/plan.md`
- `tasks/T291-v2-neon-clarity-eval/review.md`

Out of scope (do not change):

- Placement & routing candidate generators (`parametric-placer.ts`, `placer-*.ts`, `topology-cost.ts`, `pathfinder-router.ts`)
- Legacy `v1` layout engine, Gate 0 electrical equivalence rules, and `pnpm-lock.yaml`
- Existing unit assertions in `v2-energy-invariants.test.ts`, `v2-round13-objective-eval.test.ts`, `v2-visual-energy.test.ts`, `v2-planar-junctions.test.ts`

## Steps

1. Write failing-first synthetic unit and integration tests in `packages/auto-layout/test/v2-neon-clarity-eval.test.ts` covering:
   - row-aligned parallel `R || L || C` bank beating staggered parallel bank in `computeEnergyV2` and `polishStructuralClarityV2` (`misalignedLoads` weighting + structural `extraCorners` allowance);
   - zero false `collinearAbutments` on opposite-direction sibling-pin elbows of a single op-amp/block while preserving real wire-end collinear abutment detection;
   - `0`-crossing planar perimeter arch beating a `1`-crossing in-corridor wire in `computeEnergyV2`;
   - `offCenterPassives` (off-center feedback passive over an op-amp/stage & lopsided inline series passive), `standaloneRightGates` (standalone backwards gate-right MOSFET), `tightSymbolWires` (non-incident wire hugging `< 0.45 * grid` from a foreign device body), and `crowdedJunctions` (`<= 1.5 * grid` adjacent same-net solder dots);
   - base-net `fourWayJunctions` (unjoined same-logical-net crossing not counted as a 4-way solder junction) and per-non-rail-component `elevatedGroundMarkers` (independent upper/lower channels not cross-penalized).
2. Update `packages/auto-layout/src/v2/types.ts` and `packages/auto-layout/src/v2/energy-visual-readability.ts` to add the 4 new visual/structural clarity metrics and close both `T288` P2 refinements.
3. Update `packages/auto-layout/src/v2/energy-routing.ts` (`countCollinearAbutmentsV2` sibling-pin opposite-direction elbow exemption) and `packages/auto-layout/src/v2/energy.ts` (`misalignedLoads * 1_320`, `displacedBridges * 840`, `reverseControls * 540`, and scale-invariant smooth `0`-crossing planar detour/corridor taper above `35` per device in `computeEnergyV2`).
4. Wire the new `EnergyBreakdownV2` fields and structural-repair `extraCorners` allowance into `drawing-guards.ts`, `route-span.ts`, `plan-v2.ts`, and `post-topology-steiner.ts`, and update `docs/specs/auto-layout.md`.
5. Run all unit tests, static checks, `V2-256` (`editor`, `1`, `42`), `benchmark-human-vs-v2.mjs` (`79` `Gallery` cases), `pnpm test:slow`, and **two fresh blind randomized `Gemini Neon (High)` subagents on `HDEV-1..8` (`dev`) and `HTEST-1..8` (held-out `test+tail`)**.

## Acceptance

Run from the repository root; all must pass.

```bash
pnpm build
pnpm exec vitest run packages/auto-layout/test/v2-neon-clarity-eval.test.ts
pnpm exec vitest run packages/auto-layout apps/editor/src/features/auto-layout --maxWorkers=2
pnpm format:check
pnpm docs:check
pnpm typecheck
pnpm lint
pnpm deadcode
git diff --check
AUTO_CANVAS_N2S_PYTHON=/opt/homebrew/Caskroom/miniconda/base/bin/python3 pnpm test:slow --maxWorkers=2
```
