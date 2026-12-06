# T243 report — round 1

## Summary

Of 661 gallery drawings, Algorithm B completed 465, up from 410. One additional drawing became an editable draft. All 820 published files from the 410 baseline completions matched byte for byte.

Algorithm B can stage the drawn contacts of switches, explicit subcircuit calls, unbound library blocks, two-terminal VCCS and multi-winding inductors. A footprint ID identifies the native symbol, its ordered visible pin names, coordinates, directions and view box. The engine routes its private pin tokens, and the bridge maps the returned contacts to native endpoints before apply.

## Steps

| Step | Status | Notes |
| --- | --- | --- |
| 1. Vendor integrity | Done | Preserved the upstream normalized hashes and blob IDs. Added six task-labelled local hashes and a checksum for the local-change ledger. A sync reports recorded files as conflicts, including when the file has been removed or restored to upstream bytes. |
| 2. Engine family | Done | Added a private Y layout card, with one footprint ID and ordered pin/net pairs. Distinct pins can share a net. Two-contact devices use the passive attachment rule. Other footprints attach to their first non-power net, or their first pin if all are power. |
| 3. Geometry | Done | The bridge stages native artwork and computes pin and bounding-box transforms for the four orthogonal rotations. Mixed symbol IDs and differing geometry of one symbol have separate definitions. |
| 4. Bridge and native return | Done | Reused the existing native pin map for exact endpoint names. VCCS contributes its two visible contacts. Its control reference, parameters and binding remain on the native instance. |
| 5. Tests | Done | Covered two-, three- and four-contact switches, all three explicit subcircuit binding kinds, an inverter, VCCS, T-coil, transformer, mixed geometry and rejection boundaries. The slow test saves and reopens a verified drawing with a three-pin adder and VCCS. |
| 6. Gallery | Done | Compared the same 661 IDs. Replayed profile compilation to assign each newly supported drawing to its first former blocker. |
| 7. Visual sample | Done | Rendered and verified nine human/A/B SVG triplets spanning all five device classes. |

## Review findings addressed

Round 1. No prior review file was present.

## Acceptance results

Baseline sources were extracted with `git archive a82dbe48` and built separately with the existing dependencies. The fresh baseline ran the same corpus CLI, input bytes, interpreter and editable/adaptive settings as the final run. The output directories are `tmp/t243-baseline` and `tmp/t243-after`. The corpus uses three workers, 2,000 iterations and a 300-second per-drawing budget.

```text
pnpm engines:vendor:check
  exit 0 · 594 checked files at e19aad88dd342afddd5ed95529fadfbb92878389, 6 recorded local changes
pnpm vitest run packages/netlist2schematic-bridge scripts
  exit 0 · 38 files, 359 tests passed
AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python" pnpm vitest run --config vitest.config.ts --mode slow --project slow --maxWorkers=1 packages/netlist2schematic-bridge
  exit 0 · 2 files, 23 tests passed, 60.16 seconds
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck
  exit 0 · format clean, 74 documents checked, lint 0 errors, both knip passes and TypeScript completed
AUTO_CANVAS_TEST_DATABASE_URL=postgresql:///auto_canvas_test_2 pnpm test:local
  exit 0 · 933 files passed, 2 skipped. 10,662 tests passed, 7 skipped
(cd engines/netlist2schematic && TMPDIR=/private/tmp ../../tmp/n2s-venv/bin/python -B -m unittest tests.test_netlist tests.test_circuit_structures tests.test_layout_evidence tests.test_layered)
  exit 0 · 80 tests passed
export AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python"
gallery=(--input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json)
pnpm n2s:corpus --result-policy editable --layout-budget adaptive "${gallery[@]}" --out-dir tmp/t243-after
  exit 0 · Processed 661, skipped 0 in 798.24 seconds
Baseline corpus at a82dbe48
  exit 0 · Processed 661, skipped 0 in 355.05 seconds
python3 tmp/t243-compare.py
  exit 0 · 661 matching IDs, zero outcome regressions, 820 baseline-complete files checked, zero byte differences
```

The bridge/scripts suite needed built workspace dependencies and localhost access. The slow suite's cancellation check reads the process table. The final engine's first slow run missed the expected completion in the 25-cell RC budget test while the full suite was running. The complete slow suite passed on retry after the full suite finished. The Python reader tests use the physical temporary directory on macOS so source-location comparisons agree with resolved paths. No assertions or budgets were relaxed.

## Investigation results

- The canonical engine reader supplies components and net memberships to both placement and routing. Level discovery needs all footprint nets. A footprint creates no transistor conduction edge and carries no transistor, amplifier or passive-chain role. The recognition and layout-evidence indexes need its visible pins to identify loads and branches. The engine regression places a footprint tap between two resistors and verifies that the recognizer doesn't join them into a series chain.
- Structured and layered placement read the footprint terminals. Packing specializations keep their existing applicability tests. The general placement candidate and router can consume arbitrary registered geometry. Export reads each component's actual node map, transformed pin position, direction and escape. Native plan construction already accepts the per-component pin map for expected pins, escapes and route contacts. Those mechanisms required no changes.
- The Y card uses positional pin tokens so whitespace and punctuation in a native pin name cannot change the private netlist syntax. It carries the SHA-256 footprint ID and ordered pin/net pairs. VCCS control nets are separate from these pairs. Apply compares the original and edited instance netlist, checks Project and Cell electrical graphs, and verifies reopened native contacts. The slow test also checks both original control net IDs and the membership of every input net in the reopened Project.
- The notebook packager selects Python runtime paths from the manifest's existing file list. Each changed runtime module already belongs to that list.

### Gallery comparison

| Result | Baseline | T243 | Change |
| --- | ---: | ---: | ---: |
| Complete | 410 | 465 | +55 |
| Editable draft | 2 | 3 | +1 |
| Refused | 249 | 193 | −56 |

All 410 baseline-complete IDs remained complete. Direct binary comparisons matched 410 project files and 410 SVGs. Both baseline drafts retained their published project and SVG bytes and their remaining join counts. The newly published switch draft, `8pvqfhsxqr`, has 23 joins remaining.

The class table covers every gallery drawing whose first baseline refusal was one of the five target interfaces (123 IDs). The full gallery includes drawings outside T242’s A-only subset. The other 538 IDs kept the same outcome and diagnostic. A drawing with several affected devices is counted once, under its first former blocker.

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

- Added the two recognition-index changes after checking how passive-chain and load recognition use incidence. An interim corpus run was stopped and preserved under `tmp/t243-interim`. Only the fresh final run is used for the comparison.
- No changes were needed in the Python sidecar, native plan builder or apply verifier. The named op-amp test's old refusal for an explicitly bound, differently named amplifier now checks the new footprint. It still covers the malformed unbound op-amp descriptor refusal.
