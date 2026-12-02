# T219 — Group-preserving branch placement and reading-task evaluation

- Branch: `codex/T219-reading-layout`
- Base: `main` at `dc2370ed`
- Status: approved
- Plan review: checked against the branch-column veto, the existing readability metrics, editor search and the four same-netlist comparisons.

## Goal and scope

Preserve local transistor groups while aligning adjacent conducting branches. Evaluate real drawing-reading tasks independently of raw crossing and bend totals. Keep connectivity and routing safety as hard requirements. Report ambiguous improvements as trade-offs. Human preferences require actual human votes.

## Steps

1. Improve the branch proposal in `packages/auto-layout/src/branch-columns.ts` and adjacent layout-specific helpers and tests. Check true pins and retained local group geometry.
2. Improve candidate evaluation under `packages/auto-layout/src/readability*.ts` and adjacent evaluation tests, through the normal selection path. Account for recognizability and tracing. Preserve electrical, routing and symmetry guards. Narrow the R149 soft-score exception when a recognized reading task regresses; document the revised policy.
3. Expose evaluation in the repository review or evaluation scripts and document interpretation. Prepare anonymized side-by-side review cases with repeatable input and record evidence. Owned integration paths include `scripts/auto-layout-*`, package exports, the planner integration, related docs and this task directory.
4. Check the previous 21/25-device amplifiers, StrongARM, repeated stages, and LTC3452. Compare with the original default and use held-out cases to detect regressions.

## Acceptance

```sh
pnpm typecheck
pnpm exec vitest run packages/auto-layout
pnpm test:slow
git diff --check
```

Use deterministic, bounded search; no paid API calls. Deliver a reviewed PR and the manual comparison material.
