# T244 report — round 3

## Summary

Algorithm B preserves an authored dashed MOS body lead when rebuilding wires, including a lead to the configured default rail. Native verification compares body visibility in the source and reloaded Documents before publishing either a complete drawing or an editable draft.

The requested gallery produced 475 complete drawings, four editable drafts and 182 refusals. All 463 baseline completions and all four baseline drafts retained their status. The sole status change from round 2 was a refusal that became an editable draft. A second full search reproduced every status and all 926 baseline-complete files byte for byte.

## Steps

| Plan step | Status | Result |
| --- | --- | --- |
| 1. Per-geometry symbols | Done | Sorted instance IDs determine the first resource for each family. Other geometries reuse a resource keyed by the family and geometry digest. The canonical and mixed-family tests passed. |
| 2. Four-contact MOS | Done | Visible B terminals remain attached to their actual nets. Round 3 also retains the author's dashed lead to a default rail. |
| 3. Landing adapter | Done | The engine routes to the grid landing. Native endpoint resolution draws the escape to the transformed artwork contact. The mixed-MOS test checks both off-grid contacts after reloading the project. |
| 4. Tests | Done | The mixed-MOS end-to-end test now exercises an authored B lead, a separately biased B without a dashed lead and a hidden B. It also submits a damaged plan to native verification. |
| 5. Gallery | Done | All 661 cases compared with the clean baseline and round 2. Four baseline-complete files varied in fresh search. All 926 reproduced on replay. |
| 6. Visual sample | Done | Regenerated B from each saved sample project and checked all six human/A/B SVG triplets. |

## Review findings addressed

**P2 — an authored dashed body lead disappeared from a completed drawing.** A dashed lead incident to a MOS B is explicit body wiring, even when the source and body use the default supply. The planner reads that fact with the model's `hasExplicitMosBulkRoute`. The route builder emits `presentation: "bulk-dashed"` on each replacement branch incident to that terminal. Where terminals coincide, the authored body has priority as the drawn endpoint, and the other terminals retain their electrical connections.

The apply step uses the respective project symbol resolvers and `isVisibleEndpoint` on the source Document and the Document read back from serialization. A source-visible MOS B that becomes hidden fails with `NATIVE_MOS_BODY_HIDDEN` and its instance and pin. Applying the two original round 2 plans to the original gallery input bytes now rejects both `3ykthcctg8` and `jqzavktq25` with `NATIVE_MOS_BODY_HIDDEN: M1.B`. Reproduction evidence is in `tmp/t244-r3-replay/refusals.log`.

The regression test sets the NMOS body default to the well net and authors a dashed M3.B lead on that net. It checks each incident branch in the reloaded drawing, both off-grid contact escape paths, the visible PMOS body on a distinct bias and the hidden PMOS body on its default rail. Removing the dashed presentation from the replacement plan reproduces the rejection on M3.B.

## Acceptance results

| Command | Exit | Observed result |
| --- | ---: | --- |
| `pnpm engines:vendor:check` | 0 | 594 files verified, 46 recorded local changes. |
| `pnpm vitest run packages/netlist2schematic-bridge scripts` | 0 | All 385 tests in 39 files passed. |
| `AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python" pnpm vitest run --config vitest.config.ts --mode slow --project slow --maxWorkers=1 packages/netlist2schematic-bridge` | 0 | All 24 tests in two files passed on rerun. |
| `(cd engines/netlist2schematic && TMPDIR=/private/tmp ../../tmp/n2s-venv/bin/python -B -m unittest discover -s tests)` | 1 | 2,718 tests, 15 skips, two known baseline failures. |
| `pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck` | 0 | Formatting passed, links checked in 74 files, lint reported zero errors and 4,572 warnings. Dead-code and type checks passed. |
| `AUTO_CANVAS_TEST_DATABASE_URL=postgresql:///auto_canvas_test_2 pnpm test:local` | 0 | 10,688 tests passed, seven skipped. |
| `AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python" pnpm n2s:corpus --result-policy editable --layout-budget adaptive --input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json --out-dir tmp/t244-after-r3` | 0 | Processed 661 drawings, skipped zero, in 937.70 seconds. |
| Supplemental `TMPDIR=/private/tmp AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python" pnpm engines:n2s:test` | 0 | The engine runner recognized the two known failures. Its 21 adapter tests passed. |
| Supplemental full corpus with identical input and flags, using `--out-dir tmp/t244-r3-confirmation` | 0 | Processed all 661 drawings in 993.39 seconds. All 926 baseline-complete files matched. |

