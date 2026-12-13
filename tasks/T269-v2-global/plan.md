# T269 — Initial V2 floorplans for connected functional branches

- Branch: `codex/T269-v2-global`
- Base: `main` at `15b11c9a`
- Status: approved
- Plan review: checked against the macro, stage, routing and integrity contracts.

## Goal

Generate topology-aware placements before routing. Keep functional
branches contiguous, allow parallel branches to occupy separate rows,
and compare actual routed drawings without sacrificing the incumbent.

## Context

The existing macro planner in placer-macro-floorplan.ts only clusters
larger circuits. Its second row is a contiguous cut. placer-search.ts
already offers flow, graph and folded seeds with protected finalist
counts. plan-v2.ts finishes a single selected drawing. Keep that path
available, including failures, recovery and the budget for its seeds.

## Scope

- `packages/auto-layout/src/v2/{placer-functional,placer-macro-floorplan,parametric-placer,plan-v2,route-span}.ts`
- `packages/auto-layout/src/v2/placer-pin-alignment.ts` for cooperative cancellation
  inside the existing placement sweeps. Independent review found they could
  outlast the new generation reserve despite the outer cutoff.
- `packages/auto-layout/test/v2-functional-floorplan.test.ts`
- `docs/specs/auto-layout.md` and this plan.

Keep V1, editor defaults, scoring, test limits, reference data and APIs
unchanged. No example identifiers or reference placement targets.

## Steps

1. Measure the current public planner on all inputs and characterize
   the compiled stages. Reproduce parallel and feedback paths on synthetic
   circuits. Verify complete, distinct, deterministic initial placements.
2. Use signal connectivity, directed flow, rail and feedback roles to
   assign coherent modules to rows and order them. Keep symmetry groups,
   shared axes and columns indivisible.
3. Shortlist distinct initial placements, route and emit within a bounded
   optional budget. Validate replayed topology and compare with the ordinary
   finished drawing. Preserve fixed, skipped, quick and interrupted plans.
4. Run the complete paired comparison including the fixed original tail.
   Report changes, unchanged results, costs, fallback and refusal counts.

## Acceptance

```sh
pnpm --filter @icm/auto-layout... --filter @icm/render-svg... build
pnpm test:local packages/auto-layout/test --maxWorkers=4
pnpm test:slow --maxWorkers=3
pnpm typecheck
pnpm lint
pnpm format:check
pnpm docs:check
pnpm deadcode
```

Verify SHA-256 and equal seed and search settings on 661 Gallery, 462
SPICE, 101 LOADBench and 864 flat CircuitGenome inputs. Require no lost
passes, new fallbacks or worse total energy, crossings, visible corners
or wire length. Keep all rendered drawings outside the repository.
