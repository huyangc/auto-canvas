# T243 report — round 2

## Summary

Algorithm B now refuses a connected Cell Pin whose only device connection is an undrawn voltage-control reference. The refusal identifies the Cell Pin and Base Net before placement starts. The vendor checker requires a checksummed local-change ledger whenever a file has a local override.

The 661-case run produced 465 complete layouts, four editable drafts and 192 refusals. Every round 1 completion completed again. All 820 published files from the baseline-complete cases matched byte for byte.

## Steps

| Step | Status | Notes |
| --- | --- | --- |
| 1. Vendor integrity | Done | Validated the ledger requirement in the shared manifest reader. The current ledger and its six recorded engine overrides pass. |
| 2. Engine family | Done in round 1 | The private Y card, recognition, placement and routing are unchanged in round 2. |
| 3. Footprint geometry | Done in round 1 | The staged definitions still use the native visible contacts and view box. |
| 4. Bridge and native return | Done | Profile compilation checks formal signal and supply Cell Pins against staged contacts and source connectivity. The VCCS card still has two contacts. |
| 5. Tests | Done | Added SPICE imports with a resistor load, both polarities of control reference, a supply Cell Pin and an unused formal input. Covered two connected Cell Pins with no device contact and both missing-ledger cases. |
| 6. Gallery | Done | Compared all 661 IDs in `tmp/t243-after-r2` with both earlier runs. Zero status regressions. |
| 7. Visual sample | Done in round 1 | Verified all nine human/A/B SVG triplets in `tmp/t243-visual`. Each B SVG matches the current published bytes. |

## Review findings addressed

1. **P2, connected Cell Pin skipped.** An imported `G1 out 0 vin 0 2m` with `R1 out 0 1k` reproduced the old complete result. The native plan omitted the input Cell Pin. The bridge now reads both Base Net IDs from each voltage-control reference and requires a drawn device contact for any formal port on either net. It also detects a multi-terminal formal net whose connections were omitted from the cards. Staged MOS bulk and op-amp supply connections retain their existing handling. A truly unused formal input still passes. The public editable-layout entry point refused the signal and supply reproductions before publishing either artifact and completed the unused-input case with both control references preserved.
2. **P3, unchecked vendor override without a ledger.** A file record with `local` now requires the manifest's `localChangesSha256`. The existing file check uses that checksum for `LOCAL_CHANGES.md`. The tests cover a valid ledger, task-labelled sync conflicts, an absent checksum and an absent ledger file despite a declared checksum.

## Acceptance results

```text
pnpm engines:vendor:check
  exit 0 · 594 files, 6 recorded local changes
pnpm vitest run packages/netlist2schematic-bridge scripts
  exit 0 · 38 files, 364 tests passed
AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python" pnpm vitest run --config vitest.config.ts --mode slow --project slow --maxWorkers=1 packages/netlist2schematic-bridge
  exit 0 · 2 files, 23 tests passed in 59.40 seconds
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck
  exit 0 · format clean, 74 documents checked, lint 0 errors, both knip passes and TypeScript completed
AUTO_CANVAS_TEST_DATABASE_URL=postgresql:///auto_canvas_test_2 pnpm test:local
  exit 0 · 933 files passed, 2 skipped. 10,667 tests passed, 7 skipped
(cd engines/netlist2schematic && TMPDIR=/private/tmp ../../tmp/n2s-venv/bin/python -B -m unittest tests.test_netlist tests.test_circuit_structures tests.test_layout_evidence tests.test_layered)
  exit 0 · 80 tests passed
export AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python"
gallery=(--input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json)
pnpm n2s:corpus --result-policy editable --layout-budget adaptive "${gallery[@]}" --out-dir tmp/t243-after-r2
  exit 0 · processed 661, skipped 0 in 777.13 seconds
python3 tmp/t243-r2-compare.py
  exit 0 · both comparisons verified 661 matching IDs. Zero baseline regressions or baseline-complete byte differences. All nine visual triplets verified.
python3 tmp/t243-r2-classes.py
  exit 0 · all 123 target-class results, per-ID later blockers and matched T239 probe yields agree with round 1
```

The launcher tests require loopback sockets and the slow process-cleanup test reads the process table. Both passed with those permissions. An earlier slow run overlapped the full local suite and its short-budget 25-Cell test returned a draft. The final slow run started after the full local suite finished and passed with its original budgets and assertions.

## Investigation results

- Replaying all 661 round 1 snapshots against the final compiler produced the same 620 profiles and the same 41 profile refusals. For the separate SPICE regression cases, the compiler from `299575f0` accepted both hostless control inputs. The updated compiler refused both and produced an identical profile for the unused input.
- The canonical engine reader supplies components and net memberships to both placement and routing. Level discovery needs all footprint nets. A footprint creates no transistor conduction edge and carries no transistor, amplifier or passive-chain role. The recognition and layout-evidence indexes need its visible pins to identify loads and branches. The engine regression places a footprint tap between two resistors and verifies that the recognizer doesn't join them into a series chain.
- Structured and layered placement read the footprint terminals. Packing specializations keep their existing applicability tests. The general placement candidate and router can consume arbitrary registered geometry. Export reads each component's actual node map, transformed pin position, direction and escape. Native plan construction already accepts the per-component pin map for expected pins, escapes and route contacts. Those mechanisms required no changes.
- The Y card uses positional pin tokens so whitespace and punctuation in a native pin name cannot change the private netlist syntax. It carries the SHA-256 footprint ID and ordered pin/net pairs. VCCS control nets are separate from these pairs. Apply compares the original and edited instance netlist, checks Project and Cell electrical graphs, and verifies reopened native contacts. The slow test also checks both original control net IDs and the membership of every input net in the reopened Project.
- The notebook packager selects Python runtime paths from the manifest's existing file list. Each changed runtime module already belongs to that list.

### Gallery comparison

| Result | Baseline | Round 1 | Round 2 | Change from baseline |
| --- | ---: | ---: | ---: | ---: |
| Complete | 410 | 465 | 465 | +55 |
| Editable draft | 2 | 3 | 4 | +2 |
| Refused | 249 | 193 | 192 | −57 |

All 410 baseline completions retained identical project and SVG bytes. Both baseline drafts also retained their project and SVG bytes and remaining join counts. **Round 1 completions newly refused by the Cell Pin fix — none.** All 465 completed again.

One status changed since round 1. Outside the five target classes, `4fb59zv76m` published a verified editable draft with 28 joins remaining. With identical input profiles, round 1 selected candidate 2 and failed native electrical verification. Round 2 exhausted the shared recovery budget and published candidate 3’s verified draft.

Among the 468 drawings published in round 1, the binary comparison found differences for two drawings, both first published in T243. The adaptive search again completed `m7jcwrpkex`, with wirelength 5,986 and eight crossings (previously 6,530 and nine). The switch draft `8pvqfhsxqr` has 26 remaining joins, up from 23. The other 466 pairs matched byte for byte. All 192 continuing refusals retained their round 1 diagnostic.

The class table covers the 123 drawings whose first baseline refusal was one of the five target interfaces. A drawing with several affected devices is counted once, under its first former blocker. The other 538 drawings include the additional draft `4fb59zv76m`.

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

The bridge refuses the affected profile before invoking the engine. No new VCCS pin or native placement rule is needed. The full gallery uses the staged baseline from `a82dbe48` and the accepted round 1 output. The final run started with an empty output directory after an exploratory run was interrupted.