Raw unittest discovery still encounters the missing upstream fixture `test_data/11-15/lna-with-degeneration.cir` and the legacy macOS SVG hash difference (actual `aff697f0…`, expected `6eb2e8b0…`). Both match the clean `d19e4e9d` reproduction in `tmp/base-engine-known.log`. Round 3 logs are under `tmp/t244-r3-*.log`.

## Investigation results

**Engine symbols and recognition.** SPICE card class and model polarity determine the functional symbol. The private card directive `.layout_symbol <instance> <resource> [bulk]` supplies an optional geometry resource and visible body. Geometry consumers resolve the instance resource through `geometry_symbol(component)`. MOS pair, mirror, branch and attachment logic still recognizes D/S conduction and G control by role. B contributes an incidence on its actual net and stays distinct from a BJT base in control evidence. The engine exports its world coordinate and direction like the other visible pins. The vendor ledger records the engine edits from the original implementation. Round 3 changes only the bridge, its test and this report.

The audited MOS consumers use the fourth contact as follows.

| Engine consumers | Effect |
| --- | --- |
| `branch_levels`, `layout_intent`, `layout_relations` | Channel and branch relationships follow named D/S or C/E terminals. A drawn B adds an incidence on the body net. |
| `layout_evidence`, `attachment_folded_evidence`, `attachment_folded` | Evidence counts visible taps. Folded structures use named transistor roles and check all actual taps for exclusive connections. |
| `attachment_input_blocks`, `attachment_integration` | Input blocks carry the extra node membership. Pair and polarity selection use the functional family. |
| Placement, pin escapes and wire-plan export | Orientation and world coordinates use the selected resource. The bridge maps the fourth endpoint back to the original B terminal. |

**Deterministic registration and contact geometry.** Sorting native instance IDs makes the first family geometry independent of array order. Subsequent resource IDs include the staged pin names, coordinates, directions and view box. Devices sharing a geometry reuse it. The bridge stages off-grid contacts at their native grid landings, checks the engine's transformed landing, and records the artwork contact as the exact expected native endpoint. Terminal references supply the native escape path. Formal supply glyphs anchor on the artwork and the final grid accounts for newly placed port origins. Round 3 preserves route presentation on the resulting terminal-to-terminal or terminal-to-junction branch.

### Gallery comparison

| Run | Complete | Editable draft | Refused |
| --- | ---: | ---: | ---: |
| Clean baseline at `d19e4e9d` | 463 | 4 | 194 |
| Round 2 | 475 | 3 | 183 |
| Round 3 | 475 | 4 | 182 |

All runs used the same settings and 661 input IDs. In the requested round 3 run, 922 of 926 baseline-complete files and six of eight baseline draft files matched byte for byte. Against round 2, 930 of 950 complete files and all six retained draft files matched exactly. Nine changed project/SVG pairs contain the requested dashed leads. The tenth pair differed in the search output on `7aevq3rx4z`. Across all 479 publications, the model reported the same visibility for each of 1,428 original MOS bodies before layout and after reload. All 24 source-visible bodies remained visible, and all 18 authored leads retained dashed routes. Full comparisons and per-body evidence are in `tmp/t244-r3-compare.txt` and `tmp/t244-r3-replay/body-leads.json`.

### Replays and gallery reproductions

Rebuilding and applying all 467 published baseline wire plans with the round 3 bridge reproduced all 934 baseline project and SVG files, including all four drafts. Per-file hashes are in `tmp/t244-r3-replay/all-baseline-on-r3.jsonl`.

