# T247 report — round 2

## Summary

Algorithm B preserves the authored local VDD label while grouping generated claims with the matching formal supply Pin. The planner, native verifier and browser verifier accept an ownerless split supply piece when its only terminals have hidden bindings and it has no drawn conductor. A surviving visible label on a ground marker can name its piece through layout and reopen.

All 475 baseline completions still complete. The fixes recover 17 VDD drawings and 10 split-label drawings. Adaptive search publishes one additional editable draft.

## Steps

| Step                            | Status | Evidence                                                                                                                                              |
| ------------------------------- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Investigate VDD identity     | Done   | Replayed the two original VDD examples and the eight additional cases using their baseline engine geometry.                                           |
| 2. Preserve formal VDD identity | Done   | The authored-local and claim-free fixtures each reopen with one global VDD containing the formal Pin and the scattered markers.                       |
| 3. Resolve split-label hosts    | Done   | Regressions cover reuse of a marker label, a bound body on a separate ground Base Net, and refusal when a visible conductor lacks an owner.           |
| 4. Compare the full gallery     | Done   | Compared all 661 fresh results and published bytes with the baseline, cross-applied all six named variance cases and rendered six visual comparisons. |

## Review findings addressed

1. **P2, formal VDD with an authored local label.** Claim generation uses the scope of the matching formal Pin on a supply symbol or power label. The fixture adds a local VDD label on the voltage source. It previously failed with `NATIVE_ELECTRICAL_EQUIVALENCE_FAILED`. Reopen now preserves the authored claim’s scope and anchor, and both fragments resolve to one global VDD.
2. **P2, bound hidden-only ground.** Planning and verification now share `hasOnlyBoundHiddenTerminals`. Verification checks the saved document and project, and still requires a visible owner for any split piece with a route, a junction or a visible terminal. The separate MOS body fixture previously failed with `NATIVE_SUPPLY_CONNECTION_OPEN`. It now verifies with zero physical components, zero naming owners and the original body binding. The existing visible-conductor rejection test still raises the same error. Validation of existing labels and electrical equivalence also remains active.
3. **P3, duplicate marker label.** The planner checks for a visible, matching name claim on a label anchored to a surviving marker or port on the same Base Net before selecting a fallback host. The standalone ground fixture saved two labels before the fix. It now reopens with exactly the authored label and its global claim. A declaration-only marker still receives a visible label.

## Acceptance results

Commands ran from the task worktree. Engine commands used the staged Python interpreter. The local test suite used the repository’s second disposable PostgreSQL lane.

```text
pnpm engines:vendor:check → 0. 594 files checked, 46 recorded local changes.
pnpm vitest run packages/netlist2schematic-bridge scripts → 0. 41 files, 411 tests passed.
AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python" pnpm vitest run --config vitest.config.ts --mode slow --project slow --maxWorkers=1 packages/netlist2schematic-bridge → 0. Both files passed, 25 tests.
pnpm engines:n2s:test → 0. 2,718 engine tests with the two recorded failures/errors. All 21 Python bridge tests passed.
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck → 0. Formatting passed, 74 documents checked, lint reported 0 errors, both Knip passes and typecheck completed.
AUTO_CANVAS_TEST_DATABASE_URL=postgresql:///auto_canvas_test_2 pnpm test:local → 0. 936 files passed, 2 skipped. 10,714 tests passed, 7 skipped.
export AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python"
gallery=(--input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json)
pnpm n2s:corpus --result-policy editable --layout-budget adaptive "${gallery[@]}" --out-dir tmp/t247-after-r2 → 0. Processed 661, skipped 0 in 815.73 seconds.
```

The slow suite confirmed that label-only split `0` still refuses. The split VEE fixture retained two Base Nets and refused with `Distinct native nets cannot share a layout alias`.

## Investigation results

### Baseline VDD identity

