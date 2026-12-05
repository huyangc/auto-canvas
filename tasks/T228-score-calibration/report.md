# T228 report — round 1

## Summary

Round 1 reproduced historical drawings, measured them with today's evaluator and compared report-only acceptance rules with the owner's labels. The rule accepted layouts with at most two bends and an aspect ratio at most 1.533046891313354. It agreed on 35 of 54 held-out labels and falsely accepted five. The four feedback files in `fixtures/acceptance-labels/` are byte-identical to the recovered exports.

## Steps

| Step | Status | Evidence |
| --- | --- | --- |
| 1 | Done | Historical archives, exact case/hash matches and batch coverage below. |
| 2 | Done | The CLI writes one dataset row per exact match, retaining excluded verdicts, both drawings' metrics, ratios and the identified comparison where available. |
| 3 | Done | SHA-256 of `T228-round-1/<case-id>` orders unique matched IDs. The first 60%, rounded to the nearest whole case, go to calibration. |
| 4 | Done | Both splits include the two planner scores, the human-original rule and T224 on verified pairs. |
| 5 | Done | All thresholds are selected on calibration labels before evaluating held-out outcomes. |
| 6 | Done | The CLI and synthetic tests cover matching, exclusions, panel identity, scoring, fit and case isolation. Rerun instructions are in the testing guide. |
| 7 | Done | The held-out errors below retain the owner's comments, including empty comments. |

## Review findings addressed

Round 1 had no review findings.

## Acceptance results

```text
pnpm build → 0 (workspace builds completed, including the headless server bundle)
pnpm typecheck → 0 (tsc --noEmit)
pnpm lint && pnpm format:check → 0 (0 errors, 4,557 warnings across the repository, all matched files use Prettier style)
pnpm deadcode → 0 (development and production Knip runs)
pnpm docs:check → 0 (local Markdown links validated in 74 files)
pnpm test → 0 (10,494 passed, 7 skipped, 917 test files passed)
git diff --check origin/main → 0 (no output)
node scripts/acceptance-calibration.mjs --labels fixtures/acceptance-labels --reports tmp/t228/replay --out tmp/t228/result → 0 (145 matched, fitted agreement 35/54)
```

The first full test run overlapped the five archive replays and exited 1 with 36 failed tests in 11 files, mostly 5-second timeouts and one hook timeout. One session-revocation assertion also failed. The same command passed in 57.45 seconds after the replays finished. Both runs used the local PostgreSQL test database.

The four focused calibration tests passed. An independent recomputation verified the matched IDs and hashes, disjoint case sets and confusion counts for the fitted rule and both thresholded baselines. A second calibration run reproduced the same outputs. The only fixture changes are the four label exports. A byte comparison with the staged originals passed, and the changed-file checks for `packages/`, the plan and review were empty.

## Investigation results

### Reproducing the drawings

`git log main --until=<exportedAt> -1` identified the archive candidates. The historical review-page builders confirmed the v2 source was main plus T121, v4 used the T140 drawing run and v5 used the post-T142 drawing run. T119's uncommitted candidate and its original evaluation report were unavailable. T087 was its comparison planner. I also checked the T124 snapshot (`b471b988`) and the later batch planners for exact copies. An identical case ID alone never qualifies.

| Batch | Exact matches / exports | Matched but excluded | Commit used (matched rows) |
| --- | ---: | ---: | --- |
| v1 | 16/60 | 1 | `ac0db38b` (16) |
| v2 | 40/40 | 4 | `af3a8e7f` (40) |
| v4 | 71/71 | 2 | `fcd8fc4a` (71) |
| v5 | 18/18 | 1 | `c116f553` (18) |
| **Total** | **145/189** | **8** | **137 binary judgments** |

v4 supplied 68 scored comparisons. Both panels reproduced in 28.

v5 supplied 17 scored comparisons. Both panels reproduced in 17.

The Gallery project files came from `tmp/t228/inputs/gallery/projects` and, for IDs absent there, from `small-atlas`. The union of v1 and v2 contains all 100 labelled IDs. The historical evaluators ran their default bounded search (seed 1, four jobs) on each batch. The current evaluator repeated those runs with each historical planner so the baseline scores use today's definitions. Using the current input loader and resolver changed four judged plans across three IDs. Replaying with the historical loader, symbols and transaction engine recovered those exact hashes.

