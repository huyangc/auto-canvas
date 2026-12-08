# T243 — Algorithm B lays out multi-pin devices (switches, subcircuit calls, library blocks, VCCS)

- Branch: `task/T243-n2s-multipin-devices`
- Base: `main` at `48be32c5`
- Status: approved. Owner decisions on 2026-12-06: record local engine edits in place (`VENDOR.json` plus `LOCAL_CHANGES.md`); cover all five device kinds in this task; keep refusing a device whose connected pin is hidden in the drawing.
- Plan review: self-checked against the code

## Goal

Algorithm B currently refuses any instance outside a fixed device vocabulary (R, C, L, D, V, I, MOS, BJT, the built-in op-amp). Algorithm A lays such instances out from their drawn artwork. This task adds one generic path to B: a **multi-pin component** staged from the instance's own drawn symbol (its visible pins and view box), carried through the engine's netlist, placement and routing, and landed back on the original native pins. It is used for:

- switches of every drawn interface (two contacts `1`/`2`, `P`/`N`/`CTRL`, four contacts);
- explicit subcircuit calls (unresolved, internal and external bindings);
- unbound built-in library blocks (gates, inverters, amplifiers, flip-flops and similar);
- voltage-controlled current sources (VCCS). These are drawn with two pins (`+`/`-`); the controlling nets live in `instance.netlist.control` (`packages/spice/src/importer.ts:1147-1166`). They are two-terminal footprints whose control references must survive apply, not multi-pin placement;
- inductor-family symbols with more than two contacts (T-coils, transformers).

Each distinct drawn geometry gets its own footprint key, so drawings that mix symbols in one family (for example `closed-switch` and `ideal-switch`) are not refused as heterogeneous.

This is the first batch of the parity work (T242). The owner set the goal on 2026-12-06 and accepted that the vendored engine diverges from upstream for it.

## Context

