# T239 report — round 1

## Summary

Algorithm B completed **328 of 661** gallery drawings (49.6%), published one editable draft and refused 332. **259 stopped before the engine ran.** The largest opportunity is native binding inference. Using the declared library class or the built-in op-amp interface recovered **74 complete drawings** through the full publication path. Of the 191 drawings whose first error mentioned an instance binding, 54 first hit a switch and 21 first hit another built-in block. Those devices need a routable pin interface as well.

Across independent probes, **156 distinct baseline refusals** produced a verified complete layout in at least one experiment. A further **2** produced only a verified draft. A combined production change would need a full-gallery regression run.

The five largest mechanisms account for **254/333 non-complete drawings (76.3%)**. The [case map](stats/causes.json) records one primary cause per ID, its stage and reason, the source electrical graph status, and the results of applicable probes. The map preserves the bridge’s `NATIVE_…` codes and uses descriptive analysis codes for other boundaries. The draft also records the earlier incomplete routing stage.

## Steps

| Step | Status | Evidence |
| --- | --- | --- |
| 1. Reproduce the baseline | Done | 661 processed, zero skipped in 348.01 s. The outcome, final stage and native error code matched the T232 adaptive run for every ID. Zero subprocess timeouts. |
| 2. Identify the first failure | Done | Matched every adapter report to its source hash and catalog ID. Replayed profile compilation to identify the first offending instance. Replayed native plans to locate changes during apply and marker seating. |
| 3. Measure fixes | Done | Ran isolated copies of the bridge and, for new device interfaces, the engine on the affected cohorts. Commands and output directories are below. |
| 4. Check overlap | Done | Compared source graph readiness, subsequent refusal codes and both available candidate payloads by ID. |
| 5. Deliver analysis | Done | The ranked table and [case map](stats/causes.json) cover the 332 refusals and one draft. |

## Review findings addressed

Round 1 had no prior review findings.

## Acceptance results

The following commands ran from the assigned worktree root.

```sh
export AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python"
gallery=(--input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json)
pnpm n2s:corpus --result-policy editable --layout-budget adaptive "${gallery[@]}" --out-dir tmp/t239-adaptive
```

The command exited 0. It built the bridge and its dependencies, then processed all 661 inputs. The interpreter used Python 3.13 with NetworkX 3.7. Each published project had an SVG and passed native round-trip, electrical equivalence and routing audit. Each refusal had neither published layout file.

```text
test -f tasks/T239-algorithm-b-coverage-causes/report.md
  exit 0
node -e 'const s=require("./tasks/T239-algorithm-b-coverage-causes/stats/causes.json"); console.log(Object.keys(s).length)'
  exit 0, 333
git status --short
  exit 0
?? tasks/T239-algorithm-b-coverage-causes/report.md
?? tasks/T239-algorithm-b-coverage-causes/stats/
python3 tmp/verify.py
  exit 0, matched the 661 baseline IDs, 333 non-complete IDs, selected native controls and prototype cohorts
```

## Investigation results

| First boundary | Refused | Evidence |
| --- | ---: | --- |
| Profile compilation | 259 | 191 missing bindings, 35 unsupported classes, 30 drawn pin mismatches, two exhausted rail vocabularies and one mixed op-amp geometry. |
| Engine placement | 15 | Both primary candidates reported passive module insertion failures. Neither yielded a publishable checkpoint. |
| Native plan construction | 11 | Ten split grounds have no visible device contact for the new label. One split group has no single name. |
| Native transaction | 1 | Bound rich-text formatting failed document validation. |
| Electrical equivalence | 36 | Ten source graphs already fail export. Of the 26 checkable sources, 17 acquire a duplicate VDD, five merge electrical groups and four lose connections. |
| Native routing audit | 8 | Five wire/body collisions, two different-net overlaps, one with both. |
| Visible routing | 2 | Each selected port seat introduced a cycle. |
| **Total refused** | **332** | The other 329 passed native publication. The single draft retained five of nine signal nets complete and seven manual connections. |

### Ranked causes and gain