Both source drawings had one VDD Logical Net named by `terminal-vdd1` on the supply symbol `VDD1`, with zero name claims. The resolver reported `local` for the claim-free group but joined the formal Pin to names in global scope. Each baseline native transaction left the Pin on one group and created a second group named VDD. Both groups reported local scope.

| Drawing      | Source Base Net        | Formal group after baseline apply                    | Additional group after baseline apply                                                | Spectre result                                         |
| ------------ | ---------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------ |
| `3kdhdapd4a` | `net-cell-pin-vdd1`    | `net-47acc2c71e0d03a9`, owned by the same formal Pin | `net-34717d66c76ecc46`, five Base Nets with five generated local power-marker claims | `DIALECT_NAME_COLLISION` and `PORT_NET_NAME_COLLISION` |
| `6c8e267vzp` | `net-0ddcd6d91a61482b` | `net-0ddcd6d91a61482b`, owned by the same formal Pin | `net-8cffbf9be2ce76df`, two Base Nets with two generated local power-marker claims   | `DIALECT_NAME_COLLISION`                               |

The export diagnostic in both cases was `local Net VDD and local Net VDD encode to VDD for spectre`. The source graphs were ready and both baseline result graphs were uncheckable. The complete group names, scopes, formal owners, marker IDs and diagnostics for all ten replays are in `tmp/t247-investigation/baseline-replay.json`.

The round-2 replays in `tmp/t247-investigation/r2-branch-replay.json` confirm that both transactions yield one global VDD owned by the formal Pin and the generated markers. The group has six Base Nets for `3kdhdapd4a` and three for `6c8e267vzp`. The latter publishes. The former reaches the MOS body binding check, which detects a change from `net-cell-pin-vdd1` to `net-47acc2c71e0d03a9`.

Seven of the eight additional drawings had the same baseline collision.

| Drawings                                               | Result on the baseline wire plan with the corrected scope                                                                                |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `4qk6efgw4z`, `59gjj8gczh`, `9r4prxnen5`, `wz9txzf2qf` | Complete. The formal supply name resolves once.                                                                                          |
| `qv83v5afdg`, `4fb59zv76m`                             | The collision clears. The transaction changes the Base Net ID of M1's body binding and native verification refuses it.                   |
| `g47e465db5`                                           | Both graphs become ready but differ. For example, the distinct source nodes of M2_13.G and M2_14.G both land on VB3.                     |
| `zsgcm4w69n`                                           | A different baseline cause. VDD already resolves once. Spectre reports `GROUND_NAME_MISMATCH` because the ground marker is on local Vin. |

### Split-label hosts

The baseline's first missing host in all 19 drawings was on logical ground. Every one now passes that step on its baseline wire plan.

| Case                                                             | Drawings                                                                                                                                   | Outcome                                                                                                                                                                                                                                                                    |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| (a) Placed ground marker already owns the name                   | `64fy6zcx24`, `6hnztg5nty`, `e6dgpfyw4h`, `gn3g4kzvjv`, `hrn83wyyde`, `hzjdh4d9kn`, `pe5b3st6he`, `rdszbstcny`, `xtmvvp3efx`, `zevf5z56bn` | Complete. The marker counts on its own Base Net. The piece in `gn3g4kzvjv` also carries a hidden NMOS body.                                                                                                                                                                |
| (a) Same marker owner, source graph uncheckable                  | `b49gjz5wem`, `mbpnznx3p5`, `jgpyrcegvt`, `wyq4sp8ycf`                                                                                     | The first two require manual comparison of parameterized hierarchy. The latter two have open required pins C2.2 and M1.S respectively. The piece in `wyq4sp8ycf` also carries a hidden NMOS body.                                                                          |
| (b) Only bound substrate terminals                               | `b23bz45g2q`, `dxeky39qvp`, `w3sn8wh2jn`, `yjnmyn657x`                                                                                     | The hidden property bindings survive. The visible-supply check rejects the pre-existing process net label with `NATIVE_SUPPLY_LABEL_UNBOUND`. It has no drawn endpoint on that piece. The first drawing uses resistor B terminals and the other three use NPN S terminals. |
| (b) Only bound NPN substrate terminals, source graph uncheckable | `3ze5gasahn`                                                                                                                               | The electrical comparison refuses parameterized hierarchy.                                                                                                                                                                                                                 |
| (c) No proven binding or visible host                            | None of the 19                                                                                                                             | A regression fixture with an unbound hidden body still produces `No visible device contact for split net label: separate-body`.                                                                                                                                            |

