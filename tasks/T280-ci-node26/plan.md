# T280 — Run pull requests and the daily V2 job on Node 26

- Branch: `codex/T280-ci-node26`
- Base: `main` at `f589f1fa`
- Status: approved
- Plan review: self-checked against both workflows and the root package manifest

## Goal

Use Node 26 for the repository commands in all three CI jobs. Keep the
installation range and the test suites unchanged.

## Context

The Check and Netlist2schematic jobs share the pull request and main push
workflow. The V2 full search job has its own scheduled and manual triggers.
Each job selects the Node major independently through `actions/setup-node`.
The root package already permits Node 26.

## Scope

Owned paths:

- `.github/workflows/ci.yml`
- `.github/workflows/auto-layout-daily.yml`
- `tasks/T280-ci-node26/plan.md`

Keep package engines, the lockfile, action versions, timeouts, trigger
conditions, build commands and test selection unchanged.

## Steps

1. Change the two Node version inputs in the regular workflow and the
   single one in the daily workflow to 26.
2. Compare both workflows with the base and run the daily commands locally.
3. Verify the two hosted jobs on the PR. Dispatch the daily workflow and
   confirm the runtime and test results on the merged revision.

## Acceptance

Run from the repository root under Node 26.

```sh
node -e 'require("node:assert/strict").equal(process.versions.node.split(".")[0], "26")'
pnpm install --offline --frozen-lockfile
pnpm --filter @icm/auto-layout... --filter @icm/render-svg... build
pnpm test:slow packages/auto-layout/test/v2- --maxWorkers=2 --reporter=verbose
pnpm docs:check
pnpm exec prettier --check .github/workflows/ci.yml .github/workflows/auto-layout-daily.yml tasks/T280-ci-node26/plan.md
git diff --check f589f1fa
```

Check that replacing just the three original Node inputs in the base
reproduces both files byte for byte. Confirm that the root manifest and
lockfile match the base. In hosted logs verify the Node major from the
setup step for each job.

## Notes for the implementer

The installation minimum remains independent of the Node major tested in CI.
