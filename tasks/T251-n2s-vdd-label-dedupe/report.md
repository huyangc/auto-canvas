# T251 report — round 1

## Summary

Algorithm B now omits a non-ground marker's display label when a visible authored label already names its planned conductor with the required scope. Later split pieces see the global claim written by an earlier piece. The marker keeps its own claim. The fix removed 183 display labels across 180 complete gallery drawings. All 661 inputs retained their baseline outcome.

## Steps

| Step | Status | Notes                                                                                                                                                                             |
| ---- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | done   | Checked both reused and new non-ground markers at their terminal on the final grid. Removed redundant display edits by descending index, preserving the order of surviving edits. |
| 2    | done   | Invalidated the lazy preview after removing a display edit and after appending each split label and its claim.                                                                    |
| 3    | done   | Added two apply/save/reopen regressions using the existing split-rail wire plan. All 27 previous cases and both new cases pass.                                                   |
| 4    | done   | Compared all 661 outcomes and saved files with the baseline. Cross-applied both sets of wire plans to distinguish label changes from adaptive search.                             |

## Review findings addressed

Round 1 had no prior review findings.

## Acceptance results

```text
pnpm engines:vendor:check → 0. Verified 594 files and 46 recorded local changes.
pnpm vitest run packages/netlist2schematic-bridge scripts → 0. 41 files, 432 tests passed.
AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python" pnpm vitest run --config vitest.config.ts --mode slow --project slow --maxWorkers=1 packages/netlist2schematic-bridge → 0. Two files, all 25 tests passed.
AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python" pnpm engines:n2s:test → 0. 2,718 upstream tests, two known failures/errors, 15 skipped. All 21 bridge Python tests passed.
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck → 0. Formatting passed, 74 Markdown files checked, zero lint errors, both Knip checks and typecheck passed.
AUTO_CANVAS_TEST_DATABASE_URL=postgresql:///auto_canvas_test_2 pnpm test:local → 0. 966 files passed, two skipped. 10,982 tests passed, seven skipped.
export AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python"
gallery=(--input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json)
pnpm n2s:corpus --result-policy editable --layout-budget adaptive "${gallery[@]}" --out-dir tmp/t251-after → 0. Processed 661, skipped 0 in 808.70 seconds.
```

On the base source at `a12dbb0f`, both new tests passed electrical equivalence, the global VDD group membership checks and the authored claim scope checks. Both then failed on their saved labels. The two-piece case had the extra `n2s-label-f8b6bf2b09e5af7784` on `Z2`. The three-piece case had split labels on both `RD` and `Z3`. With both fixes, only the authored label remains on the resistor stub in the first test, and only the split label on `RD` is generated in the second. Disabling each fix separately failed its corresponding test and passed the other. See `tmp/t251-investigation/controls.log`.

Both exact test inputs were also passed to `planDocument` at 2,000 iterations. The resulting components, routes, power geometry, validation and result kind matched `split-rail-wire-plan.json` in both cases. The standalone third marker uses its existing placement. No new wire fixture was needed.

## Investigation results

### Full adaptive gallery

The baseline and round 1 each produced 506 complete drawings, three editable drafts and 152 refusals. Every input kept its status and final stage. No refusal diagnostic changed. Project JSON and SVG changed for 183 drawings. Of these, 180 lost only redundant labels. The other three used different adaptive-search geometry. Another refused input also received different geometry. Cross-applying each run's wire plan with both the base and implemented planners reproduced that run's saved JSON and SVG, or its refusal, in each of these four cases.

| Drawing      | Status in both runs | Difference from baseline geometry                                                                                     |
| ------------ | ------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `9r4prxnen5` | Complete            | Wire length changed from 7,080 to 7,164 and crossings from 16 to 13.                                                  |
| `m7jcwrpkex` | Complete            | Wire length changed from 5,986 to 6,530 and crossings from eight to nine.                                             |
| `8pvqfhsxqr` | Editable draft      | The selected checkpoint had 17 remaining connections, down from 23.                                                   |
| `4fb59zv76m` | Refused             | Wire length changed from 10,892 to 10,916. Both geometries were refused with `NATIVE_MOS_BULK_BINDING_CHANGED: M1.B`. |

The remaining 324 complete drawings and two drafts were byte-identical in both published files. For the 180 label-only changes, validation recorded the lower edit count. In 33 of those, the marker-seat transaction IDs also picked up the new parent transaction ID. The validation fields otherwise matched after accounting for the output directory. The lists below also cover changed native plans on refused inputs. The comparison counts drawing files and native planning results. Run-specific elapsed times and absolute output paths are recorded in the corpus logs.

### Reused and new markers on identical geometry

Replayed all 612 baseline wire plans with the base planner, a planner restricted to reused markers, and the implemented planner. Both experimental variants included the fresh split-label preview. Compared the resulting plans, saved project JSON, SVG and refusal diagnostics. The other 49 inputs stopped before producing a wire plan.

