# T243 report — round 3

## Summary

The bridge checks standalone power markers for a staged device contact. An imported VCCS whose control net has only a power marker now produces a refusal identifying the marker and the Base Net. Vendor sync also records the current checksum of a retained local-change ledger after its last override is reconciled.

All 661 drawings retained their round 2 outcomes, including all 465 completions. All 820 published files from the 410 baseline-complete cases matched byte for byte.

## Steps

| Step | Status | Notes |
| --- | --- | --- |
| 1. Vendor integrity | Done | Sync validates and hashes the ledger before writing the vendor tree. The current manifest verifies six recorded engine changes. |
| 2. Engine family | Done in round 1 | The engine reads the private `Y` card. The four relevant Python suites passed again. |
| 3. Footprint geometry | Done in round 1 | Staging uses each symbol’s visible pins and view box. |
| 4. Bridge and native return | Done | The contact check covers every formal port and standalone marker, including power markers. |
| 5. Tests | Done | Both new regressions failed on the round 2 implementation and passed with the fixes. |
| 6. Gallery | Done | Compared all 661 IDs with both the baseline and round 2, including their published project and SVG files. |
| 7. Visual sample | Done in round 1 | Nine sets of human, A and B SVGs are in `tmp/t243-visual`. |

## Review findings addressed

1. **P2 · Standalone power marker on a VCCS control net.** The regression imports `G1 out 0 vdd 0 2m` and its load `R1 out 0 1k`, then attaches a standalone `vdd-port` as the only drawn terminal on the positive control net. The bridge checks this marker against the same native connectivity and staged-contact sets as a formal Cell Pin. Through the public editable-layout entry point the input stayed intact, only the snapshot step ran, and the bridge published no layout. Separate profile checks accepted a marker on a singly drawn unused net and one on a control net with a staged resistor contact.
2. **P3 · Ledger after reconciliation.** Vendor sync validates the existing ledger as a regular, normalized file and computes its SHA-256 before modifying the vendor tree. The regression supplies a ledger with updated contents and a manifest with zero remaining overrides and an older ledger checksum. Sync writes the current checksum and the following check passes.

## Acceptance results

```text
pnpm engines:vendor:check
  exit 0 · 594 files, 6 recorded local changes
pnpm vitest run packages/netlist2schematic-bridge scripts
  exit 0 · 38 files, 366 tests passed
AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python" pnpm vitest run --config vitest.config.ts --mode slow --project slow --maxWorkers=1 packages/netlist2schematic-bridge
  exit 0 · 2 files, 23 tests passed in 60.26 seconds
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck
  exit 0 · formatting passed, links checked in 74 documents, lint reported 0 errors, both Knip passes and TypeScript completed
AUTO_CANVAS_TEST_DATABASE_URL=postgresql:///auto_canvas_test_2 pnpm test:local
  exit 0 · 933 files passed, 2 skipped. 10,669 tests passed, 7 skipped
(cd engines/netlist2schematic && TMPDIR=/private/tmp ../../tmp/n2s-venv/bin/python -B -m unittest tests.test_netlist tests.test_circuit_structures tests.test_layout_evidence tests.test_layered)
  exit 0 · 80 tests passed
export AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python"
gallery=(--input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json)
pnpm n2s:corpus --result-policy editable --layout-budget adaptive "${gallery[@]}" --out-dir tmp/t243-after-r3
  exit 0 · 661 processed, 0 skipped in 808.84 seconds
python3 tmp/t243-r3-compare.py
  exit 0 · zero status regressions in either comparison, 820 baseline-complete files identical, nine SVG triplets verified
python3 tmp/t243-r3-classes.py
  exit 0 · grouped outcomes for all 123 target drawings, matched T239 probe yields and per-ID blockers agree with round 2
```

## Investigation results

- Recompiling the 661 round 2 native snapshots reproduced all 620 staged profiles field for field and all 41 profile refusal messages. The new marker check therefore changes no engine input in this gallery.
- The canonical engine reader supplies components and net memberships to both placement and routing. Level discovery needs all footprint nets. A footprint creates no transistor conduction edge and carries no transistor, amplifier or passive-chain role. The recognition and layout-evidence indexes need its visible pins to identify loads and branches. The engine regression places a footprint tap between two resistors and verifies that the recognizer doesn't join them into a series chain.
- Structured and layered placement read the footprint terminals. Packing specializations keep their existing applicability tests. The general placement candidate and router can consume arbitrary registered geometry. Export reads each component's actual node map, transformed pin position, direction and escape. Native plan construction already accepts the per-component pin map for expected pins, escapes and route contacts. Those mechanisms required no changes.
- The Y card uses positional pin tokens so whitespace and punctuation in a native pin name cannot change the private netlist syntax. It carries the SHA-256 footprint ID and ordered pin/net pairs. VCCS control nets are separate from these pairs. Apply compares the original and edited instance netlist, checks Project and Cell electrical graphs, and verifies reopened native contacts. The slow test also checks both original control net IDs and the membership of every input net in the reopened Project.
- The notebook packager selects Python runtime paths from the manifest's existing file list. Each changed runtime module already belongs to that list.

