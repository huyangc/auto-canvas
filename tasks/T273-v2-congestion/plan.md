# T273 — Congestion-aware V2 placement and rerouting

- Branch: `codex/T273-v2-congestion`
- Base: `main` at `4123f924`
- Status: approved
- Plan review: checked the global generator, router and replay guards.

## Goal

Reduce visible crossings and corners using the topology of inter-module
signals, the order and orientation of functional units, and joint changes
to congested wiring. Keep the previous result if a trial fails.

## Context

The initial floorplan search in placer-functional.ts orders units mainly
by span and flow direction. The joint pass in module-flow.ts selects paths
for rigid translations and fixed endpoints. A shorter connection can be
blocked by the order of two modules or by the location of a nearby tap.

## Scope

- `packages/auto-layout/src/v2/{congestion,placer-functional,plan-v2,route-span,module-flow,joint-routing}.ts`
- `packages/auto-layout/src/shared-track.ts` to preview orientation and position together before replay
- `packages/auto-layout/test/v2-congestion.test.ts`
- `docs/specs/auto-layout.md` and this plan

Preserve V1, scoring, transaction and integrity requirements, fixed objects,
defaults, timeouts and fallbacks. Use no case ids, rankings or human drawings
for generation or selection.

## Steps

1. Compare structural estimates of congestion and candidate module orders
   before routing. Explore joint changes around crossing nets.
2. Evaluate alternatives against the verified V2 winner. Cap expansion and
   respect cancellation. Retain only strategies with measured benefits.
3. Cover geometry, determinism and search limits with synthetic tests.
   Run all 2,088 inputs with matched hashes, budgets and seed. Report
   per-dataset results, the fixed bottom 50 and a second-seed sample.

## Experiment decision

On all 2,088 inputs, a separate initial floorplan trial using link
interleaving and row inversions improved three drawings, removing four
crossings and nine corners at the cost of an additional placement and
routing run. Exchanging module sites improved none. Defer those initial
ordering changes. Keep the post-route trials of channel reflection,
passive rotation and simultaneous lead routing. Record final matched
results, including the second seed and fixed bottom 50, on the PR.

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

No new refusals, fallbacks or increases in energy, wire length, crossing
count, visible corners or guarded absolute defects on any input.
