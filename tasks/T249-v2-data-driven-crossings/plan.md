# T249 — Data-Driven M/L/XL Crossing Reduction (Local Bias/Repeated Ports, Signal-Chain Stage Ordering, Shared-Gate Inward Facing)

- Branch: `task/T249-v2-data-driven-crossings`
- Base: `main` at `ddac95e7d0295e8a9116886480e6706be61782fe`
- Status: approved
- Plan review: self-checked against `packages/auto-layout/src/v2/port-perimeter.ts`, `packages/auto-layout/src/v2/port-seats.ts`, `packages/auto-layout/src/v2/post-route-refine.ts`, `packages/auto-layout/src/v2/motif-compiler.ts`, and `packages/auto-layout/src/v2/placer-stages.ts`

## Goal

Significantly reduce `signalCrossings` and `visibleCorners` on medium/large/XL circuits (`parts >= 7`) by addressing the top 3 empirically measured root causes from the 661-circuit R23 attribution audit (covering 53%–70% of all 96 M/L/XL crossing-loss circuits):
1. **Local bias / clock / repeated-port seating**: Allow pure gate/base bias/clock ports and repeated-name local port stubs to seat locally next to their interior host gate(s) (both as a placement option and via Stage 3.5 crossing-driven inward pull), instead of unconditionally dragging every port to the far outer perimeter across vertical branches.
2. **Main signal-flow stage ordering & chain contiguity**: Prevent auxiliary clock/control ports on multi-input logic/block cells from dragging downstream stages to Stage 0 ahead of their analog drivers, and keep single-fanout chains (`A -> B -> C`) in consecutive stage columns.
3. **Shared-gate / crossing-heavy transistor horizontal mirror refinement**: Prefer inward facing for paired/adjacent columns sharing a gate/base bias net, and add a bounded Stage 3.5 horizontal-mirror flip trial on movable transistors whose gate net has `>= 2` crossings.

All improvements are 100% first-principles (zero circuit IDs or benchmark names), strictly deterministic for fixed seeds (no `Date.now()` caps when `options.search?.deadline === undefined`), and energy-guarded (`Gate 0` + frozen `Energy v2`).

## Context

- Quantitative attribution on the 661-circuit gallery (R23):
  - `S (<=6)` already leads `v1` by `+111` net wins (`234W / 123L`), while `M (7-12)` is dead-even (`122W / 118L`, `+4`) and `L/XXL` are net negative.
  - Across all 133 `M+` losses vs `v1`, `signalCrossings` accounts for ~70% of excess energy (`+251` crossings across 60% of losses), followed by `visibleCorners` (`+958` corners across 74% of losses).
  - Structural feature census across the 96 `M+` crossing-loss circuits: `53%` have `>= 2` gate/base-only bias/clock ports, `70%` have high-fanout (`>= 3`) gate/bias nets, and `24%` have repeated-name local port stubs.
- `packages/auto-layout/src/v2/port-perimeter.ts:190-260`: Currently only seats a port locally via `localSymmetricPortSeatV2` (symmetric pairs only) or `singleHostPortSeatV2` (when `peerPts.length === 1` and `exterior !== "right"`, still pushed to `core.minX` when `exterior === "left"`). All other bias/clock/repeated ports are forced to `curEnv.minX - margin` or `curEnv.maxX + margin`.
- `packages/auto-layout/src/v2/post-route-refine.ts`: Stage 3.5 currently tries `oppositePortSeatV2` (far-left <-> far-right flip) on crossing-heavy ports, but never tries seating a crossing-heavy bias/control/repeated port locally near its host gate(s), nor flipping a movable transistor's horizontal mirror when its gate net has `>= 2` crossings.
- `packages/auto-layout/src/v2/motif-compiler.ts:901-910`: `forwardRanks` uses BFS distance from `stimulusNets`, so a secondary clock/control port on a downstream logic gate pulls that gate to rank 0 ahead of the upstream analog driver stage that feeds its data input.
- Line-count guards: `port-seats.ts` (961 lines), `motif-compiler.ts` (953 lines), `placer-stages.ts` (914 lines) are close to the 1000-line ceiling — put new helpers in `port-local-bias.ts` to keep every file strictly `< 1000` lines.

