# T289 — Clarify V2 circuit structures, restore bold VDD power-rail bars, and repair hidden-companion separated labels

- Branch: `codex/T289-v2-structural-clarity`
- Base: `main` at `0e5d350c34a5352036b93646ccdced8e57efc867`
- Status: approved
- Plan review: self-checked against the code, the 79-circuit Human-vs-V2 Gallery benchmark, and the blind Neon (`Gemini Neon (High)`) Human-vs-V2 structural clarity audit

## Goal

Close the top circuit-structure and schematic-drafting gaps between V2 auto-layout and human-drawn reference schematics exposed by the 79-case Human-vs-V2 Gallery benchmark and blind Neon (`Gemini Neon (High)`) visual audit: restore bold `presentation: "power-rail"` `VDD` supply bars on `power-label` / authored `power-rail` nets, repair wire-separated instance designators blocked by hidden `instance-value` companions, deduplicate symmetric supply-track trials, and add a post-topology structural-clarity pass that aligns offset symmetric cascode/load stacks, row-aligns parallel two-pin passive banks (`R || L || C`), straightens single-branch vertical DC current columns, flanks cross-coupled drain loads symmetrically outside the `"X"` core, and unfolds same-column stacked forward cascades and elevated/interior power & port elements.

## Context

- Quantitative benchmarking of `T288` (`0e5d350c`) against all 79 native-routed human-drawn `Gallery` schematics and blind Neon (`Gemini Neon (High)`) evaluation across 8 stratified quantile pairs (`HDEV-1`–`HDEV-8`) identified four recurring causes where human drawings beat V2:
  1. **Dropped `presentation: "power-rail"` bold `VDD` supply bars (`label-and-emit.ts:438, 772`)**: `@icm/render-svg` (`render.ts:241, 482, 791`) draws the bold Razavi `VDD` supply bar via `route.presentation === "power-rail"` on `powerDomain === "vdd"` nets (`transaction-routing.ts:321-402`). V2 deleted all source routes and emitted replacement routes with `presentation: undefined` (and emitted singleton `needsPowerStub` `VDD` nets as bare vertical wires with no horizontal bar), stripping the bold `VDD` bar on 50% of `HDEV` pairs (`HDEV-4`, `HDEV-6`, `HDEV-7`, `HDEV-8`).
  2. **Hidden `instance-value` companions disabling `clearStruckLabels` (`clear-struck-labels.ts:253-269`)**: `rows` counted every object-anchored annotation in `final.annotations`—including `visible: false` `instance-value` annotations—making `rows.get(objectId) === 2` on almost all `Gallery` parts and preventing `clearStruckLabels` from re-seating wire-separated designators (`wireSeparatedLabels: Human = 0 vs V2 = 5`). In addition, `plan-v2.ts:881` skipped `clearStruckLabels` whenever `polishFixed` did not change routes.
  3. **Post-topology structural fragmentation (`plan-v2.ts:780-905`)**: After `topologyLayoutsV2` / `finishIntentV2`, settled layouts can still exhibit:
     - horizontally offset upper vs lower symmetric cascode/differential groups (`brokenStacks > 0`, e.g. PMOS cascode load shifted off the NMOS differential axis);
     - parallel two-pin passive banks (`R || L || C` sharing the exact same two nets) staggered across different `y` rows (`misalignedLoads > 0` / `parallelSeparation > 0`);
     - single-branch series supply-to-ground DC current paths staggered into multi-column staircases or non-monotonic `y` (`brokenStacks > 0`);
     - symmetric two-pin drain loads/diodes wedged horizontally _inside_ a `cross-coupled-pair` `(x_L, x_R)` instead of flanking outside the `"X"` gate core;
     - direct forward stages (`A -> B`) stacked in the same `x` column causing backward S-bends, or unlowered elevated `ground` markers / interior rail sources / interior signal ports.
  4. **Duplicate symmetric moves in `supplyPlacements` (`intent-supply.ts:167-213`)**: Expanding `alignedBranches` on `M1` and then on its mirror mate `M2` yields identical `Change[]` proposals twice against the 6-trial supply search cap.
- Sibling PR #294 (`codex/T287-v2-global-flow`) is currently open on `parametric-placer.ts`, `placer-flow*.ts`, `placer-functional.ts`, `placer-macro-floorplan.ts`, `placer-stages.ts`, and `topology-cost.ts`. Keeping `T289` inside dedicated post-topology/emission modules plus `clear-struck-labels.ts` and `intent-supply.ts` avoids merge conflicts with `T287`.

