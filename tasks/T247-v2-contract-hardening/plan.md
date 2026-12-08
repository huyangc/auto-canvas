# T247 — Harden v2 Auto-Layout Contracts (R1, R10, R14a, Fallback Gate 0, Ablation, Eval)

- Branch: `task/T247-v2-contract-hardening`
- Base: `main` at `ed6cd4307ef46fb4ce735f64b03d99a11abdc1b9`
- Status: approved
- Plan review: self-checked against `packages/auto-layout/src/auto-layout.ts`, `packages/auto-layout/src/v2/plan-v2.ts`, `packages/auto-layout/src/v2/motif-poses.ts`, `packages/auto-layout/src/v2/parametric-placer.ts`, and `scripts/auto-layout-eval-v2.mjs`

## Goal

Close all 4 contract gaps identified during PR #237 Codex review so `options.engine: "v2"` honors the exact repository contracts for unplaced fixed instances (R1), fully-fixed routing mode (R14a / `--fixed-human`), locked drafting clearance (R10), Gate-0 validation on `v2 -> v1` fallbacks, explicit rejection of unsupported `--ablate` sets on `v2`, and clean separation of native vs fallback metrics in `scripts/auto-layout-eval-v2.mjs`.

## Context

- `packages/auto-layout/src/auto-layout.ts:409-417`: `options.engine === "v2"` bypasses `tracePlanning`, silently ignoring `options.ablate` (even unknown rule IDs, violating `docs/specs/auto-layout.md` ablation contract), and wraps `planAutoLayoutV2` only with `refuseUnconnected`, not Gate 0 on fallback results.
- `packages/auto-layout/src/v2/plan-v2.ts:118-162` & `313-327`:
  - When `movableCount === 0` (all instances fixed, e.g. `--fixed-human --engine v2` or an unrouted drawing with fixed poses), lines `130-154` return an empty plan if self-Gate-0 passes, or immediately refuse if self-Gate-0 fails (e.g. `missingConnections > 0`), without running Stage 3 routing with poses held fixed.
  - When `options.partition` or Gate-0 failure falls back via `fallbackFn()`, lines `157-170` and `313-327` return the `v1` fallback edits without validating the replayed fallback document against `checkGate0Integrity`.
- `packages/auto-layout/src/v2/motif-poses.ts:263-266`: `filterLegalPosesV2` only preserves `fixed.has(instance.id)` when `instance.placement` is non-null. An unplaced instance (`placement: null`, i.e., in the Placement Tray) listed in `fixedInstanceIds` falls through to `ALL_POSES` and gets placed with `place_instance` instead of refusing as R1 requires.
- `packages/auto-layout/src/v2/parametric-placer.ts:164-176`: `isSeatClear` checks `placedDeviceBounds` and `usedPinKeys`, but does not check locked drafting object bounds (`document.drafting` with `locked: true` or via locked layout groups/constraints). A placed device can therefore land on top of a locked drafting rectangle and still pass Gate 0.
- `scripts/auto-layout-eval-v2.mjs:608-645`: `pairedEngineRows` and `v2Gate0Pass` include rows where `r.v2.fallbackUsed === true`, mixing `v1` fallback outputs into native `v2` pass counts, medians, and head-to-head win/loss comparisons.

## Scope

Owned paths (may be created, edited or deleted):

- `packages/auto-layout/src/auto-layout.ts`
- `packages/auto-layout/src/v2/plan-v2.ts`
- `packages/auto-layout/src/v2/motif-poses.ts`
- `packages/auto-layout/src/v2/parametric-placer.ts`
- `scripts/auto-layout-eval-v2.mjs`
- `packages/auto-layout/test/v2-contract-edge-cases.test.ts` (new)

Out of scope (do not change):

- Do NOT modify `packages/auto-layout/src/v2/post-route-refine.ts`, `router-rails.ts`, `pathfinder-router.ts`, `motif-compiler.ts`, `placer-stages.ts`, `placer-macro-floorplan.ts`, or `energy.ts` (owned by parallel task T248).
- Do NOT alter default `engine: "v1"` behavior.
- Do NOT modify `packages/auto-layout/test/v2-p0-tap-rail.test.ts`.
- Keep all `v2` `.ts` files strictly `< 1000` lines and 100% first-principles (no circuit/benchmark IDs).

## Steps

