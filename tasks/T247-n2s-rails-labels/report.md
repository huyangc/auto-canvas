# T247 report — round 1

## Summary

Algorithm B now writes generated marker and label claims in the scope of the formal supply Pin that owns their name. Separately drawn VDD symbols keep their individual conductors. For a split piece without a staged device pin, the planner can use a marker, port or planned junction on that Base Net. It accepts a piece without a visible owner only when every terminal has a hidden electrical binding.

Gallery completions rose from **475 to 503**. The change recovered 27 refusals, and adaptive search completed one prior draft. All 475 baseline completions still complete.

## Steps

| Step                           | Status | Notes                                                                                                                                                                                                                                    |
| ------------------------------ | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Replay the baseline         | Done   | Replayed the native transactions and marker seating for both examples and all eight additional drawings. Resolved their Logical Nets and ran the Spectre analysis that supplies the electrical graph.                                    |
| 2. Preserve formal identity    | Done   | All three claim-generation sites use the same scope rule. Supply geometry records the resulting scope, including the original scope when no claim was added.                                                                             |
| 3. Resolve split-label hosts   | Done   | Existing device anchors retain their identifiers. The fallback reuses a visible marker's matching claim, anchors a label to an available conductor, or checks every hidden terminal's binding. Other pieces retain the existing refusal. |
| 4. Gallery and visual evidence | Done   | All 661 drawings compared, all 478 previously published wire plans replayed, and six visual comparisons rendered.                                                                                                                        |

## Review findings addressed

Round 1 had no prior review findings.

## Acceptance results

Commands ran from the task worktree. Engine tests used the staged Python interpreter. The full local suite used the repository’s second PostgreSQL test lane.

```text
pnpm engines:vendor:check → 0. OK, 594 files, 46 recorded local changes.
pnpm vitest run packages/netlist2schematic-bridge scripts → 0. 41 files, 408 tests passed.
AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python" pnpm vitest run --config vitest.config.ts --mode slow --project slow --maxWorkers=1 packages/netlist2schematic-bridge → 0. 2 files, 25 tests passed.
pnpm engines:n2s:test → 0. 2,718 engine tests, only the two recorded failures/errors. All 21 bridge Python tests passed.
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck → 0. Formatting passed, 74 Markdown files checked, lint reported 0 errors, both Knip passes and typecheck completed.
AUTO_CANVAS_TEST_DATABASE_URL=postgresql:///auto_canvas_test_2 pnpm test:local → 0. 936 files passed, 2 skipped. 10,711 tests passed, 7 skipped.
export AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python"
gallery=(--input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json)
pnpm n2s:corpus --result-policy editable --layout-budget adaptive "${gallery[@]}" --out-dir tmp/t247-after → 0. Processed 661, skipped 0 in 840.73 seconds.
```

The first focused run encountered a denied loopback listener and missing built editor dependencies. The first slow run encountered a denied `ps` call. The second slow run missed the 25-Cell RC worker deadline during the full suite. The final runs used the built dependencies, local process and socket access, and a separate run of the slow suite. No acceptance assertion was changed.

The slow suite exercised the label-only split `0` refusal. A separate replay of the two-filter fixture with both MID claims renamed to VEE resolved two Base Nets and refused with `Distinct native nets cannot share a layout alias`.

## Investigation results

### Baseline VDD identity

Both source drawings had one VDD Logical Net named by `terminal-vdd1` on the supply symbol `VDD1`, with zero name claims. The resolver reported `local` for the claim-free group but joined the formal Pin to names in global scope. Each baseline native transaction left the Pin on one group and created a second group named VDD. Both groups reported local scope.

| Drawing      | Source Base Net        | Formal group after baseline apply                    | Additional group after baseline apply                                                | Spectre result                                         |
| ------------ | ---------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------ |
| `3kdhdapd4a` | `net-cell-pin-vdd1`    | `net-47acc2c71e0d03a9`, owned by the same formal Pin | `net-34717d66c76ecc46`, five Base Nets with five generated local power-marker claims | `DIALECT_NAME_COLLISION` and `PORT_NET_NAME_COLLISION` |
| `6c8e267vzp` | `net-0ddcd6d91a61482b` | `net-0ddcd6d91a61482b`, owned by the same formal Pin | `net-8cffbf9be2ce76df`, two Base Nets with two generated local power-marker claims   | `DIALECT_NAME_COLLISION`                               |

The export diagnostic in both cases was `local Net VDD and local Net VDD encode to VDD for spectre`. The source graphs were ready and both baseline result graphs were uncheckable. The complete group names, scopes, formal owners, marker IDs and diagnostics for all ten replays are in `tmp/t247-investigation/baseline-replay.json`.

With this branch, both transactions yield one global VDD owned by the formal Pin and the generated markers. The group has six Base Nets for `3kdhdapd4a` and three for `6c8e267vzp`. The latter publishes. The former reaches the MOS body binding check, which detects a change from `net-cell-pin-vdd1` to `net-47acc2c71e0d03a9`.

Seven of the eight additional drawings had the same baseline collision.

| Drawings                                               | Result with the corrected scope                                                                                                          |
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
| Round 1                |      503 |              2 |     156 |

All 28 status changes are listed below. Independently, replaying all 478 published baseline wire plans on this branch reproduced all 475 complete and three draft outcomes.

