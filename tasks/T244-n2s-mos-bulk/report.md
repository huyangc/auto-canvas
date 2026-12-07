# T244 report — round 4

## Summary

Algorithm B preserves each MOS body's binding when rebuilding routes. Two pins that reach the same engine coordinate from different artwork contacts now each have a visible connection to the shared landing. Both review reproductions pass native verification after saving and reloading. The requested gallery kept all round 3 statuses, with 475 completions, four drafts and 182 refusals. Preserving four source bindings accounts for the only changed baseline-complete project/SVG pair.

## Steps

| Plan step | Status | Evidence |
| --- | --- | --- |
| 1. Per-geometry symbols | Done | Stable native instance order selects the family's first resource. Other geometries use their staged geometry digest. |
| 2. Four-contact MOS | Done | The engine retains MOS class and polarity and exports the real body pin. Mixed explicit and default-bound bodies now have separate route presentations. |
| 3. Landing adapter | Done | Distinct artwork contacts at one landing share a native junction. Each off-grid artwork position has a terminal-anchored route to that junction. |
| 4. Tests | Done | The mixed-body layout checks the reloaded binding and rejection of a damaged plan. Two RC fixtures cover shared landings with and without an engine wire segment. |
| 5. Gallery | Partial | All 661 cases compared. No status regressions. One baseline-complete pair must change to preserve the binding. |
| 6. Visual sample | Done | Regenerated B from each saved sample. All 18 human, A and B files parsed as SVG. |

## Review findings addressed

1. **An authored dashed lead could clear a neighboring default binding.** The planner uses the model's MOS terminal predicate and its authored-route lookup. A branch joining an authored B to an ordinary MOS B now splits at a junction on its path. An existing bend supplies the split point on a bent path. A straight span uses an integer midpoint. Only the branch incident to the authored B gets `bulk-dashed`. Apply compares both `origin` and `netId` on every original MOS against the reloaded Document and refuses any change with `NATIVE_MOS_BULK_BINDING_CHANGED`.
2. **Distinct artwork contacts sharing an engine landing could lose an escape.** Device, signal-port and supply contacts carry their transformed artwork positions into native route construction. At a shared landing, the builder groups terminals by artwork position. Each distinct off-grid position gets an endpoint-anchored escape to a junction at the landing. An on-grid terminal can join that junction directly. Exact artwork coincidence retains the previous route ownership and logical joins. The builder also handles a net whose only geometry is the escapes themselves.

## Acceptance results

| Command | Exit | Observed result |
| --- | ---: | --- |
| `pnpm engines:vendor:check` | 0 | Verified 594 files and 46 recorded local changes. |
| `pnpm vitest run packages/netlist2schematic-bridge scripts` | 0 | 387 tests passed in 39 files. |
| `AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python" pnpm vitest run --config vitest.config.ts --mode slow --project slow --maxWorkers=1 packages/netlist2schematic-bridge` | 0 | All 25 tests in two files passed. |
| `(cd engines/netlist2schematic && TMPDIR=/private/tmp ../../tmp/n2s-venv/bin/python -B -m unittest discover -s tests)` | 1 | 2,718 tests, 15 skips, two known baseline failures. |
| `pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck` | 0 | Formatting passed. Documentation links validated in 74 files. Lint reported zero errors and 4,575 warnings. Dead-code and type checks passed. |
| `AUTO_CANVAS_TEST_DATABASE_URL=postgresql:///auto_canvas_test_2 pnpm test:local` | 0 | 10,690 passed and seven skipped in 85.24 seconds. |
| `AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python" pnpm n2s:corpus --result-policy editable --layout-budget adaptive --input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json --out-dir tmp/t244-after-r4` | 0 | All 661 cases processed in 1,064.45 seconds, zero skipped. |
| Fresh `d19e4e9d` corpus with the same arguments, into `tmp/t244-r4-baseline-confirmation` | 0 | 661 processed, zero skipped in 1,000.57 seconds. |
| Second round 4 corpus with the same arguments, into `tmp/t244-r4-confirmation` | 0 | 661 processed, zero skipped in 1,051.53 seconds. |
| Supplemental `TMPDIR=/private/tmp AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python" pnpm engines:n2s:test` | 0 | The runner recognized both baseline failures and passed all 21 adapter tests. |

Raw engine discovery reproduced the missing upstream fixture `test_data/11-15/lna-with-degeneration.cir` and the legacy macOS SVG hash difference (`aff697f0…` versus `6eb2e8b0…`). The original baseline reproduction is in `tmp/base-engine-known.log`. Round 4 logs are under `tmp/t244-r4-*.log`.

## Investigation results

### Regression reproductions

Replayed both defects with the bridge from the reviewed commit `ebf7cd83`. It reported a completed drawing after removing M1's binding from a well net shared with an authored M3.B lead. Round 4 retained M1's complete binding, kept M3's lead dashed and passed native verification. Marking M1's replacement route dashed in the regression test makes apply reject the plan. On the RC fixture the reviewed bridge returned `NATIVE_VISIBLE_SIGNAL_DISCONNECTED`. Round 4 connected the artwork contact and passed the same verification. Evidence is in `tmp/t244-r4-replay/repro.log`.

### Engine and native representation

