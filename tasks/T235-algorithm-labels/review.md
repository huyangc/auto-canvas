# T235 review

## Round 1 — accepted

Reviewed: the uncommitted diff on `task/T235-algorithm-labels` against `origin/main`
(`a658463d`), 2026-12-05. Opus reran the acceptance commands and the browser
checks.

Every changed path is in the owned paths. `plan.md` is unchanged. There is no
behaviour change, only user-visible text plus the mapping of diagnostic codes and
messages in the job adapter. No finding.

Acceptance rerun:

```text
pnpm vitest run apps/editor/src/features/auto-layout apps/editor/src/accounts → 0 (126 passed)
pnpm format:check && docs:check && lint && deadcode && typecheck → 0
pnpm test:local → 0 (10629 passed, 7 skipped)
pnpm --filter @icm/editor build → 0
browser check (built accounts server, lane 2, real Python, RC fixture): the
T234 script with the new labels passed all of its behaviours. Screenshots of
the comparison dialog ("Algorithm A" / "Algorithm B", "Keep Algorithm A/B",
status "Comparing algorithms · Cell 1 / 1") and the admin menu ("Auto Layout
algorithm" / "Algorithm B") were checked.
```

## PR review round 1 — small fix by Opus

Codex P3: the engine-name replacement rewrote server paths (`.local/netlist2schematic-jobs`). The replacement now skips names inside paths, file names and identifiers; prose is still renamed. The failed-message test now includes a path.
