# T229 review

## Round 1 — dispatched (Codex round 1, gpt-6.2-astra)

First implementation round; nothing to fix yet. Environment:

- Upstream adapter extract (read-only, gitignored, `c7cdc221`):
  `tmp/lead-adapter/integrations/auto_canvas_huyangc/`.
- Oracle helpers verified by the lead on the RC fixture (status `valid`,
  15 edits): `tmp/t229-oracle/dist-loader.mjs` (drop-in for upstream
  `source-loader.mjs`, resolving `@icm/*` to `packages/*/dist`) and
  `tmp/t229-oracle/build_plan.py` (runs upstream `build_plan` on a bridge
  `private/` directory). Build the workspace first (`pnpm build`).
- Python with `networkx==3.7` (sandbox has no network):
  `AUTO_CANVAS_N2S_PYTHON=/private/tmp/claude-501/s/931121252636/scratchpad/n2s/.venv/bin/python`
  (Python 3.14.6).
- Gallery inputs and T226 wire plans (owner data, never commit):
  `tmp/gallery/`, `tmp/gallery-runs/`.
- `node_modules` is installed. `pnpm install --offline` works for the new
  workspace dependencies. Do not commit.
