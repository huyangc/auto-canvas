# T237 — Algorithm B in notebook deployments

- Branch: `task/T237-algorithm-b-deploy`
- Base: `main` at `a98e7fb9`
- Status: approved. On 2026-12-05 the owner asked for "1. deploy Algorithm B" and said: "在我部署的机器上，因为有silicon-notebook的python环境，所以是有python的". In English: the deployment machine already has silicon-notebook's Python environment.
- Plan review: self-checked against the code

## Goal

A canvas deployed as a silicon-notebook companion service can run Algorithm B, the server job engine. This covers both a repository checkout started by `serve.sh` and the offline package. The engine runs on the Python interpreter that silicon-notebook already uses, so the site needs no second Python. networkx ships inside the offline package, so the site installs it without a network connection. Without that configuration, everything behaves as it does today: Algorithm B is reported unavailable and the editor uses Algorithm A.

## Context

- **Engine probe.** `apps/server/src/netlist2schematic-jobs.ts:92-135`, `checkoutRunner(env)`:
  - The engine needs `AUTO_CANVAS_N2S_PYTHON`. Without it the probe reports `"AUTO_CANVAS_N2S_PYTHON is unset"`.
  - It resolves `@icm/netlist2schematic-bridge` through a `createRequire` anchored at `../../../packages/netlist2schematic-bridge/package.json` relative to the server module. It requires `dist/web-job.js` there. The comment says "the offline bundle has no checkout".
  - It probes the interpreter with `python -B -c "import networkx"`.
  - The worker it spawns runs `node <bridge>/dist/web-job.js <dir>`. That worker calls `layoutDocument` (`packages/netlist2schematic-bridge/src/run.ts:248`), which stages the vendored Python engine from `engines/netlist2schematic/`.
- **Spec.** `docs/specs/server.md:183-188`: "The offline notebook distribution omits the engine."
- **Launcher.** `integrations/silicon-notebook/serve.sh` exports a fixed environment and `exec`s `node apps/server/dist/cli.js` (`:81-95`). It does not unset `AUTO_CANVAS_N2S_PYTHON`, so a value in the managed TOML `env` table already reaches the server. In the offline package, though, the bridge and the engine are missing.
- **Managed service example.** `integrations/silicon-notebook/extensions.example.toml` holds the env table. `extensions.external.example.toml` is the external-mode variant.
- **Offline package.** `scripts/package-notebook-canvas.mjs`, `pnpm notebook:package`:
  - It bundles the server into a single `apps/server/dist/cli.js` with `bundleServer` from `scripts/lib/server-bundle.mjs`, which includes a bundle guard (`scanBundle`).
  - It copies the migrations, the notebook editor build, the launchers and the README.
  - It builds the plugin wheel into `wheels/` and writes `THIRD-PARTY-NOTICES.txt` from `licences`.
  - Its check script is `scripts/package-notebook-canvas-check.mjs` and its tests are in `scripts/package-notebook-canvas.test.mjs`.
  - The README install step (`integrations/silicon-notebook/README.md:~329`) already runs `"$NB/.venv/bin/python" -m pip --isolated install --no-index --find-links "$CANVAS/wheels" "$CANVAS"/wheels/*.whl`. A wheel placed in `wheels/` is therefore installed into notebook's interpreter by the existing instructions.
- **Python.** silicon-notebook requires Python 3.13+, and the package docs say the same (`README.md:252,282`). The engine's only dependency is `networkx==3.7` (`engines/netlist2schematic/requirements.txt`), which is pure Python (a `py3-none-any` wheel). The engine has run on 3.14 in this series. `engines/README.md:28` still says "Use Python 3.12".
- **Bridge build.** `packages/netlist2schematic-bridge` builds with `tsc` to `dist/` and imports other workspace packages (`package.json` dependencies). The server bundle does not include it today.

## Scope

Owned paths:

- `apps/server/src/netlist2schematic-jobs.ts` and its test, limited to locating the bridge worker and the engine inside a package
- `scripts/package-notebook-canvas.mjs`, `scripts/package-notebook-canvas-check.mjs`, `scripts/package-notebook-canvas.test.mjs`, `scripts/lib/server-bundle.mjs`, plus a new helper under `scripts/lib/` if needed
- `packages/netlist2schematic-bridge/src/run.ts` and `stage.ts`, only if the engine directory must become configurable for the package layout
- `integrations/silicon-notebook/README.md`, `extensions.example.toml`, `extensions.external.example.toml`, `serve.sh` (only if a check is needed)
- `docs/specs/server.md` (the engine availability paragraph), `engines/README.md` (the Python version sentence)
- `tasks/T237-algorithm-b-deploy/`

