# T244 report — round 5

## Summary

Algorithm B now accepts formal supply ports with fractional artwork contacts and existing supply markers whose selected variant moves the pin. The OTA and RC reproductions both pass native verification after the project is saved and reloaded. All 661 gallery cases retain their round 4 status, with 475 complete, four drafts and 182 refusals.

## Steps

| Plan step | Status | Evidence |
| --- | --- | --- |
| 1. Per-geometry symbols | Done | The bridge registers geometries in stable native instance order. The first geometry keeps the family ID. Other geometries use the family and a geometry digest. |
| 2. Four-contact MOS | Done | The existing MOS class and polarity carry the drawn B and its net. Native verification checks source body bindings and visibility after reload. |
| 3. Landing adapter | Done | Formal glyphs attach at the integer grid landing. Reused markers supply their own selected pin and landing to placement and verification. |
| 4. Tests | Done | The OTA case and both RC landing configurations exercise the real snapshot, plan, edit transaction, save and reload. Results for the acceptance suites appear below. |
| 5. Gallery | Done | Compared the full round 5 search against the specified baseline and round 4. See the counts, byte comparisons and exceptions below. |
| 6. Visual sample | Done | Verified all six human, A and B triplets in `tmp/t244-visual` against the round 5 publications. |

## Review findings addressed

1. **Fractional formal-port contact.** The planner uses the power item's integer landing to position each supply glyph and persist its drafting anchors and stroke offsets. The OTA regression selects an auxiliary P at local x = −1.5 with preferred landing (0, 0). The reloaded document verifies all four supply glyphs. The test checks each stroke's saved anchor and the separate exact artwork coordinate. The reviewed code rejected the fractional offsets and fallback positions with `INVALID_TRANSACTION`.
2. **Reused supply marker with a selected variant.** For a retained marker symbol, the planner reads the named pin from that instance's snapshot. When the variant changes the local landing, placement shifts the instance so the landing still meets the planned wire. Generated markers use the selected supply symbol's default geometry. In the RC regression the ground contact moves from y = −10 to −8. Both retaining the original landing and moving it with the contact failed on the reviewed code with `NATIVE_PIN_GEOMETRY_MISMATCH`. Both now verify electrical equivalence and exact pin geometry.

## Acceptance results

| Command | Exit | Observed result |
| --- | ---: | --- |
| `pnpm engines:vendor:check` | 0 | Verified 594 files and 46 recorded local engine changes. |
| `pnpm vitest run packages/netlist2schematic-bridge scripts` | 0 | 390 tests in 39 files passed. |
| `AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python" pnpm vitest run --config vitest.config.ts --mode slow --project slow --maxWorkers=1 packages/netlist2schematic-bridge` | 0 | All 25 tests in two files passed. |
| `(cd engines/netlist2schematic && TMPDIR=/private/tmp ../../tmp/n2s-venv/bin/python -B -m unittest discover -s tests)` | 1 | 2,718 tests, 15 skips, one known failure and one known error. |
| `pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck` | 0 | Formatting passed. Documentation links validated in 74 files. Lint reported zero errors and 4,575 warnings. Dead-code analysis and type checking passed. |
| `AUTO_CANVAS_TEST_DATABASE_URL=postgresql:///auto_canvas_test_2 pnpm test:local` | 0 | 10,693 tests passed and seven skipped. |
| `AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python" pnpm n2s:corpus --result-policy editable --layout-budget adaptive --input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json --out-dir tmp/t244-after-r5` | 0 | Processed 661 cases with zero skips in 924.92 seconds. |
| Fresh Git export of `d19e4e9d`, same corpus command into `tmp/t244-r5-baseline-confirmation` | 0 | Processed 661 cases with zero skips in 825.49 seconds. |
| Supplemental `TMPDIR=/private/tmp AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python" pnpm engines:n2s:test` | 0 | Recognized both upstream failures. All 21 adapter tests passed. |

The final regression tests were also run against the reviewed implementation at `162ab731`. All three new cases reproduced the review failures. The other seven tests in the file passed. The logs are `tmp/t244-r5-replay/against-reviewed.log` and `tmp/t244-r5-green.log`.

## Investigation results

### Native contact and persisted artwork

