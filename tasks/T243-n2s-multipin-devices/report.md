# T243 report — round 4

## Summary

Algorithm B now refuses a named switch phase with no staged device contact. The bridge gets device nodes from the selected Cell's exported netlist, including named phases, voltage controls and implicit supply references. Verification checks the source Cell Pins and power markers against the reopened drawing before accepting either a complete layout or an editable draft.

The full gallery produced 465 complete layouts, 3 editable drafts and 193 refusals. All 410 baseline completions remained complete, with all 820 published files byte-identical. All 465 round 3 completions still completed.

## Steps

| Plan step | Status | Verification |
| --- | --- | --- |
| 1. Vendor record | Done in rounds 1–3 | Integrity check passed for 594 files, including six recorded engine changes. |
| 2. Engine family | Done in round 1 | The four relevant Python suites passed in round 4. |
| 3. Footprint geometry | Done in round 1 | Bridge tests passed for per-symbol geometry, orientations and native pin mappings. |
| 4. Bridge and native return | Done | Profile compilation checks exported device nodes. Apply verifies marker placement on the saved Document. |
| 5. Tests | Done | Reproduced the switch failure on the reviewed revision. Covered both result policies, split conductors, unused pins, hosted markers and missing netlist analysis. |
| 6. Gallery measurement | Done | Compared all 661 IDs with the baseline and round 3. Results by class and by ID appear below. |
| 7. Visual sample | Done | Verified the nine sets of human, Algorithm A and Algorithm B SVGs in `tmp/t243-visual`. |

## Review findings addressed

**P2 · Unplaced Cell Pin used only as a switch clock.** On `70c45696`, an ideal switch named `S1` in parallel with a resistive load reproduced the reported result. Its only clock connection was a Cell Pin named `S1`. Apply reported `complete: true` and `electricalEquivalent: true`, and the saved pin had `placement: null`.

- **Preflight.** The bridge runs `analyzeDesignNetlistForAuthoring` with the selected Document as the root. It collects the names used by device nodes in that Cell, resolves recovered marker claims and maps exported Logical Net IDs back to native Base Nets. A staged contact anywhere on that exported conductor satisfies the test, including the existing hidden bulk and supply nodes. Interfaces wired directly to one another still require a host. A missing Cell in the analysis produces a refusal identifying the Document.
- **Saved placement.** Apply starts with marker and interface IDs from the source and removes the IDs placed in the reopened Document. For any remaining source terminal, the exception requires a single terminal on a single Base Net that the netlist confirms is unused. A connected marker omitted from the plan therefore produces a refusal identifying its instance and Base Net.
- **Direct replay.** The corrected layout entry point refused the `S1` reproduction during profile compilation. Feeding its round 3 native plan directly to round 4 apply also refused the unplaced pin for both complete and editable-draft results. The earlier VCCS control-pin and control-marker regressions passed.

## Acceptance results

```text
pnpm engines:vendor:check
  exit 0 · 594 files, 6 recorded local changes
pnpm vitest run packages/netlist2schematic-bridge scripts
  exit 0 · 38 files, 373 tests passed
AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python" pnpm vitest run --config vitest.config.ts --mode slow --project slow --maxWorkers=1 packages/netlist2schematic-bridge
  exit 0 · 2 files, 23 tests passed
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck
  exit 0 · formatting passed, links validated in 74 files, lint reported 0 errors, both Knip passes and TypeScript completed
AUTO_CANVAS_TEST_DATABASE_URL=postgresql:///auto_canvas_test_2 pnpm test:local
  exit 0 · 933 files passed, 2 skipped. 10,676 tests passed, 7 skipped
(cd engines/netlist2schematic && TMPDIR=/private/tmp ../../tmp/n2s-venv/bin/python -B -m unittest tests.test_netlist tests.test_circuit_structures tests.test_layout_evidence tests.test_layered)
  exit 0 · 80 tests passed
export AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python"
gallery=(--input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json)
pnpm n2s:corpus --result-policy editable --layout-budget adaptive "${gallery[@]}" --out-dir tmp/t243-after-r4
  exit 0 · processed 661 drawings, skipped 0, in 746.15 seconds
python3 tmp/t243-r4-compare.py
  exit 0 · zero baseline regressions, 820 baseline-complete files identical, nine human/A/B SVG triplets verified
python3 tmp/t243-r4-classes.py
  exit 0 · grouped 123 target drawings and compared matched T239 cohorts
```

