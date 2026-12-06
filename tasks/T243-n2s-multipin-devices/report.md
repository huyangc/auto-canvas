# T243 report — round 5

## Summary

Algorithm B now refuses a generated Project Cell symbol at footprint selection. A solitary Cell Pin used only by a hidden MOS body default can pass compilation and native verification. A native op-amp supply selected implicitly follows the same rule. Any switch phase or VCCS control on the same conductor still requires a staged contact.

The gallery produced 463 complete layouts, 4 editable drafts and 194 refusals. All 410 baseline-complete layouts retained both published files byte for byte. The two round 4 completions that now refuse are generated child-Cell calls.

## Steps

| Step | Status | Notes |
| --- | --- | --- |
| 1. Vendor record | Done | Integrity check passed for 594 files, including six recorded local changes. |
| 2. Engine family | Done | The four Python suites for netlists, circuit structures, layout evidence and layered placement passed. |
| 3. Footprint geometry | Done | The bridge tests cover per-symbol geometry, staged orientations and positional-to-native pin mapping. |
| 4. Bridge and native return | Done | Child-symbol identity comes from the Project’s Cell symbols. Compilation and saved-marker verification use the same exported-node classification. |
| 5. Regression coverage | Done | Reproduced both P2 findings on the round 4 implementation and exercised the common-source fixture through the engine and native verifier. |
| 6. Gallery measurement | Done | Compared all 661 IDs with the staged baseline and round 4. The tables below give the individual status changes, class yields and remaining blockers. |
| 7. Visual sample | Done | Checked all nine human/A/B triplets against the round 5 outputs. |

## Review findings addressed

1. **Generated child Cells.** The regression builds a parent’s two-pin child call with the editor’s `createHierarchyInstance` helper. Round 4 admitted it. The bridge now compares its symbol ID with the IDs produced by `hierarchicalSymbolId` for the Project’s Documents, and the normal bound call reaches its original `Unsupported native device class: None` refusal. The explicit internal, external and unresolved library-symbol binding tests pass.
2. **Hidden default terminals.** The bridge matches each exported node to its source instance and native pin, consulting the MOS bulk classification and the native op-amp supply descriptor. A default without authored pin membership contributes no contact requirement. Every other use of the exported conductor still contributes one. The common-source regression removes the explicit `XM1.B` membership and makes the solitary `body` Cell Pin the NMOS default. Round 4 refused at compilation. Directly applying the round 5 native plan through round 4 also rejected the body pin for both complete and editable-draft results. Round 5 completes, and the reopened project exports `XM1.B` to `body` with electrical equivalence verified. The switch-phase, VCCS-control and power-marker refusal tests pass, including a VCCS control sharing an implicit op-amp supply.

## Acceptance results

```text
pnpm engines:vendor:check
  exit 0 · 594 files verified, 6 recorded local changes
pnpm vitest run packages/netlist2schematic-bridge scripts
  exit 0 · 38 files, 377 tests passed
AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python" pnpm vitest run --config vitest.config.ts --mode slow --project slow --maxWorkers=1 packages/netlist2schematic-bridge
  exit 0 · 2 files, 23 tests passed
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck
  exit 0 · formatting passed, links validated in 74 files, lint returned 0 errors, both Knip passes and TypeScript completed
AUTO_CANVAS_TEST_DATABASE_URL=postgresql:///auto_canvas_test_2 pnpm test:local
  exit 0 · 933 files passed, 2 skipped. 10,680 tests passed, 7 skipped
(cd engines/netlist2schematic && TMPDIR=/private/tmp ../../tmp/n2s-venv/bin/python -B -m unittest tests.test_netlist tests.test_circuit_structures tests.test_layout_evidence tests.test_layered)
  exit 0 · 80 tests passed
export AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python"
gallery=(--input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json)
pnpm n2s:corpus --result-policy editable --layout-budget adaptive "${gallery[@]}" --out-dir tmp/t243-after-r5
  exit 0 · processed 661 drawings, skipped 0, in 930.53 seconds
python3 tmp/t243-r5-compare.py
  exit 0 · zero baseline regressions, all 820 baseline-complete files identical, nine SVG triplets verified
python3 tmp/t243-r5-classes.py
  exit 0 · 123 target drawings, matched T239 probe cohorts, individual IDs and blockers below
```

## Investigation results

