# T277 — Organize shared supply rails and keep signal paths inside

- Branch: `task/T277-n2s-power-corridor`
- Base: `task/T276-n2s-composition-first` at `ff3b05cf1aa97c222a3a1a731337088834476fed` (PR #281)
- Status: approved
- Plan review: owner checked candidate cleanup, presentation verification, power-rail validation and the web transaction contract.

## Goal

Combine eligible visible terminals of the same positive or named VSS supply.
Reduce signal excursions beyond outer supplies while preserving the placement,
legal routes, fast composition-first schedule and the editor's A/B comparison.

## Context

The existing power layer handles adjacent same-height north-facing taps only.
VSS uses the ground stub in the engine, while the editor uses a downward cap.
Native base nets, authored terminals and logical names are separate constraints.
All the ordinary candidate paths use shared route cleanup. A completed
presentation is verified before publication and checked again during export.

## Scope

- `engines/netlist2schematic/netlist2schematic/` under `plugins/power_rails`,
  `plugins/formal_output`, `rendering`, `routing`, `postprocess`, `flow`,
  `common` and `plugins/composition` as necessary. In `layout/layout_quality.py`
  allow an optional deadline only for postselection rescoring. Preserve all
  quality terms, weights and untimed callers.
- Engine tests, tools, documentation, local changes and integrity manifest.
- `packages/netlist2schematic-bridge/` for faithful export and verification of
  the selected supply geometry, and relevant bridge tests.
- This task plan. No change to Algorithm A, the editor UI, network identity,
  input data, symbol library, candidate schedule or service budgets.

## Steps

1. Freeze the 352 imported netlist requests, baseline engine and evaluation
   definitions. Separate signal detours from supply wiring and port extensions.
2. Plan bounded common rails, then subgroups and unchanged markers. Reconstruct
   each lead from its pin, independently validate geometry and export actual
   connected segments. Preserve legacy redraw and explicit opt-outs.
3. Compare bounded alternatives for long signal excursions without requiring
   new global searches. Keep a legal original whenever a trial is inconclusive.
4. Inspect representative native and web drawings. Compare coverage, signal
   lengths, crossings, bends, time, validity, placement and candidate decisions.
   Enable only measured improvements, recheck the defaults and deploy locally.

### Bounded signal repair experiment

An external cost applied during global search changed 15 of 34 pilot layouts
and increased crossings from 314 to 405. Discard that approach. Try reconnecting
the separated pieces of an existing tree inside the supplies instead. Where
the only obstacle is insufficient clearance across a horizontal gap, test a
small uniform increase of that gap within the same cleanup budget. Preserve
all logical rows, columns, orientations, fixed objects and within-row positions.
The extra space is eligible only on a fresh candidate and only if the resulting
signal drawing pays for the extra length. Frozen placements remain frozen.

### Winner-only revision

The preselection trial had 17 different winners across 352 runs, including
timing-sensitive choices. K046 gained five crossings and 494 units of signal wire when the
ranker saved a single bend. Keep the established ranking and repair only the
selected tree, before its final snapshot. Spend at most 220 ms and seven trials
inside the remaining diagram time, retaining the publication reserve. A new
proposal must also pass the existing formal export check. Count this separate
check in end-to-end timings. Use the actual native drawings to check caption
placement, including existing rich-text pins and named junctions.

In the 352-run winner pilot, a 25% multiplier reduced some 200 ms allowances
to 50 ms. Checking the 16 interrupted short-budget cases on their frozen
baseline drawings with the full local allowance yielded six more verified
drawings. Retain the 220 ms cap, the diagram cutoff and the export reserve.
Rerun all cases with the promoted defaults to measure actual benefit.

## Acceptance

```bash
pnpm engines:vendor:check
pnpm engines:n2s:test
pnpm --filter @icm/netlist2schematic-bridge... build
pnpm exec vitest run packages/netlist2schematic-bridge
```

- Check real supply identities, distortion and disconnection rejection, blocked
  access, deadline rollback, transforms, multiple levels, label space and redraw.
- Replay all 352 browser requests with matching input hashes and worker limits.
  Count missing/refused/draft outputs separately. Confirm selected IDs, actual
  transaction geometry, electrical equivalence and the export checks.
- Measure return paths against fixed pre-merge references as well as rendered
  geometry. Never count relocation of a marker alone as signal shortening.
- Verify the live 4174 editor from file import through comparison and applying
  the winner. Keep the old deployment available for rollback. No main merge.
