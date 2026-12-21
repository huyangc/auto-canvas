# T292 — V2 Structural Motif Clarity & Continuous Full-Span `VDD` Supply Rails (Cycle 3 Round 1)

- Branch: `codex/T292-v2-motif-clarity`
- Base: `main` at `9aa2d08cb358ddf1464cdd9020d92a113cee2a26`
- Status: approved
- Plan review: self-checked against `drawing-guards.ts`, `route-span.ts`, `post-topology-structure.ts`, `power-rail-presentation.ts`, and `docs/specs/auto-layout.md`

## Goal

Eliminate recurring structural motif defects and broken partial `VDD` supply bars in settled V2 auto-layout drawings (Cycle 3 Round 1 — Algorithm Optimization #1 under the strict 2-algorithm / 1-evaluation cadence) so parallel passive banks, multi-stage CMOS inverter cascades, feedback bridge passives, differential active-RC filters, cross-coupled tank varactors, standalone right-facing transistor controls (`MOS` + `BJT`), and series voltage-divider ladders with tap-driven blocks converge to textbook Razavi schematic layouts with continuous top `VDD` `power-rail` bars and zero Gate-0 regressions.

## Context

- `packages/auto-layout/src/drawing-guards.ts:460-464` exempts `bends` and `visibleCorners` when `functional?.extraCorners` permits extra corners (`b.visibleCorners <= allowedCorners`), but omits `sidewaysDepartures`, even though `visibleCorners = bends + sidewaysDepartures`. Likewise, `packages/auto-layout/src/v2/route-span.ts:294-330` omits `diffPassiveAsymmetry` from `repairedDefect` and omits `offCenterPassives`, `splitDividers`, `splitOutputColumns`, `reverseControls`, `standaloneRightGates`, and `diffPassiveAsymmetry` from `structDrop`.
- `packages/auto-layout/src/v2/post-topology-structure.ts:609-678` only unfolds `rightFacingBlocks` cascades, missing multi-stage complementary transistor (`PMOS`/`NMOS` or `PNP`/`NPN`) inverter cascades (`(P_k, N_k)` chained via `out_k === in_{k+1}`), centered horizontal feedback bridge passives, differential active-RC horizontal-axis mirror symmetry, drain-load-carrying cross-coupled varactor proposals, `BJT` + multi-transistor `standaloneRightGates` batch reflection, per-row column swaps, and vertical series resistor divider + stacked tap-driven block alignment.
- `packages/auto-layout/src/v2/power-rail-presentation.ts:247-331` only upgrades horizontal spans already sitting on the single highest `topY`; when multi-drop `VDD` supply routes step across elevations, only part of the supply trunk becomes a bold `power-rail` bar.

## Scope

Owned paths (may be created, edited or deleted):

- `packages/auto-layout/src/drawing-guards.ts`
- `packages/auto-layout/src/v2/plan-v2.ts`
- `packages/auto-layout/src/v2/route-span.ts`
- `packages/auto-layout/src/v2/post-topology-structure.ts`
- `packages/auto-layout/src/v2/power-rail-presentation.ts`
- `packages/auto-layout/test/v2-motif-clarity.test.ts`
- `docs/specs/auto-layout.md`
- `tasks/T292-v2-motif-clarity/plan.md`
- `tasks/T292-v2-motif-clarity/review.md`

Out of scope (do not change):

- `parametric-placer.ts`, `placer-*.ts`, `topology-cost.ts` (avoid colliding with open sibling PR #294)
- Evaluation energy formulas in `packages/auto-layout/src/v2/energy*.ts` (evaluation changes belong exclusively to Cycle 3 Round 3 `T294`)
- V1 layout engine and `R169` op-amp input pin polarity order

## Steps

1. Write failing-first unit/integration tests in `packages/auto-layout/test/v2-motif-clarity.test.ts` covering:
   - `sidewaysDepartures` allowance under `functional?.extraCorners` enabling parallel `R || L || C` bank row alignment when aligning introduces one sideways departure within `allowedCorners`;
   - Multi-stage complementary CMOS inverter cascade (`m >= 2`) strict left-to-right column ordering, uniform PMOS/NMOS row elevation, aligned `ground` markers, and inline input/feedback/output seating;
   - Continuous full-span top `VDD` `power-rail` bar synthesis across multi-drop supply terminals with stepped prior routes and safe route-anchored annotation handling;
   - Centered horizontal feedback bridge passive candidate (`offCenterPassives > 0 || displacedBridges > 0`) using legal `PoseOptionV2` pin orientation;
   - Differential active-RC horizontal-axis mirror symmetry candidate (`diffPassiveAsymmetry > 0 || offCenterPassives > 0 || displacedBridges > 0`);
   - Cross-coupled pair varactor/load outer & upper-tier seating carrying top drain loads onto the moved transistor channel columns;
   - Standalone right-facing `MOS` + `BJT` control reflection (individual + joint batch), per-row column swaps, and vertical series resistor divider + stacked tap-driven comparator alignment.
2. Update `packages/auto-layout/src/drawing-guards.ts` and `packages/auto-layout/src/v2/route-span.ts` to cover `sidewaysDepartures` under `allowedCorners` and include all structural clarity defect drops in `repairedDefect` / `structDrop`.
3. Implement general structural motif candidates in `packages/auto-layout/src/v2/post-topology-structure.ts` and full-span top `VDD` `power-rail` bar synthesis in `packages/auto-layout/src/v2/power-rail-presentation.ts`.
4. Update `docs/specs/auto-layout.md` to document the extended V2 structural clarity candidates, guard rules, and full-span `power-rail` bar synthesis.
5. Run all unit tests, static checks, `V2-256` (`editor`, `seed 1`, `seed 42`) against frozen `T291` snapshots, `79`-case `Gallery` Human-vs-V2 benchmark, and `pnpm test:slow`.

## Acceptance

Run from the repository root; all must pass.

```bash
pnpm --filter @icm/auto-layout test -- test/v2-motif-clarity.test.ts   # expected: 7/7 pass
pnpm --filter @icm/auto-layout test                                     # expected: 193/193 files pass
pnpm format:check && pnpm docs:check && pnpm typecheck && pnpm deadcode && pnpm lint  # expected: 0 errors
pnpm test:slow                                                          # expected: 18/18 files, 100/100 tests pass
```

Behavioral checks:

- Zero status regressions across all `3 × 256` `V2-256` runs (`editor`, `seed 1`, `seed 42`) and strictly lower total V2 energy under frozen `T291` `computeEnergyV2`.
- Strictly improved `Gallery` (`n = 79`) Human-vs-V2 win count and reduced V2-vs-Human total energy gap.

## Notes for the implementer

- Zero `!` non-null assertions (`@typescript-eslint/no-non-null-assertion`), zero corpus-specific IDs/names/coordinates, preserve `R169` input polarity order, and select two-pin passive/diode orientations strictly from `ir.instances.get(id)?.poses`.