## Scope

Owned paths (may be created, edited or deleted):

- `packages/auto-layout/src/v2/port-local-bias.ts` (new helper for local bias/clock/repeated-port classification & clear local seat search)
- `packages/auto-layout/src/v2/port-perimeter.ts`
- `packages/auto-layout/src/v2/port-seats.ts`
- `packages/auto-layout/src/v2/post-route-refine.ts`
- `packages/auto-layout/src/v2/motif-compiler.ts`
- `packages/auto-layout/src/v2/placer-stages.ts`
- `packages/auto-layout/test/v2-round24-crossing-reduction.test.ts` (new)

Out of scope (do not change):

- Do NOT modify `packages/auto-layout/src/v2/energy.ts` or any `energy-*.ts` evaluator file (keep evaluator frozen).
- Do NOT modify `packages/auto-layout/test/v2-p0-tap-rail.test.ts`.
- Do NOT add wall-clock `Date.now()` cutoffs when `options.search?.deadline === undefined`.
- Keep every `v2` `.ts` file strictly `< 1000` lines.

## Steps

1. **Create `port-local-bias.ts` helper** (`packages/auto-layout/src/v2/port-local-bias.ts`):
   - `isLocalBiasOrRepeatedPortV2(ir, inst, net)`: returns `true` when `inst.kind === "port"` and `net && !net.isRail` and either:
     - (a) **Repeated-name local port stub**: `ir.cleaned.netlist?.terminals` (or port instances sharing the same logical net / folded terminal name) has `>= 2` port instances with the same folded name; OR
     - (b) **Pure gate/base bias/control port**: `net` has `>= 1` non-port terminals and EVERY non-port terminal on `net` is a transistor `G`/`B` control pin (no `D`/`S`/`C`/`E` or block `OUT` pin) AND the port is NOT the sole stimulus input of the entire circuit (i.e., either there are `>= 2` ports on the circuit or the host gate(s) lie in an interior column).
   - `findLocalBiasPortSeatV2(ir, inst, net, peerPts, placements, isSeatClear)`: given 1 or 2+ host gate/control pins, searches a small bounded set of clear, grid-snapped local seats immediately adjacent to the host pin(s) (left/right facing the pin, or centered between two facing gates at `peerPts.length === 2`), preferring seats that keep `labelClearance` clean and avoid device/pin overlaps (`isSeatClear`). Returns `{ pos, pose } | undefined`.
2. **Integrate local bias/repeated-port seating into placement & Stage 3.5** (`packages/auto-layout/src/v2/port-perimeter.ts`, `packages/auto-layout/src/v2/post-route-refine.ts`):
   - In `port-perimeter.ts`: when a port satisfies `isLocalBiasOrRepeatedPortV2(ir, inst, net)` AND its host pin(s) are strictly interior (`minPeerX > core.minX + 2 * grid` and `maxPeerX < core.maxX - 2 * grid`, OR it is a repeated-name local port stub whose host is > `4 * grid` from the nearest exterior edge), try `findLocalBiasPortSeatV2` before pushing it to the far perimeter.
   - In `post-route-refine.ts`: add a bounded, deterministic Stage 3.5 refinement pass (guarded by exact `Gate 0` + `compareEnergyV2`) that inspects up to 6 crossing-heavy ports (`crossings >= 2` on their net from `measureTrouble`) matching `isLocalBiasOrRepeatedPortV2`, tries moving each to `findLocalBiasPortSeatV2` (and also tries pulling any crossing-heavy repeated/bias port to the nearer perimeter/local seat), and accepts strictly better Gate-0-passing energy reductions.
