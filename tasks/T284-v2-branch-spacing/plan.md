# T284 — Keep local bias paths and neighbouring branches readable in V2

- Branch: `codex/T284-v2-branch-spacing`
- Base: `6b207fcc64697811031ec16c3afada1ee10b57b7` (T282)
- Status: approved
- Plan review: self-checked against the initial placement, projection and replay paths

## Goal

Make adjacent branches easier to distinguish and keep the devices of
a local bias stage close enough to trace its reference current and
its driven legs. Preserve signal direction and readable output and
feedback paths. Verify the change on the frozen 256 drawings and
by independent visual comparison.

## Context

`plan-v2.ts:464-473` derives starts from primary placements before routing.
`intent-tracks.ts` uses pin direction and shared tracks. Aligned columns
and matched rows survive projection, but their separation can change
along the other axis. In the last visual review one reference pair moved
several rows away from its driver. A different layout squeezed together
two branches with a shared control. Both changes saved turns.

`topology-search.ts` ranks translated groups, then `topology.ts` checks
the complete emitted alternatives against one verified drawing. A global
drop in wire length or crowded crossings can mask a local loss of clarity.
The IR already supplies physical terminals, device channels, mirror groups,
stages, rails and signal direction. Use their identity across projections.

## Scope

- `packages/auto-layout/src/v2/intent-*.ts` for functional relationships,
  placement alternatives and spacing checks. Limit `plan-v2.ts`,
  `topology-search.ts` and `topology.ts` to scheduling, comparing and
  validating these starts.
- `packages/auto-layout/test/v2-branch-spacing*.test.ts`, the matching
  section in `docs/specs/auto-layout.md` and this task's plan and review.

Leave fixed-device routing to T283. Keep V1, annotations, scoring,
editor behaviour, guard thresholds, existing tests, public options
and limits unchanged. Keep drawings, inputs and runners local.

## Steps

1. Measure branch spacing and local control paths in the development
   split. Distinguish a bias chain from unrelated loads on one rail.
   Use synthetic positive and negative controls, including reflected
   or permuted layouts and ineligible starts.
2. Derive moves for connected branches from actual terminals and their
   directions. Project them together, respecting existing rows, columns
   and dedicated rail stubs. Avoid squeezing separate exits or stretching
   the path between the devices of a local reference.
3. Recheck projected placements after emission, including moves that
   carry a neighbour. Preserve fallback, cancellation and the existing
   connectivity, geometry, flow and feedback checks. Bound the work.
4. Compare all 256 cases against T282 using the same scorer. Separately
   report development, validation, historical and worst groups, status
   changes, spacing, crossings, visible turns, wire, energy, runtime and
   exceptions. Use independent readers with reversed A/B order and
   unchanged controls. Include regressions in the review.

## Acceptance

Use Node 26 and the pinned pnpm version.

```sh
pnpm --filter @icm/auto-layout... --filter @icm/render-svg... build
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

Use the local T281 runner with `--mode editor` and seeds 1 and 42.
SHA-256 of its fixed ID list is
`4e8015ebc09c1b80e5f80c667c1d2d0c3d2dc9ad66e60201963593399dbdd789`.
Require integrity, replay and unchanged terminal identities, with no
additional refusal or fallback. Check aggregate planning time against
the 50% allowance from the original V2 comparison as well as T282.
Exclude case IDs, names, reference positions, scores and sample
membership from all placement decisions.