Out of scope:

- the engine's Python code (`engines/netlist2schematic/`) and the bridge's layout behaviour;
- the editor;
- the silicon-notebook repository;
- the standalone `pnpm start` path (it already works with `.env`);
- anything about database backup, restore or migration in install or upgrade text (owner rule).

## Steps

1. **Investigate:** how the bundled server can find a bridge worker and the engine inside the package.
   - Record in the report which design you chose and why. The options are:
     - (a) bundle `web-job.js` as a second self-contained entry, with the engine copied to a fixed package path;
     - (b) copy the built bridge `dist/` with its workspace dependencies;
     - (c) something smaller.
   - Prefer (a) if it works with `scanBundle` and the staging code in the bridge.
   - Record the package size change.
2. **Package.** Make `pnpm notebook:package` include:
   - the worker and the engine files the bridge stages;
   - the networkx 3.7 wheel in `wheels/`. Take it from the package build's Python with `pip download --only-binary=:all: --no-deps networkx==3.7`, or from a path given by an environment variable if the build is offline. Document whichever you choose.
   - its licence in `THIRD-PARTY-NOTICES.txt`, along with the engine's own notices.
   - The package check (`package-notebook-canvas-check.mjs`) must verify that these files are present.
3. **Server.** In the package layout, `checkoutRunner` finds the packaged worker. In a checkout it keeps finding the workspace bridge as it does today. The availability reasons stay the same strings when nothing is configured.
4. **Configuration.**
   - Document `AUTO_CANVAS_N2S_PYTHON` in both TOML examples as an optional line, commented out, that points to silicon-notebook's interpreter (`"/opt/silicon-notebook/.venv/bin/python"` or similar).
   - In the README:
     - add the install step: the existing wheel install already installs networkx into notebook's interpreter, so say that;
     - add how to confirm Algorithm B is available through the health route `/api/netlist2schematic/health` under the canvas mount, or through an admin's account menu;
     - for a checkout deployment, say to run `pnpm --filter "@icm/netlist2schematic-bridge..." build` and to install networkx into the chosen interpreter.
   - Say that leaving the line out keeps Algorithm A only. Operator docs may name the environment variable. UI text must never name Netlist2schematic.
5. **Docs.** Update the `docs/specs/server.md` paragraph: the offline package includes the engine. Make the Python version sentence in `engines/README.md` say 3.12 or newer.
6. **Tests.**
   - Unit tests for the package tree (the worker, the engine files and the networkx wheel are present).
   - A test for the package-layout resolution in `checkoutRunner`, with the probe's interpreter and files faked as the existing tests do.

## Acceptance

```bash
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck   # expected: 0
pnpm vitest run apps/server/src/netlist2schematic-jobs.test.ts scripts/package-notebook-canvas.test.mjs   # expected: pass
pnpm test:local                                                              # expected: 0
pnpm build && pnpm build:notebook-editor && AUTO_CANVAS_PACKAGE_PYTHON=<python3.13+ with setuptools> pnpm notebook:package   # expected: 0, prints the package line
```

Behavioral check (record the commands and output in the report):

- Unpack the package into a temporary directory and create a fresh Python 3.13+ venv. Run the README's offline wheel install into it with `--no-index`, which must install networkx. Start the packaged server against a temporary database, on a non-owner port, with `AUTO_CANVAS_N2S_PYTHON` set to that venv:
  - use `serve.sh`, or the packaged `cli.js` in a mode that needs no notebook;
  - the job health route reports `available: true`;
  - one job on the bridge's RC test fixture succeeds.
- Without `AUTO_CANVAS_N2S_PYTHON`, the health route reports unavailable with reason `AUTO_CANVAS_N2S_PYTHON is unset`.

## Notes for the implementer

- Read `AGENTS.md`. Commit nothing.
- Do not write to the owner's silicon-notebook checkout, its `.env` or `.local`, or to anything listening on ports 3000, 8000 or 4310. Use temporary databases and the ports of your lane.
- Keep the package deterministic: the existing tar ordering and modes apply.
- Python: `/opt/homebrew/bin/python3.13` for the package build and a fresh venv; `tmp/n2s-venv/bin/python` already has networkx 3.7. Use test lane 3 (API port 4331).
