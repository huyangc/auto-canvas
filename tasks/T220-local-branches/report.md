# Local branch review

The baseline is PR #203 at `4e881d1d`. The [bundle](branch-review.zip) contains both formal SVGs for each case, the inputs, hashes, measured results and replay scripts. Open the two sides at identical scale using the [review generator](../../docs/testing/readability.md#reviewing-local-branch-placement). Full drawings and crops compare baseline, final positions with wiring hidden, and final routed results.

The two target circuits used the editor importer's declared NMOS/PMOS polarities. Each was planned using its default budget, applied as an edit transaction, saved, reopened and rendered. All eight results retained equivalent terminal groups and had zero unsafe wires, floating pins and missing connections.

| Case | Reading result | Signal crossings | All crossings | Bends | Wire length |
| --- | --- | ---: | ---: | ---: | ---: |
| Compensated amplifier (25 devices) | 0/2 → 2/2 straight RC traces | 15 → 9 | 20 → 15 | 32 → 27 | 9710 → 8480 |
| Folded OTA (21 devices) | 2/4 → 0/4 broken straight branch traces | 13 → 12 | 14 → 13 | 27 → 21 | 5600 → 5590 |
| Held-out amplifier (extended_18) | 0/2 → 2/2 straight RC traces | 10 → 10 | 12 → 12 | 16 → 14 | 5190 → 5170 |

StrongARM, ring50, LTC3452 and both other holdouts (extended_19 and extended_22) produced byte-identical baseline and final SVGs. Extended_19 retained its existing straight RC pair. The generic reading profile rated extended_18 equal. The old RC wires in extended_18 were already straight. Its centers move from 90 to 60 units apart, satisfying the four-grid pin-gap threshold. This is a proximity gain; the compensation target also changes how the parts are oriented and grouped. Folded OTA still has one grouping violation among three opportunities. No preference was inferred for any of these drawings.

The 40-instance limit includes interface markers. The new paths run only with a positive search budget and may add up to three RC reroutes and one folded reroute. Wall times in the bundle include differing machine loads and concurrent runs. They are not an isolated runtime benchmark.

## Verification

- Both real-circuit regressions pass in the full slow suite. Across that suite, 26 tests pass and one fails. The LTC3452 editor default emits 12 crossings against an inherited ceiling of 11, reproduced on the untouched PR #203 baseline.
- The full local PostgreSQL-backed test run passes (10,390 passed, seven skipped). The auto-layout and visual review suites pass (1,405 tests). Type checking, formatting, lint, dead-code checks and the build also pass.
