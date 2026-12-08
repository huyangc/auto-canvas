# T214 report — round 2

## Summary

Integrated the two Agent transaction categories and custom Cell symbol resolution on `task/T214-expressive-drawing-render-and-ui` at `0e225ce8`. The six previously failing suites now pass 112 of 113 tests. One SPICE export regression also accounts for the sole failure in the full suite.

## Steps

| Step | Status | Notes |
| --- | --- | --- |
| 1. Canvas fonts | done | Font persistence, drawing and exporter tests pass. Both golden checks pass. |
| 2. Circular Arc | done | Schema gates, geometry, rendering and editor tests pass. |
| 3. Fill and drawing order | done | Automatic Cell frames now declare their fillable polygon. Built-in body fill, clipboard, ordering and hit tests pass against T213. |
| 4. Custom Cell symbols | partial | Callers use mapped artwork. Capture, resize, folded terminal remapping, orientation, reset and save/load pass. Export of a Cell with an implicit supply still fails. |
| 5. Along-pin names | done | Rotated names, overbars and label overlap tests pass. |
| 6. Crossings, drag and labels | done | Crossing, region move, detach, rotation and anchored-label tests pass. |
| 7. Acceptance | partial | All listed commands ran. Both suite invocations fail on the same test. |

## Review findings addressed

1. `agentEditCategory` classifies `set_body_fill` and `reorder_drawing_objects` as `presentation`. Direct assertions against the built adapter passed for both kinds.
2. `createHierarchicalBlockSymbol` projects authored artwork with the existing Cell identity and effective terminals. The automatic block still resolves when the model returns no projection. Its frame now supports fill and resizing.
3. The renderer and occlusion diagnostics use T213's shared adaptive supply leads. The editor hit layer uses the same variant-aware signal leads as the renderer. Reviewed the canvas bounds path, which includes visible supply stubs. Updated legacy test inputs to represent the catalog geometry their historical versions could encode and retained the schema rejection checks. Re-ran all six requested suites.

## Acceptance results

```text
pnpm format → 0
pnpm format:check → 0. All matched files use Prettier code style.
pnpm docs:check → 0. Validated local Markdown links in 74 files.
pnpm typecheck → 0.
pnpm lint → 0. 2285 files, 0 errors, 4421 warnings.
pnpm deadcode → 0. Both Knip runs passed. Tag hint for previewPlannerTransaction.
pnpm build → 0. Editor and server built. Vite reported a chunk-size warning.
node scripts/visual-golden.mjs --check → 0. Validated 5 visual goldens.
node scripts/export-golden.mjs --check → 0. Export goldens match.
pnpm test:local packages/model packages/project-protocol packages/exporters packages/derived packages/render-svg packages/edit-engine apps/editor → 1. 5782 passed, 1 failed across 591 files.
pnpm test:local --maxWorkers=3 → 1. 10245 passed, 1 failed, 7 skipped across 888 files.
```

The package and full suite results above include local PostgreSQL access. The six focused files were `drawing-presentation.test.ts`, `cell-symbol-artwork.test.ts`, `instance-contact-transform.test.ts`, `system-clipboard.test.ts`, `editor-canvas-hit-layer.test.tsx` and `visual.test.ts`.

## Investigation results

The remaining failure is `maps a Cell Pin to a property supply: an implicit pin that takes the rail` in `packages/edit-engine/src/cell-symbol-artwork.test.ts`. The caller's projected vss pin passes the implicit-visibility assertion. SPICE extraction then returns `MISSING_PIN_NET` for `XDUT.vss`. In `packages/netlist/src/extract-subcircuit.ts`, the hierarchy caller constructs a terminal with only its pin name, so the existing rail-resolution branch in `callTerminalNetName` never receives the VSS mapping. Upstream looks up the child artwork's supply by effective terminal ID for scalar ports.

## Deviations and open questions

The plan explicitly excludes `packages/netlist/**`. Extending scope to the hierarchy extractor requires the task owner's decision. Full acceptance remains pending that fix. This round used automated editor and renderer tests for interaction evidence.