### Gallery comparison

| Result | Baseline | Round 2 | Round 3 |
| --- | ---: | ---: | ---: |
| Complete | 410 | 465 | 465 |
| Editable draft | 2 | 4 | 4 |
| Refused | 249 | 192 | 192 |

**Round 2 completions newly refused by the marker check — none.** All 661 cases kept their round 2 status and all 192 continuing refusals kept their diagnostic. Against the baseline, 55 previously refused drawings completed and two became editable drafts. The four published files for the two original drafts also matched the baseline bytes.

Of the 938 project and SVG files published in round 2, 934 matched. Two switch layouts with identical staged profiles changed under adaptive search. The complete layout `p7mrh78gjj` went from wirelength 6,440 and eight crossings to 6,520 and nine crossings. Draft `8pvqfhsxqr` had 23 remaining connections, down from 26. Both selected the same candidate as in round 2.

The class table covers the 123 drawings whose first baseline refusal involved a target device. Each drawing is counted under its first former blocker. The additional draft outside those classes, `4fb59zv76m`, retained its round 2 published bytes and 28 remaining connections.

| Baseline first blocker | Drawings | Newly complete | Newly editable draft | Still refused |
| --- | ---: | --- | --- | ---: |
| switch | 56 | 31 · `386ggqhz53`, `4wce8zcf6c`, `6h64rkphmh`, `7ary9f5v85`, `886ww2h9yh`, `abyqfccm2x`, `b8q5tfkf2f`, `bqdpf9829a`, `c36e9ch2ga`, `ced3zr4rr6`, `ekyrd7cwpc`, `f7r5apxvfx`, `fbtd4f4s3g`, `fxpjxwtwgq`, `hn8ma6xaxq`, `jv9yfs5gnx`, `k4jm47e8p6`, `ksx7dv7cfw`, `n756yysrkx`, `ne46whs3fw`, `p7mrh78gjj`, `p8mbn2ej8c`, `q7zt3ydkyh`, `tcb2mf7y5d`, `vf8bt5jxya`, `w2nyfcn28e`, `w783xzjxwc`, `wxe2jap3xa`, `xhscvcg7m4`, `xr99sm3w2n`, `z9gtr4yznd` | 1 · `8pvqfhsxqr` | 24 |
| subcircuit | 30 | 13 · `683wwkngmd`, `astd8h7a2w`, `cs5yz8ppc5`, `dzqmd25aaw`, `gwer4fr5c3`, `hatmn7acta`, `m7jcwrpkex`, `p9a6ba2x8n`, `qxwk24thw8`, `wk9n5bgqwq`, `wzwekq8nh2`, `yg9kafexrw`, `zv2a26bzbe` | 0 | 17 |
| library-block | 30 | 8 · `3bwccvqje9`, `aw5m493vtr`, `g8xh7jm33z`, `gx36d3sre9`, `hn696gkbcc`, `j52s7sr73r`, `stayz7tm4a`, `zbq2cgqygw` | 0 | 22 |
| vccs | 5 | 2 · `p3af2sg23j`, `yb27wfgqkz` | 0 | 3 |
| multi-winding | 2 | 1 · `4vdb4hbfe3` | 0 | 1 |

The matched-ID comparison below uses the original T239 probes. Its combined device probe completed 19 of 56 cases in both runs. Within that cohort, one additional explicit subcircuit completed and one fewer unbound block completed. Its switch probe moved from 25 to 29 completions and gained one draft. Multi-winding devices had no T239 probe. [T239 per-ID probe outcomes](../T239-algorithm-b-coverage-causes/stats/causes.json)

| Matched T239 cohort | Cases | T239 complete | T243 complete | T243 draft | T239 completions still refused or draft |
| --- | ---: | ---: | ---: | ---: | --- |
| switch | 54 | 25 | 29 | 1 | `55g7v28588` |
| subcircuit | 30 | 12 | 13 | 0 | — |
| library-block | 21 | 5 | 4 | 0 | `wsgc5ae43p` |
| vccs | 5 | 2 | 2 | 0 | — |

#### Remaining blockers by gallery ID

IDs in each row share the first diagnostic reached in the final run. For equivalence refusals the before/after statuses are taken from the native verification artifact.