The following reproduces the measurement directory. From the task root, put the labelled input projects in a flat directory, named `<case-id>.json`. This run used `tmp/t228/inputs/v1` for T087 and T124, the union of v1 and v5 for T144, and all 100 cases for T122 and T140. The input set can also be all 100 cases for each archive. The archived sources, offline store copy, evaluator reports and rendered drawings are under ignored `tmp/t228/`.

```bash
# Once per revision. STORE is a writable copy of the populated pnpm store root.
rev=fcd8fc4a
archive="$PWD/tmp/t228/src/$rev"
mkdir -p "$archive"
git archive "$rev" | tar -x -C "$archive"
(
  cd "$archive" &&
  pnpm install --offline --frozen-lockfile --store-dir "$STORE" &&
  pnpm --filter '@icm/auto-layout...' --filter '@icm/render-svg...' \
    --filter '@icm/agent-adapter...' --filter '@icm/exporters...' --if-present build
)
```

The following Node preload is saved as `tmp/t228/historical-input.mjs`. Only direct imports used to load and apply the historical drawing are redirected. The metrics, including `routedScore`, are the current evaluator's.

```js
import { registerHooks } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const evaluator = pathToFileURL(resolve("scripts/auto-layout-eval.mjs")).href;
registerHooks({
  resolve(specifier, context, next) {
    if (
      context.parentURL === evaluator &&
      /^\.\.\/packages\/(project-protocol|symbols|edit-engine)\/dist\/index\.js$/.test(specifier)
    ) {
      const path = resolve(process.env.T228_ARCHIVE, "scripts", specifier);
      return next(pathToFileURL(path).href, context);
    }
    return next(specifier, context);
  },
});
```

```bash
pnpm build
T228_ARCHIVE="$archive" node --import ./tmp/t228/historical-input.mjs \
  scripts/auto-layout-eval.mjs tmp/t228/inputs/cases \
  --baseline-planner "$archive/packages/auto-layout/dist/index.js" \
  --jobs 4 --out "tmp/t228/replay/$rev"
# After the archive runs
node scripts/acceptance-calibration.mjs --labels fixtures/acceptance-labels \
  --reports tmp/t228/replay --out tmp/t228/result
```

### Judgments and fit

The `routedScore` baseline uses the current evaluator's `legacyScore` field. Selection readability applies the planner's frozen weights to `readabilityMetrics`. Each baseline accepts at or below its best-agreement calibration cut, breaking ties toward fewer false accepts. The human-original rule checks bends, crossings, aspect ratio (longer side divided by shorter side), missing connections, floating pins and each of the three visible ERC counts separately.

T224 calls the production `verdict(previous, judged)` and compares better/same/worse literally. The v4 builder showed the previous v1 or v2 panel. The v5 builder showed the T140 panel, using v4's hash or an earlier hash carried over unchanged. Both sides must match the recorded ID and hash. For T224, a false accept means predicting better when the owner chose same or worse. A false reject means missing an owner-rated improvement. The confusion matrices in `result.json` also retain same/worse confusions.

The fitted rule searches up to two upper bounds among bends, the (1 + result bends)/(1 + human bends) ratio, crossings, aspect ratio, pair-grouping violations, port-order violations, close parallel-wire overlap, and connectivity defects (missing connections, floating pins and newly introduced visible ERC findings). It minimizes twice the false accepts plus the false rejects, breaking ties by fewer false accepts and then fewer bounds. Constant decisions are eligible. The 95% interval resamples whole held-out case IDs with replacement 10,000 times, keeping repeated labels together and holding the fit fixed.

Calibration had 59 matched case IDs, 55 with a binary judgment. The owner accepted 33 of 83 labels and marked 50 as needing improvement.
The held-out split had 39 matched case IDs, 37 with a binary judgment. The owner accepted 31 of 54 labels and marked 23 as needing improvement.

