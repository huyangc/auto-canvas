# T244 report — round 2

## Summary

Algorithm B now verifies formal supply artwork whose contact is offset from its grid landing and can place a previously unplaced signal port whose origin requires a finer Document grid. Both review reproductions pass the native edit transaction and verification. Separate full engine runs on the modified OTA and RC fixtures published complete layouts with exact pin geometry, electrical equivalence, a verified round trip and zero unsafe audit findings.

The full gallery produced 475 complete drawings, three editable drafts and 183 refusals. Every drawing retained its round 1 status. All 463 baseline completions still pass. Two files of one baseline-complete drawing differed in the fresh search, and one baseline draft was again refused. The cross-revision replays below reproduce both differences.

## Steps

| Plan step | Status | Evidence |
| --- | --- | --- |
| 1. Per-geometry symbols | Done | The mixed-family and canonical-ID tests pass. The vendor check verified 594 files and 46 local changes. |
| 2. Four-contact MOS | Done | The bridge and engine tests cover real body nets, drawn and hidden bodies, and PMOS pair recognition. |
| 3. Landing adapter | Done | Both P2 corrections and their reproductions are described below. |
| 4. Tests | Done | Two new tests exercise native application. Golden plan, project, SVG and validation tests pass. |
| 5. Gallery | Done | Compared all 661 IDs, all published project/SVG pairs and both earlier runs. Known adaptive-search differences are detailed below. |
| 6. Visual sample | Done | Rechecked the six previously selected human, A and B SVG triplets against the new B publications. |

## Review findings addressed

1. **Formal supply glyph attachment.** The OTA test moves the port contact two units inward on its local axis and keeps its preferred landing fixed. With the reviewed implementation it failed at `NATIVE_SUPPLY_ARTWORK_DETACHED`. The planner still registers the route at the landing. For an offset contact it passes the rotated, translated artwork position to both the exact-pin expectation and the glyph builder. The builder aligns the source glyph’s own pin with that position and derives the owner-relative strokes and label from it. On-grid contacts retain the original engine anchor, including its numeric representation in the golden plans. The full engine run placed the VDD and VSS glyph anchors at owner-relative offsets (0, −2) and (0, +2). Native verification checked all four OTA glyphs and eight strokes.
2. **Grid for newly placed ports.** The RC test starts with two unplaced signal ports in a 10-unit Document, gives them a two-unit preferred landing offset, and keeps the engine geometry on the original grid. The old transaction failed at `GRID_ALIGNMENT` on a `place_instance` origin. The final grid calculation now includes `edit.placement.position` for that edit. It chooses grid 2 and inserts the grid change before placement. The complete drawing passes native connectivity and exact-pin verification.

The pre-fix errors from code matching `8d0111f0` are in `tmp/t244-r2-red.log`. The supplemental full-engine publications and verification reports are under `tmp/t244-r2-replay/{supply,signal}-layout/out/`.

## Acceptance results

| Command | Exit | Observed result |
| --- | ---: | --- |
| `pnpm engines:vendor:check` | 0 | 594 files verified, 46 local changes. |
| `pnpm vitest run packages/netlist2schematic-bridge scripts` | 0 | 39 files, 385 tests passed. |
| `AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python" pnpm vitest run --config vitest.config.ts --mode slow --project slow --maxWorkers=1 packages/netlist2schematic-bridge` | 0 | 2 files, all 24 slow tests passed. |
| `(cd engines/netlist2schematic && TMPDIR=/private/tmp ../../tmp/n2s-venv/bin/python -B -m unittest discover -s tests)` | 1 | 2,718 tests, 15 skipped, two known baseline failures. |
| `pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck` | 0 | All five passed. Docs checked links in 74 files. Lint reported 4,572 warnings and zero errors. |
| `AUTO_CANVAS_TEST_DATABASE_URL=postgresql:///auto_canvas_test_2 pnpm test:local` | 0 | 934 files and 10,688 tests passed. Two files and seven tests skipped. |
| `AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python" pnpm n2s:corpus --result-policy editable --layout-budget adaptive --input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json --out-dir tmp/t244-after-r2` | 0 | Processed 661, skipped 0, in 848.34 seconds. |
| `python3 tmp/t244-r2-replay/compare.py` and `python3 tmp/t244-r2-yield.py` | 0 | Verified both comparisons, all new completions, feature cohorts and the six visual triplets. |
| Supplemental `AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python" pnpm engines:n2s:test` | 0 | The repository runner recognized both baseline failures. All 21 bridge Python tests passed. |

