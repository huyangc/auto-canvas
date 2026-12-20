# T286 — Post-topology multi-root Steiner tree polish, dot-clearance routing and pairwise crossing rip-up

- Branch: `codex/T286-v2-steiner-ripup`
- Base: `codex/T285-v2-post-orient` at `eec52502`
- Status: approved
- Plan review: self-checked against `pathfinder-router.ts`, `router-grid.ts`, `router-crossings.ts`, `router-rails.ts`, `label-and-emit.ts`, `motif-poses.ts`, `drawing-guards.ts`, and `plan-v2.ts`

## Goal

Reduce multi-terminal wire crossings, junction-crowded crossings (`crowdedCrossings`), and fragmented Steiner tree bends on settled V2 schematics by adding post-topology whole-tree multi-root/spine-first Steiner optimization, junction-dot crossing clearance awareness, and pairwise 2-tree crossing rip-up & reroute across all `comparable` (`<= 256` routes) drawings under strict Gate 0 and 10-metric `functionalEnergy` non-regression.

## Context

- On the T285 `V2-256` `dev` fold (`123` `ok` drawings), `1,093` of `1,096` remaining crossings (`99.7%`) involve at least one `>= 3`-terminal Steiner tree (`150` `2×Multi` + `943` `Multi×Multi`), `486` of `1,195` `>= 3`-terminal trees (`40.7%`) have `>= 2` bends, and `0` `>= 3`-terminal trees carry object-anchored route annotations.
- `R182` (`crossing-polish.ts`, `joint-routing.ts`) rewrites single 2-endpoint `Route` records and cannot move, add, or re-tap Steiner junctions on `>= 3`-terminal trees.
- `routeTree` (`pathfinder-router.ts:122-130, 516-542`) seeds every Steiner tree solely at the centroid-nearest terminal and connects nearest-first, which can break an aligned end-to-end signal trunk into a 2-bend U-detour when an off-axis tap lies near the midpoint, and charges identical crossing cost whether a crossing lands `1 * grid` from a T-junction dot (`crowdedCrossings`, `+300 / scale`) or clear of all dots.
- `polishFixed` (`plan-v2.ts:751`) skips drawings with `routes.length > 128`, excluding `21` large op-amp drawings (`129..256` routes, all `comparable`) that hold `863 / 1,835` (`47.0%`) of corpus crossings.

## Scope

Owned paths (may be created, edited or deleted):

- `tasks/T286-v2-steiner-ripup/plan.md`
- `tasks/T286-v2-steiner-ripup/review.md`
- `packages/auto-layout/src/drawing-guards.ts`
- `packages/auto-layout/src/v2/router-grid.ts`
- `packages/auto-layout/src/v2/router-crossings.ts`
- `packages/auto-layout/src/v2/router-rails.ts`
- `packages/auto-layout/src/v2/pathfinder-router.ts`
- `packages/auto-layout/src/v2/motif-poses.ts`
- `packages/auto-layout/src/v2/label-and-emit.ts`
- `packages/auto-layout/src/v2/post-topology-steiner.ts`
- `packages/auto-layout/src/v2/plan-v2.ts`
- `packages/auto-layout/test/v2-steiner-ripup.test.ts`
- `docs/specs/auto-layout.md`

Out of scope (do not change):

- `packages/auto-layout/src/v2/energy*.ts` (reserved for Round 3 Neon visual evaluation calibration)
- `packages/auto-layout/src/v2/intent-choices.ts`, `intent-clearance.ts`, `intent-shifts.ts`, `intent-spacing.ts`, `intent-tracks.ts`, `topology-search.ts`, `topology.ts` (avoid conflicts with open PR #290 / `T284`)
- `pnpm-lock.yaml`, dependencies, or private evaluation corpus files

## Steps

1. Add synthetic failing-first unit tests in `packages/auto-layout/test/v2-steiner-ripup.test.ts` covering spine-first multi-terminal Steiner trunk formation vs centroid-first detouring, junction-dot crossing clearance (`crowdedCrossings` elimination), pairwise 2-tree crossing rip-up & swapped/repelled rerouting where single-tree rip-up is blocked, and fixed-instance invariance / `129..256`-route post-topology eligibility. Confirm failure on baseline.
2. Track degree-`>= 3` junction dot neighborhoods (`dotNear`) in `CongestionMap` (`router-grid.ts`), add optional `extraPoints` retention in `buildRoutingGrid`, and charge `(300 / 2.5) * gridSize` for dot-adjacent crossings in `computeSymmetricCrossingCost` (`router-crossings.ts`) when `polish` is active and `dotNear` is populated.
3. Extend `routeTree` / `routeNetOnGraph` (`pathfinder-router.ts`) with optional `RouteTreePolishOptionsV2` (`treeOrder`: `"centroid"` | `"spine"` | `{ rootIndex }`, `avoidVertices`, and `dotClearance` for own-tree junction-to-crossing spacing) while keeping default Stage-3 behavior unchanged; export `straightenNetPolylines`, `routeOuterRailTrunk`, `buildInstancePoseOptionV2`, `buildRouteEditsForNet`, and `makeFreshId`.
4. Implement `polishSettledSteinerRoutesV2` in `packages/auto-layout/src/v2/post-topology-steiner.ts` (Phase A: multi-root / spine-first / outer-rail-trunk whole-tree Steiner polish; Phase B: pairwise 2-tree crossing rip-up with swapped priority and crossing/pin-escape soft repulsion), verified through source transaction replay, `checkedDrawing(..., "v2-reroute", ...)` (allowing bounded `2` corners and `12 * grid` wire per eliminated crossing), and 10-metric `functionalEnergy` non-regression.
5. Wire `polishSettledSteinerRoutesV2` into `polishFixed` (`plan-v2.ts`) with `routes.length <= 256` matching `comparable`, update `docs/specs/auto-layout.md`, run all static, unit, slow, and 256-case V2 benchmarks (`editor`, `1`, `42`), visually inspect rendered before/after PNGs, and record results in `tasks/T286-v2-steiner-ripup/review.md`.

## Acceptance

Run from `/private/tmp/auto-canvas-T286-v2-steiner-ripup`; all must pass.

```bash
pnpm build
pnpm exec vitest run packages/auto-layout/test/v2-steiner-ripup.test.ts
pnpm exec vitest run packages/auto-layout apps/editor/src/features/auto-layout
pnpm format:check
pnpm docs:check
pnpm typecheck
pnpm lint
pnpm deadcode
git diff --check
AUTO_CANVAS_N2S_PYTHON=/opt/homebrew/Caskroom/miniconda/base/bin/python3 pnpm test:slow --maxWorkers=2
```

Behavioral checks:

- All fixed/locked instances and user constraints remain stationary.
- On `V2-256` (`editor`, `seed 1`, `seed 42`) against `T285`, `ok` count does not drop, total energy, crossings, crowded crossings, and visible corners improve with `0` functional invariant regressions.

## Notes for the implementer

- Zero TypeScript non-null assertions (`!`) in new or edited lines (`oxlint` warnings `<= 5,600`).
- Keep Stage-3 candidate search deterministic and unperturbed by gating `dotNear` / `polishOptions` strictly to post-topology `polishSettledSteinerRoutesV2` and explicit callers.
