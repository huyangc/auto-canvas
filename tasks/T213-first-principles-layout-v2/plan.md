# T213 — First-Principles Evaluation v2, Tiered Energy v2, and Clean-Room 4-Stage Layout Engine (`v2`)

- Branch: `circuit_generation_first_principles`
- Base: `main` at `a02f2c3f`
- Status: approved
- Plan review: self-checked against `packages/auto-layout/src/auto-layout.ts`, `packages/auto-layout/src/types.ts`, `packages/auto-layout/src/readability-metrics.ts`, `packages/edit-engine/src/edit-schema.ts`, `apps/editor/src/features/auto-layout/auto-layout-core.ts`, and `scripts/auto-layout-eval.mjs`

## Goal

Break out of the legacy R1–R176 local-optima bottleneck in `packages/auto-layout` by delivering:
1. A human-anchored benchmark (`scripts/auto-layout-eval-v2.mjs`) and an intensive (per-device scale-normalized) energy function (`packages/auto-layout/src/v2/energy.ts`) anchored to analog schematic first principles (replacing discriminative logistic-regression zero-weights and monotonic zero-baseline ratchets). After Rounds 5–13 empirical calibration and human audit (97/100 human-aligned precision), Gate 0 integrity remains a strict hard gate (`Gate 0 >> calibrated unified structural+routing energy (route, with struct = 0 kept on EnergyV2 for schema stability) >> space (< 1)`), allowing calibrated trade-offs between structural conventions (potential order, symmetry, stacks) and routing legibility (crossings, bends, enclosed ports), pinned by `v2-energy-invariants.test.ts` and `v2-symmetry-chirality.test.ts`.
2. A clean-room 4-stage pure-memory layout & routing engine (`packages/auto-layout/src/v2/`) behind `options.engine: "v2"` / `planAutoLayoutV2`:
   - Stage 1 (`motif-compiler.ts`): unified bottom-up analog motif compiler, 3-way graph decomposition (Potential DAG, Forward Signal DAG, outer Feedback Arc Set), net representation policy, and 8-pose precomputed symbol + label-slot geometry.
   - Stage 2 (`parametric-placer.ts`): pure-memory topological floorplanner with parametric symmetry & stack constraints, channel-demand + label-slot-aware 2D difference-constraint compaction, and deterministic seeded Multi-Start + SA/LNS search (uniform across 1–120+ instances, no `N=40` cliff).
   - Stage 3 (`pathfinder-router.ts`): pure-memory PathFinder negotiated congestion global router + obstacle-aware Steiner tree / corridor trunk comparison + corridor track assignment over an expanded multi-track Hanan/corridor graph.
   - Stage 4 (`label-and-emit.ts`, `plan-v2.ts`): joint instance/net/power label seating + single-transaction edit synthesis verified by Gate 0 integrity.

## Context

- `packages/auto-layout/src/auto-layout.ts`: `v1` currently executes `N+5` to `3N+6` full `edit-engine` `preview()` calls per single `planLayoutOnce` evaluation, caps SA at 24 evaluations (`<=30`) and 2 (`>40`), and chains 25+ sequential heuristic passes guarded by zero-baseline ratchets.
- `packages/auto-layout/src/readability-selection-weights.ts`: 17/26 analog readability metrics have `weight: 0` (`potentialOrder`, `transistorOrientation`, `symmetry*`, `bends`, `detour`, `labelClearance`, etc.).
- `packages/auto-layout/src/index.ts` & `apps/editor/src/features/auto-layout/auto-layout-core.ts`: public entry points for `@icm/auto-layout` and editor worker.

## Scope

Owned paths (may be created, edited or deleted):

- `tasks/T213-first-principles-layout-v2/plan.md` (new)
- `tasks/T213-first-principles-layout-v2/report.md` (new)
- `packages/symbols/src/resolver.ts`
- `packages/auto-layout/src/types.ts`
- `packages/auto-layout/src/index.ts`
- `packages/auto-layout/src/auto-layout.ts`
- `packages/auto-layout/src/v2/*` (new)
- `packages/auto-layout/test/v2-energy.test.ts` (new)
- `packages/auto-layout/test/v2-energy-invariants.test.ts` (new)
- `packages/auto-layout/test/v2-gate0-invariants.test.ts` (new)
- `packages/auto-layout/test/v2-gate0-phase.test.ts` (new)
- `packages/auto-layout/test/v2-routing-invariants.test.ts` (new)
- `packages/auto-layout/test/v2-engine.test.ts` (new)
- `packages/auto-layout/test/v2-calibration-round12.test.ts` (new)
- `packages/auto-layout/test/v2-calibration-round13.test.ts` (new)
- `apps/editor/src/features/auto-layout/auto-layout-protocol.ts`
- `apps/editor/src/features/auto-layout/auto-layout-core.ts`
- `apps/editor/src/features/auto-layout/auto-layout-core.test.ts`
- `scripts/auto-layout-eval.mjs`
- `scripts/auto-layout-review.mjs`
- `scripts/auto-layout-eval-v2.mjs` (new)

Out of scope (do not change):

- Default `v1` behavior when `options.engine` is omitted or `"v1"`
- `packages/model`, `packages/derived`, `packages/edit-engine`, `packages/spice`, `packages/netlist` schemas or core runtime semantics

## Steps

1. Wire `options.engine?: "v1" | "v2"` in `types.ts`, `auto-layout.ts`, `index.ts`, `auto-layout-protocol.ts`, and `auto-layout-core.ts`.
2. Implement `packages/auto-layout/src/v2/types.ts` and `packages/auto-layout/src/v2/energy.ts` (`checkGate0Integrity`, `computeEnergyV2`, `compareWithHumanReference`).
3. Implement Stage 1 `packages/auto-layout/src/v2/motif-compiler.ts`.
4. Implement Stage 2 `packages/auto-layout/src/v2/parametric-placer.ts`.
5. Implement Stage 3 `packages/auto-layout/src/v2/pathfinder-router.ts`.
6. Implement Stage 4 `packages/auto-layout/src/v2/label-and-emit.ts` and `packages/auto-layout/src/v2/plan-v2.ts`.
7. Add `--engine v1|v2` to `scripts/auto-layout-eval.mjs` and `scripts/auto-layout-review.mjs`, and create `scripts/auto-layout-eval-v2.mjs` for Human-anchored A/B benchmarking (Drawing + SPICE Netlist modes).
8. Add `packages/auto-layout/test/v2-energy.test.ts` and `packages/auto-layout/test/v2-engine.test.ts`, tune/iterate `v2` against `auto-layout-eval-v2.mjs`, run all acceptance gates, and record results in `tasks/T213-first-principles-layout-v2/report.md`.

## Acceptance

Run from the repository root; all must pass.

```bash
node scripts/auto-layout-eval-v2.mjs
pnpm check
pnpm deadcode
pnpm test:slow
```

## Notes for the implementer

- Keep all `v2` modules strictly deterministic (canonical `compareIds`, seeded PRNG, never `Math.random()`).
- Keep `v1` default behavior untouched while proving `v2` on `eval-v2` and unit tests.
- Do not commit, push, or open a PR yet; hand back after `report.md` is complete.
