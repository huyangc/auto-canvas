# T222 — Draw both initially unreadable matched RC branches

- Branch: `codex/T222-dual-rc`
- Base: PR #205, `db557803`
- Status: approved
- Plan review: verified the R178/R179 candidate, routed-trial and editor-worker entry points.

## Goal and scope

Start with the raw 25-device extended_23 SPICE input, using the editor's ordinary fresh-netlist import and search budget. Identify why the two private RC connections have bends and long spacing. Try bounded, topology-derived placements for a matched pair with no good reference. Keep transistor-stage order, other placements, connectivity and finished-drawing safety. Reuse the existing measures of physical inner-wire bends and device-origin spacing in grids.

## Implementation and verification

1. Reproduce the #205 result through the editor worker. Compare the groups, candidate placements and rejection conditions. Record the source, raw input hash, and baseline in the report.
2. Implement and verify cold-start candidate selection in the auto-layout RC and planning modules. Any change to candidate eligibility or ordering must apply to a circuit class and pass the normal post-route and ownership checks.
3. Use a public editor regression for raw import, applied edits, and saved/reopened geometry. Supply a small negative/control test where the matcher or a guard could otherwise overreach.
4. Redraw historical diagrams with the same source files and worker modes in both versions. Publish a same-scale comparison and independent measurements, including unchanged and worse cases.
5. Verify with `pnpm typecheck`, `pnpm format:check`, `pnpm lint`, `pnpm deadcode`, `pnpm docs:check`, `pnpm build`, database-backed `pnpm test:local`, and `pnpm test:slow`. Compare slow failures to the clean base. Deliver a PR targeting #205 with independent review.

Owned paths include the auto-layout implementation and tests, editor auto-layout tests and fixtures, relevant layout/testing specs, and task evidence.
