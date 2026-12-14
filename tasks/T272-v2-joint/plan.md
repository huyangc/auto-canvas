# T272 — Joint routing across V2 module boundaries

- Branch: `codex/T272-v2-joint`
- Base: `main` at `f67ef446`
- Status: approved
- Plan review: checked against the R182 drawing guards and native V2 module flow.

## Goal

Reduce crossings and visible corners by choosing paths for related boundary
leads together. Preserve the verified winner whenever an alternative fails.

## Context

In module-flow.ts, reconnect ranks just one path per lead before checking
the combination. Even an unobstructed, shorter splice can be lost when a
direct elbow causes a crossing. Opposing leads compete for the same corridor.

## Scope

- `packages/auto-layout/src/v2/{module-flow,joint-routing,plan-v2}.ts`
- `packages/auto-layout/src/signal-tracks.ts` for bounded replay
- `packages/auto-layout/test/v2-module-flow.test.ts`
- `docs/specs/auto-layout.md` and this plan

Keep V1, defaults, metrics, integrity checks, timeouts, constraints, locked
objects and fallbacks. No case identifiers, reference geometry or corpus
ranking in the planner.

## Steps

1. Reproduce the blocked elbow and interacting leads on synthetic inputs.
2. Generate bounded alternatives for affected leads, including retained
   bends. Score interactions with fixed and selected segments together.
3. Reuse full source replay, gate checks, port and alignment protection.
   Respect deadlines and cancellation. Bound candidates and live states.
4. Compare all 2,088 inputs against the previous main with identical hashes,
   seeds and budgets. Include the fixed bottom 50 and a second seed sample.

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

No lost passes, new fallbacks or increases in absolute defects, wire length
or energy on any input. Keep measured evidence outside the repository.
