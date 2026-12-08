# T248 — M/L/XL Layout Quality (Congestion Relocation & Outer Corridors) and OOD Topology Generalization

- Branch: `task/T248-v2-ml-corridor-and-ood`
- Base: `main` at `ed6cd4307ef46fb4ce735f64b03d99a11abdc1b9`
- Status: approved
- Plan review: self-checked against `packages/auto-layout/src/v2/post-route-refine.ts`, `packages/auto-layout/src/v2/router-rails.ts`, `packages/auto-layout/src/v2/pathfinder-router.ts`, `packages/auto-layout/src/v2/motif-compiler.ts`, `packages/auto-layout/src/v2/placer-stages.ts`, and `packages/auto-layout/src/v2/placer-macro-floorplan.ts`

## Goal

Improve `v2` layout quality on medium/large/extra-large circuits (`7–25+` devices) and out-of-distribution (OOD) analog topologies via four general, first-principles structural and routing improvements:
1. Congestion-driven single-device relocation in Stage 3.5 (`post-route-refine.ts`) targeting movable passive/auxiliary devices whose nets cause the highest crossing counts.
2. Dedicated outer top/bottom routing corridors (`router-rails.ts` / `pathfinder-router.ts`) for feedback-arc nets and high-fanout global bias nets so they route cleanly around the main signal channel instead of cutting across core stages.
3. Opamp / comparator vertical-mirror pose selection (`placer-stages.ts`) driven by feedback-loop polarity (putting the feedback-connected input on the same vertical side as the feedback path to eliminate built-in input crossings without changing `symbolId`).
4. 4-device closed bridge / diamond topology recognition (`motif-compiler.ts` + `placer-stages.ts`, e.g. diode bridge rectifier, Wheatstone bridge, H-bridge) arranged in a clean 2×2 symmetric diamond/pair layout instead of flattened into a crossing-prone single row.

## Context

- `packages/auto-layout/src/v2/post-route-refine.ts`: Stage 3.5 currently runs `measureTrouble`, horizontal compaction, adjacent / distance-2 column swaps, and port-edge flips, evaluated by exact `computeEnergyV2` + `checkGate0Integrity`. Adding a bounded, deterministic single-device relocation move for the top crossing-heavy movable passive/auxiliary device fits directly into this exact energy-guarded refinement loop.
- `packages/auto-layout/src/v2/router-rails.ts` & `pathfinder-router.ts`: `runNegotiatedRoutingPass` already computes per-net corridor bounds (`limitsFor(net)`) and rail perimeter bias. Extending corridor guidance to feedback nets (`ir.feedbackArcs` / `ir.feedbackDevices`) and high-fanout internal bias nets (`terminals.length >= 3`, non-rail, connected predominantly to transistor gates/bases) lets them prefer outer top/bottom perimeter tracks without forcing hard detours when a direct short path is crossing-free.
- `packages/auto-layout/src/v2/motif-compiler.ts` & `placer-stages.ts`:
  - Opamp / comparator blocks (`kind === "block"` with `IN+`/`IN-` or `INP`/`INN` pins) already have both `mirror: "none"` and `mirror: "vertical"` in `inst.poses` (vertical mirror swaps `+` and `-` vertically while keeping `OUT` on the right). Choosing the mirror whose feedback-connected input sits on the outer side of the feedback loop (or aligns with the upper/lower neighbor) eliminates unnecessary input crossings on inverting/non-inverting opamp stages, active filters, and 3-opamp instrumentation amplifiers.
  - 4-device closed bridge topologies (4 two-terminal devices—diodes, resistors, or switches—forming a 4-cycle `A-B-C-D-A` between two opposite stimulus/supply nodes and two opposite output/load nodes) currently fall through to generic stage ordering and get flattened linearly with unavoidable diagonal crossings. Recognizing this 4-cycle topology generically and placing the two parallel arms as a compact 2-column × 2-row symmetric bridge eliminates the structural crossings.

## Scope

Owned paths (may be created, edited or deleted):

- `packages/auto-layout/src/v2/post-route-refine.ts`
- `packages/auto-layout/src/v2/router-rails.ts`
- `packages/auto-layout/src/v2/router-corridors.ts` (new, optional helper to keep `router-rails.ts` < 1000 lines)
- `packages/auto-layout/src/v2/pathfinder-router.ts`
- `packages/auto-layout/src/v2/motif-compiler.ts`
- `packages/auto-layout/src/v2/motif-bridge.ts` (new, optional helper to keep `motif-compiler.ts` < 1000 lines)
- `packages/auto-layout/src/v2/placer-stages.ts`
- `packages/auto-layout/src/v2/placer-macro-floorplan.ts`
- `packages/auto-layout/src/v2/types.ts` (additive optional fields on `CompiledCircuitIR` only if needed)
- `packages/auto-layout/test/v2-round24-ml-and-ood.test.ts` (new)

Out of scope (do not change):

- Do NOT modify `packages/auto-layout/src/auto-layout.ts`, `packages/auto-layout/src/v2/plan-v2.ts`, `packages/auto-layout/src/v2/motif-poses.ts`, `packages/auto-layout/src/v2/parametric-placer.ts`, or `scripts/auto-layout-eval-v2.mjs` (owned by parallel task T247).
- Do NOT modify `packages/auto-layout/src/v2/energy.ts` or any `energy-*.ts` evaluator file (keep evaluator frozen).
- Do NOT modify `packages/auto-layout/test/v2-p0-tap-rail.test.ts`.
- Keep every `v2` `.ts` file strictly `< 1000` lines (split helpers into a focused module under `packages/auto-layout/src/v2/` if a file approaches 950 lines).
- 100% first-principles: zero circuit IDs, benchmark names, or corpus-specific heuristics.
- Strict fixed-seed determinism: NEVER introduce wall-clock `Date.now()` cutoffs when `options.search?.deadline === undefined`.

