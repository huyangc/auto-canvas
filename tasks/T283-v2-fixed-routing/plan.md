# T283 — Fixed-device V2 joint routing across congested corridors and junctions

- Branch: `codex/T283-v2-fixed-routing`
- Base: `origin/main` at `6b207fcc4c` (after sequential merge of T281 #287 `6b429bad` and T282 #288 `6b207fcc`; initially prototyped from `0eefc6929a197e36c8c355bd575f62ff9c92b084`)
- Status: approved
- Plan review: self-checked against `module-flow.ts`, `joint-routing.ts`, `congestion.ts`, `signal-tracks.ts`, `drawing-guards.ts`, and Gate 0 contracts.

## Goal

Reduce crossings (including near-junction `crowdedCrossings`), visible corners, and local feedback / inter-module wire detours in V2 joint routing while keeping every device, port, and power marker at its exact placement (`position`, `rotation`, `mirror`), preserving all electrical/physical/logical partitions, determinism, cancellation, and the 50% aggregate runtime allowance against the T281 baseline on the deduplicated 256-case panel.

## Context

Inspection of `packages/auto-layout/src/v2/{module-flow,joint-routing,congestion,plan-v2}.ts`, `packages/auto-layout/src/{signal-tracks,drawing-guards,drawing-candidates,shared-track}.ts`, and diagnostics on the 124 development inputs (`fold === "dev"`, 123 native V2 outputs) revealed five concrete gaps in fixed-device V2 joint routing:

1. **2-point straight leads and single-lead detours are excluded (`module-flow.ts:359-374`).**
   `crossedPairs` filters to `r.crossings && r.shape.centerline.length >= 3` and requires two such leads to already cross each other. On the 123 native `dev` drawings, 682 of 1,102 crossed route pairs (61.9%) pair a 2-point straight lead (`length === 2`) with a bent lead (`length >= 3`), and 164 (14.9%) pair two 2-point leads; only 255 (23.1%) pass the existing filter. Moreover, single crossed leads (`[A]`) and uncrossed blocker pairs (`[A, B]` where a straight or bent lead `B` blocks a multi-bend detour `A`) are never tried at fixed device endpoints because `offsets` (`module-flow.ts:114`) skips `(0, 0)`.
2. **Segmented trees at T-junctions dominate crossings (`93.3%` on `dev`).**
   575 of 616 crossed pairs on eligible `dev` drawings involve branches ending at a `junction`. Freezing branch T-junctions pins each segmented arm to the old junction coordinate and misses Steiner-median / pin-exit junction alignments as well as joint unblocking of a T-junction (or connected 2-junction bridge) together with a crossed or blocking foreign wire—all of which require only `move_junction` and `set_route_path` with zero instance edits.
3. **Storage-direction asymmetry and limited fixed-endpoint corridors (`module-flow.ts:203-229`, `joint-routing.ts:36-66`).**
   When `members` is empty (`from = false`), `reconnect` only splices near `last` (`end`) and never near `first` (`start`), making candidate paths depend on route storage direction. `corridorPaths` only probes `±1 * grid` around endpoints (failing `correctedExits` when a terminal's outward normal points along the wire, and often failing `< 2 * grid` parallel-wire clearance when another wire occupies the neighbouring track).
4. **Guard-blind intermediate ranking (`module-flow.ts:164-175`, `joint-routing.ts:88-139, 156-218`).**
   - `projectedCrossings` merges rail and signal crossings into one scalar, allowing options that trade a signal crossing for a rail crossing to displace valid zero-rail-crossing paths before failing `checkedDrawing` (`b.railCrossings > a.railCrossings`).
   - `blocked` skips `run.a` and `run.b` bodies completely and checks `0` margin instead of `tightGaps` (`0.75 * grid`) on non-endpoint bodies, ignores foreign pin contacts, ignores `outOfCorridorGridsV2` signal corridor bounds, ignores `< 2 * grid` `parallelWireClearance`, and ignores `crowdedCrossings` within `1 * grid` of visible junction dots.
   - For same-net segments (`wire.netId === other.netId`), `projectedCrossings` misses perpendicular unjoined T-contacts (`ambiguousContact`), and for disjoint `Base Net`s sharing a `Logical Net` (e.g. separate local supply trees) it must prevent any contact or merge.

## Scope

Owned paths (may be created or edited):

- `packages/auto-layout/src/v2/module-flow.ts` (fixed-device routing candidates, `"fixed"` mode, and tie-safe proposal ranking only; keep existing `single` / `joint` instance-moving candidates and `orient` candidates intact)
- `packages/auto-layout/src/v2/plan-v2.ts` (post-topology / fixed-constraint `polishFixed` call before `passed(...)` only, without altering global budgets, placement generation, or topology search; T282 is already merged at `6b207fcc`, avoiding any conflict with `intent-*.ts` or `functional-spacing.ts` / `topology.ts`)
- `packages/auto-layout/src/v2/joint-routing.ts`
- `packages/auto-layout/src/v2/fixed-routing.ts` (new helper for guard-aware fixed-device single/pair/triple and branch-junction joint routing)
- `packages/auto-layout/src/v2/congestion.ts` (only if shared pin/lead helpers are needed without changing `orientationTrials` behavior)
- `packages/auto-layout/test/v2-module-flow.test.ts`
- `packages/auto-layout/test/v2-fixed-routing.test.ts` (new synthetic unit and public-planner tests)
- `docs/specs/auto-layout.md` (only the joint-routing paragraphs under `Native V2 module flow`)
- `tasks/T283-v2-fixed-routing/plan.md` and `tasks/T283-v2-fixed-routing/review.md`

Out of scope (do not change):

- `packages/auto-layout/src/v2/intent-*.ts`, initial placement generation, and placement candidate ranking (merged in T282)
- `packages/auto-layout/src/v2/plan-v2.ts` global budgets, `topology-search.ts`, `energy*.ts`, `packages/auto-layout/src/drawing-guards.ts`, `signal-tracks.ts`, port definitions, fallback rules, default budgets, V1, or label/annotation logic
- `pnpm-lock.yaml` and private local evaluation assets (`V2-256`, snapshots, rendered SVGs)

## Steps

1. Write reproducible synthetic failing tests in `packages/auto-layout/test/v2-fixed-routing.test.ts` covering:
   - 2-point straight lead crossing or blocking a multi-bend lead (both crossed and uncrossed blocker cases) solved without moving any instance;
   - 3-wire adjacent channel contention respecting `>= 2 * grid` parallel clearance and non-increasing rail crossings;
   - segmented local feedback / T-junction + crossed foreign lead cleared via `move_junction` + `set_route_path` while keeping all device and port poses unchanged;
   - reverse-stored route invariance, disjoint physical trees sharing a logical net name, unjoined same-net T-contact rejection, determinism, cooperative cancellation, and the 120 ms replay reserve.
2. Implement `packages/auto-layout/src/v2/fixed-routing.ts` and integrate with `joint-routing.ts` and `module-flow.ts` (`mode === "joint"` fixed-device branch):
   - generate storage-direction-symmetric candidate paths per editable branch (retaining the original path, direct L/straight paths, bidirectional prefix/suffix/subpath splices, `±1..6` grid corridors, and terminal outward-normal step-out corridors);
   - pre-filter candidates against `0.75 * grid` non-owner body clearance, owner interior intrusion, foreign pins, signal corridor envelopes (`outOfCorridorGridsV2`), illegal same-base-net unjoined touches, and cross-base-net / same-logical-net contacts;
   - evaluate stationary and intra-bundle interactions separating `rail` vs `signal` crossings, `crowdedCrossings` near visible junction dots, and `< 2 * grid` parallel overlap, with exact Manhattan wire/turn lower-bound pruning;
   - search bounded 1-wire detours, 2-wire crossed pairs (including 2-point straight leads) and uncrossed blocker pairs, 3-wire contention/chain triples, and movable branch T-junctions / connected 2-junction bridges (alone and paired with crossed or blocking foreign leads), emitting zero `move_instance` / `rotate_instance` / `mirror_instance` edits.
3. Update the `Native V2 module flow` joint-routing specification in `docs/specs/auto-layout.md` to document the bounded fixed-device candidate families and guards.
4. Rebuild and evaluate on the fixed 256-case V2 suite (`--against t281`, then paired live two-workspace runs against a clean `0eefc6929a197e36c8c355bd575f62ff9c92b084` baseline worktree for `editor`, seed `1`, and seed `42`), inspect before/after SVG drawings across cohorts, and run all local and slow acceptance checks.

## Acceptance

Run from the repository root on Node 26 and pnpm 11.16.0; all must pass:

```bash
pnpm --filter @icm/auto-layout... --filter @icm/render-svg... build
pnpm test:local packages/auto-layout/test/v2-module-flow.test.ts packages/auto-layout/test/v2-fixed-routing.test.ts --maxWorkers=2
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

Suite and behavioral checks (kept local, never committed):

- `node "$SUITE/run.mjs" --verify --against t281`
- `node "$SUITE/run.mjs" --repo "$PWD" --base "$BASE" --mode editor --jobs 3 --out "$RUN/live"`
- `node "$SUITE/run.mjs" --repo "$PWD" --base "$BASE" --mode 1 --jobs 3 --out "$RUN/seed1"`
- `node "$SUITE/run.mjs" --repo "$PWD" --base "$BASE" --mode 42 --jobs 3 --out "$RUN/seed42"`
- Zero status regressions (no native drawing turning into refusal, fallback, or Gate 0 failure), preserved device/port placements on fixed-routing candidates, aggregate runtime increase well below +50%, and separate reporting of direct fixed-drawing routing gains vs full-pipeline V2 gains across `dev` (124), `test` (32), and `tail` (100).

## Notes for the implementer

- Never branch on circuit IDs, names, parameters, reference coordinates, ranks, or corpus hashes.
- Do not modify existing instance-moving (`groups(ir, incident)`) or `orient` proposal generation so existing placement/orientation improvements remain intact.
