# T230 review

## Round 1 — dispatched (Codex round 1, gpt-6.2-astra)

First round; nothing to fix yet. Environment:

- Gallery corpus staged by the lead (gitignored, owner data, never commit):
  `tmp/inputs/gallery/projects/` (661) and `tmp/inputs/gallery/catalog.json`.
- Upstream adapter extract (read-only, gitignored):
  `tmp/lead-adapter/integrations/auto_canvas_huyangc/`.
- Python with `networkx==3.7`:
  `AUTO_CANVAS_N2S_PYTHON=/private/tmp/claude-501/s/931121252636/scratchpad/n2s/.venv/bin/python`.
- `node_modules` is installed. Build the bridge first. Do not commit.

## Round 1 — accepted

Reviewed the uncommitted Codex round 1 diff on `d743f4dd`. Changes are
confined to the runner, one `package.json` script and this task's report and
aggregate counts; no product code changed.

| # | Severity | Where | Finding | Expected fix |
| --- | --- | --- | --- | --- |
| 1 | note | corpus staging | 63 of the lead-staged gallery files were dangling relative symlinks (the gallery `projects/` entries link into the archive); Codex restored the targets under `tmp/` and verified all 661 SHA-256 values against the catalog. Stage with `cp -RL` next time. | none |
| 2 | note | what-if prototypes | Prototype sources and replay scripts stay in ignored `tmp/t230-whatif/` (plan: not committed). The next implementation task re-derives the fix from the report's description. | none |

Lead checks:

- Independent baseline run into an empty directory
  (`pnpm n2s:corpus … --out-dir tmp/t230-lead`): 661 rows, 74 valid,
  587 failed, matching the report.
- Replayed the supply-verification prototype
  (`sh tmp/t230-whatif/run.sh supply tmp/t230-lead-replay/supply`): 69/69
  valid, matching `stats/supply.json`.
- The committed stats contain counts and case ids only; no drawings or local
  paths. No product path changed (`packages/`, `apps/`, `engines/`).

Acceptance (Codex, rechecked by lead where noted):

```text
pnpm --filter @icm/netlist2schematic-bridge... build → 0
pnpm n2s:corpus (all 661) → 0; rerun skips all 661 (lead: fresh run 74 valid)
format:check / docs:check / lint / deadcode / typecheck → 0
```

## PR review round 1 — lead fixes (few lines)

Codex PR review on `b8eb8cf5`: one P2, one P3, both real, both in
the runner.

| # | Severity | Where | Finding | Expected fix |
| --- | --- | --- | --- | --- |
| 1 | fixed by lead | `scripts/netlist2schematic-corpus.mjs` | A Python without networkx made every case a recorded "refusal", and resume then skipped them. | Preflight `import networkx` before writing any result. Checked with a broken interpreter. |
| 2 | fixed by lead | same | A partial final row (interrupted append) made resume throw. | Drop an unterminated last row and rerun that case; malformed earlier rows still throw. Checked by appending a partial row: resume finished with 661 rows. |
