# T271 — V2 inter-module flow and orthogonal routing

- Branch: `codex/T271-v2-corners`
- Base: `main` at `7aa75e7e`
- Status: approved
- Plan review: checked against V2 native selection, channel and drawing replay contracts.

## Goal

Reduce crossing counts and visible corners by planning connections and
module locations together. Preserve the completed V2 result unless replay
verifies a strict improvement. No case identifiers or reference geometry.

## Context

The global generator in placer-functional.ts optimizes a span-based model.
The module pass in placer-module-layout.ts adjusts matched rows. The track
passes in signal-tracks.ts mainly try short branches or rigid slides.
A bend can be cheaper to eliminate by shifting a whole support branch,
or by finding a clearer orthogonal channel across a module boundary.

## Scope

- `packages/auto-layout/src/v2/{module-flow,plan-v2,energy-helpers,placer-functional,route-span}.ts`
- `packages/auto-layout/src/{signal-tracks,drawing-guards,drawing-candidates,track-candidates}.ts`
- `packages/auto-layout/test/v2-module-flow.test.ts`
- `docs/specs/auto-layout.md` and this plan.

Keep V1 and its defaults, energy and integrity definitions, test limits,
public APIs, locked items and existing recovery paths intact.

Repeated CI timeouts also occurred on the base revision. A CPU profile
identified repeated implicit netlist signatures in verified drawing trials.
Include single-plan reuse for immutable snapshots and early rejection on
mandatory score limits. Compare every output with the pre-reuse version.
Keep the integrity tests for all accepted moves and all test time limits.

## Steps

1. Measure the distribution of crossings and corners on the previous
   release. Explore cross-stage signal corridors, two-dimensional
   placement and hierarchical grouping of coupled columns and branches.
2. Compare bounded proposals by projected crossing and corner changes.
   Validate translations and routes together through the real transaction
   and drawing guards. Retain useful variants only.
3. Add synthetic tests for improved geometry, connectivity, determinism
   and search limits. Check all 2,088 inputs with identical hashes,
   seeds and evaluation budgets. Report gains and losses by dataset,
   including the original bottom 50 and an alternate seed sample.

## Acceptance

```sh
pnpm --filter @icm/auto-layout... --filter @icm/render-svg... build
pnpm test:local packages/auto-layout/test --maxWorkers=4
pnpm test:slow --maxWorkers=3
pnpm typecheck
pnpm docs:check
pnpm format:check
pnpm lint
pnpm deadcode
```

Require no lost passes, new fallbacks or worse absolute defects, energy
or wire length. Save benchmark and visual evidence outside the repository.
