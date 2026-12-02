# T213 report — round 3

## Summary

The library contains all 166 upstream definitions. JFET connectivity, Named Ground, relocated wide-chopper terminals, and the artwork and historical-schema regressions are fixed. The build, both goldens, and the focused package suite pass. The layered inverter placement check remains open.

## Steps

| Step | Status | Evidence |
| --- | --- | --- |
| 1. Component definitions and generators | Done | All 166 definition files match upstream revision `0ed3fc617` byte for byte. Both component generator checks pass. |
| 2. Symbols and devices | Done | The focused suite covers symbol variants, SKY130 center-tap and two-pin bindings, and device parameter contracts. |
| 3. SPICE and Spectre | Done | Both dialects pass the optional VOCM and JFET contract tests. Auto-layout recognizes the JFET D–S conducting pair. |
| 4. RNL | Done | Both dialects round-trip a Named Ground as a global supply and as a Cell Pin. The tests check marker identity, connectivity, label ownership, and the printed netlist. |
| 5. Editor and Agent | Done | Named Ground placement, mode switching, rename and rotated labels pass. Agent batch planning counts Named Ground as a Cell interface edit. Wide-chopper wires follow relocated terminals. |
| 6. Acceptance | Partial | All 12 commands and both post-build goldens ran. See the full-suite result below. |

## Review findings addressed

1. **Auto-layout.** Added the JFET conducting pair. A trial that filtered hidden supplies in the shared `devicePins` helper passed the inverter regression, but broke electrical metrics that need the full pin definition. Reverted that filter. The two-pin orientation decision in `layered.ts` needs a placement-specific view of the pins.
2. **Named Ground.** Added the VSS supply marker and connected its model validation, Cell Pin edge selection, ownership, rename and annotation placement. Global and local VSS keep their own names. RNL import preserves a named ground pin when reclaiming ordinary ground pins.
3. **Wide chopper.** The endpoint visibility check accepts relocated variant pins. The existing geometry resolver supplies the auxiliary pin's position and direction. The special visibility rule for a MOS bulk terminal still applies.
4. **Artwork and schema fixtures.** Updated the two pin-list assertions and the 40-form amplifier family test. Schema 64 and 61 fixtures remove body-fill declarations from the captured artwork, including the controlled-source diamond variants. The original schema 65 and 62 rejection assertions pass.
5. **Acceptance.** Rebuilt before checking the visual and export goldens. The focused and full suites ran with access to local PostgreSQL and loopback ports.

## Acceptance results

| Command | Exit | Result |
| --- | ---: | --- |
| `pnpm format:check` | 0 | All matched files pass Prettier. |
| `pnpm docs:check` | 0 | Links validated in 73 files. |
| `pnpm agent-docs:check` | 0 | Six outputs current, eight tests passed. |
| `pnpm agent-api:artifacts:check` | 0 | Three artifacts validated. |
| `pnpm components:check` | 0 | 166 components, 60 electrical descriptors, 100 subcircuit descriptors. |
| `pnpm agent-kit:catalog:check` | 0 | Authoring catalog current. |
| `pnpm typecheck` | 0 | TypeScript passed. |
| `pnpm lint` | 0 | 2,252 files, zero errors, 4,395 warnings. |
| `pnpm deadcode` | 0 | Both Knip modes passed. |
| `pnpm build` | 0 | Workspace build completed, including the editor and server. |
| `pnpm test:local packages/components packages/symbols packages/devices packages/netlist packages/rnl packages/agent-adapter apps/mcp-server` | 0 | 2,132 passed, seven skipped. |
| `pnpm test:local --maxWorkers=3` | 1 | 10,105 passed, one failed, seven skipped. The unguarded inverter control case at `packages/auto-layout/test/block-direction-generators.test.ts:197` expected a left-facing inverter and found none. |
| `node scripts/visual-golden.mjs --check` | 0 | Five goldens validated. |
| `node scripts/export-golden.mjs --check` | 0 | Export goldens match. |

## Investigation results

- The focused suite verifies that an unwired optional VOCM exports without a missing-pin diagnostic and a wired VOCM selects `icm_opamp_differential_vocm`.
- The reviewed SKY130 inductor binding tests cover both the center-tap symbol and existing two-pin drawings. The Agent Kit checks each part's listed parameters against the placement contract.
- The inverter fixture has two signal terminals and two hidden supplies. In `packages/auto-layout/src/layered.ts`, the row orientation branch counts all four. In contrast, `signal-path-metrics.ts` matches physical pin points against the full pin list to look up their directions. Removing pins from the shared list caused 80 full-suite failures during the trial.

## Deviations and open questions

Requested permission to edit `packages/auto-layout/src/layered.ts` so only row placement uses the visible pin count. The plan owns `placement-connectivity.ts` and `dc-connectivity.ts` in that package. This round leaves the full electrical pin lookup intact pending that scope decision.
