# T290 — Planar crossing elimination, four-way cross-junction T-staggering, staircase corner straightening, and power-rail claim hardening

- Branch: `codex/T290-v2-planar-junctions`
- Base: `main` at `f00324dc65eefc03df3a5632818a040f653abc1a`
- Status: approved
- Plan review: self-checked against the 79-case Human-vs-V2 Gallery benchmark after `T289`, `V2-256` defect residuals, and `gpt-6.2-sol`'s 4 follow-up findings on `T289`

## Goal

Execute Cycle 2 Round 2 (Algorithm Optimization #2) to push V2 auto-layout decisively past Human-Drawn Ground Truth across the 79-case `Gallery` benchmark (`39:40` after `T289`) while further reducing crossings, four-way `+` cross-junctions, and visible corners on `V2-256`:

1. Split degree-`>= 4` free wire cross-junctions (`fourWayJunctions`) into staggered dual `T`-junctions along obstacle-clear spines.
2. Eliminate residual 1–3 planar crossings via perimeter corridor bypass (`stayInCorridor: false` fallback when crossings exist), crossing-reducing multi-root Steiner trials, and channel-preserving MOS gate-mirror / adjacent column-swap planarization.
3. Coalesce redundant close double T-junctions and straighten 1-bend / 2-bend leads in settled Steiner polishing.
4. Close all 4 `gpt-6.2-sol` `P2`/`P3` refinements from `T289` (rejecting crossing-introducing `power-rail` overhangs, migrating route-owned `VDD` `name-claim`s across L/U route splits, restricting `< 6`-instance functional aspect-ratio exemption to single-row layouts, and excluding `G`/`B` control pins when detecting single-branch DC supply roots).

## Context

- After `T289` (`f00324dc`), V2 already beats Human-Drawn on `DEV Gallery` (`14:13`, `-562.8` energy) and stands at `39:40` across all `79` `Gallery` cases. Inspecting the remaining `Gallery` losses shows two dominant patterns:
  1. **Residual 1–2 planar crossings on circuits Human routes with 0 crossings** (`crossings`: Human `43` vs V2 `87` `[+44]` across all 79 `Gallery` cases; e.g. `g-8w2ra7hdrw`, `g-yq737j7m6k`, `g-b23bz45g2q`, `g-kaxfrg2ass`, `g-aw5m493vtr`): `polishSettledSteinerRoutesV2` hardcoded `stayInCorridor: true` and rejected 3-bend (`3 * 300 = 900 > 840`) zero-crossing perimeter bypasses inside `measureTreeInCongestion` before `functionalEnergy` / `compareEnergyV2` could evaluate them, while `g-kaxfrg2ass` had a reversed MOS gate (`reverseControls = 1`) forcing its gate lead across its own drain/source column.
  2. **Four-way `+` cross-junctions (`fourWayJunctions = 74` on `V2-256` `editor`) and extra 1–3 corners (`visibleCorners`: Human `438` vs V2 `580`)**: `measureTreeInCongestion` charged `0` for degree-`>= 4` free cross-junctions and skipped 2-pin trees with `1` bend (`minBends = 2`) as well as central hub roots beyond `{0, minX, maxX}`.
- Sibling PR #294 (`codex/T287-v2-global-flow`) remains open on `parametric-placer.ts`, `placer-*.ts`, and `topology-cost.ts`; `T290` stays strictly inside settled post-topology/emission modules and `drawing-guards.ts`.

## Scope

Owned paths (may be created, edited or deleted):

- `packages/auto-layout/src/drawing-guards.ts`
- `packages/auto-layout/src/v2/pathfinder-router.ts`
- `packages/auto-layout/src/v2/post-topology-steiner.ts`
- `packages/auto-layout/src/v2/post-topology-structure.ts`
- `packages/auto-layout/src/v2/power-rail-presentation.ts`
- `packages/auto-layout/test/v2-planar-junctions.test.ts`
- `docs/specs/auto-layout.md`
- `tasks/T290-v2-planar-junctions/plan.md`
- `tasks/T290-v2-planar-junctions/review.md`

Out of scope (do not change):

- `packages/auto-layout/src/v2/parametric-placer.ts`, `placer-*.ts`, `topology-cost.ts`
- `packages/auto-layout/src/v2/energy*.ts` (reserved for Cycle 2 Round 3 Neon Evaluation Calibration `T291`)
- Legacy `v1` layout engine, Gate 0 electrical equivalence rules, and `pnpm-lock.yaml`

## Steps

1. Write failing-first synthetic unit and integration tests in `packages/auto-layout/test/v2-planar-junctions.test.ts` covering:
   - 4-way `+` free wire cross-junction splitting into two staggered `T`-junctions (`fourWayJunctions: 1 -> 0`);
   - planar 1-crossing elimination via outer-corridor perimeter bypass in `polishSettledSteinerRoutesV2` and channel-preserving MOS gate-mirror planarization in `polishStructuralClarityV2`;
   - `power-rail` overhang crossing non-regression (`withOverhangs = true -> false` fallback when an overhang would cross a nearby vertical wire) and route-owned `VDD` `name-claim` migration across U-shaped supply route splits;
   - `< 6`-instance multi-row aspect-ratio guard preservation and gate-tied-to-VDD single-branch DC column alignment.
2. Harden `packages/auto-layout/src/v2/power-rail-presentation.ts` (crossing non-regression check + route-owned `name-claim` transfer) and `packages/auto-layout/src/drawing-guards.ts` (single-row check on `< 6`-instance functional aspect-ratio exemption).
3. Upgrade `packages/auto-layout/src/v2/post-topology-steiner.ts`:
   - price degree-`>= 4` free cross-junctions (`fourWayCount * 240`) in `measureTreeInCongestion`, mark `fourWayCount > 0` and `bends >= 1 || sidewaysDepartures >= 1` actionable, and add `staggerFourWayPolylines` to slide perpendicular branch legs off degree-4 `+` junctions onto clear adjacent spine grid points;
   - expand `candidateTreeOrders` across up to 6 terminal roots so central hub terminals coalesce close double T-junctions;
   - add `stayInCorridor: false` perimeter-arch trials on crossed signal trees (and crossed pairs in Phase B, including 3-tree blocker eviction when a single stationary net blocks a crossed pair) and admit crossing-reducing candidates whose added bends are `<= 2 * eliminatedCrossings` into `tryCommitReplacement`.
4. Extend `packages/auto-layout/src/v2/post-topology-structure.ts`:
   - exclude `G` and `B` control pins when detecting `supplyConnected` DC stack roots;
   - when `crossings > 0` or `reverseControls > 0`, propose channel-column-preserving horizontal reflections of unlocked non-symmetric MOS/BJT devices (`x' = x + 2 * channelOffsetX(id)`) whose gate/base faces away from its net's peer centroid, and column swaps of unlocked same-row adjacent non-port devices participating in crossed nets.
5. Update `docs/specs/auto-layout.md` and run all unit, static, `V2-256` (`editor`, `1`, `42`), 79-case Human-vs-V2 Gallery, and `pnpm test:slow` acceptance gates.

## Acceptance

Run from the repository root; all must pass.

```bash
pnpm build
pnpm exec vitest run packages/auto-layout/test/v2-planar-junctions.test.ts
pnpm exec vitest run packages/auto-layout apps/editor/src/features/auto-layout --maxWorkers=2
pnpm format:check
pnpm docs:check
pnpm typecheck
pnpm lint
pnpm deadcode
git diff --check
AUTO_CANVAS_N2S_PYTHON=/opt/homebrew/Caskroom/miniconda/base/bin/python3 pnpm test:slow --maxWorkers=2
```
