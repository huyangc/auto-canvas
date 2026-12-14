# T270 — Reconstruct matched branches within V2 stages

- Branch: `codex/T270-v2-modules`
- Base: `main` at `9b3ea6df`
- Status: approved
- Plan review: checked against V2 symmetry, placement and routed channel contracts.

## Goal

Recognize complete paired branches inside a symmetric stage and allow
different internal layouts while maintaining the common axis and column
membership. Keep an alternative only after actual routing or replay,
integrity and readability checks.

## Context

The initial functional graph in placer-macro-floorplan.ts treats symmetric
stages as atomic. The radial order inside a stage is determined by
layoutSymmetricStageColumns. Existing branch packing ties entire device
groups and only tries motion toward a page margin. These choices can
preclude internal reordering and balanced compaction.

## Scope

- `packages/auto-layout/src/v2/{placer-module-layout,placer-functional,branch-packing,plan-v2,route-span,placer-symmetric-stage}.ts`
- `packages/auto-layout/test/v2-module-layout.test.ts`
- `docs/specs/auto-layout.md` and this plan.

Keep V1, scoring, the existing search and its recovery, fixed devices,
constraints, edits and external APIs intact. No dataset identifiers or
reference coordinates in production code.

## Steps

1. Inspect compiled paired columns and the geometric restrictions of
   both initial layout and compaction. Use synthetic tests to reproduce
   unsuccessful placements.
2. Recognize whole branch units, use signal connectivity to guide
   internal arrangement and test symmetric spacing toward the actual
   stage axis. Bound the search and respect cancellation.
3. Compare alternatives to the incumbent using existing replay checks.
   Keep only empirically useful alternatives.
4. Check every input with the same SHA-256, seed and evaluation budgets
   as the baseline. Compare status, fallbacks, energy and absolute defects.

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

Report 661 Gallery, 462 SPICE, 101 LOADBench and 864 flat CircuitGenome
results including the original bottom 50. Require no lost passes, new
fallbacks or worse total energy, crossings, visible corners or wire length.
Store images and benchmark output outside the repository.