Round 3 retained the authored lead on **18 bodies across nine drawings**. In `3ykthcctg8` and `jqzavktq25`, M1.B was hidden in the previous publication and is visible after reloading the new one. The other authored leads recovered their dashed presentation on already visible bodies. Rebuilding the nine round 2 wire plans with the updated bridge reproduced the round 3 project and SVG bytes for all nine. These drawings are `3ezzdzbghh`, `3ykthcctg8`, `5szk39hcj3`, `85c84m4tjv`, `d8nv5m7cje`, `hhtf2hact6`, `jqzavktq25`, `jvkws955tv` and `k62rb9a48j`. The hashes are in `tmp/t244-r3-replay/authored-r2-wires-on-r3.jsonl`.

**Adaptive search.** In the full gallery, `7aevq3rx4z` selected candidate 3 with 13 bends, one crossing and length 1,556. Its baseline and round 2 candidate 3 had 14 bends, two crossings and length 1,538. These differences already existed at the start of route simplification. All three runs had identical source snapshots, adapter profiles and annealing results. The baseline bridge reproduced both round 3 publication files from its wire plan. The round 3 bridge reproduced both earlier files from their respective wire plans. A fresh isolated round 3 search also regenerated both baseline files exactly. This case adds to the search variance observed in prior rounds. The independent search and replays are under `tmp/t244-r3-replay/isolated` and `tmp/t244-r3-replay/selected-*.jsonl`.

**Round 2 status change.** For `4fb59zv76m`, round 2 retained only candidate 2, which failed native electrical equivalence. Round 3 recovered candidate 3 as an editable draft with 15 of 30 nets complete. The baseline had also published candidate 3 as a draft, with 16 of 30 nets complete. The baseline bridge reproduced both files of the round 3 draft. The round 3 bridge rejected the round 2 plan with its original electrical-equivalence error. Each run used identical snapshots and adapter profiles.

The other previously recorded baseline-complete discrepancy, `p7mrh78gjj`, reproduced the round 2 project and SVG. Candidate 3 started route simplification at 51 bends and 11 crossings in all three runs. The baseline allocated 5.00 seconds and reached `no_improvement`. Round 2 allocated 3.50 seconds and round 3 allocated 3.05 seconds. Both stopped at `candidate_budget`. The baseline bridge also reproduced the round 3 bytes from this saved wire plan. The known switch case `m7jcwrpkex` matched both baseline files in the requested run.

**Second full search.** To check the additional fresh-run discrepancy on `7aevq3rx4z`, reran all 661 inputs into a separate directory. All published statuses matched the requested run, and all **926 of 926 baseline-complete files** were byte-identical to baseline. This includes both `7aevq3rx4z` and `p7mrh78gjj`. Three of the four baseline draft pairs also matched, including `4fb59zv76m`. The remaining draft, `8pvqfhsxqr`, selected candidate 2 with 4/15 nets complete. The baseline and the requested run selected candidate 3 with 5/15 nets complete. Applying the confirmation wire plan with the baseline bridge reproduced its draft project and SVG. All nine corrected body-lead pairs were byte-identical across both round 3 runs. Comparison results are in `tmp/t244-r3-replay/confirmation.json`.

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

Regenerated all six `B.svg` samples from their round 3 native project files with the project symbol resolver and `renderDocumentSvg`. Each matched the corresponding corpus SVG byte for byte. All 18 human, A and B files parsed as SVG. The refreshed `tmp/t244-visual/3ykthcctg8/B.svg` contains the rendered body paths with `stroke-dasharray="3 3"`. The round 2 SVG had no dashed path. The six-drawing comparison page is `tmp/t244-visual/index.html`.

## Deviations and open questions

Used the clean baseline and round 2 gallery artifacts identified in the review. The requested run retains the first full search, including its two baseline-complete byte differences. The raw Python suite has the two baseline exceptions above. The initial slow-suite run missed the short wall-clock budget in the 25-RC-Cells test while other suites ran. A full rerun passed all 24 slow tests. Twenty of the 32 targeted inputs still reach the out-of-scope diagnostics listed above.
