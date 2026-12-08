# T250 — Worst-100 Bend Reduction (Pin-Alignment Micro-Shift, Pass-Switch Poses, Inverter Alignment) & Evaluator Calibration

- Branch: `task/T250-v2-corners-switch-and-calib`
- Base: `main` at `a12dbb0faa811ce910f1eeba26f5bac8c5ffa298`
- Status: approved
- Plan review: self-checked against `packages/auto-layout/src/v2/energy-conventions.ts`, `packages/auto-layout/src/v2/energy-envelope.ts`, `packages/auto-layout/src/v2/post-route-refine.ts`, `packages/auto-layout/src/v2/placer-stages.ts`, and `packages/auto-layout/src/v2/placer-pin-alignment.ts`

## Goal

Address the two empirical findings from auditing T249's Best 100 and Worst 100 vs Human:
1. **Evaluator calibration (fixing `vbhxg297an`-class false positives)**:
   - Recognize rail-gated and bias-gated non-rail single pass transistors (e.g., `G` tied to `VDD`/bias, both `D` and `S` on non-rail signal nodes) as lateral pass switches in `energy-conventions.ts` so clean horizontal pass transistors are not falsely penalized as `transistorOrientationViolations`.
   - Refine `buriedSupplyMarkers` in `energy-envelope.ts` so a local `vdd-port` with an unobstructed upward sightline (no core device overlapping its X span above it) is not falsely penalized simply because another column in the schematic is taller.
2. **Bend & crossing reduction targeting T249's Worst 100 vs Human (`97/100` cases have `+923` excess `visibleCorners`; `48/100` have `+99` excess `signalCrossings`)**:
   - Unlock horizontal `90°` pass-switch placement for the newly recognized single pass transistors.
   - Ensure complementary PMOS+NMOS inverter pairs (shared `G`, shared `D`, `S` on `VDD`/`GND`) stay column-aligned in X.
   - Add a bounded, deterministic Stage 3.5 **pin-alignment micro-shift** pass in `post-route-refine.ts` (extracted to a helper if needed to stay `< 1000` lines) that nudges bend-heavy movable devices by `1..4` grid steps along X or Y to align pins directly with connected neighbors, turning Z-jogs into 0-bend straight segments under strict `Gate 0` + `compareEnergyV2` gating.

## Context

- Audit of `vbhxg297an` (Clock booster): Human reference has `0` crossings and `7` bends, while `v2` had `1` rail crossing, `13` bends, and misaligned `M1/M2` inverter. Yet `Energy v2` scored Human `1658.0` vs `v2` `1158.7` because of `transistorOrientationViolations=3` (`+900 E` from horizontal pass switches `M3`/`M4` and bootstrap `M5`) and `buriedSupplyMarkers=2` (`+333 E` from clean local `VDD` taps on `M2` and `M3`).
- Attribution of T249's Worst 100 vs Human (from 378 Gate-0-valid circuits):
  - Tier distribution: `S: 53, M: 44, L: 1, XL: 2, XXL: 0`.
  - `#1` driver: `visibleCorners` (`97/100` cases, `+923` excess corners, ~56% of excess energy).
  - `#2` driver: `signalCrossings` (`48/100` cases, `+99` excess crossings, ~28% of excess energy).
- `packages/auto-layout/src/v2/energy-conventions.ts:156-245`: `portControl` currently requires `!rails.has(gate)`, excluding rail-gated pass transistors (like `M3` with `G=VDD`) and bootstrap-cap-coupled bias-gated switches (like `M4`).
- `packages/auto-layout/src/v2/energy-envelope.ts:678-686`: `buriedSupplyMarkers` currently fires whenever `y > minY + 2 * grid` on ANY `vdd-port`, even when the column above that `vdd-port` is completely open sky.
- Line-count guards: `placer-stages.ts` is at `999` lines and `motif-compiler.ts` is at `999` lines — do NOT grow either past `999` lines! Put new Stage 3.5 micro-shift helpers in a dedicated `post-route-micro-shift.ts` file and inverter alignment in `placer-pin-alignment.ts` (`418` lines).

## Scope

Owned paths (may be created, edited or deleted):

- `packages/auto-layout/src/v2/energy-conventions.ts`
- `packages/auto-layout/src/v2/energy-envelope.ts`
- `packages/auto-layout/src/v2/placer-pin-alignment.ts`
- `packages/auto-layout/src/v2/post-route-refine.ts`
- `packages/auto-layout/src/v2/post-route-micro-shift.ts` (new helper for Stage 3.5 pin-alignment micro-shift)
- `packages/auto-layout/test/v2-round13-objective-eval.test.ts` (update buried-supply fixture X so marker sits beneath overhead resistor)
- `packages/auto-layout/test/v2-round25-corners-and-calib.test.ts` (new)

Out of scope (do not change):

- Do NOT modify `packages/auto-layout/test/v2-p0-tap-rail.test.ts`.
- Do NOT break any existing `v2` energy invariant or calibration test (`v2-energy*.test.ts`, `v2-calibration-*.test.ts`, `v2-round*.test.ts`).
- Do NOT add wall-clock `Date.now()` cutoffs when `options.search?.deadline === undefined`.
- Keep every `v2` `.ts` file strictly `< 1000` lines.

## Steps