The formal VDD fixture fails electrical equivalence on the baseline implementation. The placed-marker and bound hidden-body fixtures both fail with the old split-label refusal. The successful fixtures exercise plan construction, native apply, electrical comparison and project reopen. The marker fixture also covers adding a bound Net Label when the existing source claim belongs to a declaration.

### Gallery comparison

| Run                    | Complete | Editable draft | Refused |
| ---------------------- | -------: | -------------: | ------: |
| Baseline at `5b0903d9` |      475 |              3 |     183 |
| Round 2                |      502 |              4 |     155 |

All 475 baseline completions remained complete, and all three baseline drafts remained drafts. Replaying their 478 baseline engine wire plans through the round-2 planner and verifier reproduced the same statuses. The 28 status changes in the fresh gallery run were as follows.

| Change and reason                                                                                                | Count | Drawings                                                                                                                                                                             |
| ---------------------------------------------------------------------------------------------------------------- | ----: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Refused → complete. Generated claims join the matching formal VDD Pin.                                           |    13 | `3ve59qnecc`, `3zwtdefs7v`, `465ye6znxc`, `57zs7ayept`, `6c8e267vzp`, `am2bbdtcq2`, `b5dqwtrbn3`, `bsvsx7bmns`, `dc4m5429tm`, `dmwa7gqwqr`, `ezm5g6bhyy`, `r462vjaatg`, `xnjc69vr35` |
| Refused → complete. Four additional VDD drawings had the same scope mismatch.                                    |     4 | `4qk6efgw4z`, `59gjj8gczh`, `9r4prxnen5`, `wz9txzf2qf`                                                                                                                               |
| Refused → complete. A surviving ground marker names the separate conductor.                                      |    10 | `64fy6zcx24`, `6hnztg5nty`, `e6dgpfyw4h`, `gn3g4kzvjv`, `hrn83wyyde`, `hzjdh4d9kn`, `pe5b3st6he`, `rdszbstcny`, `xtmvvp3efx`, `zevf5z56bn`                                           |
| Refused → editable draft. Both versions accept the new adaptive geometry as a draft and refuse the old geometry. |     1 | `4fb59zv76m`                                                                                                                                                                         |

Of the original groups, 13 of 17 VDD drawings and 10 of 19 split-label drawings recovered. Four further VDD examples completed. Spectre analysis of all 17 recovered VDD completions found exactly one VDD per cell with all generated markers in its formal global group. The new draft also exported one VDD. The test measured topology after save and reopen.

**Published files.** Of the 475 baseline completions, 277 had byte-identical project JSON and SVG. 196 had identical SVGs and only generated power-marker scopes changed in JSON. Comparing each changed field against the saved Logical Net confirmed a matching formal supply Pin in all 494 cases. Two drawings had geometry differences, cross-applied below. The scope-only changes are listed by drawing and number of claims.