- The native common-source regression runs compilation, native plan construction and apply against the fixture wire plan. A separate `layoutDocument` run exercised the Python engine and saved the verified project under `tmp/t243-r5-body-layout/`.
- Replaying all 661 round 4 snapshots yielded 656 identical profiles or identical preflight refusals. Four generated-child cases now stop at profile compilation, each with the same diagnostic as the pre-T243 bridge. Two were already refused later in round 4. The fifth changed profile, `55g7v28588`, now passes the implicit supply check on op-amp `X1` and reaches the route audit, which detects a wire crossing Cell Pin `P3`.
- Routing consumes the registered footprint geometry. Native mapping restores the original pins before the saved electrical-graph comparison. The vendored engine and its manifest are unchanged in this round.

### Gallery comparison

| Result | Baseline | Round 4 | Round 5 |
| --- | ---: | ---: | ---: |
| Complete | 410 | 465 | 463 |
| Editable draft | 2 | 3 | 4 |
| Refused | 249 | 193 | 194 |

**Every status change from round 4**

| Drawing | Round 4 | Round 5 | Reason |
| --- | --- | --- | --- |
| `4fb59zv76m` | Refused | Editable draft | The adaptive search produced an editable candidate 3. Round 4 produced only candidate 2, which failed native equivalence. Round 4 apply accepts the round 5 draft plan and produces the same project and SVG bytes. |
| `cs5yz8ppc5` | Complete | Refused | The generated symbol of child Cell `div2_dffr` is used by `xff`. The parent now receives the pre-T243 refusal. |
| `gwer4fr5c3` | Complete | Refused | The generated symbol of child Cell `non_overlap` is used by `xnon_overlap`. The parent now receives the pre-T243 refusal. |

Two other parent drawings with generated child Cells stayed refused. `dz689bvy2n` previously reached electrical-equivalence verification and `yje2n6eva2` reached split-net naming. Both now refuse during profile compilation.

All four baseline draft files also matched. Of 936 files published in round 4, 930 matched, and the two child-Cell refusals account for 4 missing files. The remaining two files belong to draft `8pvqfhsxqr`. Its staged profile matched round 4. Applying its round 5 native plan with the round 4 verifier reproduced both files byte for byte.

### Yields and remaining blockers

Among the five target classes, 53 previously refused drawings completed and one became an editable draft. The second new draft, `4fb59zv76m`, was already reaching native verification at baseline. The class table groups drawings by their first baseline refusal. The next table compares the same IDs as the T239 probes.

| Baseline first blocker | Drawings | Newly complete | Newly editable draft | Still refused |
| --- | ---: | --- | --- | ---: |
| switch | 56 | 31 · `386ggqhz53`, `4wce8zcf6c`, `6h64rkphmh`, `7ary9f5v85`, `886ww2h9yh`, `abyqfccm2x`, `b8q5tfkf2f`, `bqdpf9829a`, `c36e9ch2ga`, `ced3zr4rr6`, `ekyrd7cwpc`, `f7r5apxvfx`, `fbtd4f4s3g`, `fxpjxwtwgq`, `hn8ma6xaxq`, `jv9yfs5gnx`, `k4jm47e8p6`, `ksx7dv7cfw`, `n756yysrkx`, `ne46whs3fw`, `p7mrh78gjj`, `p8mbn2ej8c`, `q7zt3ydkyh`, `tcb2mf7y5d`, `vf8bt5jxya`, `w2nyfcn28e`, `w783xzjxwc`, `wxe2jap3xa`, `xhscvcg7m4`, `xr99sm3w2n`, `z9gtr4yznd` | 1 · `8pvqfhsxqr` | 24 |
| subcircuit | 30 | 11 · `683wwkngmd`, `astd8h7a2w`, `dzqmd25aaw`, `hatmn7acta`, `m7jcwrpkex`, `p9a6ba2x8n`, `qxwk24thw8`, `wk9n5bgqwq`, `wzwekq8nh2`, `yg9kafexrw`, `zv2a26bzbe` | 0 · — | 19 |
| library-block | 30 | 8 · `3bwccvqje9`, `aw5m493vtr`, `g8xh7jm33z`, `gx36d3sre9`, `hn696gkbcc`, `j52s7sr73r`, `stayz7tm4a`, `zbq2cgqygw` | 0 · — | 22 |
| vccs | 5 | 2 · `p3af2sg23j`, `yb27wfgqkz` | 0 · — | 3 |
| multi-winding | 2 | 1 · `4vdb4hbfe3` | 0 · — | 1 |

