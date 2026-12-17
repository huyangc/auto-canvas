# T276 — Evaluate candidate 4 before simulated annealing

- Branch: `task/T276-n2s-composition-first`
- Base: `main` at `9bd8a87e`
- Status: approved
- Plan review: self-checked against engine scheduling, port composition, delivery, editor and archive contracts.

## Goal

For new structured formal drawings, try port-driven composition first. Deliver an
excellent verified drawing directly. On uncertainty compare with candidates 2
and 3. Keep 1 as the last resort. Preserve the editor's choice between A and B.

## Context

The engine currently schedules 2, 3 and optionally 1 before the projection
search. Relative guards need a real incumbent. The web bridge observes the
selection before export and checks the saved winner. Archive snapshots and
the presentation check must describe the exact drawing to be delivered.

## Scope

- `engines/netlist2schematic/netlist2schematic/flow/{candidate_pipeline,run_flow}.py`
- `engines/netlist2schematic/netlist2schematic/plugins/composition/{choose,rank_projection}.py`
- Related engine tests, engine local-change ledger, manifest and this task.
- Avoid changes to routing, placement, editor code, algorithm A and existing input/replay contracts.

## Steps

1. Separate building, measuring and retaining projections from their comparison.
2. Require positive structural or straight-line evidence, short clear traces and
   unambiguous verified formal labels for early delivery. Record reasons.
3. Reuse the same alternatives for comparison, respect the shared deadline and
   source guards, and notify the bridge only of the final choice.
4. Verify early delivery, conditional fallback, traceability, archives, opt-outs,
   and the web engine entry point. Compare the gate with prior observations.

## Acceptance

```bash
pnpm engines:vendor:check
pnpm engines:n2s:test
pnpm --filter @icm/netlist2schematic-bridge... build
pnpm exec vitest run packages/netlist2schematic-bridge
```

Run the relevant slow tests and fresh real-netlist checks. Inspect final
identifiers, route validity and actual candidates on both scheduling paths.
Record any pre-existing platform differences separately.