| On the same baseline geometry                  | Reused markers only | Reused and new markers |
| ---------------------------------------------- | ------------------: | ---------------------: |
| Changed complete drawings out of 506           |                   0 |                    180 |
| Display labels removed from complete drawings  |                   0 |                    183 |
| Changed draft drawings out of 3                |                   0 |                      0 |
| Changed native plans on already refused inputs |                   1 |                     21 |
| Changed publication or refusal outcomes        |                   0 |                      0 |

The base replay reproduced all 509 published projects and SVGs byte for byte. For each of the 180 changed projects, removing just the identified annotations from the reopened baseline and serializing again reproduced the fixed project byte for byte. All Logical Net groups compared equal. Each surviving authored label was visible and resolved to the same physical component as its marker terminal. Native plans differed only in the removed annotation edits and their derived transaction IDs. The same 180 drawings changed under the wider check on the fresh wire plans. Per-drawing hashes are in `tmp/t251-investigation/baseline-replay.jsonl` and `tmp/t251-investigation/after-replay.jsonl`. Removed annotation IDs, marker IDs, authored label IDs and claim scopes are in `tmp/t251-investigation/labels.json`.

### Complete drawings with removed labels

Each drawing below lost the indicated number of generated display labels on new non-ground markers. In the global groups, a local authored Power Label bound to the conductor supplies the visible name, and a global claim in its saved group supplies the scope. On the two negative caps named `gnd`, the authored Net Labels directly match the local scope. All corresponding claims and marker instances survived.

| Display labels removed per drawing | Drawing IDs                                                                                                                              |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| 1 × `VDD`                          | `296p9s5vn2`, `29hn4q6qbk`, `2adejzy693`, `2b6xxwhh59`, `2effzpvkdq`, `2fth4gkqvw`, `2gyc7hhwm4`, `2jhdk32et5`                           |
| 1 × `VDD`                          | `2mh5d5sxhh`, `2qfxanstqy`, `32cqnnqeve`, `3cr8ap2k4c`, `3m82hv6t7a`, `3q9w9yjp4w`, `43fnp4b7tw`, `4vtqat76zf`                           |
| 1 × `VDD`                          | `54a79nkqef`, `59qxym4d4f`, `5nrdf75rpd`, `5sjds93cfr`, `6acrn4nr4v`, `6kdqknzyj2`, `6qd8k68e2t`, `6qg2h7weje`                           |
| 1 × `VDD`                          | `6vz3msbhvt`, `6ztdex4gtw`, `772tp475gb`, `78f2kqva2z`, `7aevq3rx4z`, `7d93gjqbw8`, `7me953ys54`, `7qbprrj7bn`                           |
| 1 × `VDD`                          | `7wj4a56a3b`, `8prnjcqxqn`, `9bkznd2j3q`, `9db5aza768`, `9ggfasx38f`, `9nrfdtqnta`, `9rb2z7hx4g`, `9sc926amjy`                           |
| 1 × `VDD`                          | `a2nn9n6pbn`, `aghg8rnzch`, `ah64ejacsg`, `avtwmf4nh6`, `b23bz45g2q`, `b5a651f0-5275-421e-acf5-2a63dfd8c9d8`, `b7v4fcpcfw`, `bbkez6s3yw` |
| 1 × `VDD`                          | `bfb98pk8sw`, `bmj86csj5d`, `btp7aaeaft`, `bv9zwmd835`, `c36e9ch2ga`, `c3qbntbj56`, `c4wadenyxp`, `c5tctbsh33`                           |
| 1 × `VDD`                          | `c84038b6-33e4-41ac-b79d-1daeaf463770`, `c9bv7j22xb`, `cj42w4vca2`, `d2bpftaqyq`, `d7zhk9xjnn`, `den8hdwcyr`, `dpc8h45vg7`, `dtdv69ap92` |
| 1 × `VDD`                          | `e54zftxzdz`, `e77nshjvzt`, `e8mjvj9x64`, `eaejh7b8m2`, `ecw4mse7vb`, `ecyqst76jd`, `efx8jakksk`, `ejc9wxtx44`                           |
| 1 × `VDD`                          | `etswaaj69w`, `fcm237dfta`, `ftrjkg4566`, `ftzsrk2wva`, `fwrdbcwvmd`, `fy4qb94fzy`, `g4ebjfcbh4`, `g9gb6dwm5s`                           |
| 1 × `VDD`                          | `gaa8pa8vfh`, `gbnajv8sxj`, `gcerz9tc8w`, `gdkneq9f89`, `gfym3hxbpn`, `ggt3nqdx7s`, `gh3gcb5h3a`, `h92rpj3dfx`                           |
| 1 × `VDD`                          | `hcxjndfa8e`, `j8ap3bv7d6`, `jm6dbdp6sp`, `jpvqnpxe42`, `jqmnb9sn4s`, `jvkws955tv`, `jxsdnr86f8`, `jzq4wvkwmf`                           |
| 1 × `VDD`                          | `kcenscf4hr`, `kdnfpy92ye`, `khs3q7v24y`, `kmpa4qk7k9`, `ktg862q7q9`, `m3ek9hty4p`, `m555cn422h`, `m9knq7tpsz`                           |
| 1 × `VDD`                          | `mhm4dmbnb5`, `mp4nfnmhtm`, `n2axrdxmxn`, `na9jb2wd59`, `nj7zffxnvv`, `nn868dmpgz`, `p2whdap25e`, `pazc8qrrzy`                           |
| 1 × `VDD`                          | `pedvpd4bzk`, `pg3b63qwfy`, `ph4skdh9v4`, `ppzgs289t8`, `px5yta2b98`, `q8hfdfgdz2`, `qdadm49css`, `qexp89pweb`                           |
| 1 × `VDD`                          | `qf5f4t5p8q`, `qmcytns39z`, `qrwge9ead7`, `qswem98h8m`, `r95m4tfbv4`, `ray97q5c2j`, `rryf923yjz`, `rs899e7wd6`                           |
| 1 × `VDD`                          | `s5zkfkqdsh`, `sbfkkj67cm`, `seenreyfeb`, `sgckm5c977`, `sgtt4psa7z`, `sk29mm2ky6`, `sqz58xzcer`, `stayz7tm4a`                           |
| 1 × `VDD`                          | `t3r2dvffgc`, `t4j5wwx5x4`, `ted9j68az2`, `tjatf7fjdr`, `v6n3syspp3`, `v9c7fgk7rm`, `va2326fmq3`, `varchfngzy`                           |
| 1 × `VDD`                          | `vcgtzej894`, `vgk5a82dfc`, `vhg3q4gax7`, `vkafsqxh8n`, `vkkn3nhe76`, `vm3j94vcd9`, `vnza7y8xzt`, `w28k7kbn7f`                           |
| 1 × `VDD`                          | `westxcef83`, `wkcb83t9pg`, `wqpaqw7b27`, `wxe2jap3xa`, `x4s7rhndf5`, `x5jaqe94t7`, `x7evbngj49`, `xaw3gv664c`                           |
| 1 × `VDD`                          | `xy58cpp5m8`, `yq737j7m6k`, `yryphmw2f2`, `zk9vmd4pkx`, `zp3r9haqg7`, `zqcksjfxg2`                                                       |
| 1 × `V_DD`                         | `3n26zc52rs`, `6n39a2gvtc`, `bxw2egnpy9`                                                                                                 |
| 1 × `vin`                          | `aqfb9kjcfj`, `hdag4x8jrw`, `nqmdjx54je`                                                                                                 |
| 1 × `1V`                           | `pd8crnm97d`                                                                                                                             |
| 1 × `VCC`                          | `z9mewmgkst`                                                                                                                             |
| 2 × `VDD`                          | `q44rkdkb5b`                                                                                                                             |
| 1 × `VDDH`, 1 × `VDDL`             | `2bqpr5kx5c`                                                                                                                             |
| 1 × `Vo1`                          | `x8wctv9v73`                                                                                                                             |
| 2 × `gnd`                          | `wj76fmt2de`                                                                                                                             |
| 1 × `vDD`                          | `jjm94e9cp8`                                                                                                                             |
| 1 × `vdd`                          | `thvk3esjhs`                                                                                                                             |

