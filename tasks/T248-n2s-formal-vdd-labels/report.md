# T248 report — round 3

## Summary

Algorithm B now retains a split label when its scoped name is needed to keep a VDD stub in the intended Logical Net. Redrawing a formal VDD Pin promotes the surviving claims and lets the transaction retire claims owned by removed junction labels. All acceptance commands passed. All 506 baseline completions retained byte-identical project JSON and SVG.

## Steps

| Step                    | Status | Notes                                                                                                                                                                                                                                         |
| ----------------------- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Formal VDD scope     | Done   | The saved symbol still determines scope. Promotion skips both supported annotation owner forms when the transaction removes the annotation.                                                                                                   |
| 2. Power Label owners   | Done   | Reuse requires a visible binding on the host conductor and membership in the intended scoped name. A local Power Label can still be the sole visible owner when another claim or the formal supply Pin already joins its group to global VDD. |
| 3. Power Label drawings | Done   | Checked all 208 drawings. Zero duplicates in each run, with identical diagnostics for the same 15 electrical-equivalence refusals.                                                                                                            |
| 4. Gallery              | Done   | Compared all 661 drawings, cross-applied both sets of plans for the seven known variable drawings and rendered the single draft with changed publication bytes.                                                                               |

## Review findings addressed

1. **Local Power Label on the resistor stub.** The saved resistor stub has a local Power Label, the voltage-source stub has a global Net Label and the separate VDD marker has a global claim. Route replacement puts the resistor in its own local VDD group. The planner checks the transaction preview and supplies the missing global split label. After apply and reopen, the local Power Label survives, the resistor and voltage source occupy distinct Base Nets, and those Base Nets and the separate marker share global VDD.
2. **Removed junction label reintroduced by scope promotion.** The planner checks the owner ID against the labels selected for removal by `SupplyGlyphs`. Regression cases cover `net-label.annotationId` and `power-marker.objectId`. Both transactions apply, omit the retired annotation and claim, and reopen with the formal Pin in global VDD.

## Acceptance results

```text
pnpm engines:vendor:check → 0. Verified 594 files and 46 recorded local changes.
pnpm vitest run packages/netlist2schematic-bridge scripts → 0. 41 files and 429 tests passed.
AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python" pnpm vitest run --config vitest.config.ts --mode slow --project slow --maxWorkers=1 packages/netlist2schematic-bridge → 0. 2 files and 25 tests passed.
AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python" pnpm engines:n2s:test → 0. 2,718 upstream tests, with the two recorded failures/errors and 15 skips. All 21 additional tests passed.
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck → 0. Formatting passed, 74 Markdown files checked, lint reported zero errors, both Knip checks and typecheck passed.
AUTO_CANVAS_TEST_DATABASE_URL=postgresql:///auto_canvas_test_2 pnpm test:local → 0. 936 files passed, 2 skipped. 10,732 tests passed, 7 skipped.
export AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python"
gallery=(--input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json)
pnpm n2s:corpus --result-policy editable --layout-budget adaptive "${gallery[@]}" --out-dir tmp/t248-after-r3 → 0. Processed 661, skipped 0 in 811.76 seconds.
```

All 26 focused cases pass with the fix. The three round-3 cases fail on the reviewed source at `aa70cd6e`. The resistor case fails electrical equivalence. Each removed-label case fails transaction validation with the missing label ID. The other 23 focused cases pass on that revision. See `tmp/t248-r3/reviewed.log`. Earlier protected and unconsumed plain-Pin cases remain compatibility guards. The isolated plain VDD Pin still applies on its split rail. The control on the reverted implementation at `6676521b` fails because it predicts global scope for that Pin. The four original defect tests fail on `b37e9e71`, and the three round-2 defect tests fail on `d6d8db06`. The per-revision logs are in `tmp/t248-r3/`.

## Investigation results

### Baseline wire plans

Both implementations replayed all 612 available `b37e9e71` wire plans. Each reproduced all 506 complete and four draft publications byte for byte in both project JSON and SVG. On the other 102 plans the two implementations gave identical refusals matching the recorded baseline outcome. Per-drawing evidence is in `tmp/t248-r3/fixed-replay.json`.

### Full gallery

The baseline completed 506 drawings, published four editable drafts and refused 151. Round 3 completed the same 506 drawings, published three drafts and refused 152. Every baseline-complete JSON and SVG was byte-identical. Two drafts also retained identical JSON and SVG. The two remaining baseline drafts account for every status and publication difference.

| Drawing      | Observed difference                                             | Cross-application on both bridge versions                                                                                                                             |
| ------------ | --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `4fb59zv76m` | Editable draft became a refusal.                                | Both versions publish the same draft with baseline geometry `510bde541f38`. Both refuse the new geometry `c3e047c607e9` with `NATIVE_MOS_BULK_BINDING_CHANGED: M1.B`. |
| `8pvqfhsxqr` | Editable draft retained its status with different JSON and SVG. | Both versions reproduce the baseline files on geometry `85e488fb43bb` and the round-3 files on geometry `f479336ea373`, byte for byte.                                |

These differences follow the geometry chosen by adaptive search. The other five named controls (`p7mrh78gjj`, `m7jcwrpkex`, `7aevq3rx4z`, `ray97q5c2j`, `9r4prxnen5`) had identical geometry and publications across runs. All 14 cross-applies are recorded in `tmp/t248-r3/cross-replay.json`. The one drawing with changed files in both runs has [human, before and after SVGs](../../tmp/t248-visuals/round-3/index.html).

### Power Label drawings

The 208 source drawings contained 220 annotation-owned Power Label claims. Both runs completed the same 180 and refused the same 28. Reopening every published project found zero drawings with a generated split label on a Base Net already named by a visible, bound Power Label in either run.

All 15 electrical-equivalence refusals had byte-identical native plans and validation diagnostics. They stopped at the electrical comparison before visible-supply verification. The only gallery drawing with a plain formal VDD Pin, `2rmm2vb45f`, stopped at profile compilation in both runs with `Unsupported native device class: None`. The full comparison is in `tmp/t248-r3/verified-gallery.json` and the resolved label counts are in `tmp/t248-r3/{main,after}-labels.json`.

## Deviations and open questions

The three exact regression sources were run through `planDocument` at 2,000 iterations. Components, routes, power geometry, validation and result kind matched the checked-in common-source and redrawn-VDD wire fixtures. Tests reuse those fixtures. Applying the regenerated plans on `b37e9e71` and this revision succeeded for all three sources. The base saved local scope in the two redrawn-Pin cases, while this revision saved global scope. The inputs, regenerated wire plans and comparison output are in `tmp/t248-r3/`.

The corpus used the round-3 output directory requested by the latest review. The bridge and scripts suite initially hit the sandbox loopback restriction in its launcher tests. The rerun with local socket access passed all 429 tests.