The original T244 engine change carries the geometry resource and optional fourth MOS contact through the private `.layout_symbol <device> <resource> [bulk]` directive. SPICE card class and model still determine family and polarity. Geometry readers use the staged resource. The branch, intent and relation plugins follow D/S conduction and G control by terminal name. Evidence and attachment plugins include the actual body-net incidence when checking taps. Placement, pin escape and wire export use the selected geometry's rotation and pin positions. All engine changes remain in the existing vendor ledger.

The engine routes to the pin's grid landing. Native routes retain terminal references, from which the model resolves the actual contact and its escape path. Exact-pin verification uses the transformed artwork coordinate. Testing the saved Document checks this representation through the same resolver used to draw it.

### A baseline publication already changed a binding

For `mcbrza282w`, the baseline and round 3 both retargeted four NMOS bodies from `net-ui-15` to `net-922e7d8dc6d867e9` when a ground conductor split. The edit engine keeps the original Base Net ID on its first terminal. Seating the existing ground marker on that terminal preserves the Cell default and all four bindings. Replaying the baseline wire plan with round 4 produced a complete drawing with the original binding on M2, M2_2, M2_3 and M2_4. Applying the old native plan through round 4 refused it on M2.B.

Rebuilt every published baseline and round 3 wire plan from its native snapshot and original project bytes. All 467 baseline publications and 479 round 3 publications passed. In each comparison the only changed project/SVG pair was `mcbrza282w`. The identical-input replays and hashes are in `tmp/t244-r4-replay/{baseline-on-r4,round3-on-r4}.jsonl`.

### Gallery comparison

| Run | Complete | Draft | Refused |
| --- | ---: | ---: | ---: |
| Clean baseline at `d19e4e9d` | 463 | 4 | 194 |
| Round 3 | 475 | 4 | 182 |
| Round 4 | 475 | 4 | 182 |

Every one of the 661 statuses matches round 3. Against the baseline, all 463 completions and four drafts kept their status, and 12 refusals became complete drawings. Round 4 matched 924 of 926 baseline-complete files. The sole exception is the corrected `mcbrza282w` pair described above. Six of eight baseline draft files matched. The remaining two belong to `8pvqfhsxqr`, which selected draft candidate 2 in round 4 and candidate 3 at baseline.

A fresh full run from an untouched Git export of `d19e4e9d` also produced 463 completions, four drafts and 194 refusals in 1,000.57 seconds. Its settings matched the requested run. Compared with that fresh baseline, round 4 matched 922 of 926 baseline-complete files. The additional differing pair was `7aevq3rx4z`, for which the fresh baseline produced the round 3 geometry. Drafts `4fb59zv76m` and `8pvqfhsxqr` also differed in search output. Round 4 reproduced all six files from those three fresh baseline wire plans. See `tmp/t244-r4-replay/{from-fresh-baseline.json,fresh-search-on-r4.jsonl}`. The temporary source checkout was removed after verification.

Against round 3, 944 of 950 complete files and four of eight draft files matched. Besides the corrected pair, the differing completions were `7aevq3rx4z` and `p7mrh78gjj`. Both regenerated the baseline bytes. The differing drafts were `4fb59zv76m` (baseline bytes) and `8pvqfhsxqr`. Applying the four round 4 wire plans with both the baseline and round 3 bridges reproduced the round 4 files exactly. The original round 3 plans also reproduced their own published files with round 4. See `tmp/t244-r4-compare.txt` and `tmp/t244-r4-replay/search-on-{baseline,r3}.jsonl`.

Rebuilding every one of the 479 published round 4 plans with the final bridge reproduced all 958 files byte for byte. The hashes are in `tmp/t244-r4-replay/published-on-final.jsonl`. An independent read of all 479 publications checked all 1,428 source MOS devices. Every one of the 1,304 stored bindings matched both origin and net ID, every one of the 24 source-visible B terminals remained visible, and all 18 authored dashed leads survived. The six regenerated B SVGs matched their respective gallery files. The sample triplets are in `tmp/t244-visual` and the audit counts in `tmp/t244-r4-replay/audit.json`.

A second full search also completed 475 drawings. It produced three drafts and 183 refusals. For the sole status change from the requested run, `4fb59zv76m`, the second search returned candidate 2 and failed native electrical equivalence. The round 3 bridge rejected that same candidate with the same diagnostic. The requested search published candidate 3 as a draft, matching the baseline bytes. Of the remaining publications, two pairs differed from the requested run. On `2b6xxwhh59`, candidate 2 produced length 2,396 and three crossings instead of 2,156 and five crossings. The other was the variable draft `8pvqfhsxqr`. The clean baseline bridge reproduced both second-search pairs byte for byte. The corrected `mcbrza282w` pair matched across the two round 4 searches. See `tmp/t244-r4-replay/{second-search.json,confirmation-on-baseline.jsonl,confirmation-refusal-on-r3.jsonl}`.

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

The test commands requiring local sockets and process-group inspection were rerun with those permissions. Concurrent runs hit the five-second login test timeout and the 25-Cell adaptive timing test. The complete local and slow suites passed on rerun.

The request to preserve every MOS binding conflicts with byte identity for `mcbrza282w`. Exact preservation of the four source bindings necessarily changes the saved project. In the SVG the existing and generated ground glyphs exchange seats. The same two coordinates are drawn, while object and net attributes change. This is a deterministic correction on the same wire plan. Raw Python discovery also reports the two established baseline failures.