- **Audit.** `tasks/T242-n2s-parity-audit/report.md` (PR #229). Multi-pin devices are the first blocker in 111 A-only drawings and 87 A-only netlist-only top Cells: switches 55 / 45, explicit subcircuit calls 26 / 40, unbound library blocks 25 / 0, VCCS 5 / 2, multi-winding 2 / 2 (drawing / netlist). Of the 55 switch drawings, 47 expose only `1`/`2`, seven `P`/`N`/`CTRL` and one four contacts; 27 mix `closed-switch` and `ideal-switch`. Per-ID data: `tasks/T242-n2s-parity-audit/stats/parity.json`.
- **Earlier probes.** T239 prototypes (lead's copy in the home worktree, staged into this worktree as `tmp/t239-probes/{switch,device}.patch`) added an `OPAQUE` engine family and staged opaque devices with the op-amp's geometry as a placeholder. They completed 25/54 switch and 19/56 subcircuit/VCCS drawings. This task does it properly: real drawn geometry, per-footprint keys, tests and a vendor record.
- **Bridge refusal points** (`packages/netlist2schematic-bridge/src/profile.ts`):
  - `deviceFor` (from line 166): the binding guard at 175–180 (`Unsupported native instance binding`), the class table `simple` at 150–157, the op-amp path at 200–219, and the class refusal at 220–225 (`Unsupported native device class`);
  - `deviceDefinition` (from line 227): the visible pins must match the canonical interface (`Drawn native pins do not match …`), and off-grid contacts are refused;
  - the heterogeneous-geometry guard at 398–405 keys definitions by `canonical`;
  - netlist emission of each device line (around 420–460, `prefix`/`tail`).
- **Staging** (`packages/netlist2schematic-bridge/src/stage.ts`): `stageEngine` copies the engine, then for each id in the engine's `symbol-geometry.json` writes the drawn definition (`profile.definitions[id]`) and recomputes geometry with `canonicalGeometry(original, def)` (lines 73–120), which needs an existing engine entry for its orientations. New footprint ids have no engine entry yet.
- **Engine** (`engines/netlist2schematic/netlist2schematic/`):
  - `netlist/netlist_core.py`: `classify_tokens` (from line 176) parses each card by family; `terminal_nets` (around 314); `to_document` (from 316) maps families to symbols and visible pins.
  - `layout/structured_placement.py` `_terminals` (around 42) and `layout/place_layered.py` attachment rules (around 60–90, raises `No attachment rule` for unknown classes).
  - `symbol-geometry.json` holds the engine's fixed symbol set; it already contains an `ideal-switch` entry with pins `1`/`2`.
  - Routing reads pins from the geometry, so a component with correct geometry should route generically. Investigate and confirm.
- **Native return** (`native-plan.ts`, `apply.ts`): endpoints map engine pins back to native pin names (`nativePinNames`). Apply verifies the original binding, model, parameters and electrical graph, so the staged layout-only device need not carry the real model.
- **Vendor integrity.** CI runs `pnpm engines:vendor:check` (`scripts/netlist2schematic-vendor.mjs`, `check()` at 129–157), which fails on any byte change against `engines/netlist2schematic/VENDOR.json`. `--sync` reports locally modified files as conflicts (around 180). The notebook package (`scripts/lib/notebook-algorithm-b.mjs:31-33`) uses the manifest's file list.
- **Out-of-scope findings from the T242 review.** The four-contact MOS batch must also carry the artwork contact and the routing landing separately (`profile.ts:245-249`). Only locked constraints fix members in A. Neither is part of this task.
- **Baseline.** On main `781c9d7c` the B gallery run gives 410 complete, 2 drafts, 249 refused (T239 addendum; T242 measured 409 / 3 / 249 with timing noise). All 656 published files of the earlier completions were byte-identical across T240/T241.

## Scope

Owned paths:

- `packages/netlist2schematic-bridge/src/` (`profile.ts`, `stage.ts`, `native-plan.ts` and others as needed) and its `test/`
- `packages/netlist2schematic-bridge/python/` if the sidecar needs it, and its `tests/`
- `engines/netlist2schematic/` files that the multi-pin family needs
- `engines/netlist2schematic/VENDOR.json`, a new `engines/netlist2schematic/LOCAL_CHANGES.md`
- `scripts/netlist2schematic-vendor.mjs` and its test
- `tasks/T243-n2s-multipin-devices/`

Out of scope: four-contact MOS bodies and MOS footprint variants (next batch), rail and label work, placement fallbacks, coupled inductors, CCCS/CCVS/four-terminal VCVS, authored constraints, editor and server code.

## Steps

1. **Vendor record for local changes.** Extend `VENDOR.json` so a file may carry a recorded local hash next to its upstream hash (for example `"local": { "sha256": …, "task": "T243" }`). `--check` accepts the local hash for such files and still fails on any unrecorded change. `--sync` keeps reporting them as conflicts, naming the task. Add `engines/netlist2schematic/LOCAL_CHANGES.md`, listing each locally changed file, why and in which task. Test both the accepted and the rejected case.
2. **Engine multi-pin family.** Add a generic family to the engine (the probe called it `OPAQUE`): a netlist card carrying the footprint id and the ordered pin names, parsed in `classify_tokens`; nodes in `terminal_nets` and `_terminals`; a component in `to_document` whose symbol is the footprint id; an attachment rule in `place_layered.py` (the probe anchored it on its first non-power net in `horiz` mode; choose a rule that places two-contact devices like passives where that fits). Investigate: every other engine place that switches on the device class (recognition, packing, routing, export) and what it needs. Existing families must behave exactly as before.
3. **Footprint geometry.** Stage each footprint id in `symbol-geometry.json` from the drawn definition: visible pins, directions, view box and the orientations the engine allows. Extend `stage.ts` so `canonicalGeometry` can build an entry without an upstream original. Key footprints by geometry (`digest({pins, viewBox})` plus the symbol id) so two drawn shapes in one family become two footprints.
4. **Bridge selection.** In `deviceFor`, route to the multi-pin path only the instances that are refused today: switches, explicit subcircuit bindings, unbound built-in descriptors other than the supported op-amp, VCCS, and inductor-family symbols with more than two visible contacts. Every connected terminal must be a visible drawn pin with an on-grid contact; otherwise keep the current refusal (owner decision: hidden connected pins stay refused). Child-cell targets stay refused. For VCCS, the staged device is two-terminal; confirm that apply's verification keeps `instance.netlist.control` and the controlling nets unchanged. Map engine pins back to native pin names in `native-plan.ts`.
5. **Tests.** Bridge unit tests for each class (two-contact switch, three-contact switch, subcircuit call, library block, VCCS, multi-winding), for mixed footprints, and for the kept refusals (hidden connected pin, off-grid contact, child cell). A slow test that runs one small multi-pin drawing end to end and checks the native verification passes. Engine-side tests for the new family where the vendored tests make that practical.
6. **Gallery measurement.** Rerun the B gallery (command below) and compare against a fresh baseline run on `a82dbe48`:
   - no case regresses, and all published files of baseline-complete cases are byte-identical;
   - report newly complete and newly draft counts per class, with IDs;
   - list cases that now fail later, with their new blocker.
7. **Visual sample.** Render the human drawing, A's result and B's result for six to ten newly complete cases across the classes (SVG), under `tmp/t243-visual/`, so the lead can show them to the owner.

## Acceptance

Run from the repository root; all must pass.

```bash
pnpm engines:vendor:check                                   # expected: OK, local changes recorded
pnpm vitest run packages/netlist2schematic-bridge scripts   # expected: pass
AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python" pnpm vitest run --config vitest.config.ts --mode slow --project slow --maxWorkers=1 packages/netlist2schematic-bridge   # expected: pass
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck   # expected: 0
pnpm test:local                                             # expected: pass
export AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python"
gallery=(--input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json)
pnpm n2s:corpus --result-policy editable --layout-budget adaptive "${gallery[@]}" --out-dir tmp/t243-after   # expected: exit 0
```

Behavioral checks:

- Zero gallery regressions against the baseline run, and byte-identical published files for every baseline-complete case.
- Newly complete counts per class are reported with IDs and compared with the T239 probe yields.
- The kept refusals still refuse, with their current messages.

## Notes for the implementer

- Only previously refused instances may take the new path. Do not change how R, C, L, D, V, I, MOS, BJT or the op-amp are staged, placed or emitted.
- The staged device is layout-only. Apply already verifies the original binding, model and parameters; do not weaken that check.
- Keep each engine change minimal and record it in `LOCAL_CHANGES.md` and `VENDOR.json`.
- The lead stages the gallery in `tmp/inputs/gallery/`, the Python environment in `tmp/n2s-venv/` and the T239 probe patches in `tmp/t239-probes/`. Never commit gallery drawings.
