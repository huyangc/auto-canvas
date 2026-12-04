# T230 report — round 1

## Summary

The released bridge produced **74 valid layouts from 661 drawings (11.2%)**. Of the 587 refusals, 488 occurred during profile compilation, five during engine routing and 94 during native apply and verification. The earlier 20-case sample reproduced exactly, but missed all 74 baseline successes.

Start with the supply verifier. All 69 drawings it rejected for a terminal on the wrong Base Net passed when it checked each named physical conductor within the expected Logical Net. A full run combining consolidation, binding inference and the supply fix produced **342/661 valid (51.7%)**, retaining all 74 baseline successes.

## Steps

| Plan step | Status | Evidence |
| --- | --- | --- |
| 1. Reusable runner | Done | `pnpm n2s:corpus` calls the built bridge with a shared queue, three jobs, 2,000 iterations and a 120-second engine budget by default. Each JSONL row points to the case directory. Resume uses completed IDs and preserves interrupted artifacts. |
| 2. Corpus and sample | Done | 661 unique rows, all input hashes checked against the catalog, 20/20 earlier outcomes reproduced. |
| 3. Causes | Done | Source snapshots, before/after transaction traces, round-tripped Documents and electrical-graph diagnostics are described below. |
| 4. Experiments | Done | Independent bridge copies, same engine, seed and budgets. The tables distinguish final success from a later refusal. |
| 5. Visual sample | Done | Twelve pairs rendered from the input and validated output, with a local side-by-side index. |
| 6. Report and counts | Done | Aggregate JSON tables in `stats/` cover the baseline and each experiment. |

## Review findings addressed

The round 1 review recorded the staged inputs and environment. It contained no must-fix findings.

## Investigation results

### Baseline by number of parts

Each drawing contributes once at its final stage. All 661 completed the snapshot, 173 reached the engine, and 168 reached native apply. No case failed independent engine geometry verification. The full stage × reason × bucket breakdown is in [refusals.json](stats/refusals.json).

| Final outcome | 0–4 | 5–10 | 11–20 | 21+ | All |
| --- | ---: | ---: | ---: | ---: | ---: |
| **Valid** | **49** | **24** | **1** | **0** | **74** |
| Profile · multiple Base Nets in one Logical Net | 69 | 269 | 10 | 11 | 359 |
| Profile · unsupported instance binding | 48 | 42 | 2 | 0 | 92 |
| Profile · unsupported device class (absent / VCCS) | 2 | 17 | 2 | 0 | 21 |
| Profile · drawn pin interface mismatch (MOS / passive) | 3 | 7 | 2 | 3 | 15 |
| Profile · heterogeneous op-amp geometries | 0 | 1 | 0 | 0 | 1 |
| Engine · no verified routing candidate | 0 | 5 | 0 | 0 | 5 |
| Apply · supply terminal on wrong Base Net | 7 | 61 | 1 | 0 | 69 |
| Apply · electrical equivalence failed | 6 | 15 | 1 | 0 | 22 |
| Apply · overlapping routes on different nets | 0 | 2 | 0 | 0 | 2 |
| Apply · transaction rejected | 0 | 1 | 0 | 0 | 1 |
| **Corpus** | **184** | **444** | **19** | **14** | **661** |
| **Valid rate** | **26.6%** | **5.4%** | **5.3%** | **0%** | **11.2%** |

The T226 command stopped at the wire plan. I compared its 13 profile refusals directly and used the T229 apply replay of its seven successful wire plans (`tmp/t229-gallery.log`) for the final outcomes. The 20 source hashes match the new run. The same ten cases stopped on multiple Base Nets, two on unsupported class, one on missing binding, six on wrong supply net and one on electrical equivalence.

### Why the five most frequent refusals occur

