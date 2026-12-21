# T294 — Preserve the terminal groups of a placed V2 schematic

- Branch: `codex/T294-v2-rail-integrity`
- Base: `main` at `473bd8402dc5c9cc768ee8dd248488e5d8680a21`
- Status: approved
- Plan review: self-checked against V2 emission, rail presentation, physical connectivity and edit replay

## Goal

Keep a valid V2 placement available when an optional supply-bar proposal would join
two physically separate trees with the same logical supply name. Reject the
proposal locally and try the next permitted span. Preserve final Gate 0 checks.

## Context

- The extra reference archive exposed one new V1 fallback after the supply-bar
  expansion. The fixed 256-case panel had no status changes on three runs.
- `v2/label-and-emit.ts` applies rail presentation before final label placement
  and integrity checks. `v2/power-rail-presentation.ts` tries several spans and
  adopts previews after route and visual checks. A transaction can merge base
  nets when the new bar overlaps an existing one. Logical resolution may still
  report an identical VDD. Final verification then rejects a whole placement.
- The first review reproduced a second case. Two disjoint port trees
  can already share a Base Net. The existing `terminalPartition` compares
  Base Net membership only. Preserve both that grouping and the actual
  connected components, independently of component IDs. Rail presentation
  never adds devices, so compare against the current staged document.

## Scope

- `packages/auto-layout/src/v2/power-rail-presentation.ts` only at the shared
  candidate acceptance step.
- Extend the internal `terminalPartition` in `packages/auto-layout/src/transaction.ts`
  to read either grouping. Retain default Base Net behavior and separate cache
  entries. This reuses the existing canonicalization for both checks.
- `packages/auto-layout/test/v2-motif-clarity.test.ts` for synthetic repeated
  supply networks, including a safe alternative.
- `docs/specs/auto-layout.md` and this plan.

Do not change rail generation, placement order, path search, route costs,
scoring, fallback or acceptance thresholds, V1, time limits, test budgets,
other agents' worktrees, package metadata or dependencies. No corpus inputs,
IDs, coordinates, generated pictures or local runs belong in the patch.

## Steps

1. Demonstrate the failure with synthetic loads, distinct physical trees
   sharing a logical name, and a bar proposal that overlaps the other tree.
   Check the actual replay, both forms of connectivity and the source.
2. Guard optional presentations using the existing partition helper. Keep
   a stop check before each partition read, including after preview. Try the
   next span if a proposed replacement changes either terminal partition.
   Reproduce a same-Base-Net join with named ports and assert physical
   separation in the replay.
3. Check the same topology with more headroom. A safe continuous bar
   should remain available. Exercise staged edits and label claims.
4. Repeat the fixed 256 editor inputs and two fixed seeds with Node 26.
   Compare with the unmodified base, then audit the supplemental archive
   including every status difference. Distinguish native output, refusal
   and fallback. Reuse visual evidence only for identical images.

## Acceptance

Run with Node 26 and pnpm 11.16.0 in the dedicated worktree.

```sh
pnpm --filter @icm/auto-layout... --filter @icm/render-svg... build
pnpm test:local packages/auto-layout/test/v2-motif-clarity.test.ts packages/auto-layout/test/v2-planar-junctions.test.ts --maxWorkers=2
pnpm test:local packages/auto-layout --maxWorkers=2
pnpm test:local apps/editor/src/features/auto-layout --maxWorkers=2
pnpm format:check
pnpm docs:check
pnpm engines:vendor:check
pnpm agent-docs:generated:check
pnpm components:check
pnpm typecheck
pnpm lint
pnpm deadcode
git diff --check
pnpm test:slow --maxWorkers=2
```

Use the frozen V2-256-T281 runner with ID digest
`4e8015ebc09c1b80e5f80c667c1d2d0c3d2dc9ad66e60201963593399dbdd789`.
Require no new fallback, refusal, invalid replay or electrical mismatch.
Run the editor timing paired with the early V2 baseline and check the
cumulative 50% allowance. Report single-case changes separately.