Percentages use the 333 non-complete cases. The first failing instance determines the primary mechanism for profile refusals. For example, the switch row includes drawings that first hit the missing-binding guard and then hit the unsupported switch class when inference was enabled. TS denotes the TypeScript bridge. “Engine” means a change to vendored Python that would diverge from upstream. Named probes report observed complete and draft gains within each row. Unmeasured ranges extend from zero to the number of source graphs in the row that can pass the existing electrical gate.

| Primary mechanism | Cases (% of 333) | Example IDs | Code | Fix and owner | Additional verified outputs or estimated complete range |
| --- | ---: | --- | --- | --- | --- |
| Library primitive or built-in op-amp has no explicit instance binding | 110 (33.0%) | `244ym7g4ht`, `2c939t4e6m` | [profile.ts L169](../../packages/netlist2schematic-bridge/src/profile.ts#L169) · [profile.ts L195](../../packages/netlist2schematic-bridge/src/profile.ts#L195) | TS. Infer from captured device class or the verified five-port op-amp descriptor. | 74 complete (binding) |
| Drawn switch needs both binding inference and a routable switch interface | 54 (16.2%) | `386ggqhz53`, `4as9q55bq4` | [profile.ts L173](../../packages/netlist2schematic-bridge/src/profile.ts#L173) · [profile.ts L215](../../packages/netlist2schematic-bridge/src/profile.ts#L215) · [netlist_core.py L269](../../engines/netlist2schematic/netlist2schematic/netlist/netlist_core.py#L269) | TS + engine. Stage each drawn pin and its actual footprint, including control pins when present. | 25 complete (switch) |
| Subcircuit has no supported layout symbol and pin map | 51 (15.3%) | `5yj2bfc5gy`, `3bwccvqje9` | [profile.ts L195](../../packages/netlist2schematic-bridge/src/profile.ts#L195) · [netlist_core.py L187](../../engines/netlist2schematic/netlist2schematic/netlist/netlist_core.py#L187) · [place_layered.py L88](../../engines/netlist2schematic/netlist2schematic/layout/place_layered.py#L88) | TS + engine. Add a declared multi-pin component with real artwork, preserving the original call and ordered ports. | 17 complete (device) |
| A fourth drawn MOS body pin has no engine contact | 22 (6.6%) | `38m8wdesbh`, `3ezzdzbghh` | [profile.ts L185](../../packages/netlist2schematic-bridge/src/profile.ts#L185) · [profile.ts L226](../../packages/netlist2schematic-bridge/src/profile.ts#L226) · [netlist_core.py L324](../../engines/netlist2schematic/netlist2schematic/netlist/netlist_core.py#L324) | TS + engine. Carry B through placement, routing and native pin landing. Distinguish three- and four-contact footprints. | 12 complete (bulk-footprint) |
| Separate formal and generated VDD stubs export the same local name | 17 (5.1%) | `3kdhdapd4a`, `6c8e267vzp` | [native-plan.ts L530](../../packages/netlist2schematic-bridge/src/native-plan.ts#L530) · [logical-net.ts L155](../../packages/derived/src/logical-net.ts#L155) · [extract-nets.ts L396](../../packages/netlist/src/extract-nets.ts#L396) | TS. Keep each formal rail on a continuous tree or give every fragment the correct naming owner and scope. | 16 complete, 1 draft (formal) |
| Active-first placement cannot reserve or fill a passive slot | 15 (4.5%) | `3brrjxvweb`, `3m85qkkgkt` | [placement.py L587](../../engines/netlist2schematic/netlist2schematic/plugins/passive_skeleton/placement.py#L587) · [placement.py L647](../../engines/netlist2schematic/netlist2schematic/plugins/passive_skeleton/placement.py#L647) | Engine packing, or bridge Python scheduling. Try the existing flexible placement when both skeletons fail. | 3 complete (packing) |
| A divided logical ground has no visible device pin for its label | 10 (3.0%) | `3ze5gasahn`, `hrn83wyyde` | [native-plan.ts L359](../../packages/netlist2schematic-bridge/src/native-plan.ts#L359) · [native-plan.ts L709](../../packages/netlist2schematic-bridge/src/native-plan.ts#L709) | TS. Preserve an existing marker owner or represent the hidden terminal before anchoring a label. | 0–8 |
| Variable capacitor/resistor draws P1/P2 while the engine expects 1/2 | 8 (2.4%) | `2hxyaemr8h`, `9r4prxnen5` | [profile.ts L149](../../packages/netlist2schematic-bridge/src/profile.ts#L149) · [native-plan.ts L359](../../packages/netlist2schematic-bridge/src/native-plan.ts#L359) | TS. Translate names into engine order and back to native endpoints. | 2 complete (passive) |
| Native port leads overlap foreign wires or cross a symbol body | 8 (2.4%) | `95z435k8zx`, `kr3ty682m7` | [native-plan.ts L629](../../packages/netlist2schematic-bridge/src/native-plan.ts#L629) · [marker-seats.ts L143](../../packages/netlist2schematic-bridge/src/marker-seats.ts#L143) · [apply.ts L288](../../packages/netlist2schematic-bridge/src/apply.ts#L288) | TS. Test the added port and its whole lead against wires and bodies. Retry the other verified pose. | 4 complete, 1 draft (alternate) |
| An input device has an open required pin | 6 (1.8%) | `asq5c6m96w`, `h8m97x36dw` | [extract-nets.ts L609](../../packages/netlist/src/extract-nets.ts#L609) · [apply.ts L205](../../packages/netlist2schematic-bridge/src/apply.ts#L205) | Source. Connect the pin or record intentional no-connect. Show the export diagnostic before placement. | 0 from layout alone |
| A bound VCCS has no engine device family | 5 (1.5%) | `6n2s63bxv4`, `mfeab85zqw` | [profile.ts L215](../../packages/netlist2schematic-bridge/src/profile.ts#L215) · [netlist_core.py L242](../../engines/netlist2schematic/netlist2schematic/netlist/netlist_core.py#L242) | TS + engine. Preserve the controlled source and its ordered contacts in a layout-only component. | 2 complete (device) |
| Applying native geometry joins previously distinct electrical groups | 5 (1.5%) | `hqnvsva2a4`, `m9knq7tpsz` | [native-plan.ts L699](../../packages/netlist2schematic-bridge/src/native-plan.ts#L699) · [transaction-connectivity-rebuild.ts L391](../../packages/edit-engine/src/transaction-connectivity-rebuild.ts#L391) · [apply.ts L205](../../packages/netlist2schematic-bridge/src/apply.ts#L205) | TS. Check the chosen geometry for new conductive contacts and reroute the offending extension. | 1 complete (alternate) |
| Unbound MOS instance also lacks a captured class | 3 (0.9%) | `3tfmrzevfe`, `7sxpwb4am7` | [profile.ts L169](../../packages/netlist2schematic-bridge/src/profile.ts#L169) | TS. Resolve an authoritative model/definition before choosing polarity and interface. | 0 with binding probe, 0–1 with metadata |
| An input net name or device reference cannot be exported | 3 (0.9%) | `brwca2j9ad`, `4dxg27vnjq` | [extract-device.ts L161](../../packages/netlist/src/extract-device.ts#L161) · [equivalence.ts L369](../../packages/netlist/src/equivalence.ts#L369) | Source or exporter. Resolve the two net names and one nonportable reference. | 0 from layout alone |
| An existing VDD marker sits on an unnamed net staged as a signal | 3 (0.9%) | `eafrm5c3q9`, `tgz65cq5kt` | [profile.ts L92](../../packages/netlist2schematic-bridge/src/profile.ts#L92) · [native-plan.ts L374](../../packages/netlist2schematic-bridge/src/native-plan.ts#L374) · [native-plan.ts L396](../../packages/netlist2schematic-bridge/src/native-plan.ts#L396) | TS. Reattach the original marker and preserve its global VDD identity after the old wire is removed. | 0–3 |
| Moving a signal port clears a body but adds a same-net cycle | 2 (0.6%) | `npwtgsnajt`, `sda9kxhddy` | [marker-seats.ts L269](../../packages/netlist2schematic-bridge/src/marker-seats.ts#L269) · [visible-routing.ts L93](../../packages/netlist2schematic-bridge/src/visible-routing.ts#L93) | TS. Require a clearance-safe acyclic connection to one point of the existing tree. | 0 complete (seat) |
| T-coil or transformer is inferred as a two-pin inductor | 2 (0.6%) | `4vdb4hbfe3`, `wz9txzf2qf` | [profile.ts L152](../../packages/netlist2schematic-bridge/src/profile.ts#L152) · [profile.ts L226](../../packages/netlist2schematic-bridge/src/profile.ts#L226) | TS + engine. Preserve each winding/contact and its native model. | 0 with binding probe, 0–2 with winding support |
| More distinct VDD conductors than the seven positive aliases | 2 (0.6%) | `b9afqhsjzv`, `sm663cbs8b` | [profile.ts L5](../../packages/netlist2schematic-bridge/src/profile.ts#L5) · [profile.ts L110](../../packages/netlist2schematic-bridge/src/profile.ts#L110) | TS + engine. Separate routing identity from supply role so 10 or 12 Base Nets can share the VDD role. | 0–1 |
| The binding text after the transaction conflicts with its format override | 1 (0.3%) | `eb25ea2c-790d-4e55-9453-4f78dcf0ba76` | [apply.ts L167](../../packages/netlist2schematic-bridge/src/apply.ts#L167) · [document.ts L563](../../packages/model/src/schema/document.ts#L563) | TS. Reconcile the bound annotation with its semantic name in the edit plan. | 0–1 |
| A custom net-marker is treated as an electrical component | 1 (0.3%) | `s78j9fyzha` | [profile.ts L305](../../packages/netlist2schematic-bridge/src/profile.ts#L305) · [profile.ts L173](../../packages/netlist2schematic-bridge/src/profile.ts#L173) | TS. Resolve its native marker semantics and visibility. Its source also fails export. | 0 until source export succeeds |
| Signal routing stops with four of nine nets unfinished | 1 (0.3%) | `ajwgak3wbv` | [engine_runner.py L50](../../packages/netlist2schematic-bridge/python/engine_runner.py#L50) · [visible-routing.ts L148](../../packages/netlist2schematic-bridge/src/visible-routing.ts#L148) | Engine routing. Keep the checked checkpoint and complete the four unfinished nets. | 0–1 complete (already a draft) |
| Native conversion separates original ground terminals | 1 (0.3%) | `2sdassf7em` | [native-plan.ts L699](../../packages/netlist2schematic-bridge/src/native-plan.ts#L699) · [apply.ts L205](../../packages/netlist2schematic-bridge/src/apply.ts#L205) | TS. Preserve the source ground membership through route insertion and partitioning. | 0–1 |
| Two op-amp geometries compete for one canonical definition | 1 (0.3%) | `75k4jskamd` | [profile.ts L370](../../packages/netlist2schematic-bridge/src/profile.ts#L370) | TS + engine. Key staged geometry by footprint as well as electrical family. | 0 until source export succeeds |
| Two input formal pins already export as one network | 1 (0.3%) | `69ksgcs72g` | [extract-nets.ts L231](../../packages/netlist/src/extract-nets.ts#L231) · [apply.ts L205](../../packages/netlist2schematic-bridge/src/apply.ts#L205) | Source. Repair the caller-visible interface and confirm the intended pin mapping. | 0 from layout alone |
| A divided formal group has no unambiguous display name | 1 (0.3%) | `xf9rc3sbtk` | [native-plan.ts L709](../../packages/netlist2schematic-bridge/src/native-plan.ts#L709) | TS + source. Resolve the formal naming conflict before generating a label. | 0 until source export succeeds |

### What explains the five largest groups

1. **Implicit library bindings (110).** The profile examines the explicit instance binding before it accepts the captured device class or built-in descriptor. The first offenders were 56 op-amps, 41 MOS devices, four BJTs, four capacitors, three diodes and two independent sources. In the probe, explicit targets took precedence. Inference affected only layout staging, and the built-in op-amp still had to match the expected port signature. Of all 191 binding refusals, 74 completed, 94 stopped at profile compilation, four in the engine, five in plan construction and 14 at apply. All 74 completions came from the 110. Sixteen of the 110 already had an uncheckable source graph. T230 had measured 31/92 on the older baseline. All 31 passed here, nine additional drawings in those 92 passed, and 34 passed from the other 99 cases. [T230 measurement](../T230-n2s-gallery-coverage/report.md) · [Native library resolution](../../packages/netlist/src/extract-cell.ts#L369)
2. **Switches (54).** The first offending symbols were 25 closed, 17 ideal, six externally controlled, five simple switches and one chopper. Declaring their class alone exposed the unsupported device boundary. The switch probe added a layout-only component for the drawn contacts, kept the source switch model and control wiring, and used the same native validators. It completed **25/54**. Fifteen sources already fail electrical export. Among the remaining probe failures, 15 stopped at another unsupported class or binding. A production switch adapter would need an explicit decision to carry an engine extension or upstream support. [Native ordered switch terminals](../../packages/netlist/src/equivalence.ts#L317) · [Engine attachment dispatch](../../engines/netlist2schematic/netlist2schematic/layout/place_layered.py#L54)
3. **Subcircuit interfaces (51).** Thirty had an explicit binding (23 unresolved calls, four child cells and three external definitions). Another 21 had a recognized built-in descriptor, such as a differential op-amp or inverter, but no instance binding. The engine accepts a particular op-amp interface and narrow transistor X mappings. The prototype registered a layout symbol with the source artwork and a pin-to-net map, added placement incidence and a neutral attachment row, and preserved the original hierarchy and model. It required every connected source terminal on the new component to have a drawn contact. **12/30 explicit and 5/21 implicit completed**. Of 20 checkable sources, the other three hit an off-grid contact, a missing split-label host or a route overlap. The same prototype completed two of five bound VCCS drawings. Any production mapping needs a policy for hidden pins and opaque hierarchy and an owner decision on maintaining the vendored changes. [Engine X parsing](../../engines/netlist2schematic/netlist2schematic/netlist/netlist_core.py#L187) · [Staged geometry](../../packages/netlist2schematic-bridge/src/stage.ts#L170)
4. **Drawn MOS body (22).** All 22 first offenders expose D/G/S/B (seven N-channel, 15 P-channel). The engine reads the fourth electrical node into the netlist but drops B when building visible components. Extending both pin lists recovered **0/22**. All 22 then failed because the artwork contact and grid landing differ. For example, on `38m8wdesbh` the local body contact is (−4, 0) and its landing is (0, 0). A second probe staged B at its grid landing and checked its actual transformed artwork contact after reopening. It yielded **2 complete drawings**. Fourteen then exposed incompatible footprints under one polarity name. Giving each drawn-body geometry its own staged symbol, while retaining MOS polarity and routing B, produced **12/22 complete drawings**. This third run includes the landing change. Production support needs both the engine geometry registration and a bridge that records the native contact. The owner would need to accept this engine divergence. [Engine projection](../../engines/netlist2schematic/netlist2schematic/netlist/netlist_core.py#L318) · [Native contact and landing](../../packages/netlist2schematic-bridge/src/snapshot.ts#L107)
5. **Formal VDD fragments (17).** Before apply, each drawing has one VDD Logical Net with formal pin ownership and no name-claim evidence. The resolver uses global identity when grouping formal supplies, while the group reports local scope if there are no claims. Native planning copies that local scope to generated marker claims. After apply, all 17 have two local groups spelled VDD, one with the formal pin(s) and one with the generated claims. Spectre export rejects the duplicate token. The bridge-only probe staged these formally declared rails as continuous signal trees and attached the native port. It recovered **16 complete and one draft**. The draft was `4fb59zv76m`, which also had a viable draft in the original alternate-candidate replay. This changes the rail presentation. The owner can choose a continuous rail or a scope-preserving stub implementation. [Logical Net scope](../../packages/derived/src/logical-net.ts#L249) · [Generated claims](../../packages/netlist2schematic-bridge/src/native-plan.ts#L529)

### Placement, native validation and overlap

- **All 15 first engine refusals were placement failures.** Both candidates exhausted the reservation search on three drawings and reported no legal insertion slot on twelve. Inspect `engine-result/editable-engine-report.json` under the corresponding case directory. A generic “quality budget” message masks this distinction. Switching off passive-skeleton packing for this cohort, while retaining candidates 2/3 and adaptive recovery, yielded **3 complete drawings**. This is a placement fallback in the bridge Python sidecar. Improving reservation and insertion themselves would change the vendored engine. On the draft `ajwgak3wbv`, both candidates reached routing, the repair, local rescue and spacing retries failed, and the verified checkpoint retained seven missing connections. [Packing exits](../../engines/netlist2schematic/netlist2schematic/plugins/passive_skeleton/placement.py#L575) · [Candidate recovery](../../packages/netlist2schematic-bridge/python/candidate_schedule.py#L119)
- **A second candidate can avoid a native failure.** Replaying the selected candidate reproduced all 59 native outcomes (58 refusals and one draft). The other saved candidate passed all native checks on five previously refused drawings as complete and on two as drafts. A second payload was available for 56 of the 59 controls. The complete IDs were `95z435k8zx`, `esqdqvs3g7`, `q44rkdkb5b`, `sbdmdbt4wt` and `m9knq7tpsz`. The draft IDs were `hpfcqs6cjr` and `4fb59zv76m`. These seven span multiple primary causes. For a production retry, reserve time within the existing deadline and pass each payload through the same native checks. [Candidate selection](../../packages/netlist2schematic-bridge/src/drafts.ts#L100) · [Native publication path](../../packages/netlist2schematic-bridge/src/run.ts#L548)
- **The marker-seat loop accounts for two cases.** In `npwtgsnajt` (complete engine plan) and `sda9kxhddy` (draft), pre-seat signal geometry passed. Moving P1 removed the sole body collision but introduced a wire cycle. A probe rejected cyclic trials and tried additional offsets. Both still failed clearance, and the eight original audit cases still failed. Four of those audit cases could instead complete with the other candidate. [Seat acceptance condition](../../packages/netlist2schematic-bridge/src/marker-seats.ts#L267) · [Cycle check](../../packages/netlist2schematic-bridge/src/visible-routing.ts#L93)
- **Electrical comparison explains several downstream limits.** Across all 333, 87 source graphs were uncheckable before layout. Only ten reached that check as their first refusal (six open required pins, two unexportable net names, one invalid instance reference, one pair of formal pins on the same net). A source preflight could surface those diagnostics early. In the five native merges, pairs of source pins on distinct logical groups became members of one group during the edit transaction. In three other cases a VDD marker lost its three device connections. Each unnamed source conductor received a generated signal alias, and its marker fell outside the power-placement pool. `2sdassf7em` lost six original pairwise ground memberships. These changes were present before marker seating. [Graph gate](../../packages/netlist2schematic-bridge/src/apply.ts#L205) · [Base Net partition](../../packages/edit-engine/src/transaction-connectivity-rebuild.ts#L391)
- **Labels and aliases.** All ten missing split-label hosts belong to logical ground. Four source conductors have only hidden substrate/body terminals. Six have a ground marker, one of them also a hidden MOS body. Two other drawings require ten or twelve distinct positive aliases for their VDD conductors. No gallery input had a divided VEE or a label-only divided `0` without the ground domain. One drawing had a divided formal VSS. The owner's upstream-consistent refusal for label-only `0` and split VEE contributes zero primary refusals. The VSS artwork question is independent of the counts here. [Owner decision](../T231-n2s-supply-and-separate-groups/review.md#L140) · [Split labeling](../../packages/netlist2schematic-bridge/src/native-plan.ts#L709)

### Reproduce the probes

Each corpus probe selects the entire affected cohort from `tmp/t239-adaptive/results.jsonl`. The local wrapper copies the built bridge, Python sidecar and runner into the variant directory, applies its isolated modifications, and uses a private engine copy when changing Python engine code. The per-variant edits are in `tmp/probes/<variant>/changes.patch`. The native replay instrumentation and seat changes are in `tmp/diagnosis/changes.patch` and `tmp/seat/changes.patch`. Each wrapper runs the copied corpus runner with `--result-policy editable --layout-budget adaptive`, the same catalog and its selected input directory. Input drawings stayed under ignored `tmp/`.

| Command | Output directory | Cases | Complete | Draft | Refused |
| --- | --- | ---: | ---: | ---: | ---: |
| `python3 tmp/probe.py binding` | `tmp/probes/binding/run` | 191 | 74 | 0 | 117 |
| `python3 tmp/probe.py switch` | `tmp/probes/switch/run` | 54 | 25 | 0 | 29 |
| `python3 tmp/probe.py device` | `tmp/probes/device/run` | 56 | 19 | 0 | 37 |
| `python3 tmp/probe.py bulk` | `tmp/probes/bulk/run` | 22 | 0 | 0 | 22 |
| `python3 tmp/probe.py bulk-landing` | `tmp/probes/bulk-landing/run` | 22 | 2 | 0 | 20 |
| `python3 tmp/probe.py bulk-footprint` | `tmp/probes/bulk-footprint/run` | 22 | 12 | 0 | 10 |
| `python3 tmp/probe.py formal` | `tmp/probes/formal/run` | 36 | 16 | 1 | 19 |
| `python3 tmp/probe.py packing` | `tmp/probes/packing/run` | 15 | 3 | 0 | 12 |
| `python3 tmp/probe.py passive` | `tmp/probes/passive/run` | 8 | 2 | 0 | 6 |

The following commands reproduce the diagnostic and alternate-candidate replays. The `selected.json` and `other.json` files record the validation result under each ID. A checkpoint counted as recovered when it passed native apply, electrical equivalence, pin geometry, round trip, audit, visible routing and supplies. Selected-candidate controls used the same bytes, pose and validation gates. Alternate-candidate measurements use already-computed payloads and exclude end-to-end scheduler timing.

```sh
node tmp/profile.mjs tmp/t239-adaptive > tmp/profiles.jsonl
node tmp/inputgraphs.mjs tmp/t239-adaptive > tmp/graphs.jsonl
node tmp/trace.mjs tmp/t239-adaptive tmp/diagnosis
python3 tmp/seats.py
node tmp/trace.mjs tmp/t239-adaptive tmp/seat/run --seats
python3 tmp/classify.py --write
python3 tmp/verify.py
```

### Recommended order

1. **Infer ordinary library bindings in the bridge.** This produced the largest measured gain, 74 complete, without an engine change. Keep explicit bindings authoritative and verify the native op-amp pin map.
2. **Preserve the identity of formal VDD.** A continuous tree recovered 16 complete and one draft. Review the rail appearance with the owner before choosing this bridge-only option.
3. **Share device-interface work across switches, subcircuits and controlled sources.** The respective probes completed 25, 17 and two drawings. Evaluate the upstream path and the ongoing cost of vendoring the placement and pin-interface changes.
4. **Retry a saved candidate after a native refusal.** The existing payloads recovered five complete and two draft outcomes on replay. The passive P1/P2 mapping recovered another two complete drawings in its own cohort. Both changes are bridge-local.
5. **Add a four-contact MOS footprint before tuning packing budgets.** The final MOS probe recovered 12 of 22. Switching placement policy on the 15 packing failures recovered 3. Retain the source-export, electrical, visible-routing and supply gates. The per-ID probe outcomes show which drawings need several changes.

## Deviations and open questions

The baseline reproduces the plan's top-document corpus command. Its defaults are three jobs, 2,000 iterations and 300 seconds per drawing. The repository’s web job requests editable/adaptive with a per-cell share of the job deadline and inherits the bridge default of 20,000 iterations. The counts here answer the T232 gallery comparison. Live job coverage under other budgets or multi-cell scheduling would require a separate measurement. [Web entry](../../packages/netlist2schematic-bridge/src/web-job.ts#L103) · [Bridge defaults](../../packages/netlist2schematic-bridge/src/run.ts#L241)

Prototype gains are conditional on the selected cohort. Several probes target the same IDs, and a composed production patch needs a fresh full-gallery run to measure regressions and net coverage. The owner decisions are the formal-rail presentation, the policy for retrying alternative placements, and whether to maintain device-model changes in the vendored engine. All runs were local. The deliverables contain derived statistics only.

## Addendum — after T240 and T241 (2026-12-06)

Two bridge-only fixes from the recommended order have merged: binding inference with the P1/P2 passive mapping (T240, PR #226) and the alternate-candidate retry (T241, PR #227). The follow-up run used the baseline's settings with a fresh output directory, from a checkout of main `781c9d7c`:

```sh
export AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python"
gallery=(--input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json)
pnpm n2s:corpus --result-policy editable --layout-budget adaptive "${gallery[@]}" --out-dir tmp/main-781c9d7
```

It gives **410 complete, 2 drafts and 249 refused**. The baseline above was 328 / 1 / 332. No drawing that completed before regressed, and all 656 published files of the 328 earlier completions are byte-identical. T238 (rail symbols, PR #224) merged afterwards. It only changes the web job's presentation attempt, not this corpus command.

### Baseline cohorts after the fixes

Every non-complete drawing on the new main is one of the 333 in the [case map](stats/causes.json). The rows below group drawings by their **baseline** primary cause. Cohort membership does not show that the same cause still blocks a drawing; the current blockers are in the next table.

| Baseline primary cause | Cases | Complete now | Draft now | Still refused | Note |
| --- | ---: | ---: | ---: | ---: | --- |
| Implicit library binding | 110 | 75 | 0 | 35 | All 74 probe completions, plus `mrf6wvnxxe`. Of the 35, 13 stop at profile compilation (eight `Unsupported native instance binding` messages on X instances, four MOS pin-interface mismatches, one switch), 13 at native apply/verify, five at native plan and four in the engine. |
| Native port leads overlap | 8 | 4 | 1 | 3 | Alternate candidate. `hpfcqs6cjr` is now a draft. |
| Variable passive P1/P2 | 8 | 2 | 0 | 6 | Same as the passive probe. |
| Native groups joined | 5 | 1 | 0 | 4 | Alternate candidate (`m9knq7tpsz`). |

`4fb59zv76m` (baseline cause: formal VDD fragment) was a draft in the T241-only gallery run, but on the combined main it is refused again at electrical equivalence. It was refused in the baseline as well, so this is not a regression. The cause of the difference was not investigated here.

### Current blockers

The first refusal of each of the 249 drawings on main `781c9d7c`, from `tmp/main-781c9d7/results.jsonl`. Rows in code font quote the diagnostic as emitted. The two 30-case rows were split by replaying profile compilation on `781c9d7c` for each ID. An instance with no binding and no captured class stops at the [binding guard](../../packages/netlist2schematic-bridge/src/profile.ts#L175); an explicit subcircuit binding has no device class and stops at the class check.

| Stage | Current refusal | Cases |
| --- | --- | ---: |
| Profile compilation (159) | Unsupported device class: switch | 56 |
| | `Unsupported native device class: None`: explicit subcircuit bindings (24 unresolved, four internal, two external) | 30 |
| | `Unsupported native instance binding`: unbound built-in blocks (inverters, gates, amplifiers and similar) | 30 |
| | Unsupported instance binding: unbound MOS without captured device metadata (`3tfmrzevfe`, `7sxpwb4am7`, `f22q5vhdb5`) | 3 |
| | Drawn MOS pins do not match the engine interface (16 PMOS, 10 NMOS) | 26 |
| | Unsupported device class: VCCS | 5 |
| | Heterogeneous geometries for one engine symbol type | 4 |
| | Inductor pin interface (T-coil or transformer) | 2 |
| | Too many distinct supply nets for the rail vocabulary | 2 |
| | Unsupported device class: net marker | 1 |
| Native apply/verify (55) | Electrical equivalence failed | 46 |
| | Transaction rejected | 4 |
| | Route crosses an instance | 3 |
| | Port adapter added a wire cycle | 2 |
| Engine (19) | No legal attachment slot (`no_legal_slot`) in either candidate | 15 |
| | Reservation search exhausted (`no_safe_reservation`) in both candidates | 4 |
| Native plan (16) | No visible device contact for a split net label | 15 |
| | Split Base Nets without a Logical Net name | 1 |
| **Total** | | **249** |

By baseline cause, the 46 electrical-equivalence refusals are the 17 formal VDD fragments, 18 drawings whose source graph was already uncheckable (seven from the binding cohort, six open pins, three unexportable identifiers, one joined formal pair and one variable passive), four native merges, three VDD markers on unnamed nets, one lost ground membership and three binding-cohort drawings with a checkable source.

Still open, and each needs an owner decision before a task:

1. **Formal VDD rail presentation** (17 cases, 16 complete and one draft in the probe). Choose a continuous rail or a scope-preserving stub.
2. **Engine divergence for device interfaces**: switches (25/54 in the probe), subcircuits and VCCS (19/56) and the four-contact MOS body (12/22). Each changes the vendored engine or needs upstream support.
3. **Passive packing fallback** (3/15). This is a scheduling change in the bridge Python sidecar.