| Stage | Blocker | Count | IDs |
| --- | --- | ---: | --- |
| core-flow | Neither candidate found a legal attachment slot | 1 | `5jvc96bjrx` |
| core-flow | Both candidates exhausted the attachment reservation search | 1 | `k234gfaas6` |
| core-flow | Neither candidate produced a safe layout. Both reported `no_supported_active_attachment_plan` | 6 | `6n2s63bxv4`, `6r2q6deeq9`, `7qezt94gkg`, `ean7z7acmp`, `kjs4xgzkba`, `yn2pjbpeby` |
| native-apply-and-verify | Electrical equivalence · original graph ready, edited graph uncheckable. Replaying the edits produced two local VDD nets that encode to the same Spectre token | 2 | `g47e465db5`, `wz9txzf2qf` |
| native-apply-and-verify | Electrical equivalence · original graph uncheckable, edited graph uncheckable · Circuit exceeds the comparison size limit | 1 | `dz689bvy2n` |
| native-apply-and-verify | Electrical equivalence · original graph uncheckable, edited graph uncheckable · Instance G1 requires two selected control Nets | 1 | `mfeab85zqw` |
| native-apply-and-verify | Electrical equivalence · original graph uncheckable, edited graph uncheckable · Parameterized hierarchy needs manual comparison | 16 | `4g3ypqwt4d`, `5yj2bfc5gy`, `7g627z3ahz`, `9cjefm8cgm`, `cyn62hccxx`, `fp92gscg3m`, `fteqwehmtf`, `j528438392`, `jkw9pk932h`, `ptbzg5vr6a`, `t6b97vkyjv`, `vfs7xjtcn3`, `wjgycctqc2`, `wx6egngfgf`, `y3ez763xm8`, `y6tj635phz` |
| native-apply-and-verify | Electrical equivalence · original graph uncheckable, edited graph uncheckable · a connected net has an unexportable name | 4 | `3mbz43ms7c`, `8vm5s26vq3`, `bcmat889t9`, `v4s2nhgpw3` |
| native-apply-and-verify | Electrical equivalence · original graph uncheckable, edited graph uncheckable · a required pin is disconnected | 12 | `3pdxhn7cd8`, `7wffppqsd7`, `bxafand9vg`, `chy424wh5v`, `efk5q9tv3a`, `gbvzf4h3fj`, `mk48adpv2c`, `nmcsrad5qg`, `pskqwzjj2t`, `qj62dz4qvm`, `rmhkjz7h8z`, `vg7qkzmk3t` |
| native-apply-and-verify | Electrical equivalence · original graph uncheckable, edited graph uncheckable · a switch phase label cannot name a netlist node | 2 | `7c8zm2gr7e`, `ah6ah47v7d` |
| native-apply-and-verify | Electrical equivalence · original graph uncheckable, edited graph uncheckable · comparator model missing | 1 | `caafz7vv6j` |
| native-apply-and-verify | Electrical equivalence · original graph uncheckable, edited graph uncheckable · two formal terminals share one logical net | 4 | `7bd03708-9ca2-4ebf-ae56-c021b86d619f`, `eh2gd4b5he`, `hxtd3j2d3f`, `tqgt3mcfbs` |
| native-apply-and-verify | Native route crosses instance P3 | 1 | `55g7v28588` |
| native-apply-and-verify | Native route touches a foreign pin and another net | 1 | `wsgc5ae43p` |
| native-apply-and-verify | Native route crosses C1 and R5, touches foreign pins and overlaps another net | 1 | `faf6sbq7bc` |
| native-apply-and-verify | Native route crosses M4, touches M4.D and overlaps another net | 1 | `g37crxfgf7` |
| native-apply-and-verify | Native route crosses C1, R2 and R5, touches foreign pins and overlaps another net | 1 | `xtqkr89xy3` |
| native-plan | No visible device contact for split net label: net-power-gnd1 | 1 | `jgpyrcegvt` |
| native-plan | No visible device contact for split net label: net-power-gnd2 | 2 | `b49gjz5wem`, `nhanqgt56v` |
| native-plan | No visible device contact for split net label: net-power-gnd5 | 1 | `mbpnznx3p5` |
| native-plan | No visible device contact for split net label: process-net-afb9b2ba75268cd8 | 1 | `yjnmyn657x` |
| native-plan | Separate Base Nets require a Logical Net name | 1 | `yje2n6eva2` |
| profile-compile | Heterogeneous resistor geometries require separate engine symbol types | 1 | `4as9q55bq4` |
| profile-compile | Off-grid artwork contacts need an explicit landing adapter | 1 | `2rmm2vb45f` |
| profile-compile | Unsupported native instance binding: X1 | 1 | `j67zaehvjp` |
| profile-compile | Unsupported native instance binding: X6 | 2 | `nfa75tcbqf`, `nwarxxcwp7` |

### Visual sample

Each directory under `tmp/t243-visual/<ID>/` holds `human.svg`, `A.svg` and `B.svg`. The human and A renders came from fresh runs of `scripts/auto-layout-eval.mjs` on the selected input bytes. B is the published SVG from the final full-gallery run. All nine A plans applied and all nine B reports are complete. All 27 files parsed as SVGs and contain drawing primitives.

| Device coverage | Sample IDs |
| --- | --- |
| Simple switch, closed switch, mixed closed/ideal switches | `386ggqhz53`, `4wce8zcf6c`, `886ww2h9yh` |
| Three-contact controlled switch and inverter | `fxpjxwtwgq` |
| Explicit subcircuit calls | `683wwkngmd` |
| Unbound adder and buffers | `3bwccvqje9` |
| VCCS | `p3af2sg23j`, `yb27wfgqkz` |
| T-coil | `4vdb4hbfe3` |

## Deviations and open questions

The comparisons use the staged baseline from `a82dbe48` and the accepted round 2 run. The corpus writes to the separate output directory requested for round 3.
