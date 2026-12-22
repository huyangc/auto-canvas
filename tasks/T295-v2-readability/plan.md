# T295 — Freeze the paired Gallery panels and score readable V2 signal paths

- Branch: `codex/T295-v2-readability`
- Base: `main` at `3c0d2b1d99bfe4fa8af99272ed2d38bad3c3dcef`
- Status: approved
- Plan review: self-checked against editor Algorithm A, the existing Gallery archive, T281–T294 and the V2 energy contract

## Goal

Use the owner's 256 stored SVG and SPICE pairs as the regular V2 comparison, replacing the older mixed 256. Keep 13 larger circuits separate. Make the completed-drawing score more sensitive to how easily a reader can follow matched branches, controls and signal paths. Test the score independently of the search and measure actual editor results with the same inputs.

## Context

- The previous 256-case panel lived outside Git. The editor accepts SPICE-only Projects. The paired Gallery pack includes the original Project and SVG, SPICE, its editor import and the reference quality flags. The old archive root ID list names a different mix. Use the explicitly selected cached and large lists, in that order within each group. There are 224 and 3 accepted strict references. Keep all other cases for stress and report diagnostics separately.
- `docs/testing/readability.md` and the shared cases library keep Gallery data off Git. Persist source material in the shared cases library, lock membership and file fingerprints in Git and document the default for future worktrees. The small tracked corpus, label evaluation and slow CI regressions have distinct purposes and remain in place.
- `v2/energy.ts` separates final assessment from routing proposals. Complete layouts use `computeEnergyV2` and `compareEnergyV2`. The gate alignment term only compares members already on nearby rows. Direct-drive and passive checks in `energy-functional.ts` already use logical roles and physical trees. Reuse them. The old absolute interior-port count also penalizes local inputs on a legible row. Check effects of signal context on these measurements.
- The original 26 review examples are diagnostic. Keep the new independent votes sealed until candidate rules have been selected. Do not feed votes or case identifiers to the planner.

## Scope

- `packages/auto-layout/src/v2/energy*.ts`, `v2/types.ts` and focused synthetic coverage in `packages/auto-layout/test/v2-*.test.ts`.
- A local panel manifest and check/run entry under `scripts/`, helper(s) under `scripts/lib/`, their tests and a root script alias in `package.json`.
- `AGENTS.md`, `docs/testing/README.md`, `docs/testing/readability.md`, `docs/specs/auto-layout.md` and this task's plan and evidence.

Keep V1, routing, placement generators, Gate 0, presets, search budgets, other benchmarks and dependencies unchanged. Do not publish circuit contents, local paths, SVGs or blind-review pictures. Do not special-case names, IDs, coordinates, families or the presence of a human reference.

## Steps

1. Lock and validate 256 + 13 input pairs from the owner's named lists. Check order, separation, input-only provenance and reference/roundtrip consistency. Use separate output locations. Exercise valid data and fail-closed error handling without requiring the private corpus on CI.
2. Compare synthetic, electrically equivalent drawings through the V2 scoring API. Test the distinctions a reader needs and counterexamples with unrelated, ambiguous or locally disconnected structures. Implement each signal in a separate red/green cycle. Bound losses and avoid duplicate penalties. Check orientation, pin semantics and physical vs logical nets.
3. Before reading new blind results, freeze the candidate. Rescore identical reference and baseline drawings with both scorers. Check final selection through editor-default V2 runs of each fixed group. Cross-score old and new documents, track crossings, visible corners, status, replay and throughput. Repeat changed paths and check seeds 1 and 42. No electrical, presentation, fallback or Gate 0 regressions. Keep measured runtime within the owner's 50% allowance.
4. Use independent, order-swapped subagent views, including same-image controls. Record both functional interpretation and layout-only preferences, uncertainty and specific observations. Compare fresh ratings on unseen cases with those from the earlier diagnostic sample separately. Reassess changed drawings against originals. Keep the full report outside the repository.
5. Check the final diff, rerun verification and local slow tests. Attach test evidence and the required independent review of the latest PR head. Merge only after reviews and all required checks pass.

## Acceptance

Run from the repository root using Node 26.

```sh
pnpm --filter @icm/auto-layout... --filter @icm/render-svg... --filter @icm/netlist... --filter @icm/spice... build
pnpm test:local scripts/auto-layout-gallery.test.mjs packages/auto-layout/test/v2- --maxWorkers=3
pnpm auto-layout:gallery --verify
pnpm auto-layout:gallery --panel complex --verify
pnpm auto-layout:gallery --jobs 3
pnpm auto-layout:gallery --panel complex --jobs 3
pnpm check
pnpm deadcode
pnpm test:slow --maxWorkers=2
```

Check score and drawing changes separately. Report the full denominators, strict-reference counts, withheld or inconclusive readings, any tradeoffs, and the locations of the reusable inputs and reproduction commands.

## Evaluation record

Measured on Node 26.7.0 against the base above, with three local worker
threads per panel. Both versions passed all 256 and all 13 editor runs,
including replay, Gate 0, presentation, graph and SPICE checks. The same
checks passed with seeds 1 and 42. Seed 1 repeats the current default.