**Multiple Base Nets in one Logical Net — 359, class (a), adapter policy.** Native connectivity keeps disjoint conductors as separate Base Nets. Power-marker or net-label name claims in the same scope, and repeated formal Cell Pin names, can join these into one Logical Net (`packages/derived/src/logical-net.ts:165–187`). The profile rejects the second Base Net before assigning any engine alias (`packages/netlist2schematic-bridge/src/profile.ts:79–86`). Conflict checking is a separate, earlier guard. No baseline case stopped on a conflict. The smallest trigger is two disjoint, identically named groups. Of the 359, 302 had only power-domain groups among their multi-Base-Net groups. The other 57 had at least one signal group. Two ground-marked conductors suffice in `56a67nmqbb`. Three VDD markers occur in `3tfmrzevfe`, and two formal Cell Pins name separate groups in `4fb59zv76m`.

**Unsupported instance binding — 92, class (b), native input/profile mismatch.** In every case the first offending instance had no explicit `instance.netlist.binding`. The guard at `profile.ts:172` runs before the adapter consults the device class or accepts the built-in op-amp descriptor. One unbound library instance triggers it. Among the first offenders were 26 op-amps and 22 MOS symbols. Native authoring already recognizes some unbound library devices (`packages/netlist/src/extract-cell.ts:374`). The prototype used the existing component definition or verified built-in op-amp interface in its layout-only profile. It left the original model and binding untouched. Examples include `2sqrha67j7` (op-amp), `66v23j7kaw` (MOS) and `4as9q55bq4` (chopper). The chopper illustrates the separate engine device limitation exposed after binding inference.

**Supply terminal on the wrong net — 69, class (d), shared upstream bug.** The smallest trigger is a supply drawn as two separately named stubs from one original Base Net. The native plan puts the device pins and marker pins for both stubs under the original ID (`native-plan.ts:305,610–624`). During the first edit transaction, `partitionNet` retains the ID for the first physical component, assigns new IDs to the others, and retargets membership and routes (`packages/edit-engine/src/transaction-connectivity-rebuild.ts:40–79,125–145`). The verifier then requires every planned pin to belong to the single old ID (`visible-supplies.ts:154–174`). The upstream adapter has the same predicate in `visible-supplies.mjs:69`.

Across all 69 replays, the source contained every planned pre-existing pin on its expected Base Net. Only newly generated markers were absent. Immediately after the first transaction, **218 planned endpoints** had a new physical ID in the same Logical Net. The mismatches were identical after marker seating and serialization, including all eight cases where seating moved a marker. In `296p9s5vn2`, one PMOS source and its new VDD marker moved together. Two-device `btp7aaeaft` and `2b6xxwhh59` show the same split. The prototype requires unique actual terminal membership, matching name and scope, a connected naming owner on each split conductor, resolved geometry, and the existing presentation and guide checks. A negative-control replay rejected a foreign terminal, a changed scope and removed supply wires.

**Electrical equivalence — 22, mixed causes.** The gate at `apply.ts:156–185` needs two exportable graphs and an exact match. Replaying both sides identified three distinct populations.

| Before → after | Cases | Mechanism and smallest trigger |
| --- | ---: | --- |
| Uncheckable → uncheckable | 7 | Four inputs had a required pin without an exportable connection, two had an unexportable net name and one had an unexportable reference. A single open required pin suffices, as in `asq5c6m96w`. This is a class (a) safety prerequisite. Layout has no verified electrical baseline for these inputs. |
| Ready → uncheckable | 10 | Nine ended with two separately exported VDD nets bearing the same spelling. A formal VDD supply pin plus another stub suffices, as in `ezm5g6bhyy`. A formal supply participates in global-name grouping, while its group reports local scope when it has no name-claim evidence (`logical-net.ts:136–161,249–254`). The adapter copies that local scope to generated marker claims (`native-plan.ts:403–427`). The tenth case joined two different formal signal pins. These are class (d) failures in the resulting drawing. |
| Ready → ready, unequal | 5 | Three outputs joined signal conductors to ground. In the other two, an original ground or VDD marker lost a device connection. The extracted graphs gained or lost nodes or a global supply identity. For example, `hqnvsva2a4` joined the op-amp input and two MOS pins to ground. These are class (d) topology changes caught by the equivalence check. |

