# T263 — Adaptive axis groups for multistage v2 placement

- Branch: `codex/T263-stage-axes`
- Base: `main` at `cf9ec49e`
- Status: approved
- Plan review: self-checked against the v2 compiler, placement search, router and delivery gates

## Goal

Allow long chains of symmetric stages to compete as several shorter columns.
Keep the original shared-axis option and let actual routed, validated drawings
decide. The 52-instance differential chain currently has 88 crossings, 184
visible corners and a width/height ratio of 0.24 at seed 1 and eight evaluations.

## Context

- `motif-compiler.ts` lines 739–749 records stages sharing a symmetry axis.
  `placer-symmetric-stage.ts` lines 558–586 stacks them vertically.
- `placer-search.ts` limits larger designs to six distinct routed candidates.
  `parametric-placer.ts` passes the same compiled circuit to every realization.
- `plan-v2.ts` filters drafting conflicts, routes candidates, checks Gate 0,
  compares emitted layouts and refines the winner. Keep these guards in place.

## Scope

Owned paths:

- `packages/auto-layout/src/v2/{placer-search,parametric-placer,placer-stage-axes}.ts`
- `packages/auto-layout/test/v2-stage-axes*.ts`
- `tasks/T263-stage-axes/{plan,report,review}.md`

Out of scope: editor defaults, v1, Algorithm B, persistent data, router and
energy weights, dependencies, generated files and changes to existing tests.

## Steps

1. Reproduce the tall chain from SPICE and add placement and full-route regressions.
2. Generate bounded alternatives in flow order for shared axes with four or
   more movable stages. Preserve shorter groups, fixed placements, stage-local
   symmetry, the source IR, cancellation and explicit search budgets.
3. Keep a shared-axis baseline, deduplicate placements and use the existing
   routed scoring and transaction pipeline. Compare four through ten stages.

## Acceptance

Run from the repository root:

```bash
pnpm --filter @icm/auto-layout... --filter @icm/render-svg... build
pnpm test:local packages/auto-layout/test/v2-
pnpm test:slow
pnpm typecheck
pnpm lint
pnpm deadcode
node scripts/auto-layout-eval-v2.mjs --out tmp/T263-eval
```

Expect passing checks. Verify the ten-stage chain has fewer crossings and
corners, a more legible aspect ratio, no fallback and no Gate 0 failure.
Compare all original benchmark cases including refusals. Record outcomes
and any unresolved limitations in the report.

## Notes for the implementer

Run locally without model API calls. Preserve one-evaluation and quick behavior.