- **1 generated claim per drawing** — `39ebc24y23`, `3ykthcctg8`, `5szk39hcj3`, `f25nrv6w75`, `f7r5apxvfx`, `jqzavktq25`, `k62rb9a48j`, `mx4xm4j2s6`, `n4byvdcnar`, `p8mmb4c8xa`, `sahr77a4gy`, `sf6e58mmjb`, `sj9frbn3gk`, `vgk5a82dfc`, `vrenfp5n3w`.
- **2 generated claims per drawing** — `296p9s5vn2`, `29hn4q6qbk`, `2b6xxwhh59`, `2fth4gkqvw`, `2gyc7hhwm4`, `2jhdk32et5`, `2mh5d5sxhh`, `32cqnnqeve`, `3n26zc52rs`, `43fnp4b7tw`, `448wnt8mnz`, `59qxym4d4f`, `5sjds93cfr`, `6acrn4nr4v`, `6kdqknzyj2`, `6n39a2gvtc`, `6qd8k68e2t`, `6vz3msbhvt`, `6ztdex4gtw`, `772tp475gb`, `7me953ys54`, `7qbprrj7bn`, `9db5aza768`, `9ggfasx38f`, `9rb2z7hx4g`, `9sc926amjy`, `a2nn9n6pbn`, `ag6jww5e97`, `b7v4fcpcfw`, `bbkez6s3yw`, `bfb98pk8sw`, `bmj86csj5d`, `bv9zwmd835`, `bxw2egnpy9`, `c36e9ch2ga`, `c3qbntbj56`, `c4wadenyxp`, `c5tctbsh33`, `c84038b6-33e4-41ac-b79d-1daeaf463770`, `c9bv7j22xb`, `cj42w4vca2`, `d2bpftaqyq`, `de47b9g8hy`, `dpc8h45vg7`, `dtdv69ap92`, `e54zftxzdz`, `eaejh7b8m2`, `ecw4mse7vb`, `efx8jakksk`, `ejc9wxtx44`, `ftzsrk2wva`, `fy4qb94fzy`, `g4ebjfcbh4`, `g9gb6dwm5s`, `gbnajv8sxj`, `gcerz9tc8w`, `gdkneq9f89`, `gfym3hxbpn`, `ggt3nqdx7s`, `h92rpj3dfx`, `hcxjndfa8e`, `j8ap3bv7d6`, `jm6dbdp6sp`, `jvkws955tv`, `jxsdnr86f8`, `jzq4wvkwmf`, `kdnfpy92ye`, `khs3q7v24y`, `kmpa4qk7k9`, `ktg862q7q9`, `m9knq7tpsz`, `mp4nfnmhtm`, `n2axrdxmxn`, `na9jb2wd59`, `nj7zffxnvv`, `nn868dmpgz`, `pazc8qrrzy`, `pd8crnm97d`, `pedvpd4bzk`, `pg3b63qwfy`, `q8hfdfgdz2`, `qdadm49css`, `qexp89pweb`, `qmcytns39z`, `qswem98h8m`, `r95m4tfbv4`, `rryf923yjz`, `rs899e7wd6`, `s5zkfkqdsh`, `seenreyfeb`, `sgckm5c977`, `sqz58xzcer`, `stayz7tm4a`, `t3r2dvffgc`, `ted9j68az2`, `tjatf7fjdr`, `v6n3syspp3`, `va2326fmq3`, `vhg3q4gax7`, `vkafsqxh8n`, `vkkn3nhe76`, `vm3j94vcd9`, `w28k7kbn7f`, `wxe2jap3xa`, `x4s7rhndf5`, `x7evbngj49`, `xhrcqk9gws`, `xy58cpp5m8`, `yryphmw2f2`, `zqcksjfxg2`.
- **3 generated claims per drawing** — `2adejzy693`, `3cr8ap2k4c`, `3q9w9yjp4w`, `4vtqat76zf`, `54a79nkqef`, `78f2kqva2z`, `7aevq3rx4z`, `7d93gjqbw8`, `7wj4a56a3b`, `8prnjcqxqn`, `9bkznd2j3q`, `9nrfdtqnta`, `aqfb9kjcfj`, `avtwmf4nh6`, `ecyqst76jd`, `fcm237dfta`, `ftrjkg4566`, `fwrdbcwvmd`, `gh3gcb5h3a`, `hdag4x8jrw`, `jjm94e9cp8`, `jpvqnpxe42`, `jqmnb9sn4s`, `kcenscf4hr`, `mhm4dmbnb5`, `nqmdjx54je`, `p2whdap25e`, `ppzgs289t8`, `ray97q5c2j`, `sgtt4psa7z`, `sk29mm2ky6`, `t4j5wwx5x4`, `thvk3esjhs`, `v9c7fgk7rm`, `varchfngzy`, `vnza7y8xzt`, `wkcb83t9pg`, `x8wctv9v73`, `z9mewmgkst`.
- **4 generated claims per drawing** — `2bqpr5kx5c`, `3m82hv6t7a`, `5nrdf75rpd`, `6qg2h7weje`, `aghg8rnzch`, `btp7aaeaft`, `d7zhk9xjnn`, `den8hdwcyr`, `e77nshjvzt`, `etswaaj69w`, `gaa8pa8vfh`, `m3ek9hty4p`, `ph4skdh9v4`, `px5yta2b98`, `q44rkdkb5b`, `qf5f4t5p8q`, `qrwge9ead7`, `sbfkkj67cm`, `vcgtzej894`, `wqpaqw7b27`, `x5jaqe94t7`, `xaw3gv664c`, `yq737j7m6k`, `zk9vmd4pkx`, `zp3r9haqg7`.
- **6 generated claims per drawing** — `2effzpvkdq`, `2qfxanstqy`, `ah64ejacsg`, `b5a651f0-5275-421e-acf5-2a63dfd8c9d8`, `e8mjvj9x64`, `m555cn422h`, `westxcef83`.