**Unsupported device class — 21, class (c), device-model limit.** Twenty first offenders had an explicit subcircuit binding and no canonical device class. Sixteen referenced unresolved subcircuits, three external definitions and one a child cell (see `profile.ts:175–217`). One such instance suffices. Examples include `5yj2bfc5gy` (differential op-amp with two outputs) and `qj62dz4qvm` (comparator). The twenty-first was an explicit VCCS primitive, `mfeab85zqw`. The engine reader models a fixed pin vocabulary and a specific op-amp interface (`engines/netlist2schematic/netlist2schematic/netlist/netlist_core.py:248–266,324–334`). Mapping arbitrary child cells, logic or dependent sources by visual resemblance would lose device semantics.

### What-if measurements

Each isolated row starts with drawings refused for the indicated baseline reason. “Newly valid” counts published projects that passed native apply, electrical equivalence, the round trip, routing audit, and visible signal and supply checks. The paired rows also rerun the prior successes to detect regressions. Effort is an implementation estimate for the bridge, not measured runtime. Each row links to its exact remaining reasons by stage and bucket.

| Prototype and upstream divergence | Class | Cases run | Newly valid | Remaining outcomes | Effort |
| --- | --- | ---: | ---: | --- | :---: |
| [Verify split supply conductors](stats/supply.json). Partition expected terminals by their actual Base Nets inside the expected Logical Net, then run the physical and naming-owner checks per Base Net. | d | 69 | **69** | 0 | M |
| [Keep named groups separate](stats/separate.json). Give each Base Net a distinct engine alias, use available rail aliases for supplies, and attach a net label and name claim to a visible device contact in each group. | a | 359 | **87** | 272 moved to other refusals. 131 profile, 8 engine, 13 native plan, 120 apply, including 100 wrong supply net. | L |
| [Consolidate before routing](stats/merge.json). Compile one alias and terminal set per Logical Net, then prepend explicit native `merge_nets` edits into its representative Base Net. | a | 359 | **69** | 290 moved to other refusals. 130 profile, 7 engine, 153 apply, including 63 wrong supply net. | M |
| [Infer a missing binding](stats/binding.json). Use a declared electrical device class or the built-in op-amp descriptor to stage an engine model. | b | 92 | **31** | 18 still lacked a supported binding. 43 moved to other refusals, including 21 switches and 9 wrong supply net. | S |
| [Route a formal VDD continuously](stats/formal.json). Stage a formal VDD without an explicit name claim as a signal tree and attach its existing interface symbol to that tree. | d | 22 | **5** | 13 still failed equivalence. 4 moved to wrong supply net. | M |
| [Translate variable passive pin names](stats/passive.json). Map native P1/P2 to engine 1/2 at compilation and map back at native plan generation. | b | 3 | **1** | Both others moved on, one to missing binding and one to electrical equivalence. | S |
| [Consolidation plus supply verification](stats/merge-supply.json). Apply the supply fix to every merge run that reached it. | a + d | 132 | **63 more** | All 69 earlier successes stayed valid. Together the two changes validated **132/359**. The other 227 had already failed before supply verification. | M |
| [Separate groups plus supply verification](stats/separate-supply.json). Partition the applied conductors as above. When two planned supply entries name the same group, check their source Logical Net, name and scope before pooling their terminals. | a + d | 187 | **100 more** | All 87 earlier successes stayed valid. Together the changes validated **187/359**. The other 172 had failed before this verifier. All 623 new labels on the 187 successes passed the contact and binding check. | L |

The two standalone multi-Base-Net policies overlap on 62 valid drawings. Seven worked only with consolidation and 25 only with separate groups. On all 87 separate-group successes, a second check resolved all 274 added labels to the intended host contact, name claim and Base Net.

