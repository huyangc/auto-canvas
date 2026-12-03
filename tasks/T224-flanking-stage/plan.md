# T224 — Plan compensation branches and their output ports

- Branch: `codex/T224-flanking-stage`
- Base: PR #207 at `9ab5a59a`
- Status: approved
- Plan review: checked the previous editor replays, the human-seeded control, the local branch candidate entry point and the separate geometry measurements.

## Goal

Recognize matched driving branches, their series compensation and local output stages from device and pin connectivity. Try a flanking arrangement that lets each RC reach its nearby output. Independently try a clear straight departure when placing a port on a branched net. Keep the ordinary plan as a fallback, respect authored/owned geometry and measure bends, component spacing and wire clearance individually.

## Steps and scope

1. Add a topology-driven flanking placement in auto-layout. Preserve the orientation and relative positions of unrelated blocks. Compare complete routings and validate connectivity, retained layout, topology ambiguity and geometry. Owned paths are the new flanking module and its tests, and its integration at the end of the local branch search in auto-layout.ts.
2. Investigate the actual outN port route and improve candidate port placement before routing. Own the port placement modules, a focused port test and a distinct integration point if needed. Preserve ordinary layout on unsuccessful trials and avoid unbounded search.
3. Run the normal editor worker from the same 17 historical inputs, save/reopen, compare against #207 and identify any regressions. Include true human references if available, disclose unmatched references, and compare the explicit plain planner separately. Deliver native images, an offline comparison, and evidence under this task.
4. Owner integrates both changes, updates the auto-layout spec, checks the diff, and delivers a stacked PR.

## Acceptance

Run focused auto-layout tests, `pnpm typecheck`, `pnpm format:check`, `pnpm lint`, `pnpm deadcode`, `pnpm docs:check`, `pnpm build`, database-backed `pnpm test:local`, and `pnpm test:slow`. Record any baseline failures. Confirm independent PR review and publish results.
