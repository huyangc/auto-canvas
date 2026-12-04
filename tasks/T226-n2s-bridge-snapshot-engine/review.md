# T226 review

## Round 1 — dispatched (Codex round 1, gpt-6.2-astra)

First implementation round; nothing to fix yet. Environment:

- Upstream checkout (read-only; use `git -C … archive c7cdc221 integrations | tar -x -C tmp/n2s-adapter`
  for the adapter extract): `/Users/huzhifeng/workspace/Netlist2schematic`.
- Python with `networkx==3.7` (sandbox has no network):
  `AUTO_CANVAS_N2S_PYTHON=/private/tmp/claude-501/s/931121252636/scratchpad/n2s/.venv/bin/python`
  (Python 3.14.6).
- Gallery corpus (read-only, stage what you use into `tmp/`):
  `/Users/huzhifeng/workspace/auto-canvas-cases/library/gallery`.
- `node_modules` is installed. Do not commit.

## Round 1 — accepted

Reviewed the uncommitted Codex round 1 diff on `a465547b`+notes; acceptance
rerun by Opus.

| # | Severity | Where | Finding | Expected fix |
| --- | --- | --- | --- | --- |
| 1 | note | `src/run.ts:212` | Sets the engine's own `NETLIST2SCHEMATIC_BUDGET_WORKER=1`, which only skips `process_budget.command_main`'s outer supervisor (a re-run of the same CLI under a timeout); the bridge's group kill at engine seconds + 10 replaces it, the margin the adapter used. Engine behavior is unchanged. | none |
| 2 | note | acceptance | The literal `pnpm vitest run …/plan.slow.test.ts` collects nothing (slow tests are excluded from default projects); the slow project form `pnpm vitest run --mode slow --project slow …` passes. | none; plan command was wrong |
| 3 | note | investigation | 13 of 20 gallery drawings are refused before staging, 10 of them with the adapter's "Multiple Base Nets in one Logical Net" rule, identically to upstream. A limit of the ported adapter to raise when merging (T230+), not here. | none |

Independent oracle check: regenerated every golden with a fresh
`git archive c7cdc221` extract of the upstream adapter
(`node scripts/netlist2schematic-parity.mjs --adapter tmp/lead-adapter/...`);
all 23 fixture files hash-identical to the committed ones.

Acceptance rerun:

```text
pnpm --filter @icm/netlist2schematic-bridge build → 0
pnpm vitest run packages/netlist2schematic-bridge → 0 (12 passed)
pnpm vitest run --mode slow --project slow packages/netlist2schematic-bridge/test/plan.slow.test.ts → 0 (2 passed; Python 3.14.6 venv)
pnpm n2s:plan --input …/native-rc-filters/project.icproj.json --out-dir tmp/t226-rc-lead --iterations 2000 → 0 (valid; 3 components, 2 routes, 2 power; wirelength 246, 0 crossings)
pnpm engines:vendor:check → 0; engines/netlist2schematic untouched
pnpm format:check / docs:check / lint (0 errors) / deadcode / typecheck → 0
pnpm test:local → 0 (10492 passed, 7 skipped)
```

## Rebase onto main (after PR #211 merged as `728435b4`)

`git rebase --onto origin/main 354aa7cf` applied cleanly; the base is now
`main` (T225 merged, including its UTF-8/LF normalization of the engine
tree). Acceptance rerun on the rebased head: bridge build 0; bridge tests 12
passed; slow engine tests 2 passed; `n2s:plan` on the RC fixture valid
(wirelength 246, 0 crossings, 2 bends, as before); `engines:vendor:check` OK;
format/docs/lint (0 errors)/deadcode/typecheck 0; `pnpm test:local` 0
(10504 passed, 7 skipped).