| Panel and seed | Crossings | Visible corners | Wire length | Seconds |
| --- | ---: | ---: | ---: | ---: |
| Daily, editor | 117 → 117 | 1,143 → 1,139 | 154,350 → 154,280 | 188.5 → 184.2 |
| Daily, 1 | 117 → 117 | 1,143 → 1,139 | 154,350 → 154,280 | 184.0 → 184.3 |
| Daily, 42 | 116 → 116 | 1,140 → 1,138 | 154,670 → 154,610 | 182.0 → 192.1 |
| Complex, editor | 231 → 231 | 517 → 517 | 92,290 → 92,290 | 249.4 → 240.8 |
| Complex, 1 | 231 → 231 | 517 → 517 | 92,290 → 92,290 | 245.9 → 240.8 |
| Complex, 42 | 225 → 225 | 509 → 509 | 86,330 → 86,330 | 196.7 → 222.1 |

The main score check held all drawings fixed. Two independent visual
reads per pair used swapped sides. All 18 identical-image controls tied.
Only unanimous, directional preferences enter agreement. The scores were
frozen before these new judgments were opened.

| Panel | Both readers chose a side | Old score agreed | New score agreed |
| --- | ---: | ---: | ---: |
| Daily, functional understanding | 210 | 108 | 122 |
| Daily, layout only | 179 | 102 | 113 |
| Strict daily, functional understanding | 181 | 94 | 107 |
| Strict daily, layout only | 150 | 88 | 98 |
| Previously unseen daily, functional understanding | 199 | 104 | 117 |
| Previously unseen daily, layout only | 170 | 98 | 108 |
| Complex, functional understanding | 13 | 11 | 11 |
| Complex, layout only | 13 | 11 | 11 |

The 243 previously unseen circuits exclude 13 daily and all 13 complex
examples examined in an earlier diagnostic. Readers favored the reference
on 194 of 210 decisive daily pairs. Recognition of these preferences rose
from 95 to 109. Recognition of preferences for V2 stayed at 13 of 16.
Visual votes are model judgments, with possible clues from drawing style.

Ten daily editor results changed. Their new-vs-old functional votes had
three unanimous gains, two ties, five mixed judgments and no unanimous
losses. After reassessing changed diagrams against the reference, the old
and new scorers agree with 110 and 123 of 212 decisive daily pairs,
respectively. This includes 14 corrections and one newly incorrect
ranking. The new score improves on all ten changed drawings. The old score
improves on two and worsens on eight. No complex editor drawing changed.
The remaining gap to reference readability is substantial.

## Review follow-up

Additional synthetic drawings reproduced two scoring errors. For
voltage-controlled switches, both differential control pins now count
as control receivers. The conducting pair and passive side taps retain
their original treatment. For an open interior port, the straight
approach must follow incident route endpoints all the way to a terminal
or visible junction. A separate collinear wire can no longer conceal
a detour. Both new control fixtures and the disconnected lead failed
before the fix and passed afterward.

A second round checked explicit port intent and a rear wire on the same
logical net. Declared inputs take precedence over clock and bias naming
heuristics. Bidirectional ports are ambiguous. The open-access test now
uses all visible wire segments while the existing enclosure count still
measures foreign nets only. On the original 269 fixed pairs this changes
one non-strict V2 drawing's interior-access count. All 269 preferences
remain the same as those frozen before the independent readings.

The next rounds exercised large translated coordinates, a missing
worker result, a passive interface driving a switch, and a follower
driving a gate. Intersections are tested in the same local frame used
for classification. Missing worker results fail the run without claiming
reference drift. Physical controls accept an otherwise undriven generic
interface, and a unique source end can drive a path without contributing
to stage alignment. These control fixes change the crossing diagnostic
on nine fixed V2 drawings. All 269 original pair preferences remain
unchanged. The initial vote and score lock is retained.

Pass switch gate leads also participate in control-path tracing, while
their conducting pins stay ambiguous. The focused test covers both a
separate gate lead and a tie to the conducting path. This adds crossings
on four V2 drawings and one reference compared with the previous round.
All fixed preferences are unchanged.

A drawn phase bound to the mirror bias also consumes it, even without
a control terminal. Collect those base nets from the existing phase
resolver. Switch conduction pins can introduce another driver and make
the path uncertain. Five synthetic cases reproduced these situations
and passed after the fix. Two more crossing diagnostics changed with
no change to fixed preferences.

Driver inference checks the complete logical signal for remote channel,
block, switch and input sources. A remote receiver alone still permits
an inferred drive, and the crossing must be on the local physical path.
This change preserves all 269 fixed scores from the preceding round.

The inference check uses logical pins even on unplaced devices and
every explicit interface on the logical net. Reversing the declaration
order or placing an existing source no longer changes the conclusion.
The 269 fixed scores remain byte identical to the preceding round.

A separate pin-role pass now covers devices outside the stage model,
including JFET gates and controlled source outputs. The mirror and
crossing checks use the same receiver definition. Stage contact grouping
is unchanged from the base revision. Synthetic cases cover each
controlled-source class, channel ends, clocks, resets and mixed aliases.
The fixed 269 scores remain identical.

Repeated declarations of the same input now use the model's formal
interface projection. Each physical tree with a unique copy retains
its own control path. A synthetic two-tree test covers reversed
declaration order and a competing input. All fixed scores on the
269 pairs remain identical to the previous round.

Existing child Cell calls follow the directions of the projected formal
interface, including for mirror bias consumers. A label-owned input
participates in the driver's identity check without providing a
drawable root. Four synthetic failures now pass. No device or symbol
is created or replaced by this scoring pass.

For a SPICE import with an existing primitive symbol on a subcircuit
call, the primitive pin roles remain authoritative. A wrapper regression
uses an actual SPICE import for both the drive and the mirror test.
