# T243 report — round 6

## Summary

The common-source layout now compiles and verifies when its hidden NMOS body is explicitly bound to the body-default net and the only drawn terminal on that net is a Cell Pin. The saved drawing retains the explicit body membership and the pin’s original placement. A switch phase or VCCS control on the same conductor still requires a visible contact.

All acceptance commands passed. The gallery produced 463 complete layouts, 3 editable drafts and 195 refusals. All 820 files from baseline-complete drawings remained byte-identical. The only status change from round 5 was one timing-sensitive draft that returned to its baseline refusal.

## Steps

| Plan step | Status | Evidence |
| --- | --- | --- |
| 1. Vendor integrity | Done | The manifest check verified 594 files, including all six recorded engine changes. |
| 2. Engine family | Done | The netlist, circuit-structure, layout-evidence and layered-placement Python suites passed. |
| 3. Footprint geometry | Done | Bridge tests exercised geometry staging and native pin mapping. |
| 4. Bridge and native return | Done | Profile compilation and saved-marker verification both use the source Document’s contact requirements. |
| 5. Regression coverage | Done | The common-source test runs compilation, plan construction, apply and reopen for both implicit and explicit body membership. The supply tests exercise both membership modes with and without a VCCS control. |
| 6. Gallery measurement | Done | Compared all 661 drawing IDs against the staged baseline and round 5. Every baseline-complete drawing retained identical project and SVG bytes. |
| 7. Visual sample | Done | Verified nine human/A/B SVG triplets, including all five classes, against their round 6 published B drawings. |

## Review findings addressed

**P2 — explicitly bound hidden MOS body.** The new regression test failed at apply on the round 5 implementation with `Unplaced connected Cell Pin or power marker body-pin on net body-net`. On the same Document, compilation had already accepted the layout. Both stages now call `netsRequiringVisibleContact` in `device-nets.ts`. It checks source terminal visibility with `isVisibleEndpoint`, which accounts for the resolved symbol variant and MOS body display policy. It also checks the exported Cell’s device nodes so uses without drawn terminals, including clock phases and control inputs, require a visible contact. Interfaces wired directly to one another require a host on their own Base Net.

Compilation checks the required conductors against the drawn contacts on staged devices. Apply uses the same classification to check unplaced source markers after reopening the saved Document. The common-source regression checks that the Cell Pin remains unplaced, electrical equivalence holds, and the body net retains its original terminal memberships. The earlier VCCS control-input, power-marker, switch-phase, child-Cell and implicit-body cases all passed.

## Acceptance results

```text
pnpm engines:vendor:check
  exit 0 · 594 files verified, 6 recorded local changes
pnpm vitest run packages/netlist2schematic-bridge scripts
  exit 0 · 38 files, 380 tests passed
AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python" pnpm vitest run --config vitest.config.ts --mode slow --project slow --maxWorkers=1 packages/netlist2schematic-bridge
  exit 0 · 2 files, 23 tests passed
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck
  exit 0 · format passed, Markdown links validated in 74 files, lint returned 0 errors, both dead-code checks and typecheck completed
AUTO_CANVAS_TEST_DATABASE_URL=postgresql:///auto_canvas_test_2 pnpm test:local
  exit 0 · 933 files passed, 2 skipped. 10,683 tests passed, 7 skipped
(cd engines/netlist2schematic && TMPDIR=/private/tmp ../../tmp/n2s-venv/bin/python -B -m unittest tests.test_netlist tests.test_circuit_structures tests.test_layout_evidence tests.test_layered)
  exit 0 · 80 tests passed
export AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python"
gallery=(--input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json)
pnpm n2s:corpus --result-policy editable --layout-budget adaptive "${gallery[@]}" --out-dir tmp/t243-after-r6
  exit 0 · processed 661 drawings, skipped 0, in 736.47 seconds
python3 tmp/t243-r6-compare.py
  exit 0 · zero baseline regressions, 820 baseline-complete files byte-identical, nine SVG triplets verified
python3 tmp/t243-r6-classes.py
  exit 0 · class counts, gallery IDs, T239 probe yields and remaining blockers below
```

## Investigation results

- A separate `layoutDocument` run on the explicitly bound common-source fixture produced a complete, electrically equivalent project under `tmp/t243-r6-body-layout/`. The exported body of `XM1` was on `body` both before layout and after reopen.
- Recompiling all 661 round 5 snapshots with the final bridge yielded the same staged profiles and preflight refusals. Reapplying all 467 round 5 published plans with the final verifier reproduced all 934 project and SVG files byte for byte.
- The engine routes the staged footprint by its visible pin geometry. Native plan construction maps each pin back to the source symbol, and native verification checks the saved electrical graph.

### Gallery comparison

| Result | Baseline | Round 5 | Round 6 |
| --- | ---: | ---: | ---: |
| Complete | 410 | 463 | 463 |
| Editable draft | 2 | 4 | 3 |
| Refused | 249 | 194 | 195 |

The run retained all 410 baseline completions and both baseline drafts. All 824 published baseline files matched byte for byte.

**Every status change from round 5**

| Drawing | Round 5 | Round 6 | Reason |
| --- | --- | --- | --- |
| `4fb59zv76m` | Editable draft | Refused | The adaptive search emitted only candidate 2, which failed native electrical equivalence. Round 5 also produced candidate 3, which yielded an editable draft. Round 6 apply reproduces the round 5 draft byte for byte, and round 5 apply rejects the round 6 plan at the same equivalence check. |

Of 934 files published by round 5, 930 matched the fresh run. The refusal for `4fb59zv76m` accounts for two missing files. Both published files changed for draft `8pvqfhsxqr`. Applying its round 6 plan with the round 5 verifier reproduced both new files byte for byte. All 926 files from round 5 completions matched.

### Yields and remaining blockers

The first table groups the 123 target drawings by their first baseline refusal. Of those drawings, 53 now complete and one switch drawing produces an editable draft. The second table uses the same drawing IDs as the T239 probes.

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

The nine directories under `tmp/t243-visual/` contain 27 SVGs. The gallery comparison parsed each human, A and B drawing and checked every B sample against its round 6 output.

| Coverage | Gallery IDs |
| --- | --- |
| Simple, closed and mixed switches | `386ggqhz53`, `4wce8zcf6c`, `886ww2h9yh` |
| Three-contact switch and inverter | `fxpjxwtwgq` |
| Explicit subcircuit call | `683wwkngmd` |
| Adder and buffers | `3bwccvqje9` |
| VCCS | `p3af2sg23j`, `yb27wfgqkz` |
| T-coil | `4vdb4hbfe3` |

## Deviations and open questions

The comparison used the previously staged `a82dbe48` baseline. A preliminary run was stopped before starting the final gallery in an empty round 6 directory. The sandbox denied loopback access to the launcher tests and process-list access to the slow suite’s SIGTERM test. The slow suite also returned a draft in its time-budgeted 25-Cell case on the first run. Both suites passed on retry with their original commands, assertions and time limits. The full local suite used the task’s existing PostgreSQL test database on lane 2.
