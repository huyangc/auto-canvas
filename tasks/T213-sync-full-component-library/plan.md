# T213 — Full Upstream Component Library Sync (166 Symbols: +56 New, 84 Updated)

- Branch: `task/T213-sync-full-component-library`
- Base: `main` at `b6a2d501a103019bd1d7949bf79304a263d7f6bd` (pre-installed dependency commit upgrades `@rich-netlist/runtime` to `0.6.0` in `apps/editor/package.json`)
- Status: approved
- Plan review: self-checked against code and upstream `/Users/huzhifeng/workspace/analog-canvas` (`0ed3fc617`); user waived independent Codex plan review.
- Implementation model: `gpt-6.2-astra` (hard — spans 8 packages + all symbol/component/agent generators, must strip upstream VACASK/hosted-simulation/Gallery code cleanly, wire optional-port netlist omission, and satisfy `components:check`, `agent-docs:check`, `deadcode`, and full tests)

## Goal

Synchronize `auto-canvas`'s entire built-in component library from `110` definitions to all `166` definitions in `/Users/huzhifeng/workspace/analog-canvas` (`0ed3fc617`), together with their symbol generators, device model contracts, SPICE/Spectre netlist generation (including optional-port omission for VOCM & extended op-amps), RNL 0.4/0.6.0 symbol mappings, editor Library panel/placement/property-variant wiring, and Agent authoring catalog (including built-in part parameter listings).

Key upstream symbol & device waves included:

