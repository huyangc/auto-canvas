# T244 report — round 1

## Summary

Algorithm B can now route a drawn MOS body, use multiple geometries of a device family within one Cell, and route to a grid landing while checking the pin’s artwork contact. A mixed NMOS/PMOS Cell passed native electrical equivalence, exact pin geometry, route audit and save/load verification. The same test checks both body escape paths in the published drawing.

The fresh 661-drawing comparison gained 12 completions. All 463 baseline completions still passed. One former draft was refused and four of the 926 baseline-complete files differed. The raw Python suite reproduced two known baseline failures.

## Steps

| Step | Status | Evidence |
| --- | --- | --- |
| 1 | Done | The bridge assigns resource IDs in stable native instance order. Both geometry variants of a resistor keep their electrical device class. |
| 2 | Done | The bridge records body visibility in the private engine input. Engine recognition still finds a PMOS differential pair with a drawn body. |
| 3 | Done | The router connects to grid landings. The native model resolves the artwork contact and its escape. Positive and negative checks exercise an off-grid resistor. |
| 4 | Done | Added bridge unit, engine and slow end-to-end coverage. Verified all recorded vendor hashes. |
| 5 | Partial | Fresh baseline and final gallery measurements are detailed below. |
| 6 | Done | Six newly complete drawings have human, A and B SVGs, including mixed MOS and mixed resistor geometries. |

## Review findings addressed

Round 1 had no review file or outstanding review findings.

## Acceptance results

Commands ran on `task/T244-n2s-mos-bulk`. The gallery and slow tests used the task venv with NetworkX 3.7. The local test suite used the available PostgreSQL lane `postgresql:///auto_canvas_test_2`. The raw Python run used the canonical macOS temp path `TMPDIR=/private/tmp`.

| Command | Exit | Result |
| --- | ---: | --- |
| `pnpm engines:vendor:check` | 0 | Verified 594 files and 46 recorded local files. |
| `pnpm vitest run packages/netlist2schematic-bridge scripts` | 0 | 39 files, 383 tests passed. Log in `tmp/accept-vitest-final.log`. |
| `AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python" pnpm vitest run --config vitest.config.ts --mode slow --project slow --maxWorkers=1 packages/netlist2schematic-bridge` | 0 | 2 files, 24 tests passed. Log in `tmp/accept-slow-final.log`. |
| `(cd engines/netlist2schematic && ../../tmp/n2s-venv/bin/python -B -m unittest discover -s tests)` | 1 | 2,718 tests, 15 skipped, one failure and one error. Both reproduce on d19e4e9d. Logs in `tmp/accept-engine-final.log` and `tmp/base-engine-known.log`. |
| `pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck` | 0 | All five checks passed. Lint reported 4,572 warnings and zero errors. Log in `tmp/accept-static-final.log`. |
| `pnpm test:local` | 0 | 934 files and 10,686 tests passed. Two files and seven tests skipped. Log in `tmp/accept-local-final.log`. |
| `pnpm n2s:corpus --result-policy editable --layout-budget adaptive --input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json --out-dir tmp/t244-after` | 0 | All 661 drawings processed, zero skipped, 848.76 seconds. Log in `tmp/t244-after.log`. |
| Same gallery command on d19e4e9d, with the same absolute inputs and output in `tmp/t244-baseline` | 0 | All 661 drawings processed, zero skipped, 856.08 seconds. Log in `tmp/t244-baseline.log`. |

The raw Python failures are recorded in `scripts/netlist2schematic-known-failures.json`. The source-group test needs the absent upstream `test_data/11-15/lna-with-degeneration.cir`. The legacy SVG test produces `aff697f0…` on macOS and expects `6eb2e8b0…`. The repository’s supplemental `pnpm engines:n2s:test` exited 0 with these two known failures and all 21 bridge Python tests passing (`tmp/engine-wrapper.log`).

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

### Fresh gallery comparison

Both runs used 2,000 iterations, a 300-second total adaptive budget and the editable result policy. All 661 IDs matched. The baseline published 463 complete drawings and 4 drafts, with 194 refusals. T244 published 475 complete drawings and 3 drafts, with 183 refusals. Twelve previous refusals completed and one baseline draft became a refusal. Of the 32 target drawings, 12 completed and 20 still have the diagnostics below. No target became a draft. All twelve new completions passed native electrical equivalence, exact pin geometry, round-trip verification and unsafe-route checks.