1. **Reject unsupported ablation sets on `v2`** (`packages/auto-layout/src/auto-layout.ts`):
   - In `planAutoLayout`, when `options.engine === "v2"` and `options.ablate && options.ablate.size > 0`, throw a `RangeError` with a clear message stating that rule ablation is not supported for `engine: "v2"` (honoring the ablation contract's `RangeError` before planning).
2. **Refuse unplaced fixed instances (R1)** (`packages/auto-layout/src/v2/plan-v2.ts`, `packages/auto-layout/src/v2/motif-poses.ts`):
   - Before candidate generation in `planAutoLayoutV2`, check if any instance in `fixed` has `placement == null` (unless `options.presentation === "netlist"` where no instance is fixed, wait: even then if an instance is explicitly in `fixed` with `placement == null`, refuse). Return an error diagnostic (`code: "AUTO_LAYOUT_FIXED_UNPLACED"`, `rule: "R1"`) with `edits: []`, never calling `fallbackFn` or emitting `place_instance` for it.
   - As defense-in-depth in `filterLegalPosesV2` (`motif-poses.ts`), if `fixed.has(instance.id) && !instance.placement`, return `[]` rather than falling through to `ALL_POSES`.
3. **Run routing when all instances are fixed (R14a / `--fixed-human`)** (`packages/auto-layout/src/v2/plan-v2.ts`):
   - When `movableCount === 0` and every instance has a valid `placement` (not `null`), do NOT short-circuit to empty edits or refuse based on the unrouted input's Gate 0. Instead, compile the IR, build the single fixed-pose `PlacementCandidateV2` holding every instance at its exact input `placement`, run Stage 3 routing (`routeLayoutV2`) + Stage 4 emit/Gate-0 selection (`emitAndPolishLayoutV2` / `selectBestEmittedCandidateV2`), and return the routed result (preserving all fixed placements verbatim).
   - Keep the fast no-op guard only if `document.instances.length < 2` (0 or 1 instance) AND `selfGate0?.ok`.
4. **Enforce locked drafting clearance in placement (R10)** (`packages/auto-layout/src/v2/parametric-placer.ts`, `packages/auto-layout/src/v2/plan-v2.ts`):
   - Extract locked drafting bounds from `ir.cleaned` (any drafting object in `ir.cleaned.drafting` with `locked: true` or referenced by a locked `layoutGroup`/`constraint`, computing its bounding box from its geometry/points/rect).
   - Pass/include those locked drafting boxes in `parametric-placer.ts`'s `isSeatClear` (and any candidate validation) so movable instances never land overlapping locked drafting objects (same padding `grid` as device clearance).
   - Verify on an `rc-lowpass`-style fixture with a locked 30×20 rectangle at `(95, 170)` that `v2` places all devices clear of the locked rectangle and passes Gate 0.
5. **Apply Gate 0 to `v2 -> v1` fallback results** (`packages/auto-layout/src/v2/plan-v2.ts`):
   - Wrap both fallback paths (`options.partition` and Gate-0 fallback at lines 313–327) with a helper that replays `fb.edits` via `executeTransaction` (or `preview`) and checks `checkGate0Integrity(document, replayed, resolver)`.
   - If the fallback passes Gate 0, return it with the `AUTO_LAYOUT_V2_FALLBACK` warning. If the fallback fails Gate 0 (or transaction fails) and has no error diagnostics of its own, refuse with `edits: []` and an error diagnostic (`AUTO_LAYOUT_RULE_UNSATISFIED`) listing the Gate 0 failure reasons.
6. **Exclude fallbacks from native `v2` benchmark metrics** (`scripts/auto-layout-eval-v2.mjs`):
   - In `summary.modeA` and `summary.modeB`, keep `v2Fallbacks` counted explicitly, and define `v2NativeGate0Pass` (where `r.v2.gate0 && !r.v2.fallbackUsed`).
   - Filter `pairedEngineRows`, `threeWayValidRows`, and `pairedModeBRows` to native `v2` passes (`!r.v2.fallbackUsed`) so fallback runs can never inflate native `v2` pass rates, medians, or `v2VsV1` win counts.
7. **Add comprehensive regression tests** (`packages/auto-layout/test/v2-contract-edge-cases.test.ts`):
   - Cover all 5 runtime contracts: (a) `ablate` nonempty set throws `RangeError` on `engine: "v2"`, (b) fixed unplaced instance (`placement: null`) is refused without emitting `place_instance`, (c) all-fixed unrouted circuit (`rc-lowpass` with routes stripped and all instances in `fixedInstanceIds`) is routed cleanly without moving any instance and passes Gate 0, (d) all-fixed already-routed circuit (`differential-pair` with all instances fixed) still runs v2 routing rather than returning 0 edits, (e) locked drafting rectangle is avoided by movable v2 placements, (f) fallback failing Gate 0 is refused rather than returned with only a warning.

## Acceptance

Run from the repository root; all must pass.

```bash
pnpm format:check                                                            # expected: 0 issues
pnpm typecheck                                                               # expected: 0 errors
pnpm lint                                                                    # expected: 0 errors
pnpm deadcode                                                                # expected: 0 errors
pnpm --filter @icm/auto-layout test -- test/v2-                              # expected: all v2 tests pass (including new v2-contract-edge-cases.test.ts)
pnpm --filter @icm/auto-layout test -- test/auto-layout-ablation             # expected: v1 ablation tests still pass
```

Behavioral checks:

- All existing 28 `v2` test files pass without weakening any assertion.
- New `v2-contract-edge-cases.test.ts` passes all 6 contract tests deterministically.

## Notes for the implementer

- Reuse existing helpers from `@icm/derived` / `@icm/model` / `packages/auto-layout/src/geometry.ts` for drafting bounds if already available instead of duplicating geometry math.
- Keep `packages/auto-layout/src/v2/plan-v2.ts` and `parametric-placer.ts` well under 1000 lines.
- Do not commit; write your summary to `tasks/T247-v2-contract-hardening/report.md`.