The raw discovery failures match the checks reproduced on `d19e4e9d` in `tmp/base-engine-known.log`. The source-group test cannot open the upstream `test_data/11-15/lna-with-degeneration.cir`. The legacy SVG test on macOS gets SHA-256 `aff697f0…` and expects `6eb2e8b0…`. Round 2 evidence is in `tmp/t244-r2-engine.log` and `tmp/t244-r2-engine-wrapper.log`.

## Investigation results

### Selecting geometry and preserving device identity

The parser selects a functional symbol from the card class and, for transistors, the declared model type. Placement, rendering and several plugins previously used that same symbol directly as the geometry table key. A private directive immediately following the device card, `.layout_symbol <instance> <resource> [bulk]`, supplies the optional geometry resource and drawn-body flag. The electrical class, model, polarity and family symbol keep their existing meaning. T243 footprints already carry their resource on the Y card.

The bridge registers definitions by sorted native instance ID. The first geometry retains the family name. A second shape uses the family name plus the SHA-256 of its staged pin names, positions, directions and view box. Other instances with the same geometry reuse the resource. The staged orientations retain the family's original index order, including MOS mirror poses used by the wire-plan exporter. The native project retains each instance's artwork. Reversing an input instance array produces identical definitions, components and layout netlist.

Engine geometry readers now call `geometry_symbol(component)`, which falls back to the functional symbol. Each modified vendor file is listed with its purpose in `engines/netlist2schematic/LOCAL_CHANGES.md` and its hash in `VENDOR.json`. The ledger includes 44 files edited in T244 and two additional T243 files.

### Drawn-body connectivity and MOS recognition

A drawn body contributes the fourth card node and a visible pin on that same net. A disconnected drawn body uses the existing per-pin floating-node policy. Hidden-body cards still carry a bulk node and expose D/G/S for routing. The native visible-contact check already excludes only hidden body pins. Engine net incidence, placement connectivity and wire-plan export now include a drawn body. Gate/base control selection checks the transistor class so a MOS B on a bias net does not become a BJT base.

| Audited consumer | Effect of the fourth pin |
| --- | --- |
| `branch_levels`, `layout_intent`, `layout_relations` | Channel and branch relationships use named D/S or C/E terminals. The body adds an incidence on its own net. |
| `layout_evidence` | Counts the drawn body among visible taps. Gate and base control evidence follows the transistor class. |
| `attachment_folded_evidence`, `attachment_folded` | Folded structures follow explicit drain, source and gate roles. All actual taps participate where an exclusive connection is required. |
| `attachment_input_blocks`, `attachment_integration` | Input blocks carry the visible node memberships. Their pair and polarity selection continues to use the functional family. |
| Structured placement, attachment scoring and export | Net coloring includes the body. Geometry-dependent orientation, pin-world coordinates, pin directions and clearance use the selected instance geometry. Native port-host preference treats only a bipolar B as a control input. |

### Native landing and artwork contact

A snapshot records the artwork position and the native symbol resolver’s grid landing in local coordinates. The engine routes to the transformed landing. For an off-grid device pin, the bridge also checks the engine’s reported coordinate against that transformed landing before accepting the wire plan. The native plan references the actual terminal and records the transformed artwork coordinate for exact-pin validation. Native endpoint resolution supplies the artwork-to-landing escape path when materializing the route. Signal ports and supply glyphs also use the landing to compute their origins. The resistor test exercises a two-unit offset and rejects a displaced engine endpoint. The slow test inspects the physical escape path in the published drawing.

### Full gallery comparison

All three runs used the same 661 inputs and run settings: editable results, adaptive layout, 2,000 iterations and a 300-second budget per drawing. Round 2 used the existing clean `d19e4e9d` measurement in `tmp/t244-baseline` and the first-round measurement in `tmp/t244-after` as the comparison references.

| Result | Baseline | Round 1 | Round 2 |
| --- | ---: | ---: | ---: |
| Complete | 463 | 475 | 475 |
| Editable draft | 4 | 3 | 3 |
| Refused | 194 | 183 | 183 |

