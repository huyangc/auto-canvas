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