| Status change                                             | Reason                                                                                  | Drawings                                                                                                                                                                             |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Refused → complete (13 of the original 17 VDD cases)      | The generated claims join the formal Pin.                                               | `3ve59qnecc`, `3zwtdefs7v`, `465ye6znxc`, `57zs7ayept`, `6c8e267vzp`, `am2bbdtcq2`, `b5dqwtrbn3`, `bsvsx7bmns`, `dc4m5429tm`, `dmwa7gqwqr`, `ezm5g6bhyy`, `r462vjaatg`, `xnjc69vr35` |
| Refused → complete (4 of the 8 additional investigations) | Same formal VDD correction.                                                             | `4qk6efgw4z`, `59gjj8gczh`, `9r4prxnen5`, `wz9txzf2qf`                                                                                                                               |
| Refused → complete (10 of the 19 split-label cases)       | A ground marker on each piece already owned its name.                                   | `64fy6zcx24`, `6hnztg5nty`, `e6dgpfyw4h`, `gn3g4kzvjv`, `hrn83wyyde`, `hzjdh4d9kn`, `pe5b3st6he`, `rdszbstcny`, `xtmvvp3efx`, `zevf5z56bn`                                           |
| Editable draft → complete (1)                             | Adaptive search returned a complete wire plan that also passes on the baseline planner. | `8pvqfhsxqr`                                                                                                                                                                         |

Each of the 17 published VDD recoveries was reopened and checked independently. Each has **one VDD in the Spectre netlist IR**, one global VDD Logical Net with the formal Pin, and two to eight VDD Base Nets. Every generated VDD marker claim is global and belongs to that group. On the four remaining original VDD drawings the collision cleared. The body bindings changed in `3kdhdapd4a`, `5etmybq44s` and `tk5krsz2df`. In `4sgvvq6dnc`, route `n2s-route-8a301434d1a906ab07` crosses GND2.

**Published file comparison.** Of the 475 baseline completions, 455 have byte-identical project JSON and SVG. A further 19 have byte-identical SVGs and only generated power-marker claim scopes changed in the JSON, from local to global. Their formal supply symbols already shared the electrical identity in the baseline output. The scope differences by drawing are listed here.

| JSON fields changed         | Drawings                                                                                                                                                                                           |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 generated VDD claim       | `39ebc24y23`, `3ykthcctg8`, `5szk39hcj3`, `f25nrv6w75`, `f7r5apxvfx`, `jqzavktq25`, `k62rb9a48j`, `mx4xm4j2s6`, `n4byvdcnar`, `p8mmb4c8xa`, `sahr77a4gy`, `sf6e58mmjb`, `sj9frbn3gk`, `vrenfp5n3w` |
| 2 generated VDD claims      | `448wnt8mnz`, `ag6jww5e97`, `de47b9g8hy`, `xhrcqk9gws`                                                                                                                                             |
| 2 generated VB1, VB2 claims | `d7zhk9xjnn`                                                                                                                                                                                       |

The twentieth changed project, `p7mrh78gjj`, also has different SVG geometry due to adaptive search. Its generated VDD marker claim changes scope. All six named variance cases were checked by building and applying each run's engine geometry with the other planner. The geometry fingerprints below are the first 12 hex digits of SHA-256 over the wire plan’s component, route and power arrays, in that order.

| Drawing      | Baseline geometry / branch geometry | Cross-apply result                                                                                                                                             |
| ------------ | ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `p7mrh78gjj` | `23a4017d0fae` / `0de3272c70b3`     | Both complete. Each geometry reproduces its originating SVG exactly with either planner. Project bytes agree after normalizing scope.                          |
| `m7jcwrpkex` | `a275d98dd54a` / same               | Both planners reproduce the same complete project and SVG byte-for-byte.                                                                                       |
| `7aevq3rx4z` | `331183359bd0` / same               | Both planners reproduce the same complete project and SVG byte-for-byte.                                                                                       |
| `4fb59zv76m` | `c3e047c607e9` / `4e0098b6137c`     | Both geometries refuse. This branch rejects the changed M1.B binding on either geometry. The baseline planner fails electrical equivalence on either geometry. |
| `8pvqfhsxqr` | `f31fbd46bd84` / `7cf599974f45`     | Both planners reproduce the original draft from the baseline geometry and the new completion from the branch geometry, including exact project and SVG bytes.  |
| `ray97q5c2j` | `18da4425c95d` / same               | Both planners reproduce the same complete project and SVG byte-for-byte.                                                                                       |

The row comparison, project field differences, cross-applies, and per-drawing supply checks are in `tmp/t247-investigation/{gallery-comparison.txt,file-deltas.json,cross-apply.txt,exported-rails.txt}`.

### Visual evidence

The six directories under `tmp/t247-visuals/` each contain `human.svg`, `before.svg`, `after.svg` and a self-contained `comparison.svg`. The human panels render the source Document. The after panels are the gallery's published SVGs. All six comparison sheets were rendered and inspected.

- Formal VDD examples are `3ve59qnecc`, `465ye6znxc` and `6c8e267vzp`. Their before panels replay the rejected baseline native transaction. The electrical identity change leaves the scattered artwork intact.
- Split-label examples are `64fy6zcx24`, `6hnztg5nty` and `gn3g4kzvjv`. Their baseline failed before constructing a native plan, so the middle panel is explicitly labeled as the engine preview.

## Deviations and open questions

The gallery has independent refusal causes after these two fixes. Preserving MOS body Base Net IDs across repartitioning, correcting other net merges and route crossings, and changing the visible-supply verification contract for hidden-only conductors would require separate work. The regression fixture proves that a hidden-only signal piece with a valid binding can already complete. The gallery's hidden-only ground pieces remain subject to the stricter supply-owner check.