**Cross-apply.** Both implementations built and applied both engine wire plans for each drawing below. The fingerprints are SHA-256 prefixes over the component, route and power arrays.

| Drawing      | Baseline / round-2 geometry     | Result                                                                                                                                                                                                                |
| ------------ | ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `p7mrh78gjj` | `23a4017d0fae` / `0de3272c70b3` | Both versions complete both geometries and reproduce each geometry’s SVG. For a fixed geometry, only generated marker scope differs.                                                                                  |
| `m7jcwrpkex` | `a275d98dd54a` / `b64acc96c2b3` | Both versions reproduce the exact JSON and SVG for either geometry.                                                                                                                                                   |
| `7aevq3rx4z` | `331183359bd0` / same           | Both complete. Only generated marker scope differs.                                                                                                                                                                   |
| `4fb59zv76m` | `c3e047c607e9` / `510bde541f38` | Both refuse the old geometry. Baseline reports failed equivalence and round 2 detects the changed M1.B binding. Both save the new geometry as a draft with identical SVG and only generated marker scope differences. |
| `8pvqfhsxqr` | `f31fbd46bd84` / same           | Both return the same draft, with byte-identical JSON and SVG.                                                                                                                                                         |
| `ray97q5c2j` | `18da4425c95d` / same           | Both complete. Only generated marker scope differs.                                                                                                                                                                   |

Detailed evidence is in `tmp/t247-investigation/` under `r2-gallery-comparison.txt`, `r2-file-deltas.json`, `r2-scope-owners.txt`, `r2-cross-apply.txt`, `r2-exported-rails.txt` and `r2-baseline-wire-replay.txt`.

### Visual evidence

The six comparison sheets in `tmp/t247-visuals/index.html` use the round-2 published SVGs. Each sheet’s three embedded SVGs were checked against the source files. The VDD examples are `3ve59qnecc`, `465ye6znxc` and `6c8e267vzp`. Their middle panels render the rejected baseline native transaction and their final panels retain separate supply symbols. The split-label examples are `64fy6zcx24`, `6hnztg5nty` and `gn3g4kzvjv`. Their middle panels show the engine preview because the baseline refused before it could build a native plan.

## Deviations and open questions

Round 2 uses the new gallery directory specified in the review. The remaining original VDD refusals concern changed MOS body Base Net IDs in `3kdhdapd4a`, `5etmybq44s` and `tk5krsz2df`, and a route crossing GND2 in `4sgvvq6dnc`. Among the 19 split-label cases, five source graphs are uncheckable and four pre-existing labels lack a drawn endpoint. Their individual causes are listed above.