3. **Fix auxiliary control-port rank distortion & preserve single-fanout chains** (`packages/auto-layout/src/v2/motif-compiler.ts`, `packages/auto-layout/src/v2/placer-stages.ts`):
   - In `motif-compiler.ts`: when computing `forwardRanks` for stage ordering, if a multi-input `block` (e.g. NOR/NAND/AND/OR/opamp) has both an input driven by an upstream non-port device (an analog/logic driver) AND an auxiliary control/clock port input, compute its forward rank from its upstream non-port driver (`maxDriverRank + 1`) rather than letting the auxiliary port pin it to rank `0` / Stage 0.
   - Ensure single-fanout directed chains of blocks (`A -> B -> C`, where `A`'s output feeds only `B`'s input and `B`'s output feeds only `C`'s input) receive strictly increasing consecutive `forwardRanks` so Stage 2 places them left-to-right in adjacent columns without interleaving unrelated analog stages.
4. **Shared-gate inward facing & crossing-driven transistor mirror flip** (`packages/auto-layout/src/v2/placer-stages.ts`, `packages/auto-layout/src/v2/post-route-refine.ts`):
   - In `post-route-refine.ts`: add a bounded, deterministic pass (max 6 movable non-fixed transistors whose gate net has `>= 2` crossings, not fixed, respecting symmetry partner mirroring when part of a symmetric pair) that tries flipping horizontal mirror (`mirror: "none" <-> "horizontal"`, or simultaneously flipping both members of a symmetric pair inward/outward), re-routes with `routeLayoutV2`, and accepts strictly better Gate-0-passing `compareEnergyV2` results.
   - In `placer-stages.ts`: when placing two adjacent non-symmetric columns whose transistors share a non-rail gate/base bias net, prefer inward facing when both poses are legal.
5. **Add comprehensive regression tests** (`packages/auto-layout/test/v2-round24-crossing-reduction.test.ts`):
   - Test 1 (Local bias ports): A multi-column cascode / bias-tree circuit with interior `V_b1`, `V_b2` bias ports seats them locally or reduces crossings cleanly with Gate 0 pass.
   - Test 2 (Repeated-name local port stubs): A latch/transmission-gate circuit with repeated `CLKP`/`CLKN` ports avoids crisscrossing wires and passes Gate 0 with `<= 2` crossings.
   - Test 3 (Mixed analog + logic chain): An analog current-steering stage driving a clock-gated NOR -> INV -> INV chain (`X1 -> X2 -> X3`) keeps `X1 < X2 < X3` left-to-right to the right of the analog stage with `0` crossings and Gate 0 pass.
   - Test 4 (Shared-gate inward facing / mirror flip): Paired cascode/mirror columns sharing interior bias gates face inward with `<= 1` crossing.
   - Test 5 (Determinism): Fixed-seed `planAutoLayout(..., { engine: "v2", search: { seed: 1, evaluations: 16 } })` is byte-identical across repeated runs.

## Acceptance

Run from the repository root; all must pass.

```bash
pnpm format:check                                                            # expected: 0 issues
pnpm typecheck                                                               # expected: 0 errors
pnpm lint                                                                    # expected: 0 errors
pnpm deadcode                                                                # expected: 0 errors
pnpm --filter @icm/auto-layout test -- test/v2-                              # expected: all v2 tests pass (including new v2-round24-crossing-reduction.test.ts)
node scripts/auto-layout-eval-v2.mjs --quick                                 # expected: 0 regressions vs baseline Gate 0 pass rate and v2 wins
```

Behavioral checks:

- Every modified `.ts` file under `packages/auto-layout/src/v2/` stays strictly `< 1000` lines.
- All existing 29 `v2` test files pass without weakening any assertion.
- New `v2-round24-crossing-reduction.test.ts` passes deterministically.

## Notes for the implementer

- Remember `Energy v2` is frozen (`energy*.ts` out of scope): local bias port seating works directly with the frozen evaluator because eliminating `>= 1` signal crossing (`960`) easily outweighs `enclosedSignalPorts` (`600`), AND Stage 3.5's exact `compareEnergyV2` guard guarantees zero regressions on circuits where perimeter placement is better.
- Keep `port-seats.ts` and `motif-compiler.ts` strictly `< 1000` lines by putting new port logic in `port-local-bias.ts`.
- Do not commit; write your summary to `tasks/T249-v2-data-driven-crossings/report.md`.
