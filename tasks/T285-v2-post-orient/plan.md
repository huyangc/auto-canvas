# T285 — Post-topology V2 orientation, symmetric-pair alignment and guard-aware reconnection

- Branch: `codex/T285-v2-post-orient`
- Base: `codex/T283-v2-fixed-routing` at `54c3ac1fb9a2f092b60b20006f44c51c1d12edeb`
- Status: approved
- Plan review: self-checked against the code (`plan-v2.ts`, `module-flow.ts`, `congestion.ts`, `joint-routing.ts`, `signal-tracks.ts`, `intent-stubs.ts`)

## Goal

Eliminate avoidable post-topology wire bends, crowded crossings, and detours on V2 schematics by running guard-aware module/symmetric-pair track alignment and channel-preserving orientation polish after topology/functional-intent layout selection (under strict 10-metric functional non-regression), pre-filtering blocked body/pin/parallel-clearance proposals before they consume `R182`'s probe cap, and preserving direct stubs on repeated `"named-ground"` rails.

## Context

- `plan-v2.ts:875` runs `["single", "joint-groups", "orient"]` only in pre-topology `finishFlow`, before `topologyLayoutsV2`, `finishBranchSpacingV2`, and `finishIntentV2` replace the layout on ~70% of circuits; `polishFixed` (`plan-v2.ts:735-799`) only runs `"fixed"`.
- `signal-tracks.ts:152-160` evaluates `acceptReplay(proposed)` (which computes `functionalEnergy`) before cheap `movesClear`, `ambiguousContact`, and `promising(auditWithPairs)` checks when `shorten` is true.
- `module-flow.ts:165-176` (`blocked`) only checks `stationary` bodies with `0` margin and skips `run.a` / `run.b`, allowing candidate paths to cross other moving members in `members`, cross an endpoint's own symbol interior on non-terminal legs, violate `0.75 * grid` `tightGaps`, hit foreign pins, or lose clean `±2 * grid` corridors (`corridorPaths` in `joint-routing.ts:64-94` only probes `±1 * grid`). On V2-256 `dev`, 404 of 492 post-topology `joint-groups` proposals fail downstream audit/guard checks (`220` audit problems, `145` checkedDrawing tight-gap/guard failures, `39` `< 2 * grid` parallel-clearance failures).
- `groups(ir, incident)` (`module-flow.ts:52-85`) never yields `stage.symmetry.pairs` (`[leftId, rightId]`) or symmetric column pairs, and `mode === "orient"` (`module-flow.ts:492-549`) skips all paired devices without trying joint channel-preserving reflection of a matched pair.
- `intent-stubs.ts:6-42` checks `symbolId === net.markerSymbolId`, missing `"named-ground"` markers on repeated ground rails.

## Scope

Owned paths (may be created, edited or deleted):

- `tasks/T285-v2-post-orient/plan.md`
- `tasks/T285-v2-post-orient/review.md`
- `packages/auto-layout/src/v2/joint-routing.ts`
- `packages/auto-layout/src/v2/congestion.ts`
- `packages/auto-layout/src/v2/module-flow.ts`
- `packages/auto-layout/src/v2/plan-v2.ts`
- `packages/auto-layout/src/v2/intent-stubs.ts`
- `packages/auto-layout/src/signal-tracks.ts`
- `packages/auto-layout/test/v2-post-orient.test.ts`
- `docs/specs/auto-layout.md`

Out of scope (do not change):

- `packages/auto-layout/src/v2/energy*.ts` (reserved for the Neon-subagent evaluation round)
- `packages/auto-layout/src/v2/intent-choices.ts`, `intent-clearance.ts`, `intent-shifts.ts`, `intent-spacing.ts`, `intent-tracks.ts`, `topology-search.ts`, `topology.ts` (avoid conflicts with active sibling branch `T284`)
- `pnpm-lock.yaml`, dependencies, or private evaluation corpus files

## Steps

1. Add synthetic failing-first unit tests in `packages/auto-layout/test/v2-post-orient.test.ts` covering guard-aware `reconnect`/`corridorPaths` (`0.75 * grid` body clearance, endpoint interior clearance, foreign pin avoidance, `±2 * grid` parallel clearance), symmetric pair joint shift and joint channel reflection, post-topology `planAutoLayoutV2` polish with fixed-instance lock preservation, and `"named-ground"` `localStubs` detection. Confirm failure on baseline.
2. Extend `corridorPaths` (`joint-routing.ts`) with `±2 * grid` tracks and upgrade `module-flow.ts` + `congestion.ts` with guard-aware body/pin/envelope/parallel-clearance pre-filtering, symmetric pair groups in `groups(ir, incident)`, and joint channel-preserving pair reflections in `mode === "orient"`.
3. Reorder cheap `shorten` geometric filters ahead of `acceptReplay(proposed)` in `signal-tracks.ts`, and extend post-topology polish in `plan-v2.ts` to run `["joint-groups", "orient", "fixed"]` on unconstrained layouts (and `["fixed"]` on fixed/constrained layouts) under 10-metric `functionalEnergy` non-regression, followed by guarded `clearStruckLabels` when moved/turned devices affect annotations.
4. Add `"named-ground"` support in `repeatedRails`/`localStubs` (`intent-stubs.ts`), and update `docs/specs/auto-layout.md`.
5. Run all unit, slow, static, and 256-case V2 evaluations (`editor`, `seed 1`, `seed 42`), visually inspect rendered before/after schematics, and record results in `tasks/T285-v2-post-orient/review.md`.

## Acceptance

Run from `/private/tmp/auto-canvas-T285-v2-post-orient`; all must pass.

```bash
pnpm build
pnpm exec vitest run packages/auto-layout/test/v2-post-orient.test.ts
pnpm exec vitest run packages/auto-layout apps/editor/src/features/auto-layout
pnpm format:check
pnpm docs:check
pnpm typecheck
pnpm lint
pnpm deadcode
git diff --check
AUTO_CANVAS_N2S_PYTHON=/opt/homebrew/Caskroom/miniconda/base/bin/python3 pnpm test:slow --maxWorkers=2
```

Behavioral checks:

- Fixed/locked instances and user constraints remain completely stationary in post-topology polish (`allowDevicePolish = false`).
- On `V2-256` (`editor`, `seed 1`, `seed 42`), `ok` status count does not drop (`0` Gate 0 failures), total energy, visible corners, and wire length improve over T283 with `0` regressions on functional invariants.

## Notes for the implementer

- Never use TypeScript non-null assertions (`!`) in edited files so `oxlint` warnings do not increase above `5,600`.
- Keep all heuristics general and structural; never reference corpus case IDs, names, parameters, or coordinates.
