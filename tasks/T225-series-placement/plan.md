# T225 — Plan series branches against the available signal and rail columns

- Branch: `codex/T225-series-placement`
- Base: PR #208 at `13db7f63`
- Status: approved

## Goal and scope

Improve the placement of passive branches between a signal and a rail, starting with the LTC3452 reader's VBG-to-ground path. Check how the existing placement represents the extended_18 differential input group. Use the netlist and physical pin geometry. Keep established structures, preserve the terminal partition, and measure bends, device spacing, and wire clearance separately.

## Work and acceptance

1. Inspect the actual LTC3452 editor input, including its authored route and presentation semantics. Implement a bounded generic placement proposal in packages/auto-layout/src and exercise its routing and normal entry path. Add targeted tests in packages/auto-layout/test. The proposal must keep a validated ordinary fallback.
2. Examine extended_18 for opportunities or regressions relative to its input pair and series branches. Establish what is supported by the evidence before promoting any layout change. Keep source topology and avoid imported case or instance names in the planner.
3. Verify the two featured cases, the previously favored cases, and all 17 historical editor replays, using #208 and the true human source where available. Package images and readings under this task and the stable gallery directory. Update the auto-layout spec and task report.
4. Run pnpm build, typecheck, lint, format:check, deadcode, docs:check, components:check, agent-docs:generated:check, test:local with PostgreSQL and test:slow. Deliver a stacked PR and independently review its head.