## Scope

Owned paths (may be created, edited or deleted):

- `packages/auto-layout/src/clear-struck-labels.ts`
- `packages/auto-layout/src/drawing-guards.ts`
- `packages/auto-layout/src/v2/intent-supply.ts`
- `packages/auto-layout/src/v2/label-and-emit.ts`
- `packages/auto-layout/src/v2/plan-v2.ts`
- `packages/auto-layout/src/v2/post-topology-structure.ts`
- `packages/auto-layout/src/v2/power-rail-presentation.ts`
- `packages/auto-layout/src/v2/route-span.ts`
- `packages/auto-layout/test/v2-structural-clarity.test.ts`
- `docs/specs/auto-layout.md`
- `tasks/T289-v2-structural-clarity/plan.md`
- `tasks/T289-v2-structural-clarity/review.md`

Out of scope (do not change):

- `packages/auto-layout/src/v2/parametric-placer.ts`, `placer-flow*.ts`, `placer-functional.ts`, `placer-macro-floorplan.ts`, `placer-stages.ts`, `topology-cost.ts`
- Legacy `v1` layout engine and Gate 0 electrical equivalence rules
- `pnpm-lock.yaml`

## Steps

1. Write failing-first synthetic unit and integration tests in `packages/auto-layout/test/v2-structural-clarity.test.ts` covering:
   - bold `presentation: "power-rail"` restoration/synthesis on multi-drop and singleton `power-label` `VDD` nets (with `power-label` seated above the horizontal rail bar and `@icm/render-svg` emitting `data-route-presentation="power-rail"`);
   - `clearStruckLabels` repairing a wire-separated `instance-label` even when its owning device also owns a hidden (`visible: false`) `instance-value` annotation;
   - `supplyPlacements` deduplicating symmetric companion moves;
   - post-topology structural-clarity polish aligning offset symmetric cascode stacks, row-aligning parallel `R || L || C` passive tanks, straightening staggered vertical series DC current columns, and flanking cross-coupled drain loads outside the `"X"` core.
2. Implement `packages/auto-layout/src/v2/power-rail-presentation.ts` and wire it into `label-and-emit.ts` (before `followNetLabels`) and idempotently after `polishSettledSteinerRoutesV2` in `plan-v2.ts`.
3. Fix `clear-struck-labels.ts` so `rows` counts only visible or locked object-anchored annotations, and invoke `clearStruckLabels` in `plan-v2.ts` whenever label-separation/strike defects remain on the settled drawing.
4. Add `seen` deduplication to `supplyPlacements` in `packages/auto-layout/src/v2/intent-supply.ts`.
5. Implement `packages/auto-layout/src/v2/post-topology-structure.ts` (`polishStructuralClarityV2`, aligning exact conducting channel pin columns and unfolding same-column stacked directed-block cascades), extend `repairedDefect` in `route-span.ts` and `ownLandingJunctions` / `< 6`-instance single-row aspect-ratio exemption in `drawing-guards.ts` so valid structural-clarity reroutes are not falsely vetoed by own-pin T-junction landings, and call `polishStructuralClarityV2` inside `polishFixed` (`plan-v2.ts`) when `allowDevicePolish === true`, guarded by `bestRoutedDrawingV2(..., true)`, `checkedDrawing`, and `nonRegressing`.
6. Update `docs/specs/auto-layout.md` and run full static checks, unit tests, `pnpm test:slow`, `V2-256` (`editor`, `1`, `42`), and the 79-case Human-vs-V2 Gallery benchmark.

## Acceptance

Run from the repository root; all must pass.

```bash
pnpm build
pnpm exec vitest run packages/auto-layout/test/v2-structural-clarity.test.ts
pnpm exec vitest run packages/auto-layout apps/editor/src/features/auto-layout --maxWorkers=2
pnpm format:check
pnpm docs:check
pnpm typecheck
pnpm lint
pnpm deadcode
git diff --check
AUTO_CANVAS_N2S_PYTHON=/opt/homebrew/Caskroom/miniconda/base/bin/python3 pnpm test:slow --maxWorkers=2
```

Behavioral checks:

- Zero new TypeScript `!` non-null assertions (`oxlint` warning count `<= 5,594`).
- Zero corpus-specific identifiers, names, parameters, or hardcoded coordinates.
- Net quantitative gains on `V2-256` across `editor`, `seed 1`, and `seed 42` with zero Gate 0 or status regressions, and clear improvement on the 79-case Human-vs-V2 Gallery benchmark.
