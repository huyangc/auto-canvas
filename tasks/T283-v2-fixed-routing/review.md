# T283 — Fixed-device V2 joint routing review

## Summary and Baseline

- Branch: `codex/T283-v2-fixed-routing`
- Synced baseline (`origin/main`): `6b207fcc64697811031ec16c3afada1ee10b57b7` (includes merged T281 PR #287 `6b429bada81108ef33bfcd04b238ecf1ca829c3f` and merged T282 PR #288 `6b207fcc64697811031ec16c3afada1ee10b57b7`; initial diagnostic prototyping started from verified T281 snapshot commit `0eefc6929a197e36c8c355bd575f62ff9c92b084`).
- Runtime: Node `v26.7.0`, pnpm `11.16.0`.
- Suite: deduplicated 256-case V2 panel (`digest = 4e8015ebc09c1b80e5f80c667c1d2d0c3d2dc9ad66e60201963593399dbdd789`; `dev = 124`, `test = 32`, `tail = 100`), scored with `computeEnergyV2` / `compareEnergyV2` and verified with `checkGate0Integrity`.

### Scope and Conflict Avoidance

- Owned routing files: `packages/auto-layout/src/v2/fixed-routing.ts`, `packages/auto-layout/src/v2/joint-routing.ts`, `packages/auto-layout/src/v2/module-flow.ts`, `packages/auto-layout/test/v2-fixed-routing.test.ts`, and the `Native V2 module flow` joint-routing paragraphs in `docs/specs/auto-layout.md`.
- Minimal `plan-v2.ts` post-topology hook (`polishFixed`): `topologyLayoutsV2`, `finishBranchSpacingV2`, and `finishIntentV2` replace the pre-topology drawing on 70%+ of circuits (`173/250` in T282) without re-running `moduleFlowCandidatesV2`. Calling `moduleFlowCandidatesV2(..., "fixed")` right before `passed(...)` (and keeping pre-topology `finishFlow` on `"joint-groups"`) leaves global budgets, `intent-*.ts`, `topology-search.ts`, `functional-spacing.ts`, `topology.ts`, `energy*.ts`, and `drawing-guards.ts` untouched, avoids any file conflict with T282 (already merged) or branch-spacing work, preserves 100% of device/port/marker poses (`sameInstances === true` across all 250 drawings), and enforces strict non-regression across all 10 functional metrics.

---

## Direct Fixed-Drawing Routing Gains vs Full-Pipeline V2 Gains

### 1. Direct Fixed-Drawing Routing Gains (250 saved T281 native drawings, zero placement/topology pass)

Running `improveSignalTracks(..., "R182")` with only fixed-device proposals (`prefix.every(e => e.kind !== "move_instance")`) directly on the 250 saved T281 drawings (`7.71 s` total across 250 drawings = `30.8 ms/drawing`, 100% Gate 0 pass, 0 device/port moves):

| Cohort | Native | Improved | Regressed | Energy delta | Crossings | Crowded crossings | Visible corners | Wire length |
| ------ | -----: | -------: | --------: | -----------: | --------: | ----------------: | --------------: | ----------: |
| all    |    250 |       11 |         0 |      -310.08 |        -2 |                -3 |             -17 |        -210 |
| dev    |    123 |        9 |         0 |      -276.36 |        -2 |                -3 |             -14 |        -190 |
| test   |     29 |        2 |         0 |       -33.72 |         0 |                 0 |              -3 |         -20 |
| tail   |     98 |        0 |         0 |         0.00 |         0 |                 0 |               0 |           0 |

### 2. Full-Pipeline V2 Paired Two-Workspace Gains (against clean `origin/main` `6b207fcc64`)

All three modes ran two live workspaces (`--repo "$PWD" --base "$BASE" --jobs 3`) on the 256-case suite. Across all `3 × 256 = 768` runs:

- **Status changes**: `0` (`editor`: `250 ok, 4 refused, 2 fallback`; `seed 1`: `249 ok, 4 refused, 3 fallback`; `seed 42`: `250 ok, 4 refused, 2 fallback`).
- **Worse drawings**: `0` in every mode and every cohort (`dev`, `test`, `tail`, `fixed50`).
- **Longer-wire drawings**: `0` in every mode.
- **10 functional defect metrics**: `0` regressions on every metric (`crowdedCrossings` improved by `-3` / `-5` / `-4`; all other 9 functional defect sums changed by `0`).
- **Device/port/marker poses**: verified `equalJsonValue(baseDoc.instances, currDoc.instances) === true` across all 13 changed `editor` drawings.

| Mode / Cohort       | Native | Better | Worse | Energy % | Energy delta | Crossings | Crowded crossings | Visible corners | Wire | Longer wire | Time % |  CPU % | p95 (prior -> curr) | > +50% time |
| ------------------- | -----: | -----: | ----: | -------: | -----------: | --------: | ----------------: | --------------: | ---: | ----------: | -----: | -----: | ------------------- | ----------: |
| `editor` — all      |    250 |     13 |     0 | -0.2036% |      -376.58 |        -2 |                -3 |             -20 | -270 |           0 | -1.68% | -1.27% | 20.74 s -> 20.26 s  |           0 |
| `editor` — dev      |    123 |     10 |     0 | -0.3423% |      -332.91 |        -2 |                -3 |             -16 | -220 |           0 |      — |      — | —                   |           0 |
| `editor` — test     |     29 |      3 |     0 | -0.1722% |       -43.67 |         0 |                 0 |              -4 |  -50 |           0 |      — |      — | —                   |           0 |
| `editor` — tail     |     98 |      0 |     0 |  0.0000% |         0.00 |         0 |                 0 |               0 |    0 |           0 |      — |      — | —                   |           0 |
| `editor` — fixed50  |     50 |      5 |     0 | -0.1467% |      -118.47 |        -2 |                -1 |              -6 | -110 |           0 |      — |      — | —                   |           0 |
| `seed 1` — all      |    249 |     19 |     0 | -0.3209% |      -607.02 |        -2 |                -5 |             -38 | -510 |           0 | +1.67% | +1.40% | 20.62 s -> 19.63 s  |           0 |
| `seed 1` — dev      |    122 |     15 |     0 | -0.5202% |      -525.35 |        -2 |                -5 |             -31 | -420 |           0 |      — |      — | —                   |           0 |
| `seed 1` — test     |     29 |      4 |     0 | -0.3050% |       -81.67 |         0 |                 0 |              -7 |  -90 |           0 |      — |      — | —                   |           0 |
| `seed 1` — tail     |     98 |      0 |     0 |  0.0000% |         0.00 |         0 |                 0 |               0 |    0 |           0 |      — |      — | —                   |           0 |
| `seed 1` — fixed50  |     50 |      6 |     0 | -0.2240% |      -183.51 |        -2 |                -3 |             -13 | -240 |           0 |      — |      — | —                   |           0 |
| `seed 42` — all     |    250 |     19 |     0 | -0.3546% |      -678.87 |        -2 |                -4 |             -38 | -540 |           0 | +1.57% | +1.36% | 19.31 s -> 19.49 s  |           0 |
| `seed 42` — dev     |    122 |     13 |     0 | -0.4467% |      -450.51 |        -2 |                -4 |             -27 | -370 |           0 |      — |      — | —                   |           0 |
| `seed 42` — test    |     29 |      5 |     0 | -0.5401% |      -143.87 |         0 |                 0 |              -9 | -110 |           0 |      — |      — | —                   |           0 |
| `seed 42` — tail    |     99 |      1 |     0 | -0.1322% |       -84.49 |         0 |                 0 |              -2 |  -60 |           0 |      — |      — | —                   |           0 |
| `seed 42` — fixed50 |     50 |      6 |     0 | -0.2218% |      -183.51 |        -2 |                -3 |             -13 | -240 |           0 |      — |      — | —                   |           0 |

---

## A/B Comparisons and Failed Experiments

1. **Unrestricted spanning-tree endpoint reattachment (`reattach`) inside `R182` (rejected).**
   Allowing arbitrary branch endpoints to detach from a degree-3 junction and reattach to another segment on the same net cost `~35 s` across 123 `dev` drawings and produced `0` standalone `R182` wins: detaching from a degree-3 junction triggers `edit-engine` junction coalescing (changing `junctions.length`, which fails `tracksPreserved` in `R182`), while `R182` requires `wireLength <= before.wireLength`. Replaced with fast grid-bounded `move_junction` (`[J]`) and 2-junction straight bridges (`[J1, J2]`) paired with crossed or blocking foreign leads (`~20–30 ms/drawing`).
2. **Pre-topology `drop === 0` wire shortening without post-topology `polishFixed` (rejected).**
   In the initial 256-case A/B against T281 (`0eefc692`), running all fixed-device candidates only inside pre-topology `finishFlow` yielded `0` delivered improvements (overwritten by `topologyLayoutsV2` / `finishIntentV2`) and `+1.45` energy / `+60` wire on `c-two_stage_opamp_fully_differential-circuit_0408` because shortening a pre-topology lead lowered `topology`'s `baseline.details.wireLength` floor and rejected a better 16-instance placement. Keeping pre-topology `finishFlow` on `"joint-groups"` and running `polishFixed` (`mode === "fixed"`) post-topology eliminated the `circuit_0408` regression (`dEnergy = 0`, `sameInstances = true`) and delivered all 13/19/19 improvements.
3. **Stationary-only per-lead option truncation (improved via `clearsPeers`).**
   Truncating 2-point straight-lead options to `.slice(0, 6)` ranked solely against stationary `fixed` segments filled all slots with `±1..2 grid` tracks that still intersected the bundle peer's direct span. Deduplicating terminal step-out depths (`s = 2` only when `s = 1` intrudes a body) and reserving half of the `8` 2-wire per-lead slots for paths clearing peer direct channels unlocked U-corridor unblocking around 2-point straight leads.

---

## Visual Inspection of Rendered Drawings

Rendered before/after SVGs and 1400 px PNGs via `@icm/render-svg` for all 13 changed `editor` drawings and inspected representative cohorts:

- `c-two_stage_opamp_single_ended-circuit_0065` (`dev`, `fixed50`: `-2` crossings, `-1` `crowdedCrossings`, `-60.00` energy): relocating branch junction `v2-junc-52bd0d8878eb890e` in the central differential tail-bias region unhooked a three-branch loop that previously crossed the horizontal bias line twice adjacent to its junction dot; no crossing transferred to any neighbouring branch.
- `l-SymmetricalOpAmps-SymmetricalOpAmp8` (`dev`: `-1` `crowdedCrossings`, `-2` visible corners, `-20` wire, `-55.66` energy): in the middle cascode PMOS mirror, the gate T-junction previously dropped onto the drain row next to the central vertical bias trunk (`1` crowded crossing and a 2-corner jog). Moving `v2-junc-fbfbd9065fbd9bf1` onto the cascode gate axis straightened the horizontal mirror gate line to match the upper PMOS mirror directly above it.
- `c-two_stage_opamp_fully_differential-circuit_0223` (`test`: `-2` visible corners, `-20` wire, `-20.08` energy): on the left bias mirror stage, aligning `v2-junc-335f2af9dbdd39b6` onto the mirror gate axis removed a 2-corner drop-down jog while leaving every transistor, passive, port, and rail untouched.

---

## Review of Recent V2 Changes (`T272`–`T282`) and Residual Risks

### Concrete Optimization Opportunities in Recent V2 Code

1. **Duplicate symmetric trials in `packages/auto-layout/src/v2/intent-supply.ts:175-212` (T282).**
   Unlike `trackPlacements` (`intent-tracks.ts:378, 412-414`), `supplyPlacements` has no `seen` deduplication set after expanding `held` (`alignedBranches`). When two symmetric devices `M1` and `M2` share a supply tree, `p = M1` expands `added = { M2: dy }` and `p = M2` expands `added = { M1: dy }`, yielding the identical 2-device displacement twice against the 6-trial budget. Adding a canonical `seen` key in `supplyPlacements` will double effective supply-search diversity on symmetric stages.
2. **Tie-order dependence in `packages/auto-layout/src/v2/intent-tracks.ts:128-130` (T282).**
   `initialTracks` sorts plans only by `b.support - a.support || Number(b.direct) - Number(a.direct)` without a deterministic tie-breaker (`compareIds(a.netId, b.netId)` / `compareIds(a.anchor.id, b.anchor.id)` / `a.gap - b.gap`).
3. **Power-marker symbol filter in `packages/auto-layout/src/v2/intent-stubs.ts:12, 37` (T282).**
   `repeatedRails` and `localStubs` check `symbolId === net.markerSymbolId` (`"ground" | "vdd-port"`), which misses authored `"named-ground"` instances on repeated ground trees; checking `isPowerMarkerSymbol` / `isMarkerV2` would protect named-ground stubs uniformly.
4. **Post-topology `"orient"` polish in `packages/auto-layout/src/v2/plan-v2.ts:860-885` (`T273`–`T282`).**
   Just as post-topology `polishFixed` unlocked fixed-device routing on the 70%+ drawings replaced by `topologyLayoutsV2` / `finishIntentV2`, passive pivot / channel-preserving MOS reflection (`mode === "orient"`, `congestion.ts`) still runs only _before_ `topology` (and skips `65..96` instance circuits due to `ir.instances.size > 64`). A functional-energy-guarded post-topology `"orient"` pass is a clean follow-up.
5. **Body/tight-gap pre-filter in device-moving `reconnect` (`packages/auto-layout/src/v2/module-flow.ts:164-175`, `T270`–`T272`).**
   `blocked()` in the legacy device-moving `reconnect` helper still skips `id === run.a || id === run.b` (allowing non-terminal legs to cross an endpoint's own body) and checks `0` padding instead of `0.75 * grid` (`tightGaps`). Backporting `fixed-routing.ts`'s `clearOfBodiesAndPins` check into device-moving `reconnect` will prevent wasted `R182` probe slots on blocked module offsets.

### Residual Risks

- Two orthogonal 2-point straight leads (`length === 2` × `length === 2`) already sit at their unique Manhattan shortest paths, so they cannot uncross under `R182`'s hard `wireLength <= before.wireLength` constraint without endpoint or orientation changes.
- Re-topologizing multi-junction Steiner trees (creating/merging junctions rather than translating existing `branch` junctions) is intentionally excluded from `R182` (`tracksPreserved` requires unchanged `routes.length` and `junctions.length`).

---

## Gate and Test Verification Results

- `pnpm --filter @icm/auto-layout... --filter @icm/render-svg... build`: passed.
- `pnpm test:local packages/auto-layout --maxWorkers=2`: **169 files, 2,301/2,301 tests passed** (`183.36 s`).
- `pnpm test:local apps/editor/src/features/auto-layout --maxWorkers=2`: **16 files, 126/126 tests passed** (`63.91 s`).
- `AUTO_CANVAS_N2S_PYTHON=/opt/homebrew/Caskroom/miniconda/base/bin/python3 pnpm test:slow --maxWorkers=2`: **17 files, 99/99 slow tests passed** (`442.66 s`).
- `pnpm format:check`, `pnpm docs:check` (74 files), `pnpm typecheck`, `pnpm deadcode`, `git diff --check`: all passed.
- `pnpm lint`: **0 errors, 5,600 warnings** (`+0` new warnings).

---

## Reproduction Commands

```sh
SUITE="/Users/huzhifeng/.codex/visualizations/2026/12/12/01a267bf-6d29-79d3-80dc-0a9d7d6bc17a/v2-topology/V2-256"
BASE="/private/tmp/v2-t283-base-6b207fcc"
RUN="/private/tmp/v2-fixed-routing-main"

pnpm --filter @icm/auto-layout... --filter @icm/render-svg... build
pnpm test:local packages/auto-layout/test/v2-module-flow.test.ts packages/auto-layout/test/v2-fixed-routing.test.ts --maxWorkers=2
node "$SUITE/run.mjs" --verify --against t281
node "$SUITE/run.mjs" --repo "$PWD" --base "$BASE" --mode editor --jobs 3 --save --out "$RUN/live"
node "$SUITE/run.mjs" --repo "$PWD" --base "$BASE" --mode 1 --jobs 3 --out "$RUN/seed1"
node "$SUITE/run.mjs" --repo "$PWD" --base "$BASE" --mode 42 --jobs 3 --out "$RUN/seed42"

pnpm test:local packages/auto-layout --maxWorkers=2
pnpm test:local apps/editor/src/features/auto-layout --maxWorkers=2
pnpm format:check
pnpm docs:check
pnpm typecheck
pnpm lint
pnpm deadcode
git diff --check
AUTO_CANVAS_N2S_PYTHON=/opt/homebrew/Caskroom/miniconda/base/bin/python3 pnpm test:slow --maxWorkers=2
```