1. **Differential ADC & DAC** (`0dd3a7675` #2043): `adc-differential`, `adc-differential-inputs-swapped`, `dac-differential` + `generate-converter-assets.mjs`.
2. **SKY130 centre-tap inductor binding** (`b8c195b0a` #1832): `sky130_fd_pr__ind_03_90`, `_05_125`, `_05_220` bound to `center-tap-inductor` (with legacy 2-pin compatibility).
3. **FD op-amp `vocm` parameter** (`c47918871` #2001) & **built-in part parameters in Agent authoring catalog** (`1a6891648` #2093).
4. **Semiconductor, passive, meter & transducer waves** (`e6c3bac75` #2218, `8c581e42e` #2245): `njfet`, `pjfet`, `led`, `speaker`, `microphone`, `potentiometer`, `schottky-diode`, `polarized-capacitor`, `photoresistor`, `sine-voltage-source`, `ammeter`, `ujt`, `put`, `shockley-diode`.
5. **Supply pins on every block + RNL 0.4/0.6.0** (`57a1cd5af` #2258, `f966cdf94`, `f7112cdbf`, `876c3a356`, `f290362e3`): 65 block forms gain optional `VDD`/`VSS` supply pins; RNL runtime 0.6.0 & `analog-canvas-extensions` mappings.
6. **Wide Chopper** (`392339b21` #2260), **Named Ground** (`5a61b0cee` #2281), **IHP SG13G2 MOS Varactor** (`5d9aa4ad2` #2325).
7. **Netlistable SPDT, transmission line, generic impedance & two-port** (`9f1b65a72` #2449).
8. **Optional VOCM pin on all 16 FD op-amp forms + opto/power semiconductors + regulators/board parts** (`ef43d7c57` #2450): `photodiode`, `varactor-diode`, `phototransistor`, `mesfet`, `thyristor`, `igbt`, `current-regulative-diode`, `schottky-npn`, `fuse`, `voltmeter`, `dc-motor`, `buzzer`, `thermocouple`, `noise-voltage-source`, `shunt-regulator`, `voltage-regulator`, `voltage-reference`, `solar-cell`, `antenna`, `controlled-current-source`, `quantizer`.
9. **Relay, center-tap transformer & extended op-amp family** (`3e63d5edd` #2638, plus `185df1972` cleanup): `relay`, `center-tap-xfmr`, `single-to-diff-amplifier`, `fully-differential-transconductance`, `opamp-compensated`, `opamp-enable`, `opamp-bias`, `differential-video-amplifier`, `differential-line-driver` (plus `-inputs-swapped` siblings) and **optional-port omission in `packages/netlist`** (`extract-block.ts` / `built-in-bodies.ts` / `ideal-analog-block-models.ts` / `ideal-signal-block-models.ts`).
10. **Closed-body `fillableBody` declarations on the 84 updated existing definitions** (schema 81/82 support is already live on `main` from T210).

## Context

- Upstream reference repository: `/Users/huzhifeng/workspace/analog-canvas` (HEAD `0ed3fc617`).
- `@rich-netlist/runtime@0.6.0` is already installed and committed on this branch. Do NOT run `pnpm add` or modify `pnpm-lock.yaml`.
- **CRITICAL — What to EXCLUDE from upstream**:
  - `auto-canvas` removed **VACASK**, **hosted/WASM simulation execution**, **Gallery**, **Cloudflare Worker**, **PowerPoint**, and **GPDK045/ICsprout55** (out of scope for this task). Do NOT port VACASK printers/tests, hosted ngspice runners, Gallery stats/review code, or GPDK045/ICsprout55 process presets.
  - Keep `packages/netlist`'s SPICE and Spectre export contracts intact (note `auto-canvas` still retains `vacask-printer.ts` only where existing tests use it — keep existing passing tests intact and do not add dead code that fails `pnpm deadcode`).
- **CRITICAL — Parallel Wave 2 lane `T214` runs simultaneously**:
  - Stay strictly inside Owned Paths below so `T213` and `T214` merge with ZERO file conflicts!
  - In particular, do NOT edit `packages/model/**`, `packages/project-protocol/**`, `packages/exporters/**`, `packages/derived/**`, `packages/render-svg/**`, `packages/edit-engine/**`, `packages/rnl/src/{drawing-ops,shapes}.ts`, `apps/editor/src/app/**`, `apps/editor/src/canvas/**`, or `apps/editor/src/features/{drafting,clipboard,hierarchy,selection,wiring}/**`.
  - If `packages/symbols` exports `withShownSupplies` (from `#2258`), ensure it is either used by production code in `packages/symbols` or tagged `@internal` if `apps/editor/src/canvas/instance-geometry.ts` won't import it until after Wave 2 merges, so `pnpm deadcode` stays green.
- **Check `auto-canvas` generators**:
  - `pnpm components:generate` (`generate-component-library.mjs`, `generate-razavi-symbol-catalog.mjs`, `generate-agent-authoring-catalog.mjs`)
  - `pnpm symbols:converters`, `pnpm symbols:razavi-opamp`, `pnpm symbols:lettered-amps`, `pnpm symbols:swap-inputs`, `pnpm symbols:razavi-magnetic`, `pnpm symbols:razavi-signal-flow`, `pnpm symbols:razavi-logic`, `pnpm symbols:razavi-buffer-dff`, `pnpm symbols:razavi-delay-cell`, `pnpm symbols:razavi-common`, `pnpm symbols:razavi-zener`, `pnpm symbols:razavi-battery`, `pnpm symbols:razavi-mos`, `pnpm symbols:razavi-peripherals`, `pnpm symbols:razavi-inductor`
  - `pnpm agent-api:artifacts` and `pnpm agent-docs:generate`
  - Notice `scripts/generate-agent-authoring-catalog.mjs` and `apps/mcp-server/src/resources.test.ts` size tripwires — keep tests passing cleanly!

## Scope

Owned paths (may be created, edited or deleted):

- `packages/components/**`
- `packages/symbols/**`
- `packages/devices/**`
- `packages/netlist/**`
- `packages/spice/**`
- `packages/model/src/schema/instance.ts` (add `"jfet"` to `NetlistDeviceClassSchema`)
- `packages/model/src/schema/document.ts` (Named Ground support per `5a61b0cee`)
- `packages/model/src/circuit-component.ts` (if JFET/Named Ground validation requires it)
- `packages/auto-layout/src/dc-connectivity.ts` (JFET D–S conducting pair)
- `packages/auto-layout/src/placement-connectivity.ts` (visibleDevicePins helper ignoring hidden/optional supply pins)
- `packages/auto-layout/src/layered.ts` (use visibleDevicePins in deviceRows two-pin orientation)
- `packages/auto-layout/src/place-fallback.ts` (use visibleDevicePins in orientByWireCost two-pin orientation)
- `packages/project-protocol/src/transforms/supply-pins.ts`
- `packages/project-protocol/src/transforms/vocm-pin.ts`
- `packages/project-protocol/src/*repair*.test.ts`
- `packages/project-protocol/src/controlled-source-persistence.test.ts`
- `packages/project-protocol/src/owned-project-file.test.ts`
- `packages/derived/src/visual.ts` (shown-supply & adaptive bounds)
- `packages/derived/src/endpoint.ts` (wide-chopper relocated pins per `392339b21`)
- `packages/derived/src/supply-marker*` (Named Ground + explicit supply polarity per `5a61b0cee` & `ed430a5bf`)
- `packages/derived/src/mos-bulk*` (exclude negative supplies and Named Ground from positive VDD selection per `ed430a5bf`)
- `packages/derived/src/power-rail*` (Named Ground supply-marker support)
- `packages/derived/src/logical-net*` (Named Ground support)
- `packages/derived/src/instance-label-placement*` (Named Ground label placement per `5a61b0cee`)
- `packages/derived/src/resolved-route-geometry.test.ts` (40 amplifier forms)
- `packages/render-svg/src/symbol-render.ts` (shown-supply / adaptive bounds & Named Ground rendering)
- `packages/render-svg/src/symbol-body-text.test.ts`
- `packages/edit-engine/src/**` (SKY130 retargeting, Named Ground cell-pin & rename planners per `5a61b0cee`)
- `apps/editor/src/app/App.tsx` (use `isSupplyPortSymbol` for Named Ground Properties selection per `5a61b0cee`)
- `apps/editor/src/features/component-insert/symbol-artwork.test.tsx`
- `apps/editor/src/canvas/instance-geometry.*`
- `apps/editor/src/canvas/editor-canvas-hit-layer.*`
- `apps/editor/src/agent/browser-agent-command.ts`
- `apps/editor/src/agent/property-command.ts`
- `apps/editor/src/agent/agent-property-parity.test.ts`
- `apps/editor/src/agent/label-display.test.ts`
- `apps/editor/src/agent/model-parameter-display.test.ts`
- `apps/editor/src/features/properties/component-property-code*`
- `apps/editor/src/features/properties/component-property-fields.ts`
- `apps/editor/src/features/properties/property-apply-plan*`
- `apps/editor/src/features/properties/group-naming.ts`
- `apps/editor/src/features/text-editing/text-editing.ts`
- `packages/rnl/src/symbol-map*`
- `packages/rnl/src/inline-symbols*`
- `packages/rnl/src/call-symbols*`
- `packages/rnl/src/rnl-import*`
- `packages/rnl/src/rnl-snapshot*`
- `packages/rnl/src/import-*`
- `packages/rnl/src/export-ops*`
- `packages/rnl/src/index.ts`
- `packages/rnl/src/round-trip*`
- `packages/rnl/src/rnl-round-trip*`
- `packages/agent-adapter/**`
- `apps/mcp-server/**`
- `docs/agent/**`
- `fixtures/agent-api/**`
- `scripts/generate-converter-assets.mjs`
- `scripts/generate-component-library.mjs`
- `scripts/generate-razavi-*`
- `scripts/generate-input-swapped-amplifiers.mjs`
- `scripts/generate-lettered-amplifiers.mjs`
- `scripts/generate-agent-authoring-catalog.mjs`
- `scripts/generate-agent-docs.mjs`
- `scripts/generate-agent-docs.test.mjs`
- `scripts/lib/wide-amplifier.mjs`
- `scripts/rnl-canvas-package*`
- `apps/editor/src/features/component-insert/symbol-catalog.ts`
- `apps/editor/src/features/component-insert/symbol-catalog.test.ts`
- `apps/editor/src/features/component-insert/placement-*`
- `apps/editor/src/features/component-insert/cell-pin-*`
- `apps/editor/src/features/component-insert/component-parameters*`
- `apps/editor/src/features/component-insert/mos-bulk-defaults.ts`
- `apps/editor/src/features/component-insert/use-component-placement.ts`
- `apps/editor/src/features/component-insert/vdd-power-label.ts`
- `apps/editor/src/features/editor-shell/shapes-panel.tsx`
- `apps/editor/src/features/editor-shell/shapes-panel.test.ts`
- `apps/editor/src/features/editor-shell/differential-input-swap.ts`
- `apps/editor/src/features/netlist-export/**`
- `apps/editor/src/features/instance-display/**`
- `apps/editor/src/features/properties/component-visual-variants.ts`
- `apps/editor/src/features/properties/hidden-terminals.ts`
- `apps/editor/src/features/properties/hidden-terminals.test.ts`
- `apps/editor/build/rnl-canvas-package*`
- `docs/specs/netlist-export.md`
- `docs/specs/rnl-interchange.md`
- `docs/specs/symbol-dsl.md`

Out of scope (do not change):

- `packages/exporters/**`, `packages/rnl/src/drawing-ops.ts`, `packages/rnl/src/shapes.ts` (owned by Wave 2 `T214`)
- `apps/editor/src/app/**`, `apps/editor/src/commands/**`, `apps/editor/src/features/{drafting,clipboard,hierarchy,selection,wiring}/**`, `apps/editor/src/styles/**` (owned by Wave 2 `T214`)
- `pnpm-lock.yaml`, `package.json`, `apps/editor/package.json`

## Steps

1. **Sync component definitions, catalog, and generators** from `/Users/huzhifeng/workspace/analog-canvas` (`0ed3fc617`):
   - Copy/sync all 166 JSON definitions in `packages/components/definitions/`, `packages/components/catalog.json`, `packages/components/README.md`, and updated symbol generator scripts (`scripts/generate-converter-assets.mjs`, `generate-razavi-*`, `generate-input-swapped-amplifiers.mjs`, `generate-lettered-amplifiers.mjs`, `scripts/lib/wide-amplifier.mjs`).
   - Run `pnpm components:generate` and verify `packages/components/definitions/` has all 166 definitions and `pnpm components:check` passes.
2. **Sync `@icm/symbols` and `@icm/devices`**:
   - Sync `packages/symbols/src/**` (generated `razavi-catalog.generated.ts`, `pdk-registry*`, `converter-blocks.test.ts`, `builtins.test.ts`, etc.).
   - Sync `packages/devices/src/**` (`built-in-model-contracts.ts`, `components.generated.ts`, `reviewed-external.ts` SKY130 centre-tap inductor & SG13G2 MOS varactor, `optional-port-bodies` helper without dead exports per `185df1972`, `instance-parameters*`, `registry*`, etc.). Strip any GPDK045/ICsprout55-only additions not in scope.
3. **Sync `@icm/netlist` built-in subcircuits & optional-port export**:
   - Port SPICE and Spectre netlist support for all new/updated library parts: differential ADC/DAC, FD op-amp `vocm` & optional `VOCM` pin (`icm_opamp_differential_vocm`), SPDT switch netlisting, transmission line, impedance, two-port, opto/power semiconductors, regulators/board parts, relay, center-tap transformer, extended op-amps, SKY130 centre-tap inductor, SG13G2 MOS varactor, Named Ground.
   - Implement optional-port omission in `extract-block.ts` (closing PR #194 R4 P2 #3: an unwired `optional: true` pin port omits cleanly and selects the appropriate body variant without emitting `MISSING_PIN_NET`).
   - Do NOT port VACASK-only test runners or hosted ngspice execution tests.
4. **Sync `@icm/rnl` & editor RNL runtime (0.6.0)**:
   - Update `packages/rnl/src/` symbol mappings (`symbol-map.ts`, `inline-symbols.ts`, `call-symbols.ts`, `rnl-import.ts` / `import-*`) and `apps/editor/src/features/netlist-export/` (including `analog-canvas-extensions` RNL package & `rnl-runtime.ts`) for the new/updated built-in symbols and `@rich-netlist/runtime@0.6.0`. Do NOT touch `packages/rnl/src/{drawing-ops,shapes}.ts`.
5. **Sync editor Library catalog, placement, variants & Agent authoring catalog**:
   - Update `apps/editor/src/features/component-insert/symbol-catalog.ts`, `shapes-panel.tsx`, `differential-input-swap.ts`, `component-visual-variants.ts`, `hidden-terminals.ts`, `instance-display/`, `netlist-export/netlist-process*.ts` so all 166 parts appear cleanly in the Library panel (preserving `auto-canvas`'s Silicon Notebook / local library UI and removing any Gallery/Community references).
   - Port `1a6891648` (`generate-agent-authoring-catalog.mjs` listing built-in part parameters) and `set-instance-display` `showVocmPin` / supply-pin display in `packages/agent-adapter` & `apps/mcp-server`.
   - Run `pnpm components:generate`, `pnpm agent-api:artifacts`, `pnpm agent-docs:generate`, and `pnpm format`.
6. **Verify full Acceptance**: run every Acceptance command below (and `pnpm test:local --maxWorkers=3` if full-suite DB concurrency needs worker capping) and ensure zero failures and zero deadcode errors.

## Acceptance

Run from the repository root; all must pass.

```bash
pnpm format:check                          # expected: exit 0
pnpm docs:check                            # expected: exit 0
pnpm agent-docs:check                      # expected: exit 0
pnpm agent-api:artifacts:check             # expected: exit 0
pnpm components:check                      # expected: exit 0
pnpm agent-kit:catalog:check               # expected: exit 0
pnpm typecheck                             # expected: exit 0
pnpm lint                                  # expected: exit 0
pnpm deadcode                              # expected: exit 0 (both knip and knip --production)
pnpm build                                 # expected: exit 0
pnpm test:local packages/components packages/symbols packages/devices packages/netlist packages/rnl packages/agent-adapter apps/mcp-server  # expected: all tests pass
pnpm test:local --maxWorkers=3             # expected: full local suite passes
```

Behavioral checks:

- `packages/components/definitions/` contains all 166 definitions (including differential ADC/DAC, Named Ground, MOS Varactor, JFET/LED/Schottky/opto/power/regulator/board parts, relay, center-tap-xfmr, extended op-amps, wide chopper, supply-pin & VOCM variants).
- Unwired `optional: true` pins (such as `VOCM` on a fully differential op-amp) export cleanly without `MISSING_PIN_NET`, and wired `VOCM` selects `icm_opamp_differential_vocm`.
- SKY130 inductors bind to `center-tap-inductor` with legacy 2-pin compatibility.
- Agent built-in catalog includes all new symbols and their accepted `parameters`.

## Notes for the implementer

- Do NOT edit files owned by parallel Wave 2 lane `T214` (especially `packages/model`, `packages/project-protocol`, `packages/exporters`, `packages/derived`, `packages/render-svg`, `packages/edit-engine`, `packages/rnl/src/{drawing-ops,shapes}.ts`, `apps/editor/src/app`, `apps/editor/src/canvas`).
- Remember `auto-canvas` has NO Gallery, NO Cloudflare Worker, NO VACASK/ngspice simulation execution, and NO PowerPoint add-in. Strip all references to those surfaces cleanly.
- Verify `node scripts/visual-golden.mjs --check` and `node scripts/export-golden.mjs --check` after `pnpm build` (and record results in `report.md`).
