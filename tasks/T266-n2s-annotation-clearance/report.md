# T266 report — round 2

## Summary

Algorithm B now keeps a current arrow on its conductor when the only obstruction is another leg of that same route crossing the arrowhead. It first tries the stations that clear the bend. If all of those fail, it tries the original station order with the base shaft exemption. If both searches fail, it keeps the displaced free marker and emits a warning.

## Steps

| Plan step | Status | Evidence |
| --- | --- | --- |
| 1. Detached drafting text | Done | The vertical-wire fixture checks authored rotations of 0°, 90°, 180° and 270°. Each note keeps its glyph turn after detachment. |
| 2. Free net and power labels | Done | The free OUT label keeps its prior position when its proposed seat covers a voltage sign. Moving the sign clear allows the same proposed seat. |
| 3. Current arrow shaft | Done | A straight wire keeps the original station, a bend with room moves the head to the middle, and a tight parallel return keeps the original route anchor without warning. |
| 4. Gallery comparison | Done | All 661 outcomes matched the baseline. All 531 published project/SVG pairs, including both editable drafts, were byte-identical. |

## Review findings addressed

Round 2 had one must-fix. Round 1 detached the Common-Source Amplifier’s `current-4` from the drain-to-ground wire. The displaced arrow and its “I_out = 0” caption overlapped at R_D. The second search in `annotation-follow.ts` accepts a bend-only conflict after the strict search, including its wider caption offsets, has exhausted its candidates. Caption collisions, foreign geometry, other annotations and junction dots still disqualify a seat. The marker uses the first writable candidate in the original station order.

## Acceptance results

The Python interpreter for acceptance was `AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python"`.

```text
pnpm engines:vendor:check → 0. OK, 712 files at e19aad88dd342afddd5ed95529fadfbb92878389, 189 recorded local changes.
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck → 0. Formatting passed, 74 documentation files checked, lint found 0 errors and 5,567 warnings, both knip passes and tsc completed.
pnpm vitest run packages/netlist2schematic-bridge packages/auto-layout scripts apps/editor/src/features/auto-layout → 0. All 2,369 tests in 207 files passed in 291.29 seconds.
pnpm vitest run --config vitest.config.ts --mode slow --project slow --maxWorkers=1 packages/netlist2schematic-bridge → 1. 23 of 25 passed in 118.96 seconds. Only the two failures documented in the plan remained.
pnpm n2s:corpus --result-policy editable --layout-budget adaptive --input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json --out-dir tmp/t266-r2 → 0. Processed 661, skipped 0 in 1,326.90 seconds. 529 valid, 2 editable drafts, 130 failed.
node tmp/compare-corpus.mjs tmp/t264-lead4 tmp/t266-r2 → 0. Regressed 0, differ 0, filesChecked 1,058, newlyComplete 0.
node tmp/t261-render.cjs <svg> → 0 for each amplifier SVG. The baseline and round 2 PNGs are byte-identical.
```

The command logs are in `tmp/t266-r2-{vendor,static,fast-retry,slow-retry,corpus,compare}.log`.

## Investigation results

Ordinary drafting text renders with `draftTextTurn(object)`, so its authored rotation survives detachment. For polarity text, the composed bearing arranges the signs and the renderer keeps their glyphs upright. The callout renderer rotates the text group by its resolved geometry. Polarity layouts and callouts therefore retain the composed bearing.

The bridge measures free labels after previewing Algorithm A’s transaction because normalization can change leg addresses. It checks the proposed ink against the rendered markers and junction dots in the seated drawing. A retained label continues to occupy its previous position for later proposals.

### Regression fixtures

| Fixture | Base at `30b50b6e` | Round 2 |
| --- | --- | --- |
| Ordinary text on a vertical wire, authored at 0°, 90°, 180°, 270° | Detached glyph turns were 90°, 0°, 270°, 0°. All four cases failed. | Detached glyph turns are 0°, 90°, 0°, 270°, matching the authored appearance. |
| Free OUT label over a voltage sign | The label took the conflicting wire seat at `t=0.1`. | The label retains (180, 72) and has a placement warning. The clear control accepts the seat. |
| Current arrow with an avoidable bend | The arrow stayed at `t=0.98`, intersecting the perpendicular leg. | The arrow moves to `t=0.5` on the same leg. |
| Straight wire and unavoidable parallel return | Both controls kept `t=0.98`. Round 1 detached the marker and warned on the parallel return. | Both remain anchored to the first leg at `t=0.98` without warnings. |

The base run used bridge source and fixtures from a fresh archive of `30b50b6e`. It failed the six defect cases and passed the two base-compatibility controls. The new parallel-return case failed against round 1, where the return leg was the only obstruction. On the final bridge, all eight cases and all 20 tests in `leftover-markers.test.ts` passed, including the captured amplifier fixture. The focused run is recorded in `tmp/t266-r2-focused.log`. See `tmp/t266-r2-base.log` and `tmp/t266-r2-shaft-{red,green}.log`.

### Fixed-plan gallery control

Applying the round 2 bridge to all 531 published baseline native plans reproduced every project and SVG byte-for-byte, including the 497 publications with no route markers, free net or power labels, or route-anchored drafting. The amplifier’s marker kept `t=1` and normal offset 56 on the original leg, with zero drawing warnings. The complete control results are in `tmp/t266-r2-fixed-plans.json`.

### Fresh gallery comparison

Zero drawings differed from `tmp/t264-lead4`. The plan’s comparison script checks the 529 complete drawings. Including the two editable drafts brought the comparison to 1,062 files, all byte-identical. Every published drawing also kept its baseline warning list (139 warnings across 531 drawings). All 497 publications without an affected feature matched in this independent run. The full results are in `tmp/t266-r2-gallery-analysis.json` and `tmp/t266-r2-gallery-warnings.log`.

### Common-Source Amplifier

The independent adaptive gallery run also reproduced the baseline project, SVG and rendered PNG byte-for-byte for `f1a0b46a-180f-47cc-9bb2-815554aa7575`. The arrow is on the drain-to-ground wire, and “I_out = 0” sits below M1, clear of R_D. Both validation reports have zero drawing warnings. [Before](../../tmp/t266-png/round-2/f1a0b46a-180f-47cc-9bb2-815554aa7575-before.png) · [After](../../tmp/t266-png/round-2/f1a0b46a-180f-47cc-9bb2-815554aa7575-after.png)

## Deviations and open questions

- The sandbox blocked the listener in all 22 launcher tests with `listen EPERM: operation not permitted 127.0.0.1`. The other 2,347 ordinary tests passed in that run. The full retry used loopback access and two Vitest workers.
- The first slow run also hit `spawnSync ps EPERM` in the process-cleanup test. With process inspection available, it passed. The two baseline failures were the RC drawing golden in `plan.slow.test.ts` (published JSON differs from the golden) and the first of 25 RC Cells in `web-job.slow.test.ts` (expected `complete`, received `undefined`).