| Judgment | Calibration agreement | False accepts | False rejects | Held-out agreement | False accepts | False rejects |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Planner routed score | 55/83 (66.3%) | 7 | 21 | 31/54 (57.4%) | 7 | 16 |
| Planner selection readability | 51/83 (61.4%) | 0 | 32 | 23/54 (42.6%) | 0 | 31 |
| No worse than original | 54/83 (65.1%) | 7 | 22 | 29/54 (53.7%) | 6 | 19 |
| T224, exact three-way comparison | 16/28 (57.1%) | 1 | 10 | 7/17 (41.2%) | 0 | 7 |
| Fitted acceptance rule | 60/83 (72.3%) | 4 | 19 | 35/54 (64.8%) | 5 | 14 |

The calibration split selected these thresholds.

- routedScore — `routedScore ≤ 567.8657750581818`.
- selectionReadability — `selectionReadability ≤ 0.0017956224379897245`.
- acceptance — `bends ≤ 2` and `aspectRatio ≤ 1.533046891313354`.

The fitted rule’s held-out agreement was 64.8% (95% case-bootstrap interval 52.8%–76.1%). It accepted 22 drawings, including five the owner marked as needing improvement. The selection-readability threshold rejected all 54 held-out drawings, including all 31 that the owner accepted.

### Held-out errors

Each row is one held-out judgment. An em dash denotes an empty owner comment. Grouping uses the first owner tag when present, then the topic of the comment.

| Reason | Batch | Case ID | Error | Owner comment |
| --- | --- | --- | --- | --- |
| alignment or symmetry | v4 | `jpvqnpxe42` | False reject | Q1 Q2 Q3能够并排会更好 |
| alignment or symmetry | v4 | `qb3ypmpy8v` | False accept | 现在好了很多，但是如果RFin能在水平位置上，会更好一些。 |
| alignment or symmetry | v4 | `6xt79thkaz` | False accept | X1和C1 C2的位置，这个末端的接线能够拉平会更好 |
| bends or detours | v2 | `btx8qnb5jd` | False accept | R1和R2都在垂直的线上的话，整体会少一些拐角 |
| no reason recorded | v2 | `dtdv69ap92` | False reject | — |
| no reason recorded | v2 | `b5a651f0-5275-421e-acf5-2a63dfd8c9d8` | False reject | — |
| no reason recorded | v2 | `p3af2sg23j` | False reject | — |
| no reason recorded | v2 | `dmwa7gqwqr` | False reject | — |
| no reason recorded | v4 | `yjnmyn657x` | False reject | — |
| no reason recorded | v4 | `caafz7vv6j` | False reject | — |
| no reason recorded | v4 | `jxsdnr86f8` | False reject | — |
| no reason recorded | v4 | `d294ejx3g9` | False accept | — |
| no reason recorded | v4 | `4f72zv97ez` | False reject | — |
| no reason recorded | v5 | `zsfb4htxsk` | False reject | — |
| no reason recorded | v5 | `b45cdfxcfk` | False reject | — |
| no reason recorded | v5 | `9267mkznwd` | False reject | — |
| no reason recorded | v5 | `vf8bt5jxya` | False reject | — |
| no reason recorded | v5 | `7bd03708-9ca2-4ebf-ae56-c021b86d619f` | False accept | — |
| original-defective | v2 | `vf8bt5jxya` | False reject | 原图本身就有两个电路图 |

## Deviations and open questions

- The fitted rule had four more correct held-out judgments than the strongest binary baseline (7.4 percentage points) and two fewer false accepts. This sample does not establish a reliable gain. The held-out sample had a larger share of accepted labels (31/54) than calibration (33/83).
- Forty-four v1 drawings could not be reproduced, including the 13 A/B comparisons. The excluded rows also limit the pairwise analysis. Both panels could be verified for 45 of 85 owner comparisons. T224's 17 held-out pairs measure a different judgment from the 54 binary verdicts.
- Fourteen of 19 held-out errors have neither a comment nor a tag. The available comments mention straightening connections, placing devices in a row and aligning an input. Those comments describe individual judgments and cannot explain the unannotated errors.
- The 95% interval covers variation across these held-out case IDs with this fitted rule. The review batches were selected by the original review-page builders. Missing v3, incomplete v5 and unrecovered T119 layouts limit conclusions about the full Gallery.
