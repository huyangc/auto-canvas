# T223 — Straight port leads and distinct parallel wires

- Branch: `codex/T223-wire-readability`
- Base: PR #206 at `8ade3730`
- Status: approved
- Plan review: checked the editor netlist worker, planner transaction boundary, route geometry and T222 saved-project measurements.

## Goal

On a newly laid out sheet, let two scalar ports reach their respective pins directly when the geometry permits. Reserve enough space between parallel wires on different nets while choosing their routing channels. Use topology and geometry to identify both opportunities in any orientation. The two reported examples are acceptance cases.

## Initial prototype

The first three steps describe the comparison prototype. The placement-first revision below defines the implementation for delivery.

1. In auto-layout, recognize pairs of simple port leads and test a bounded change to port poses, their wires and their labels. Hold the host devices in place.
2. Independently measure overlapping parallel runs on different scalar nets in grid units. Try bounded local leg shifts that preserve endpoints and bend count.
3. Integrate both passes after routing for fresh, unconstrained search layouts. Replay the full proposed transaction and check connectivity, name claims, body leads, routing hazards and existing readable traces before adoption.
4. Exercise renamed and rotated geometry, obstructions and non-applicable cases in auto-layout tests. Verify the two reported symptoms on reopened projects through the ordinary editor worker.
5. Re-render the previous inputs from identical bytes on both revisions. Publish before/after views with separate trace-bend, device-spacing and wire-spacing measurements. Include controls and any regressions.

Owned paths are auto-layout implementation/tests, internal route planning in edit-engine if needed, editor auto-layout tests, the auto-layout eval/review scripts and spec, and this task's evidence.

## Placement-first revision

The developer requested comparison with the original hand drawing and prevention at placement time. Keep the route-finishing prototype as a comparison. Verify the identity of each original reference and distinguish any netlist differences. For extended_18, measure a topology-derived placement of the input branches, their ports and their names before routing. For extended_23, test choosing the outer wire corridor when its route is first planned with component and caption geometry known. Compare the revised candidates through the same editor entry point and historical corpus.

## Acceptance

Run `pnpm typecheck`, `pnpm format:check`, `pnpm lint`, `pnpm deadcode`, `pnpm docs:check`, `pnpm build`, database-backed `pnpm test:local` and `pnpm test:slow`. Compare failures with the base revision. Deliver a stacked PR with independent review and the historical drawing comparison.