**Status changes from round 1: zero.** All 12 new completions relative to the baseline passed native electrical, exact-pin, round-trip and route-audit checks. The baseline’s only downgrade was the known timing-sensitive draft `4fb59zv76m`. The native verification reason and candidate evidence are below.

Of 926 files from baseline-complete drawings, 924 matched byte for byte. The two differences belonged to `p7mrh78gjj`. Of 956 files published in round 1, 954 matched. The two differences belonged to `m7jcwrpkex`. All six retained draft files matched both earlier runs.

### Cross-revision verification

Round 2 rebuilt native plans from all 467 published baseline wire plans (463 complete and four drafts). Applying and serializing them reproduced all 934 baseline project and SVG files. Repeating this for all 478 round 1 publications reproduced all 956 files. The per-file SHA-256 results are in `tmp/t244-r2-replay/all-baseline-on-r2.jsonl` and `tmp/t244-r2-replay/all-round1-on-r2.jsonl`.

| Drawing | Full-run difference | Evidence from the saved candidates |
| --- | --- | --- |
| `p7mrh78gjj` | Complete in all runs. Both round 2 files match round 1 and differ from the baseline. | Candidate 3 started cleanup with the same geometry and context hash. The baseline allocated 5.00 seconds and reached `no_improvement`. Rounds 1 and 2 allocated 3.50 seconds and stopped at `candidate_budget`. Both have 41 bends and eight crossings. Rebuilding and applying the round 2 wire plan with the baseline bridge reproduced both round 2 files. The reverse replay reproduced both baseline files. |
| `m7jcwrpkex` | Complete in all runs. Both round 2 files match the baseline and differ from round 1. | The same candidate 2 began cleanup with 46 bends and 11 crossings. Round 1 split the budget between two valid candidates. Candidate 2 stopped at 2.50 seconds with 39 bends and nine crossings. Round 2 and the baseline allocated 5.00 seconds to their only valid candidate and converged at 38 bends and eight crossings. Each round's bridge reproduced the other round's files from its saved wire plan. |
| `4fb59zv76m` | The baseline published a draft. Rounds 1 and 2 refused it. | The baseline saved an alternate candidate 3 draft with 16 of 30 nets complete. Both task runs saved only candidate 2, which failed native electrical equivalence. Round 2 reproduced both baseline draft files. The baseline bridge rejected the round 2 wire plan with the same diagnostic. |

For each of these three cases, the snapshot, profile and staged symbol geometry were byte-identical across the three runs. Replays compiled the saved snapshot, rebuilt the native plan and applied it to the original project bytes using the indicated bridge revision. Selected outputs and the comparison script are under `tmp/t244-r2-replay/`.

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

### Visual sample

The six triplets under `tmp/t244-visual/<id>/{human,A,B}.svg` all parse as SVG. Each B file matches its second-round gallery publication byte for byte. The human and A references come from the first-round comparison of the same source drawings.

| Feature | Sample IDs |
| --- | --- |
| Drawn body, mixed MOS geometry and off-grid contact | `38m8wdesbh`, `3ezzdzbghh`, `3ykthcctg8`, `5szk39hcj3` |
| Drawn body and off-grid contact | `85c84m4tjv` |
| Mixed resistor geometry | `ffp69j5mvg` |

## Deviations and open questions

The raw Python discovery command still exits 1 for the two known baseline failures. The full gallery still shows the baseline draft loss and budget-dependent output differences documented above. Both review regressions pass, and the native verifier continues to reject invalid candidates. Twenty of the 32 targeted drawings still reach the out-of-scope diagnostics listed under remaining target refusals.

The initial sandboxed bridge/scripts and slow-suite runs encountered loopback and process-list restrictions. A slow-suite retry also collected archived comparison tests from the temporary workspace. After moving those sources out of test discovery, the final acceptance run collected exactly the two intended slow files. Final test logs are `tmp/t244-r2-unit-retry.log`, `tmp/t244-r2-slow-final.log`, `tmp/t244-r2-static.log` and `tmp/t244-r2-local.log`. Gallery results and byte comparisons are in `tmp/t244-after-r2.log`, `tmp/t244-r2-compare.txt` and `tmp/t244-r2-yield.txt`.
