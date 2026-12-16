# T275 — Run the engine's default layout in the editable canvas

- Branch: `task/T275-n2s-web-flow`
- Base: `main` at `b1531221`
- Status: approved
- Plan review: self-checked against the command, web worker, bridge and engine paths.

## Goal

Apply the same verified drawing selected by the default engine to an editable
Auto-Canvas document. Preserve device identity, terminal order and all native
checks, including the built-in Two-Stage Op Amp example.

## Context

The editable runner schedules only 2 and 3 and disables formal rendering.
The core pipeline owns composition, presentation eligibility and recovery.
The native equivalence graph refuses parameterized hierarchy even before
layout in the example. The authoring netlist includes the generated model.

## Scope

- `packages/netlist2schematic-bridge/{src,python,test}` and its documentation.
- `engines/netlist2schematic/netlist2schematic/flow/{run_flow,candidate_pipeline}.py`
  for optional checkpoint observation and existing layout budget forwarding only.
- Engine vendor ledger and checksum records, this task directory.

No changes to routing weights, selection criteria, editor schema, other layout
engines, model definitions, or the global graph comparison policy.

## Steps

1. Run the engine entry point once. Validate and export the actual winner.
   Retain time-bounded partial results and source guards. For the web editor,
   keep the engine winner even if the first native transaction fails.
2. Compare exact ordered netlist IR for generated parameterized primitives
   where graph expansion cannot decide. Check replay and serialization too.
3. Check formal presentation against what a native edit can preserve.
   Keep source ownership of symbols, supplies and annotations. Cover built-in
   symbols without embedded descriptors, existing supply naming owners, and
   codec ordering of untouched cells found in the library examples.
4. Compare editable output with the standalone flow on the same prepared input
   and verify real browser edits, including the reported example.

## Acceptance

- `pnpm --filter @icm/netlist2schematic-bridge... build`
- `pnpm engines:vendor:check` and `pnpm engines:n2s:test`
- `pnpm exec vitest run packages/netlist2schematic-bridge` and the bridge slow suite
- Python bridge tests with the engine and bridge python directories on PYTHONPATH
- Confirm the original example is editable, and wrong parameters, rewiring,
  stale selections and invalid drafts are rejected. Inspect a real candidate 4.

## Web winner fidelity follow-up

Keep the selected engine drawing through export, rail presentation and native replay.
An adapter retry can move editor-added signal ports and their leads. Native
supply symbols and their short leads can still be fitted to the editor's symbol
bounds. Preserve the host terminals, all device poses and core signal routes.
After candidate exhaustion, retain only an explicitly selected manual draft.
Only an interrupted run without a selection may rank partial checkpoints.
Preserve the previous drawing if the same winner cannot pass all checks.
Compare the imported netlists against the 352 recorded engine outputs,
including device transforms, signal coverage and real editor transactions.
Leave algorithm A and the core layout, routing and selection policies unchanged.
