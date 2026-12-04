# T231 review

## Round 1 — dispatched (Codex round 1, gpt-6.2-astra)

First round; nothing to fix yet. Environment (all gitignored, in this worktree):

- Gallery corpus: `tmp/inputs/gallery/projects/` (661) and
  `tmp/inputs/gallery/catalog.json`. Owner data, never commit.
- T230 baseline run: `tmp/t230-lead/results.jsonl` (74 valid).
- T230 prototypes (reference only): `tmp/t230-whatif/` (`prepare.py`,
  variants `supply/`, `separate-supply/`).
- Upstream adapter extract (read-only):
  `tmp/lead-adapter/integrations/auto_canvas_huyangc/`.
- Python with `networkx==3.7`:
  `AUTO_CANVAS_N2S_PYTHON=/private/tmp/claude-501/s/931121252636/scratchpad/n2s/.venv/bin/python`.
- `node_modules` is installed. Build the bridge first. Do not commit.

## Round 1 — accepted

Reviewed the uncommitted Codex round 1 diff on `709c31ae`. Changed paths are
all owned: `profile.ts`, `native-plan.ts`, `visible-supplies.ts`, `apply.ts`
(verifier call), `test/plan.slow.test.ts`, new `test/split-supplies.test.ts`
and `test/split-fixtures/two-filters.icproj.json` (hand-made), and this task's
report and stats. No change under `engines/` or `test/fixtures/`.

| # | Severity | Where | Finding | Expected fix |
| --- | --- | --- | --- | --- |
| 1 | note | split labels | Step 4 census: of 696 split Base Nets in emitted plans, 673 already had a marker or formal owner. Only 23 labels were added, on 8 valid drawings, versus 623 in the prototype. Two more drawings than the prototype pass (189/359), because a formal owner no longer requires a device contact. | none |
| 2 | note | presentation | In the visual sample, the new pin-tip labels overlap gate leads and artwork (for example `2mh5d5sxhh`). Source free text stays at its old position, which is existing T229/upstream behavior. Electrical binding is verified. Label placement is a possible follow-up. | none (out of scope) |
| 3 | note | report wording | "578 newly added net labels" counts every label the plan adds (formal, supply and split). The split-group labels are the 23 in finding 1. | none |

Lead checks (rerun independently):

```text
pnpm --filter @icm/netlist2schematic-bridge... build → 0
pnpm vitest run packages/netlist2schematic-bridge → 9 files, 63 passed
slow project, packages/netlist2schematic-bridge/test → 4 passed
parity regeneration → 0; git status of test/fixtures and engines clean
pnpm n2s:corpus (fresh, tmp/t231-lead) → 661 rows, 332 valid in 282 s
  baseline 74 all valid; wrong-net cohort 69/69; multi-Base-Net 189/359;
  0 NATIVE_SUPPLY_TERMINAL_WRONG_NET; no other newly valid ids
  222 output files of the 74 baseline cases byte-identical to the T230 run
pnpm engines:vendor:check → OK
format:check / docs:check / lint / deadcode / typecheck → 0
pnpm test:local → 925 files, 10553 passed / 7 skipped
```
