# T240 report — round 1

## Summary

Algorithm B can infer a layout device from a captured electrical class or the built-in op-amp descriptor when an instance has no binding. For variable resistors and capacitors with exactly the drawn contacts `P1` and `P2`, it translates both geometry and net membership to engine pins `1` and `2`, then restores the native terminal names when it builds edits.

## Steps

| Step | Status | Notes |
| --- | --- | --- |
| 1 | Done | `profile.ts` retains the existing explicit-binding path, child-cell refusal, and op-amp signature check. Model cards for inferred devices use a deterministic digest of `null`. |
| 2 | Done | Each mapped component records its engine-to-native contact names in the profile. `native-plan.ts` uses them for contacts, expected pins, pin escapes, and the endpoints used to build routes. |
| 3 | Done | Bridge tests cover inferred MOS and op-amp devices, op-amp node order, explicit precedence, child-cell refusals, and a variable RC network applied through native verification. They also exercise malformed op-amp and passive interfaces. |
| 4 | Done | Compared every case with the T239 baseline, including both published artifacts for each baseline completion. |
| 5 | Done | Searched `docs/specs` for binding handling and checked the Algorithm B server and editor sections. Neither describes how the bridge selects instance bindings. |

## Review findings addressed

Round 1 had no prior review findings.

## Acceptance results

```text
pnpm vitest run packages/netlist2schematic-bridge → 0 (12 files, 93 tests passed)
AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python" pnpm vitest run --config vitest.config.ts --mode slow --project slow --maxWorkers=1 packages/netlist2schematic-bridge → 0 (2 files, 12 tests passed)
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck → 0
  Prettier passed, 74 Markdown files checked, lint reported 0 errors and 4567 warnings.
  Both Knip checks passed with an unused-tag hint in apply.ts. TypeScript passed.
AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python" pnpm n2s:corpus --result-policy editable --layout-budget adaptive --input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json --out-dir tmp/t240-after → 0
  Processed 661, skipped 0 in 410.38 seconds.
AUTO_CANVAS_TEST_DATABASE_URL=postgresql:///auto_canvas_test_2 pnpm test:local → 0
  Ran alone after the corpus and slow tests. 932 files passed, 2 skipped. 10,646 tests passed, 7 skipped.
```

## Investigation results

The baseline and round 1 runs covered the same 661 unique project IDs with identical run settings. The corpus used Python 3.13.15 and NetworkX 3.7.

| Gallery outcome | T239 baseline | Round 1 | Change |
| --- | ---: | ---: | ---: |
| Complete | 328 | 404 | +76 |
| Editable draft | 1 | 1 | 0 |
| Refused | 332 | 256 | −76 |

All 328 baseline-complete cases still completed. For each ID, SHA-256 matched between its baseline and round 1 published `<id>-layout.icproj.json` and `<id>-layout.svg`. All 656 file comparisons matched. The same case (`ajwgak3wbv`) remained an editable draft. The only status changes were the 76 refusals that became complete.

### Newly complete IDs

In each newly complete case, the post-run snapshot and profile identify which fix it exercised. The 74 binding cases have a layout device with no explicit binding. The two passive cases use mapped pin names and have explicit bindings for every layout device. The groups are disjoint.

**Binding inference (+74)**

```text
244ym7g4ht 2adejzy693 2bgg3pxz64 2c939t4e6m 2emytbfsfv 2sqrha67j7 3qr7ymvw7w 448wnt8mnz
47n4karg2k 4mrnbmegkb 52fcykxabp 54a79nkqef 66v23j7kaw 6sp7wwcfkg 7h6eqbghwc 7pysw4vqkv
9267mkznwd a5tz83j7hp avqe2g6qrf awrv3pe2ad ax88crfm22 b32a9skgpv b45cdfxcfk bbr8qbcane
bfb98pk8sw btx8qnb5jd c3qbntbj56 d2bpftaqyq db4fyqav9a dh2d736kxc e5t32hnn2g en97w8v92y
ewh674kmsv gaa8pa8vfh gfym3hxbpn hdkd8txc8r hr85s6jbqz hskp76wcqz j8ap3bv7d6 jpvqnpxe42
jxsdnr86f8 jzq4wvkwmf kggd45xdt5 kyxytts7gz n6n4whp99k n8bkenwpcd nt27zbcbvw p8efzmbdd6
p8mmb4c8xa pa8jaxypze pfb4wcvg2v phw9hkynmn pk53fpzksd qb3ypmpy8v ray97q5c2j rryf923yjz
sxc4y2gcbw t3r2dvffgc tsvpdfd75s vgk5a82dfc vhg3q4gax7 vrra9vwhb3 vxcf848w5n w7bdvc28hc
wkcb83t9pg x4ffy7hf34 x5v9g25v3b x7evbngj49 y25x7anmmh y7ybjh7pqg yryphmw2f2 yx945wjdj4
z9mewmgkst zp8mp5jyyf
```