## Investigation results

- Replaying all 661 round 3 snapshots produced 618 identical staged profiles and 41 identical preflight refusals. Two previously refused drawings now stop at preflight. Both export a `VDD` node on `X1` with no staged contact. In `55g7v28588` the affected interface is Cell Pin `P3` (previously refused by the route audit). In `nhanqgt56v` it is power marker `VDD1` (previously refused during split-net label planning).
- The gallery case `h79fjtcvaw` has two placed `Vin` Cell Pins on separate Base Nets, with the resistor on only one. Both Base Nets represent the same exported conductor. The regression test exercises this layout with the second pin placed and in the tray. Apply accepts the placed copy and catches the unplaced copy.
- Placement and routing use registered footprint geometry and positional pins. The native pin map restores the original contact names, while the original device binding and control references survive through the native transaction and round-trip graph checks. Recognition and layout evidence use the visible pins when counting branches and loads. The existing vendor manifest already lists the engine runtime files needed by the notebook package.

### Gallery comparison

| Result | Baseline | Round 3 | Round 4 |
| --- | ---: | ---: | ---: |
| Complete | 410 | 465 | 465 |
| Editable draft | 2 | 4 | 3 |
| Refused | 249 | 192 | 193 |

**All 465 round 3 completions still completed.** One round 3 draft, `4fb59zv76m`, returned to its baseline electrical-equivalence refusal. In both runs, native verification rejected engine candidate 2. Round 3 also produced an editable candidate 3. The round 4 search produced only candidate 2. Replaying the round 3 draft plan through round 4 apply produced the same project and SVG bytes.

All four files from the two baseline drafts also matched byte for byte. Of 938 files published in round 3, 932 matched and 2 belonged to the draft that now refuses. The other 4 files changed on `8pvqfhsxqr`, `p7mrh78gjj`. These cases had identical staged profiles in both runs.

The class table groups drawings by their first baseline refusal. Against the baseline, 55 previously refused drawings completed and one became an editable draft.


| Baseline first blocker | Drawings | Newly complete | Newly editable draft | Still refused |
| --- | ---: | --- | --- | ---: |
| switch | 56 | 31 · `386ggqhz53`, `4wce8zcf6c`, `6h64rkphmh`, `7ary9f5v85`, `886ww2h9yh`, `abyqfccm2x`, `b8q5tfkf2f`, `bqdpf9829a`, `c36e9ch2ga`, `ced3zr4rr6`, `ekyrd7cwpc`, `f7r5apxvfx`, `fbtd4f4s3g`, `fxpjxwtwgq`, `hn8ma6xaxq`, `jv9yfs5gnx`, `k4jm47e8p6`, `ksx7dv7cfw`, `n756yysrkx`, `ne46whs3fw`, `p7mrh78gjj`, `p8mbn2ej8c`, `q7zt3ydkyh`, `tcb2mf7y5d`, `vf8bt5jxya`, `w2nyfcn28e`, `w783xzjxwc`, `wxe2jap3xa`, `xhscvcg7m4`, `xr99sm3w2n`, `z9gtr4yznd` | 1 · `8pvqfhsxqr` | 24 |
| subcircuit | 30 | 13 · `683wwkngmd`, `astd8h7a2w`, `cs5yz8ppc5`, `dzqmd25aaw`, `gwer4fr5c3`, `hatmn7acta`, `m7jcwrpkex`, `p9a6ba2x8n`, `qxwk24thw8`, `wk9n5bgqwq`, `wzwekq8nh2`, `yg9kafexrw`, `zv2a26bzbe` | 0 · — | 17 |
| library-block | 30 | 8 · `3bwccvqje9`, `aw5m493vtr`, `g8xh7jm33z`, `gx36d3sre9`, `hn696gkbcc`, `j52s7sr73r`, `stayz7tm4a`, `zbq2cgqygw` | 0 · — | 22 |
| vccs | 5 | 2 · `p3af2sg23j`, `yb27wfgqkz` | 0 · — | 3 |
| multi-winding | 2 | 1 · `4vdb4hbfe3` | 0 · — | 1 |