## Steps

1. **Congestion-driven single-device relocation in Stage 3.5** (`packages/auto-layout/src/v2/post-route-refine.ts`):
   - Using `measureTrouble`, identify up to 3 movable non-fixed passive or auxiliary devices (not part of a symmetric pair or rigid column stack) incident to the highest-crossing signal nets (`crossings >= 2`).
   - For each target device, generate up to 4 candidate clear seats near the centroid/median of its neighbor pins (trying both horizontal/vertical legal poses if available), re-route with `routeLayoutV2`, evaluate with `emitAndPolishLayoutV2` + `compareEnergyV2`, and accept strictly better Gate-0-passing improvements.
   - Bound deterministically (max 3 devices × 4 candidate seats, plus honoring caller `options.search?.deadline` / `signal` if provided).
2. **Outer corridor guidance for feedback and global bias nets** (`packages/auto-layout/src/v2/router-rails.ts`, `packages/auto-layout/src/v2/pathfinder-router.ts`):
   - Identify non-rail feedback nets (nets connecting a feedback device or backward-stage arc across `>= 2` columns) and high-fanout bias nets (`terminals.length >= 3`, predominantly gate/base control pins spanning `>= 2` columns).
   - In `router-rails.ts`, apply a gentle, soft interior-crossing aversion / outer top-or-bottom corridor preference for those nets (only when `spanX >= 2 * grid` and crossings occur or interior obstacles lie between endpoints), keeping direct short routes untouched when crossing-free.
3. **Feedback-aware opamp / comparator vertical-mirror pose selection** (`packages/auto-layout/src/v2/placer-stages.ts`):
   - For `kind === "block"` instances with differential input pins (`IN+`/`IN-` or `INP`/`INN`) and an output pin (`OUT`/`OUTP`), inspect whether either input shares a net or 1-hop passive feedback path with the output (or connects to ground/supply rail).
   - Prefer the legal pose (`mirror: "none"` vs `mirror: "vertical"`) that puts the feedback-connected input on the outer feedback side (top if feedback routes above, or matching the feedback passive's Y side) and puts a ground-tied input on the lower side, eliminating avoidable input-pin crossings.
4. **4-device closed bridge / diamond topology placement** (`packages/auto-layout/src/v2/motif-compiler.ts`, `packages/auto-layout/src/v2/placer-stages.ts`, `packages/auto-layout/src/v2/placer-macro-floorplan.ts`):
   - Detect general 4-cycle bridges of 4 movable 2-pin devices (`diode`, `resistor`, `switch`) whose 4 vertices consist of 2 opposite drive/rail nodes and 2 opposite load/output nodes (each of the 4 devices connects one drive node to one load node).
   - Place the 4 bridge devices in a compact 2-column × 2-row symmetric configuration (upper arm pair above lower arm pair, left drive side / right load side or symmetric vertical arms) so the bridge routes cleanly with minimal crossings.
5. **Add focused unit & integration tests** (`packages/auto-layout/test/v2-round24-ml-and-ood.test.ts`):
   - Test congestion-driven relocation reduces crossings on a synthetic multi-stage circuit with a misplaced passive.
   - Test feedback/bias outer corridor routing keeps a multi-stage feedback RC clear of the interior signal bus.
   - Test inverting/non-inverting opamp feedback automatically selects the crossing-free input mirror pose (`mirror: "none"` vs `"vertical"`).
   - Test a 4-diode full-wave bridge rectifier and a 4-resistor Wheatstone bridge both pass Gate 0 with compact 2×2 symmetry and `<= 1` crossing.
   - Test strict fixed-seed determinism on all new cases.

## Acceptance

Run from the repository root; all must pass.

```bash
pnpm format:check                                                            # expected: 0 issues
pnpm typecheck                                                               # expected: 0 errors
pnpm lint                                                                    # expected: 0 errors
pnpm deadcode                                                                # expected: 0 errors
pnpm --filter @icm/auto-layout test -- test/v2-                              # expected: all v2 tests pass (including new v2-round24-ml-and-ood.test.ts)
node scripts/auto-layout-eval-v2.mjs --quick                                 # expected: 0 regressions vs baseline Gate 0 pass rate and v2 vs v1 wins
```

Behavioral checks:

- Every modified `.ts` file under `packages/auto-layout/src/v2/` stays strictly `< 1000` lines.
- All existing 28 `v2` test files pass without weakening any assertion.
- New `v2-round24-ml-and-ood.test.ts` passes deterministically.

## Notes for the implementer

- Check file line counts before editing: `post-route-refine.ts` (717 lines), `router-rails.ts` (930 lines — close to 1000! Extract any new corridor helper into a new file e.g. `router-corridors.ts`), `motif-compiler.ts` (953 lines — extract bridge detector into a new file e.g. `motif-bridge.ts`), `placer-stages.ts` (914 lines).
- Do not add `Date.now()` caps when `options.search?.deadline === undefined`.
- Do not commit; write your summary to `tasks/T248-v2-ml-corridor-and-ood/report.md`.
