# T288 — Calibrate V2 visual aesthetics and readability evaluation (`computeEnergyV2` & finalist ranking)

- Branch: `codex/T288-v2-visual-energy`
- Base: `main` at `79af7c53266334ee461b4581fe3dc7e9a55a9341` (stacked on merged `T286` PR #293 `ec6a38caa94ad2203a6a21a0a0f2ef0f72332730`)
- Status: approved
- Plan review: self-checked against the code and 3 blind Neon (`Gemini Neon (High)`) visual audit panels on `dev`

## Goal

Align V2 layout evaluation (`computeEnergyV2` / `functionalEnergy`) and Stage-4 candidate ranking with human analog schematic aesthetics (美观度) and circuit readability (可读性) identified by 3 parallel Neon visual subagents across `dev` schematics, closing structural/readability blind spots without corpus-specific rules or breaking existing Energy v2 invariants.

## Context

- Visual audit of 24 `dev` schematics across 3 Neon (`Gemini Neon (High)`) visual evaluation subagents exposed 6 general evaluation & ranking blind spots (causing baseline `computeEnergyV2` to match only `1/6` blind pairwise Neon preferences on `Cohort 3`):
  1. **Dead `motifIntrusions` on emitted V2 layouts (`energy-helpers.ts:611`)**: `recognizeStructures(recognizerDoc, roles)` treats `document.layoutGroups` as already-claimed persisted IDs (`recognize.ts:517`), returning `[]` on 100% of V2-emitted schematics (`588` recognized motif structures across `96` `dev` cases were skipped!). Furthermore, wide split `pairCore` checks (`energy-helpers.ts:676`) required strict vertical containment (`b.y > minY && b.y + b.height < maxY`) within a single transistor height, missing adjacent wedged columns overlapping `>= 50%` of the pair's vertical corridor.
  2. **Unpriced wire-through-label strikes & wire-separated designators (`energy.ts`, `drawing-guards.ts:360`)**: `computeEnergyV2` checked symbol-vs-label (`countTrueLabelClearanceV2`) and label-vs-label (`labelOverlaps`), but assigned zero cost when a wire stroke physically intersected a visible label's `inkBounds` (`wireStruckLabels`) or crossed between an `instance-label` and its owning symbol (`wireSeparatedLabels`).
  3. **Unpriced DC potential stratification defects (`elevatedGroundMarkers` & `buriedRailSources`)**: In non-horizontally-mirrored schematics, `ground` markers floating above active core devices in the same column band (`y < maxY - 2 * grid` with core devices strictly below) and rail-connected `voltage-source`s wedged horizontally inside the active circuit core (`minCoreX + 2 * grid < x < maxCoreX - 2 * grid`) received zero Energy v2 penalty.
  4. **Unpriced routed interior signal ports, tight port-grazing wires, and 4-way `+` cross-junctions**: `interiorSignalPorts` was computed (`energy.ts:638`) with weight `0`; foreign wires tightly grazing (`<= 2.5 * grid`) an enclosed signal port contact cost less than a single crossing; and degree-`>= 4` free wire cross-junctions (`fourWayJunctions`) received zero penalty relative to staggered T-junctions.
  5. **Extreme horizontal ribbon aspect ratio hidden inside `space < 1` (`energy.ts:695, 738`)**: Stretching a multi-device (`>= 6` devices) schematic from `2.4:1` to `3.8:1` added `< 0.3` total energy because `aspectPenalty` only entered `space < 1`.
  6. **Stage-4 finalist & functional candidate selection blindness (`plan-v2.ts:111, 725`, `route-span.ts:250`)**: `rankEmittedCandidatesV2` and `compare` (`generateFunctionalCandidatesV2` / `moduleRowCandidatesV2`) scored complete routed drawings with `drawingEnergy` (`routingEnergyV2`) instead of `functionalEnergy` (`computeEnergyV2`), ignoring all 10 `functionalDefects`, `crowdedCrossings`, and finished-drawing readability metrics.
- `R184` (`clearStruckLabels`), `R184-drafting`, and `R186` (`alignCaptionLines`) rely on `drawingEnergy` (`routingEnergyV2`) remaining invariant (`equalJsonValue(next, energy)`) under caption-only moves (`drawing-guards.ts:351-368`). Keeping caption/finished-drawing readability penalties inside `computeEnergyV2` (`assess()`) preserves 100% compatibility with caption passes while empowering `computeEnergyV2` and finalist selection.

## Scope

Owned paths (may be created, edited or deleted):

- `packages/auto-layout/src/v2/energy-visual-readability.ts`
- `packages/auto-layout/src/v2/energy-helpers.ts`
- `packages/auto-layout/src/v2/energy.ts`
- `packages/auto-layout/src/v2/types.ts`
- `packages/auto-layout/src/v2/plan-v2.ts`
- `packages/auto-layout/src/v2/post-topology-steiner.ts`
- `packages/auto-layout/src/v2/route-span.ts`
- `packages/auto-layout/test/v2-visual-energy.test.ts`
- `docs/specs/auto-layout.md`
- `tasks/T288-v2-visual-energy/plan.md`
- `tasks/T288-v2-visual-energy/review.md`

Out of scope (do not change):

- Sibling `intent-*.ts` and `topology*.ts` modules
- Legacy `v1` layout engine and `Gate 0` validity semantics
- Existing unit & invariant assertions in `v2-energy-invariants.test.ts`, `v2-functional-energy.test.ts`, `v2-round13-objective-eval.test.ts`, `v2-round20-port-clearance.test.ts`
- `pnpm-lock.yaml`

## Steps

1. Write failing-first synthetic unit & integration tests in `packages/auto-layout/test/v2-visual-energy.test.ts` covering:
   - `motifIntrusions` invariance when `document.layoutGroups` is populated and vertical corridor overlap inside split differential pairs;
   - `wireStruckLabels` and `wireSeparatedLabels` detection & energy ordering;
   - `elevatedGroundMarkers` and `buriedRailSources` detection (and horizontal-mirror exemption);
   - routed `interiorSignalPorts`, `tightGrazedPorts`, and subdivision-invariant `fourWayJunctions`;
   - extreme ribbon aspect-ratio penalty in `computeEnergyV2` (`devices.length >= 6`);
   - `selectBestEmittedCandidateV2` / `planAutoLayout` choosing functionally and visually cleaner finalists via `functionalEnergy`.
2. Create `packages/auto-layout/src/v2/energy-visual-readability.ts` implementing `assessVisualReadabilityV2` (zero `!` assertions, scale-normalized, subdivision-invariant) and wire its diagnostic counts & additive `extra` penalty into `computeEnergyV2` (`energy.ts` & `types.ts`).
3. Fix `recognizeStructures({ ...recognizerDoc, layoutGroups: [] }, ...)` in `energy-helpers.ts` (`countMotifIntrusionsV2`, `computeForwardFlowV2`) and `energy.ts` (`compareWithHumanReference`), plus `>= 50%` vertical corridor overlap for split `!compact` `pairCore` motifs.
4. Upgrade `rankEmittedCandidatesV2` (`plan-v2.ts`), `polishFixed` `nonRegressing` (`plan-v2.ts`), and `bestRoutedDrawingV2` when invoked from `compare` (`plan-v2.ts` / `route-span.ts`) to rank complete routed candidates using `functionalEnergy` (`computeEnergyV2`).
5. Update `docs/specs/auto-layout.md` to document the visual aesthetics & readability terms in Energy v2.
6. Run full static checks, unit tests, `pnpm test:slow`, `V2-256` (`editor`, `1`, `42`), and blind randomized Before/After visual evaluation via **Neon (`Gemini Neon (High)`)** subagents across changed `dev` and held-out `test` schematics.

## Acceptance

Run from the repository root; all must pass.

```bash
pnpm build
pnpm exec vitest run packages/auto-layout/test/v2-visual-energy.test.ts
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

- All existing Energy v2 invariants (`v2-energy-invariants.test.ts`, `v2-functional-energy.test.ts`, `v2-round12a-energy.test.ts`, `v2-round13-objective-eval.test.ts`, `v2-round20-port-clearance.test.ts`) pass unchanged.
- Cohort 3 pairwise agreement with blind Neon visual judgments improves from `1/6` to `6/6`.
- Blind randomized Before/After Neon (`Gemini Neon (High)`) visual evaluation on changed `V2-256` schematics confirms clear net improvement in both aesthetics and readability across `dev` and held-out `test`, with zero Gate 0 or status regressions.

## Notes for the implementer

- Zero TypeScript `!` non-null assertions in all new/edited code.
- Zero corpus-specific identifiers, names, parameters, or coordinates.
