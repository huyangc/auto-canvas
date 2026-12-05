# Vendored engines

[Netlist2schematic](netlist2schematic/README.md) is the Python layout and routing
engine from the separate Netlist2schematic repository. The current snapshot is
upstream commit `e19aad88dd342afddd5ed95529fadfbb92878389`. It contains all 593
tracked files outside `agent-rsi-demo/`.

Make changes in Netlist2schematic, then re-sync from a clean upstream checkout.
Sync imports UTF-8 text, strips leading byte-order marks, and converts CRLF
line endings to LF. It rejects invalid UTF-8, NUL bytes, and lone carriage
returns before changing the vendored tree. `VENDOR.json` records the upstream
commit, the `utf8-no-bom-lf` normalization, and each file's upstream Git blob
ID and normalized SHA-256. The check verifies the normalized bytes.

Run the update and verification commands from the auto-canvas root.

```sh
node scripts/netlist2schematic-vendor.mjs --sync /path/to/Netlist2schematic --ref <commit>
pnpm engines:vendor:check
```

The sync selects upstream `HEAD` when `--ref` is omitted. It removes files
listed in the previous manifest that have disappeared upstream and preserves
other local files. It refuses to overwrite local changes or unowned files.
`engines:vendor:check` reports any extra files outside the ignored runtime
directories. Review the resulting diff before committing.

Use Python 3.12 or newer (except 3.14.1, which networkx 3.7 excludes) with the dependencies in
[`requirements.txt`](netlist2schematic/requirements.txt). Activate that
environment before running the engine directly.

```sh
cd engines/netlist2schematic
python3 run_flow.py examples/3.cir
```

Output goes under the engine's ignored `output/` directory. From the
auto-canvas root, run the upstream test suite with `pnpm engines:n2s:test`. Set
`AUTO_CANVAS_N2S_PYTHON` to select an interpreter with the dependencies installed.

The vendored Analog Canvas assets are licensed under AGPL-3.0-only. See
[THIRD_PARTY_NOTICES.md](netlist2schematic/THIRD_PARTY_NOTICES.md) for attribution
and license details.

Run `pnpm n2s:plan --input <project.icproj.json> --out-dir <empty-directory>`
to plan the top Document, or select one with `--document-id` or `--cell`.
The TypeScript bridge stages the engine and native symbol geometry in the output
directory and writes the verified wire plan to `private/engine-wire-plan.json`.
Set `AUTO_CANVAS_N2S_PYTHON` to the Python interpreter with the engine dependencies.

Run `pnpm n2s:layout --input <project.icproj.json> --out-dir <empty-directory>`
with the same selection, iteration, seed and engine time options to produce
`<name>-layout.icproj.json` and `<name>-layout.svg`. The bridge applies the
native edits, checks the project and selected cell for electrical equivalence,
round-trips the project, and verifies pin positions and visible routing before
publishing either drawing. The output directory also contains `native-plan.json`,
`native-validation.json` and the timed `adapter-report.json`.

Layout defaults to `--result-policy complete` and `--layout-budget legacy`.
Use `--result-policy editable` to try candidates 2 and 3 and share recovery
when both fail. A complete drawing takes priority. An editable draft preserves
the placement, verified wiring and original pin stubs. The CLI reports the
connected-terminal fraction and remaining connections for manual routing.
`--total-seconds` sets the editable deadline (default 300 seconds), including
snapshot, engine work and native validation. `--layout-budget adaptive` selects
adaptive engine budgeting with the editable policy. `n2s:plan` requires the
complete policy.

The [Netlist2schematic jobs API](../docs/specs/server.md#netlist2schematic-jobs) runs editable layout for a signed-in editor in a built checkout.
