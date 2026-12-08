# T246 — Algorithm B: keep the Document grid for subgrid junctions

- Branch: `task/T246-n2s-subgrid-split`
- Base: `main` at `7079e8de`
- Status: approved. The owner confirmed the scope on 2026-12-07 (junctions only; engine route points investigated, not changed).
- Plan review: self-checked against the code

## Goal

Algorithm B stops refining the saved Document grid for a junction that already lies on the electrical connection lattice of that grid. The PR #232 (T245) review found it: when an inset MOS peer's body-lead split junction fits only the electrical subgrid (a junction at `(122, 100)` with a placement grid of 10), the planner shrank the whole Document grid from 10 to 2 although every instance placement still fit grid 10. After this task such a layout keeps grid 10 and verifies, with no gallery regression.

## Context

- Planner grid: `packages/netlist2schematic-bridge/src/native-plan.ts` `planOnGrid`. `include(p)` (lines 268-271) folds a point into `grid = gcd(gcd(grid, p.x), p.y)`. It is applied to engine component positions, power origins and engine route points (lines 272-276, the result is `supplyGrid`), to formal supply ports (lines 574-575), and at the end to every `add_junction`, `move_instance`, `place_instance` and `add_instance` edit (lines 924-930). Then a formal-supply replan runs if the grid moved (lines 931-937), and `set_document_grid` is emitted when `grid !== originalGrid` (lines 938-941).
- Junctions come from `native-routes.ts` (`add_junction`, line 141). T245 added `insetBodySplit` (`native-plan.ts` lines 198-231), which tries `grid`, then `electricalConnectionGrid(grid)`, then 1 for the split junction.
- Persisted rules: `packages/model/src/schema/document.ts` (around lines 588-615) validates instance placements on `presentation.grid` but route bends and junctions on `electricalConnectionGrid(grid)` (`packages/model/src/coordinate-domain.ts` line 5: gcd of the grid and `SYMBOL_CONNECTION_GRID = 2`). The edit engine's `gridAlignmentDiagnostics` (`packages/edit-engine/src/transaction-preflight.ts` lines 147-175) checks `set_route_path`, `add_junction`, `move_junction` and `attach_endpoint_to_route` against the electrical lattice and placements against the Document grid. `docs/specs/connectivity-and-routing.md` lines 133-136: only electrical-lattice landings and bends persist (Document grid; dense pins may use the 2-unit subgrid).
- Test anchor: the `extended` case in `packages/netlist2schematic-bridge/test/body-landing.test.ts` (around lines 40-50, 240-260) places the split junction at `x = 130` on grid 10.

## Scope

Owned paths:

- `packages/netlist2schematic-bridge/src/**`, `packages/netlist2schematic-bridge/test/**`
- `tasks/T246-n2s-subgrid-split/**`

Out of scope: the vendored engine (`engines/netlist2schematic/**`), other packages (the model and edit-engine rules above are the contract, not to be changed), layout quality.

## Steps

1. **Junctions fold through the electrical lattice.** In `planOnGrid`, a junction position (`add_junction`, and `move_junction` if the planner emits it) refines the grid only when it is not on `electricalConnectionGrid(grid)` of the current grid; when it is not, refine the grid just enough (gcd with the point) so the junction lands on the refined grid's electrical lattice. Instance placements (`move_instance`, `place_instance`, `add_instance`) and formal supply port origins keep folding into the Document grid as now. Keep the formal-supply replan (lines 931-937) consistent: it must only trigger on a real grid change.
2. **Investigate: engine route points.** Engine route points are folded into the grid at lines 274-276, before any edit. Report whether they become route bends (`set_route_path` legs) or junctions, whether folding them through the electrical lattice instead would be valid for every point they produce (landings at terminals included), and how many gallery drawings would then keep a coarser grid (count only; do not change this behavior in this task). The owner decides on it later.
3. **Test.** Add a case to `body-landing.test.ts`: a variant of `extended` where the split junction fits only the electrical subgrid of grid 10 (the review's junction at `(122, 100)`, or the nearest equivalent the fixture produces). It lays out and verifies, the saved `presentation.grid` stays 10, the body is visible with a dashed lead, the peer keeps its default binding, and the saved Document parses (model validation passes). Show it fails on `7079e8de` (grid 2). Existing cases keep their expectations.
4. **Gallery.** Build a fresh baseline on `7079e8de` into `tmp/t246-baseline` (temporary worktree or `git archive` inside `tmp/`, removed afterwards) and run this branch into `tmp/t246-after`. Report status changes with reasons and any byte differences in baseline-complete files; a grid that stays coarser is an expected byte difference only if it comes from this change, shown per drawing. Cross-apply known adaptive-search variance cases (`p7mrh78gjj`, `m7jcwrpkex`, `7aevq3rx4z`, `4fb59zv76m`, `8pvqfhsxqr`) when they differ.

## Acceptance

Run from the repository root; all must pass.

```bash
pnpm engines:vendor:check                                   # expected: OK, 46 recorded local changes, unchanged
pnpm vitest run packages/netlist2schematic-bridge scripts   # expected: pass
AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python" pnpm vitest run --config vitest.config.ts --mode slow --project slow --maxWorkers=1 packages/netlist2schematic-bridge   # expected: pass
pnpm engines:n2s:test                                       # expected: exit 0 (only the known failures)
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck   # expected: 0
pnpm test:local                                             # expected: pass
export AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python"
gallery=(--input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json)
pnpm n2s:corpus --result-policy editable --layout-budget adaptive "${gallery[@]}" --out-dir tmp/t246-after   # expected: exit 0
```

Behavioral checks:

- Zero gallery regressions against the baseline; byte differences only from this change (shown) or known variance (cross-applied).
- The new case keeps grid 10; the T245 body-landing cases and the supply-grid cases in `device-geometry.test.ts` still pass unchanged.

## Notes for the implementer

- Setup: `tmp/inputs/gallery` is staged. Create the venv with `/opt/homebrew/bin/python3.13 -m venv tmp/n2s-venv && tmp/n2s-venv/bin/pip install networkx==3.7`.
- Do not change the vendored engine or weaken native verification (`apply.ts`, `visible-supplies.ts`, `visible-routing.ts`); B never publishes what the shared `auditRouting` rejects.
- Commit nothing; the lead reviews and commits.
