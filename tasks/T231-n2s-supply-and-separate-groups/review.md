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