1. **Calibrate single pass-switch recognition** (`packages/auto-layout/src/v2/energy-conventions.ts`):
   - In `isPassSwitchV2` (lines 141–250): recognize a non-rail-channel MOS (`!rails.has(drain) && !rails.has(source)` and not a complementary inverter/cascode stack member) whose gate is tied to a supply/ground rail (`rails.has(gate)`) OR a pure bias/control port (`portControl || controlled`) when it connects to a capacitor/filter/bootstrap node (`filterNode(drain) || filterNode(source)`) and is not `currentBiased`.
   - Verify this does NOT misclassify normal vertical cascode or common-gate amplifier transistors (keep existing cascode/current-biased guards intact and verify all existing `v2-round17-dc-columns.test.ts` and `v2-calibration-*.test.ts` tests pass!).
2. **Calibrate `buriedSupplyMarkers` sightline check** (`packages/auto-layout/src/v2/energy-envelope.ts`):
   - In `countInteriorMarkersV2` (lines 678–687): only increment `buriedSupplyMarkers` for a `vdd-port` when `y > minY + 2 * grid` AND there is actually a core device `b` in `core` positioned **above** the marker (`b.bounds.y + b.bounds.height < y`) whose horizontal span overlaps the marker (`b.bounds.x - grid <= x && x <= b.bounds.x + b.bounds.width + grid`).
   - This keeps penalizing genuinely buried supply markers sitting underneath another device, while exempting clean top-of-column local `VDD` taps in stepped-height circuits (like `M2`'s `VDD` in `vbhxg297an`).
   - Verify all existing `v2-energy*.test.ts` and `v2-calibration-*.test.ts` tests still pass!
3. **Reinforce complementary inverter column alignment** (`packages/auto-layout/src/v2/placer-pin-alignment.ts`):
   - Detect complementary PMOS+NMOS inverter pairs (one PMOS + one NMOS sharing both `G` and `D`, with `S` on `supply` and `ground` respectively, neither fixed) and align their `D`/`S` channel X-coordinate into the same vertical column whenever the aligned seat is clear of obstacles.
4. **Add Stage 3.5 Pin-Alignment Micro-Shift pass** (`packages/auto-layout/src/v2/post-route-micro-shift.ts`, `packages/auto-layout/src/v2/post-route-refine.ts`):
   - Create `post-route-micro-shift.ts` exporting `runPinAlignmentMicroShiftV2(...)`:
     - Rank up to 6 movable, non-fixed, non-marker devices (excluding rigid symmetric pair members unless shifting both symmetrically in Y) by total `corners` on their incident signal nets from `measureTrouble` (requiring `corners >= 2`).
     - For each candidate device, inspect its connected signal pins whose neighbor pin differs by `0 < |dx| <= 4 * grid` or `0 < |dy| <= 4 * grid` (a Z-jog / dogleg candidate).
     - Generate up to 3 candidate single-axis micro-shifts (`dx` to align X, or `dy` to align Y; for symmetric pair members, apply the same `dy` to both partners so symmetry is preserved), verifying no device/pin/locked-drafting overlap before routing.
     - Re-route with `routeLayoutV2`, evaluate with `emitAndPolishLayoutV2` + `compareEnergyV2`, and accept strictly better `Gate 0`-passing improvements (bounded deterministically: max 6 devices × 3 shifts, honoring caller `options.search?.deadline` / `signal` only when provided).
   - Call `runPinAlignmentMicroShiftV2` in `post-route-refine.ts` (before or alongside existing refinement, respecting the budget).
5. **Add regression tests** (`packages/auto-layout/test/v2-round25-corners-and-calib.test.ts`):
   - Test 1: Clock-booster-style circuit (`M1/M2` inverter + bootstrap `C1` + rail-gated horizontal NMOS switch `M3` + bias-gated horizontal PMOS switch `M4` + local `VDD` taps) scores `0` `transistorOrientationViolations` on horizontal `M3`/`M4` and `0` `buriedSupplyMarkers` on open-sky local `VDD` taps, while a genuinely buried `VDD` underneath a core device still scores `buriedSupplyMarkers >= 1`.
   - Test 2: Complementary inverter `M1/M2` aligns vertically in the same column (`x(M1.D) === x(M2.D)`).
   - Test 3: Stage 3.5 pin-alignment micro-shift eliminates a Z-jog bend on a multi-stage circuit and reduces `visibleCorners` while passing Gate 0.
   - Test 4: Strict fixed-seed determinism across repeated `planAutoLayout(..., { engine: "v2", search: { seed: 1, evaluations: 16 } })` runs.

## Acceptance

Run from the repository root; all must pass.

```bash
pnpm format:check                                                            # expected: 0 issues
pnpm typecheck                                                               # expected: 0 errors
pnpm lint                                                                    # expected: 0 errors
pnpm deadcode                                                                # expected: 0 errors
pnpm --filter @icm/auto-layout test -- test/v2-                              # expected: all 31 v2 test files pass
node scripts/auto-layout-eval-v2.mjs --quick                                 # expected: 0 regressions vs baseline Gate 0 pass rate and v2 wins
```

Behavioral checks:

- Every `.ts` file under `packages/auto-layout/src/v2/` stays strictly `< 1000` lines.
- All 30 existing `v2` test files pass without weakening any assertion.
- New `v2-round25-corners-and-calib.test.ts` passes deterministically.

## Notes for the implementer

- Check locked drafting clearance (added in T247) in `post-route-micro-shift.ts` or let `plan-v2.ts`'s post-refinement clearance guard protect it (prefer checking clearance directly so no micro-shift wastes a reroute on a locked drafting object).
- Do not commit; write your summary to `tasks/T250-v2-corners-switch-and-calib/report.md`.
