# T268 — Coordinate native V2 branches and feedback paths

- Branch: `codex/T268-v2-floorplan`
- Base: `main` at `eba4cfeb`
- Status: approved
- Plan review: checked against the placement, replay, drafting and drawing contracts.

## Goal

Improve the geometry of whole stages, vertical branches and long return
paths. Carry the labels and drafting with their owners. Accept only a
verified improvement over the current V2 drawing, including the span pass.

## Context

The native winner is finished in v2/plan-v2.ts. The route-span pass moves
one alignment unit. channel-compaction.ts verifies a monotone map after
replay but leaves two tracks at each projection and skips drafting.
The prior 50 highest-energy diagrams have unusually wide layouts and
long return paths. They are a fixed evaluation cohort, never algorithm inputs.

## Scope

- `packages/auto-layout/src/v2/{plan-v2,route-span,branch-packing}.ts`
- `packages/auto-layout/src/{channel-compaction,drawing-guards}.ts` for shared verification and V2-only packing.
- `packages/auto-layout/test/v2-branch-packing.test.ts`
- `docs/specs/auto-layout.md` and this plan.

Keep V1, scoring, editor defaults, fixtures and other passes unchanged.
No reference placement targets, per-example constants or paid services.

## Steps

1. Use the existing public V2 plan, replay, Gate 0 and Energy v2 boundaries
   to check final wires, branch alignment and annotation attachment on
   synthetic circuits. Preserve fixed, stopped and constrained results.
2. Compare coordinated movements of related columns and vertical groups.
   Keep current paths as constraints for feedback and rail lanes. Respect
   group envelopes, obstacles, grid, symmetry, labels and interfaces.
3. Check that drafting follows the same owner and that replay preserves
   the topology. Reject unverified, more expensive or less readable outcomes.
4. Compare all inputs against the merged branch and inspect the 50-case
   subset separately. Record any CPU and coverage trade-offs.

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

Replay all 2,088 inputs with seed 1 and unchanged search options. Compare
the same input hashes, no new refusals or fallbacks, no higher energy,
crossings, visible corners or wire length. Keep drawings and private
benchmark files outside the repository.