Of the 926 files published by baseline-complete drawings, 922 are byte-identical. Two complete drawings differ in both project JSON and SVG. All six files for the three retained editable drafts are byte-identical.

| Drawing | Fresh baseline → T244 | Where the outputs diverge |
| --- | --- | --- |
| `m7jcwrpkex` | Complete → complete. Bends 38 → 39, crossings 8 → 9, wire length 5,986 → 6,530. | Candidate 2 began simplification with identical placement and routing metrics. With only one valid candidate, the baseline allocated 5.00 seconds and stopped at `no_improvement`. T244 had two valid candidates, allocated 2.50 seconds and stopped at `candidate_budget`. |
| `p7mrh78gjj` | Complete → complete. Bends 39 → 41, crossings 9 → 8, wire length 6,520 → 6,440. | Candidate 3 started with identical placement and routing metrics. Its cleanup allowance changed from 5.00 to 3.50 seconds, and its stop reason changed from `no_improvement` to `candidate_budget`. Both T244 files exactly match the earlier T243 full run. |
| `4fb59zv76m` | Editable draft → refused | The fresh baseline emitted an alternate draft candidate. T244 emitted only the electrically invalid first candidate. The saved-plan replay and isolated rerun are described below. |

For all three drawings, the adapter profiles, staged geometry hashes and native snapshots match across revisions. For the two changed completions, the selected seed, annealing record, component poses and route simplification context hashes also match. Applying either saved complete plan on the opposite revision reproduces the corresponding project and SVG byte for byte. The four mismatches originate in the engine’s budgeted route search and cleanup.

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

For `2rmm2vb45f` compilation advances past the original off-grid contact to a hierarchical instance. XU0 and its siblings reference a child Cell, outside this task’s device scope. For `8szwjcnvxz` both candidates run out of legal slots when placing current source I1 between VDD and the two PMOS sources. The engine records a structure-clearance conflict between VDD and the shared source net. The original T239 probe published this drawing and `vbhxg297an`. On the latter case the C1 placement search records an AVDD stub pointing back into its MOS drain.

### Visual sample

Each directory contains `human.svg`, `A.svg` and `B.svg`. A ran through `node scripts/auto-layout-eval.mjs` on the source project. B is the full gallery publication. All 18 files parse as SVG. Each B copy matches its published file byte for byte, and all six native reports show electrical equivalence, exact pins, a verified round trip and zero unsafe audit findings.

| Drawing | Feature |
| --- | --- |
| `tmp/t244-visual/38m8wdesbh/` | Drawn body, mixed MOS geometry and off-grid contact |
| `tmp/t244-visual/3ezzdzbghh/` | Drawn body, mixed MOS geometry and off-grid contact |
| `tmp/t244-visual/3ykthcctg8/` | Drawn body, mixed MOS geometry and off-grid contact |
| `tmp/t244-visual/5szk39hcj3/` | Drawn body, mixed MOS geometry and off-grid contact |
| `tmp/t244-visual/85c84m4tjv/` | Drawn body and off-grid contact |
| `tmp/t244-visual/ffp69j5mvg/` | Two resistor geometries |

## Deviations and open questions

The fresh baseline came from a clean `git archive d19e4e9d` in a disposable directory and used the original gallery input paths. The disposable checkout was removed after the cross-revision checks. Both revisions used matching layout settings and the same Python environment. A preliminary T244 run was stopped before the final code was ready. Its rows were excluded from the comparison.

The raw Python suite still has the two documented baseline failures above. The gallery’s zero-regression gate also remained open on its paired full runs. In `4fb59zv76m`, each MOS has three drawn terminals and each device family uses one geometry with on-grid contacts. Its adapter profile and native snapshot are byte-identical across the two runs. The baseline emitted candidates 2 and 3 and recovered an editable draft with 16 of 30 nets complete. The T244 search emitted only candidate 2, which native verification rejected because two local nets export as VDD. T244 apply reproduces the baseline candidate 3 project and SVG byte for byte. Baseline apply rejects T244 candidate 2 with the same error. An isolated T244 run with the same settings also emitted only candidate 2 and reached the same refusal (`tmp/t244-isolated-4fb59zv76m`). T243 rounds 5 and 6 recorded the same variation for this drawing. Replays are kept separately in `tmp/t244-cross-apply/`.