**Full combined run.** Consolidation, missing-binding inference and split-supply verification together produced **342/661 valid** in 290.56 s. All 74 baseline successes passed. The **268 newly valid** comprised 159 previously stopped by multiple Base Nets, 69 by the supply verifier, and 40 by a missing binding. Valid counts by ascending bucket were 126, 212, 3 and 1. Among the 319 remaining refusals were 93 unsupported device classes (57 switches), 80 electrical equivalence failures and 48 route audits. This full run uses consolidation. The retain-and-label policy was measured on its affected cohort. [Combined counts](stats/integrated.json)

### Recommended order

1. **Fix post-transaction supply verification first.** It recovers all 69 baseline wrong-net cases and is a prerequisite for much of the gain from both group policies. The reproducible wrong-net, scope and open-wire controls give this change a small, specific regression suite.
2. **Preserve and label separate Base Nets for the next coverage task.** With supply verification fixed, separate groups yielded **187/359**, versus **132/359** for consolidation. Of those drawings, 124 passed both ways, 63 only with separate groups and eight only with consolidation. Both policies keep electrical graph equivalence and visible-routing validation. The separate-group approach also preserves authored physical divisions. Allow for alias exhaustion, groups with no visible contact, and the placement of duplicate labels when assessing production effort.
3. **Infer bindings from declared native device metadata.** This recovered 31 of 92 on its own. In the full three-change run, 40 drawings from the missing-binding cohort became valid. Keep explicit child-cell semantics and the built-in op-amp pin contract.
4. **Defer the narrower rules.** Continuous formal rails recovered five of 22 electrical failures. The passive pin mapping recovered one of three. Keep rejecting changes that merge signals or cannot supply an exportable reference graph.

### Other limits

Twelve profiles exposed a fourth drawn MOS bulk pin. The engine MOS symbol provides D/G/S contacts, with the bulk net carried in the netlist. Removing a drawn contact would invalidate its visible routing. One op-amp profile needed two different pin geometries under the single canonical op-amp type (`profile.ts:225,370–376`). The passive-pin experiment covers the other three interface mismatches. Five baseline engine runs exhausted their verified candidates within the time budget. Two native audits found overlaps on different nets after conversion. One transaction rejected a bound rich-text override that no longer matched the semantic name. The experiments kept these guards active.

### Visual sample

Open `tmp/t230-visual/index.html` in this worktree. Each case has `human.svg` rendered from the original top Document and `layout.svg` copied from the validated publication. The index displays the pair at equal viewport size and links to the individual scalable drawings.

| Output source | Gallery IDs |
| --- | --- |
| Released bridge | `2wdkpfwdrc`, `f3anf69kk6`, `x3sbbhkreg` |
| Merge Base Nets | `dxeky39qvp`, `6c58xn673d` |
| Verify split supplies | `296p9s5vn2`, `2b6xxwhh59`, `x8wctv9v73` |
| Infer missing binding | `66v23j7kaw`, `2sqrha67j7` |
| Keep groups separate | `23wahmw6b2` |
| Continuous formal rail | `6c8e267vzp` |

All 24 SVGs parsed and rasterized. In `2sqrha67j7` a label remains above the relocated circuit. In `dxeky39qvp` the original explanatory box sits below it. The coverage counts measure the bridge's published validation result.

## Acceptance results

Run from the worktree root. The interpreter contained NetworkX 3.7. Times are runner wall times and exclude the pnpm build.

```bash
export AUTO_CANVAS_N2S_PYTHON=/private/tmp/claude-501/s/931121252636/scratchpad/n2s/.venv/bin/python
pnpm --filter @icm/netlist2schematic-bridge... build
pnpm n2s:corpus --input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json --out-dir tmp/t230-runs
node -e 'const l=require("fs").readFileSync("tmp/t230-runs/results.jsonl","utf8").trim().split("\n");console.log(l.length)'
git status --short
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck
git diff --stat -- packages/ apps/ engines/
```