The snapshot calls `resolveEndpointConnection` with the instance's selected symbol variant and an identity placement. For a variant auxiliary pin, the resolver uses its authored contact, direction and preferred landing. After placement the same resolver supplies the transformed `contactPoint`, the integer `gridLanding` and the derived `escapePath` between them. A route stores its terminal reference. On reload, the resolver reconstructs the escape.

Native exact-pin verification still compares the actual artwork contact with the planned contact. Supply-presentation verification resolves the same owner on its saved net, checks the planned attachment against the landing or artwork end of that connection, and requires an actual stroke endpoint at the chosen attachment. This also accepts older glyph plans anchored directly on an integral artwork contact. The drawing edit only stores integer anchors.

### Engine and recognition

The preceding rounds added the private `.layout_symbol <device> <resource> [bulk]` directive to select a geometry resource and a visible body pin. The engine reads MOS polarity from the model. Branch, layout-intent and relation plugins follow D/S conduction and G control by pin name. Evidence and attachment plugins see the body net when testing taps. Placement and export use the selected geometry's rotated pins. The round 5 findings required bridge changes only.

### Identical-input comparisons

Replaying all 479 published round 4 wire plans with the final bridge reproduced all 958 project and SVG files byte for byte. Replaying all 467 published baseline wire plans reproduced both files for every drawing except `mcbrza282w`. Round 4 already corrected this drawing to retain four NMOS body bindings on `net-ui-15`. The per-file digests are in `tmp/t244-r5-r4-plans.jsonl` and `tmp/t244-r5-baseline-plans.jsonl`.

### Gallery comparison

| Run | Complete | Draft | Refused |
| --- | ---: | ---: | ---: |
| Specified baseline, `d19e4e9d` | 463 | 4 | 194 |
| Fresh baseline, `d19e4e9d` | 463 | 4 | 194 |
| Round 4 | 475 | 4 | 182 |
| Round 5 | 475 | 4 | 182 |

All 661 statuses match round 4. Against either baseline, all 463 completions and four drafts retain their status, and 12 refusals become complete. Both full baseline runs and the round 5 run used identical recorded search settings.

Against the specified baseline, 922 of 926 baseline-complete files match. Two files changed for the approved `mcbrza282w` binding correction. The other pair belongs to `p7mrh78gjj`. Adaptive search selected candidate 3 in both runs, with wire lengths 6,520 and 6,440 respectively. The fresh baseline produced the round 5 bytes for `p7mrh78gjj`, giving 924 of 926 identical files. The baseline bridge also reproduces the round 5 files from its new wire plan.

Against round 4, 948 of 950 complete files and four of eight draft files match. The only changed completion is `p7mrh78gjj`. For draft `4fb59zv76m`, the search selected candidate 2 in round 5 and candidate 3 in round 4. For draft `8pvqfhsxqr`, the search selected candidate 3 in round 5 and candidate 2 in round 4. The reviewed bridge reproduced all six round 5 files from those three wire plans. See `tmp/t244-r5-replay/comparisons.json` and `tmp/t244-r5-replay/search-on-t244-after-r4.jsonl`.

Reopening all 479 published projects confirmed all 1,304 stored MOS body bindings, all 24 source-visible B contacts and all 18 authored dashed leads. Each of the six sample B SVGs was rendered again from its published project and matched the gallery SVG. All 18 sample SVGs parsed successfully.

### Gallery yield

| First baseline refusal | Cases | Newly complete · count and IDs | Newly editable draft · count and IDs | Still refused |
| --- | ---: | --- | --- | ---: |
| Drawn MOS body | 26 | 11 · `38m8wdesbh`, `3ezzdzbghh`, `3ykthcctg8`, `5szk39hcj3`, `85c84m4tjv`, `ag6jww5e97`, `d8nv5m7cje`, `hhtf2hact6`, `jqzavktq25`, `jvkws955tv`, `k62rb9a48j` | 0 · — | 15 |
| Mixed capacitor | 1 | 0 · — | 0 · — | 1 |
| Mixed opamp | 1 | 0 · — | 0 · — | 1 |
| Mixed resistor | 3 | 1 · `ffp69j5mvg` | 0 · — | 2 |
| Off-grid contact | 1 | 0 · — | 0 · — | 1 |