Compared on exactly the T239 probe IDs (the 21 unbound library devices are the implicit part of its device cohort).

| Matched T239 cohort | Cases | T239 complete | T243 complete | T243 draft | T239 completions still refused or draft |
| --- | ---: | ---: | ---: | ---: | --- |
| switch | 54 | 25 | 29 | 1 | `55g7v28588` |
| subcircuit | 30 | 12 | 11 | 0 | `cs5yz8ppc5`, `gwer4fr5c3` |
| library-block | 21 | 5 | 4 | 0 | `wsgc5ae43p` |
| vccs | 5 | 2 | 2 | 0 | — |

#### Remaining blockers by gallery ID

IDs in each row share the first diagnostic reached in the final run. For equivalence refusals the before/after statuses are taken from the native verification artifact.

| Stage | Blocker | Count | IDs |
| --- | --- | ---: | --- |
| core-flow | candidate 2: attachment placement no_legal_slot; candidate 3: attachment placement no_legal_slot | 1 | `5jvc96bjrx` |
| core-flow | candidate 2: attachment placement no_safe_reservation (search_exhausted); candidate 3: attachment placement no_safe_reservation (search_exhausted) | 1 | `k234gfaas6` |
| core-flow | candidate 2: attachment placement no_supported_active_attachment_plan; candidate 3: attachment placement no_supported_active_attachment_plan | 6 | `6n2s63bxv4`, `6r2q6deeq9`, `7qezt94gkg`, `ean7z7acmp`, `kjs4xgzkba`, `yn2pjbpeby` |
| native-apply-and-verify | Electrical equivalence · original graph ready, edited graph uncheckable | 2 | `g47e465db5`, `wz9txzf2qf` |
| native-apply-and-verify | Electrical equivalence · original graph uncheckable, edited graph uncheckable · Instance G1 requires two selected control Nets | 1 | `mfeab85zqw` |
| native-apply-and-verify | Electrical equivalence · original graph uncheckable, edited graph uncheckable · Parameterized hierarchy needs manual comparison | 16 | `4g3ypqwt4d`, `5yj2bfc5gy`, `7g627z3ahz`, `9cjefm8cgm`, `cyn62hccxx`, `fp92gscg3m`, `fteqwehmtf`, `j528438392`, `jkw9pk932h`, `ptbzg5vr6a`, `t6b97vkyjv`, `vfs7xjtcn3`, `wjgycctqc2`, `wx6egngfgf`, `y3ez763xm8`, `y6tj635phz` |
| native-apply-and-verify | Electrical equivalence · original graph uncheckable, edited graph uncheckable · a connected net has an unexportable name | 4 | `3mbz43ms7c`, `8vm5s26vq3`, `bcmat889t9`, `v4s2nhgpw3` |
| native-apply-and-verify | Electrical equivalence · original graph uncheckable, edited graph uncheckable · a required pin is disconnected | 12 | `3pdxhn7cd8`, `7wffppqsd7`, `bxafand9vg`, `chy424wh5v`, `efk5q9tv3a`, `gbvzf4h3fj`, `mk48adpv2c`, `nmcsrad5qg`, `pskqwzjj2t`, `qj62dz4qvm`, `rmhkjz7h8z`, `vg7qkzmk3t` |
| native-apply-and-verify | Electrical equivalence · original graph uncheckable, edited graph uncheckable · a switch phase label cannot name a netlist node | 2 | `7c8zm2gr7e`, `ah6ah47v7d` |
| native-apply-and-verify | Electrical equivalence · original graph uncheckable, edited graph uncheckable · comparator model missing | 1 | `caafz7vv6j` |
| native-apply-and-verify | Electrical equivalence · original graph uncheckable, edited graph uncheckable · two formal terminals share one logical net | 4 | `7bd03708-9ca2-4ebf-ae56-c021b86d619f`, `eh2gd4b5he`, `hxtd3j2d3f`, `tqgt3mcfbs` |
| native-apply-and-verify | ["Route n2s-route-152fbb472aaae7e4c0 crosses Instance P3"] | 1 | `55g7v28588` |
| native-apply-and-verify | ["Route n2s-route-c4b87a54d88d17b0e7 touches pin import-d9168bbf36e2edbf.P of another Net","Routes n2s-route-1d7816944bf8ea4042/n2s-route-c4b87a54d88d17b0e7 of different Nets touch"] | 1 | `wsgc5ae43p` |
| native-apply-and-verify | ["Route route-12d4cd788b040ad8 touches pin C1.1 of another Net","Route route-12d4cd788b040ad8 touches pin R5.2 of another Net","Route route-12d4cd788b040ad8 crosses Instance C1","Route route-12d4cd788b040ad8 crosses Instance R5","Route route-12d4cd788b040ad8 crosses Instance R5","Routes n2s-route-1193128cf45ce40e6d/route-12d4cd788b040ad8 of different Nets overlap"] | 1 | `faf6sbq7bc` |
| native-apply-and-verify | ["Route route-5f3c969011d5351b touches pin M4.D of another Net","Route route-5f3c969011d5351b crosses Instance M4","Routes n2s-route-2eb999348dcc1b6676/route-5f3c969011d5351b of different Nets overlap"] | 1 | `g37crxfgf7` |
| native-apply-and-verify | ["Route route-d7cfc7a4f00654c2 touches pin C1.1 of another Net","Route route-d7cfc7a4f00654c2 touches pin R5.2 of another Net","Route route-d7cfc7a4f00654c2 crosses Instance C1","Route route-d7cfc7a4f00654c2 crosses Instance R2","Route route-d7cfc7a4f00654c2 crosses Instance R5","Route route-d7cfc7a4f00654c2 crosses Instance R5","Routes n2s-route-1193128cf45ce40e6d/route-d7cfc7a4f00654c2 of different Nets overlap"] | 1 | `xtqkr89xy3` |
| native-plan | No visible device contact for split net label: net-power-gnd1 | 1 | `jgpyrcegvt` |
| native-plan | No visible device contact for split net label: net-power-gnd2 | 1 | `b49gjz5wem` |
| native-plan | No visible device contact for split net label: net-power-gnd5 | 1 | `mbpnznx3p5` |
| native-plan | No visible device contact for split net label: process-net-afb9b2ba75268cd8 | 1 | `yjnmyn657x` |
| profile-compile | Heterogeneous resistor geometries require separate engine symbol types | 1 | `4as9q55bq4` |
| profile-compile | No staged device contact for connected power marker VDD1 on net net-split-1bb2e173dbe66feb | 1 | `nhanqgt56v` |
| profile-compile | Off-grid artwork contacts need an explicit landing adapter | 1 | `2rmm2vb45f` |
| profile-compile | Unsupported native device class: None | 4 | `cs5yz8ppc5`, `dz689bvy2n`, `gwer4fr5c3`, `yje2n6eva2` |
| profile-compile | Unsupported native instance binding: X1 | 1 | `j67zaehvjp` |
| profile-compile | Unsupported native instance binding: X6 | 2 | `nfa75tcbqf`, `nwarxxcwp7` |

### Visual sample

The nine directories in `tmp/t243-visual/` contain 27 verified SVGs. Each includes the human drawing, Algorithm A and the newly complete Algorithm B layout. Each B file matches its published round 5 output.

| Coverage | Gallery IDs |
| --- | --- |
| Simple, closed and mixed switches | `386ggqhz53`, `4wce8zcf6c`, `886ww2h9yh` |
| Three-contact switch and inverter | `fxpjxwtwgq` |
| Explicit subcircuit call | `683wwkngmd` |
| Adder and buffers | `3bwccvqje9` |
| VCCS | `p3af2sg23j`, `yb27wfgqkz` |
| T-coil | `4vdb4hbfe3` |

## Deviations and open questions

The gallery used the staged `a82dbe48` baseline and the requested fresh round 5 directory. The first sandboxed bridge/scripts run hit a loopback permission error in the launcher tests. The authorized retry passed. Two slow-suite runs missed the first Cell’s adaptive search budget in the 25-Cell test. A reproduction recorded `time_budget` for both candidates. The original slow-suite command passed on retry. The first full suite under concurrent load had 34 test timeouts and one server session-order assertion failure. It then passed with three workers and again with the default worker count on lane 2. All three final acceptance suites used their original assertions and deadlines.