**Variable passive contacts (+2)**

```text
2hxyaemr8h ygxdggdh8z
```

### Cases that stayed refused with a changed stage or diagnostic

Of the 256 continuing refusals, 156 retained both the stage and the exact diagnostic. The following 100 had a different stage or diagnostic.

**profile-compile → profile-compile (75)**

```text
386ggqhz53 4as9q55bq4 4vdb4hbfe3 4wce8zcf6c 55g7v28588 5jvc96bjrx 6h64rkphmh 6r2q6deeq9
7ary9f5v85 7bd03708-9ca2-4ebf-ae56-c021b86d619f 7c8zm2gr7e 7qezt94gkg 7wffppqsd7
886ww2h9yh 8b2n3zf9vj 8pvqfhsxqr 9r4prxnen5 abyqfccm2x ah6ah47v7d aw5m493vtr b8q5tfkf2f
bqdpf9829a bxafand9vg c36e9ch2ga caafz7vv6j ced3zr4rr6 chy424wh5v ekyrd7cwpc f7r5apxvfx
faf6sbq7bc fbtd4f4s3g ffp69j5mvg fxpjxwtwgq g37crxfgf7 g47e465db5 gbvzf4h3fj gx36d3sre9
hn696gkbcc hn8ma6xaxq hxtd3j2d3f j528438392 j52s7sr73r j67zaehvjp jgpyrcegvt jkw9pk932h
jv9yfs5gnx k234gfaas6 k4jm47e8p6 kjs4xgzkba ksx7dv7cfw n756yysrkx ne46whs3fw nmcsrad5qg
p7mrh78gjj p8mbn2ej8c pskqwzjj2t ptbzg5vr6a q7zt3ydkyh qzszatannt rxdzz3wdry s78j9fyzha
tcb2mf7y5d tqgt3mcfbs tr828v3mrc vf8bt5jxya vyqjt4w5gv w2nyfcn28e w783xzjxwc wxe2jap3xa
wz9txzf2qf xhscvcg7m4 xr99sm3w2n xtqkr89xy3 y6tj635phz z9gtr4yznd
```

**profile-compile → native-apply-and-verify (15)**

```text
3ve59qnecc 7eamw7p47x 8w2ra7hdrw a8fbcba9-e418-4a5e-9b42-ba979f911c5c ajbq2gb8bc
cja5c23gyj dr4e8zhyjg f1a0b46a-180f-47cc-9bb2-815554aa7575 hjtfydjx52 kaxfrg2ass
mrf6wvnxxe vqdg9y347r wrfpdjv2ph xt4casmbc4 ycg43babwa
```

**profile-compile → native-plan (5)**

```text
64fy6zcx24 6hnztg5nty e6dgpfyw4h gn3g4kzvjv pe5b3st6he
```

**profile-compile → core-flow (4)**

```text
b5cn37k3a9 hh3qxxfrpg pdp9ts9vkb q5pwp63nfs
```

**native-apply-and-verify → native-apply-and-verify (1)**

```text
q44rkdkb5b
```

Case `q44rkdkb5b` still failed the route audit for a route crossing instance `P2`. Its baseline diagnostic also listed an overlap between nets.

## Deviations and open questions

The gains match the T239 probes. Of the 191 baseline binding refusals, 74 now complete and 55 reach an unsupported switch class. Of the eight baseline resistor or capacitor interface refusals, two capacitor cases now complete. The six continuing refusals comprise three heterogeneous-geometry cases, one switch, one missing binding, and one failure of native electrical equivalence.