Compared on exactly the T239 probe IDs (the 21 unbound library devices are the implicit part of its device cohort).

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
| core-flow | candidate 2: attachment placement no_legal_slot; candidate 3: attachment placement no_legal_slot | 1 | `5jvc96bjrx` |
| core-flow | candidate 2: attachment placement no_safe_reservation (search_exhausted); candidate 3: attachment placement no_safe_reservation (search_exhausted) | 1 | `k234gfaas6` |
| core-flow | candidate 2: attachment placement no_supported_active_attachment_plan; candidate 3: attachment placement no_supported_active_attachment_plan | 6 | `6n2s63bxv4`, `6r2q6deeq9`, `7qezt94gkg`, `ean7z7acmp`, `kjs4xgzkba`, `yn2pjbpeby` |
| native-apply-and-verify | Electrical equivalence · original graph ready, edited graph uncheckable | 2 | `g47e465db5`, `wz9txzf2qf` |
| native-apply-and-verify | Electrical equivalence · original graph uncheckable, edited graph uncheckable · Circuit exceeds the comparison size limit | 1 | `dz689bvy2n` |
| native-apply-and-verify | Electrical equivalence · original graph uncheckable, edited graph uncheckable · Instance G1 requires two selected control Nets | 1 | `mfeab85zqw` |
| native-apply-and-verify | Electrical equivalence · original graph uncheckable, edited graph uncheckable · Parameterized hierarchy needs manual comparison | 16 | `4g3ypqwt4d`, `5yj2bfc5gy`, `7g627z3ahz`, `9cjefm8cgm`, `cyn62hccxx`, `fp92gscg3m`, `fteqwehmtf`, `j528438392`, `jkw9pk932h`, `ptbzg5vr6a`, `t6b97vkyjv`, `vfs7xjtcn3`, `wjgycctqc2`, `wx6egngfgf`, `y3ez763xm8`, `y6tj635phz` |
| native-apply-and-verify | Electrical equivalence · original graph uncheckable, edited graph uncheckable · a connected net has an unexportable name | 4 | `3mbz43ms7c`, `8vm5s26vq3`, `bcmat889t9`, `v4s2nhgpw3` |
| native-apply-and-verify | Electrical equivalence · original graph uncheckable, edited graph uncheckable · a required pin is disconnected | 12 | `3pdxhn7cd8`, `7wffppqsd7`, `bxafand9vg`, `chy424wh5v`, `efk5q9tv3a`, `gbvzf4h3fj`, `mk48adpv2c`, `nmcsrad5qg`, `pskqwzjj2t`, `qj62dz4qvm`, `rmhkjz7h8z`, `vg7qkzmk3t` |
| native-apply-and-verify | Electrical equivalence · original graph uncheckable, edited graph uncheckable · a switch phase label cannot name a netlist node | 2 | `7c8zm2gr7e`, `ah6ah47v7d` |
| native-apply-and-verify | Electrical equivalence · original graph uncheckable, edited graph uncheckable · comparator model missing | 1 | `caafz7vv6j` |
| native-apply-and-verify | Electrical equivalence · original graph uncheckable, edited graph uncheckable · two formal terminals share one logical net | 4 | `7bd03708-9ca2-4ebf-ae56-c021b86d619f`, `eh2gd4b5he`, `hxtd3j2d3f`, `tqgt3mcfbs` |
| native-apply-and-verify | ["Route n2s-route-c4b87a54d88d17b0e7 touches pin import-d9168bbf36e2edbf.P of another Net","Routes n2s-route-1d7816944bf8ea4042/n2s-route-c4b87a54d88d17b0e7 of different Nets touch"] | 1 | `wsgc5ae43p` |
| native-apply-and-verify | ["Route route-12d4cd788b040ad8 touches pin C1.1 of another Net","Route route-12d4cd788b040ad8 touches pin R5.2 of another Net","Route route-12d4cd788b040ad8 crosses Instance C1","Route route-12d4cd788b040ad8 crosses Instance R5","Route route-12d4cd788b040ad8 crosses Instance R5","Routes n2s-route-1193128cf45ce40e6d/route-12d4cd788b040ad8 of different Nets overlap"] | 1 | `faf6sbq7bc` |
| native-apply-and-verify | ["Route route-5f3c969011d5351b touches pin M4.D of another Net","Route route-5f3c969011d5351b crosses Instance M4","Routes n2s-route-2eb999348dcc1b6676/route-5f3c969011d5351b of different Nets overlap"] | 1 | `g37crxfgf7` |
| native-apply-and-verify | ["Route route-d7cfc7a4f00654c2 touches pin C1.1 of another Net","Route route-d7cfc7a4f00654c2 touches pin R5.2 of another Net","Route route-d7cfc7a4f00654c2 crosses Instance C1","Route route-d7cfc7a4f00654c2 crosses Instance R2","Route route-d7cfc7a4f00654c2 crosses Instance R5","Route route-d7cfc7a4f00654c2 crosses Instance R5","Routes n2s-route-1193128cf45ce40e6d/route-d7cfc7a4f00654c2 of different Nets overlap"] | 1 | `xtqkr89xy3` |
| native-plan | No visible device contact for split net label: net-power-gnd1 | 1 | `jgpyrcegvt` |
| native-plan | No visible device contact for split net label: net-power-gnd2 | 1 | `b49gjz5wem` |
| native-plan | No visible device contact for split net label: net-power-gnd5 | 1 | `mbpnznx3p5` |
| native-plan | No visible device contact for split net label: process-net-afb9b2ba75268cd8 | 1 | `yjnmyn657x` |
| native-plan | Separate Base Nets require a Logical Net name | 1 | `yje2n6eva2` |
| profile-compile | Heterogeneous resistor geometries require separate engine symbol types | 1 | `4as9q55bq4` |
| profile-compile | No staged device contact for connected Cell Pin P3 on net net-cell-pin-p3 | 1 | `55g7v28588` |
| profile-compile | No staged device contact for connected power marker VDD1 on net net-split-1bb2e173dbe66feb | 1 | `nhanqgt56v` |
| profile-compile | Off-grid artwork contacts need an explicit landing adapter | 1 | `2rmm2vb45f` |
| profile-compile | Unsupported native instance binding: X1 | 1 | `j67zaehvjp` |
| profile-compile | Unsupported native instance binding: X6 | 2 | `nfa75tcbqf`, `nwarxxcwp7` |

### Visual sample

The nine directories in `tmp/t243-visual/` contain 27 verified SVGs. Each includes the human drawing, Algorithm A and the newly complete Algorithm B layout. Each B file matches its published round 4 output.

| Coverage | Gallery IDs |
| --- | --- |
| Simple, closed and mixed switches | `386ggqhz53`, `4wce8zcf6c`, `886ww2h9yh` |
| Three-contact switch and inverter | `fxpjxwtwgq` |
| Explicit subcircuit call | `683wwkngmd` |
| Adder and buffers | `3bwccvqje9` |
| VCCS | `p3af2sg23j`, `yb27wfgqkz` |
| T-coil | `4vdb4hbfe3` |

## Deviations and open questions

The comparison uses the staged `a82dbe48` baseline and the requested round 4 output directory. An interim run exposed the split-`Vin` case and was stopped. The reported full run started from an empty directory after that correction. The launcher and worker tests needed loopback and process-inspection permissions. The full suite used the repository's lane 2 test database. Adaptive search still varies on `4fb59zv76m`.