### Refused inputs with changed native plans

- Removed 1 display edit on a reused marker in `dr4e8zhyjg`.
- Removed 1 display edit on a new marker in `2sdassf7em`, `69ksgcs72g`, `6c96e7eb-659e-48e9-b242-03719b64aeb5`, `bcmat889t9`, `ebe93ae5-943e-46cc-89e5-886c8c2b8a0e`, `f1a0b46a-180f-47cc-9bb2-815554aa7575`, `jgpyrcegvt`, `kr3ty682m7`, `npwtgsnajt`, `pfakspv4kx`, `q9hvr9f7yj`, `rxdzz3wdry`, `sda9kxhddy`, `t6b97vkyjv`, `tr828v3mrc`, `vrzwa72yfe`, `vyqjt4w5gv`, `zda3hfp2e5`, `zsgcm4w69n`.
- Removed 2 display edits on new markers in `g37crxfgf7`.

Each fixed-geometry replay returned the same diagnostic on all three planner variants. These inputs produced no published drawing.

## Deviations and open questions

Both marker choices were evaluated on identical engine geometry, so the counts exclude adaptive-search variation. The wider check was kept because every additional change on a complete drawing was explained by a visible label on the same conductor.

The first bridge/scripts run encountered a blocked loopback listener and missing editor dependency build outputs. Building the existing editor dependencies and rerunning with local socket access passed all 432 tests. The slow suite initially encountered a sandbox restriction on `ps`. Its first run with process-list access returned an editable draft in the 25-cell time-budget test while the full local suite was running. The full slow command passed after the local suite finished. The local suite used the idle lane 2 test database.