| Check | Exit | Observed |
| --- | ---: | --- |
| Bridge and dependencies build | 0 | 12 selected workspace projects |
| Canonical corpus run and resume | 0 | 656 processed, 5 skipped in 94.79 s following input restaging. Repeating the command processed 0 and skipped 661. |
| Independent empty-directory baseline, same command with `--out-dir tmp/t230-benchmark` | 0 | 661 processed in **95.18 s**, no skips. All 661 case IDs agreed with the canonical run on final stage, status and refusal reason. **Zero engine time caps**. Longest canonical core-flow step was 39.13 s. |
| Node line count and aggregate cross-check | 0 | 661 unique rows and catalog IDs. Each row matched its adapter report, catalog bucket and input hash. The mutually exclusive result cells sum to 661. |
| Workspace status and product diff | 0 | Changes confined to `package.json`, the new runner and this task's report and aggregate counts. Empty diff under `packages/`, `apps/` and `engines/`. |
| Format, docs, lint, deadcode, typecheck | 0 | Formatting passed, 74 Markdown files checked. Lint reported 0 errors and 4,557 warnings. Knip emitted one tag hint for `sourceProject`. Typecheck passed. |

### Reproduce the experiments

The retained local helper `tmp/t230-whatif/run.sh` rebuilds a fresh copy of the bridge source in the selected variant directory, uses that copy's built entry point and native worker, links the unmodified vendored engine, and selects input files by baseline reason. Each command below can take a new output directory to force a fresh run. Omitting the second argument uses the original `run/` directory and resumes. For the two paired supply experiments, preserve the first experiment's original JSONL, which selects the cohort.

```bash
sh tmp/t230-whatif/run.sh supply          tmp/t230-replay/supply
sh tmp/t230-whatif/run.sh merge           tmp/t230-replay/merge
sh tmp/t230-whatif/run.sh separate        tmp/t230-replay/separate
sh tmp/t230-whatif/run.sh merge-supply    tmp/t230-replay/merge-supply
sh tmp/t230-whatif/run.sh separate-supply tmp/t230-replay/separate-supply
sh tmp/t230-whatif/run.sh binding         tmp/t230-replay/binding
sh tmp/t230-whatif/run.sh formal          tmp/t230-replay/formal
sh tmp/t230-whatif/run.sh passive         tmp/t230-replay/passive
sh tmp/t230-whatif/run.sh integrated      tmp/t230-replay/integrated
```

The following commands regenerate or verify the tables, diagnostics and visual samples.

```bash
python3 tmp/t230-whatif/summarize.py supply merge separate merge-supply separate-supply binding formal passive integrated
python3 tmp/t230-whatif/compare.py
python3 tmp/t230-whatif/verify.py
python3 tmp/t230-whatif/check-replay.py tmp/t230-benchmark tmp/t230-runs
node tmp/t230-whatif/trace.mjs > tmp/t230-whatif/trace.jsonl
node tmp/t230-whatif/identity.mjs > tmp/t230-whatif/identity.jsonl
node tmp/t230-whatif/guard-check.mjs
node tmp/t230-whatif/label-check.mjs separate separate-supply
node tmp/t230-whatif/visual.mjs
node tmp/t230-whatif/visual-check.cjs
```

## Deviations and open questions

The staged projects directory initially contained 63 dangling relative symlinks. I restored their missing targets under ignored `tmp/` from the local gallery archive and verified all 661 SHA-256 hashes against the catalog. The interrupted first invocation left five completed rows. Resume preserved those rows and finished 656 more. The independent clean timing and reproducibility check covers all 661 in a single invocation.

Resume assumes the same inputs, bridge and budgets. Use a new output directory for changed settings. The comparison scripts, prototype sources, raw reports, case lists and drawings are local to this worktree. Retain `tmp/t230-whatif/` and `tmp/t230-visual/` for the lead's replay and visual handoff.