The following counts overlap. They use the actual visible pins, staged family resources and native artwork/landing positions of the newly publishable drawings.

| Feature in the published drawing | Newly complete · count and IDs | Newly editable draft · count and IDs |
| --- | --- | --- |
| Drawn MOS body | 11 · `38m8wdesbh`, `3ezzdzbghh`, `3ykthcctg8`, `5szk39hcj3`, `85c84m4tjv`, `ag6jww5e97`, `d8nv5m7cje`, `hhtf2hact6`, `jqzavktq25`, `jvkws955tv`, `k62rb9a48j` | 0 · — |
| Mixed family geometry | 10 · `38m8wdesbh`, `3ezzdzbghh`, `3ykthcctg8`, `5szk39hcj3`, `ag6jww5e97`, `ffp69j5mvg`, `hhtf2hact6`, `jqzavktq25`, `jvkws955tv`, `k62rb9a48j` | 0 · — |
| Off-grid artwork contact | 11 · `38m8wdesbh`, `3ezzdzbghh`, `3ykthcctg8`, `5szk39hcj3`, `85c84m4tjv`, `ag6jww5e97`, `d8nv5m7cje`, `hhtf2hact6`, `jqzavktq25`, `jvkws955tv`, `k62rb9a48j` | 0 · — |

On the same 22 IDs as the T239 probe, T244 completes 11 and T239 completed 12. Both complete 10. T244 gains `3ykthcctg8`. T239 completions still refused here are `8szwjcnvxz`, `vbhxg297an`.

### Remaining target refusals

| First diagnostic in the final run | Gallery IDs |
| --- | --- |
| Native electrical equivalence · ready → ready · exported ports ['port:0:VDD', 'port:1:VSS', 'port:2:signal', 'port:3:signal'] → ['port:0:VSS', 'port:1:signal', 'port:2:signal'] | `q9hvr9f7yj` |
| Native electrical equivalence · ready → uncheckable (local Net VDD and local Net VDD encode to VDD for spectre) | `4qk6efgw4z`, `59gjj8gczh`, `9r4prxnen5`, `qv83v5afdg` |
| Native electrical equivalence · source and edited graph uncheckable · Parameterized hierarchy needs manual comparison | `rxdzz3wdry`, `tr828v3mrc`, `vyqjt4w5gv` |
| Native electrical equivalence · source and edited graph uncheckable · Pin M1.D is on Net Vout n, a name the netlist cannot write; rename that Net | `vrzwa72yfe` |
| Native electrical equivalence · source and edited graph uncheckable · Required pin X1.IN+ is not connected to an exportable Net: connect it, or mark it No Connect if it is unused | `75k4jskamd` |
| Native route audit · Route n2s-route-4c262ef3a8a2726a11 crosses Instance C2 | `8b2n3zf9vj` |
| Native route audit · Route route-2802bae9f3b7c5d4 touches pin M1.D of another Net | `jz7rweg6gg` |
| Unsupported native device class: None | `2rmm2vb45f` |
| candidate 2: attachment placement no_legal_slot. candidate 3: attachment placement no_legal_slot | `4as9q55bq4`, `8szwjcnvxz`, `hrya6nrqet`, `qzszatannt`, `s9w2762ebp`, `vbhxg297an` |
| candidate 2: attachment placement no_supported_active_attachment_plan. candidate 3: attachment placement no_supported_active_attachment_plan | `x4p48f96bp` |

## Deviations and open questions

Raw Python discovery still reports the two failures reproduced on the clean base. Upstream omits `test_data/11-15/lna-with-degeneration.cir`, and the macOS legacy SVG gives hash `aff697f0…` where the upstream test expects `6eb2e8b0…`. The repository lists both in `scripts/netlist2schematic-known-failures.json`.

The launcher and database tests needed access to local sockets, and the process-cleanup test needed permission to inspect process groups. The 25-Cell adaptive-budget test also missed its deadline during concurrent gallery and test runs. During an isolated rerun, Vitest discovered a copy of the reviewed revision's tests in the temporary reproduction directory. I moved that copy outside the workspace before running the exact slow command again. All source code and test changes are within the bridge paths authorized for round 5.
