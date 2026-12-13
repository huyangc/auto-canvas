# T267 — Shorter native v2 drawings

- Branch: `codex/T267-v2-routing`
- Base: `main` at `49561704`
- Status: approved
- Plan review: self-checked against placement, routing, emission and drawing guards.

## Goal

Reduce excess wire, visible corners and crossings in native v2 output.
Preserve a completed drawing whenever an alternative cannot be verified.
Do not retire v1 unless v2 dominates it and no longer requires legacy fallback.

## Context

Across the original 50 highest-energy v2 Gallery drawings, 44 had longer
wire and 43 more corners than the published drawing. Only three references
in that group have human provenance labels. Keep the original cohort fixed.
The existing R183 removes empty strips only when drawn vertices allow it.
Placement candidates can also close gaps obstructed by an old route if
they are routed afresh and checked after emission.

## Scope

- `packages/auto-layout/src/v2/{plan-v2,route-span}.ts`
- `packages/auto-layout/src/drawing-guards.ts` for a separate whole-route comparison. Preserve existing local passes.
- `packages/auto-layout/test/v2-route-span.test.ts`
- `docs/specs/auto-layout.md` and this task directory.

Keep v1, Algorithm B, public options, score weights, fixture data and
editor defaults unchanged. No case identifiers or reference placements in
the algorithm. No API-key jobs.

## Steps

1. Compare the published drawings and both engines. Measure the full
   cohort and the subset with clean source integrity separately.
2. Test deterministic alternative placement and rerouting on synthetic
   circuits. Derive moves from terminal spans and movable units in the
   native candidate. Bound additional work and stop on cancellation.
3. Compare fully replayed results against the finished incumbent, including
   native integrity, crossings, wire, bends, structure and caption guards.
4. Replay the entire original dataset. Track coverage, fallbacks, outliers
   and runtime separately. Do not count a v1 fallback as a native win.
   Document remaining limitations and evaluate legacy retirement separately.

## Acceptance

```sh
pnpm --filter @icm/auto-layout... --filter @icm/render-svg... build
pnpm test:local packages/auto-layout/test --maxWorkers=4
pnpm test:slow --maxWorkers=3
pnpm typecheck
pnpm lint
pnpm format:check
pnpm docs:check
```

Use the same 661 Gallery inputs and seed 1 with the Mode A budgets.
Use the same 563 imported netlists and 864 flat CircuitGenome projects.
Require no new refused or invalid results, no extra fallbacks, and no
worse energy or absolute crossing, corner and length counts on paired
outputs. Keep local evaluation artifacts outside the repository.
