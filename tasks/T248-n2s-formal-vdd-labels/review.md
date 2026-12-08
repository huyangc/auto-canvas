# T248 review

## Round 1 — accepted

Reviewed: `git diff main` on `task/T248-n2s-formal-vdd-labels` (base `b37e9e71`) after Codex gpt-6.2-astra round 1; acceptance rerun by the lead.

- **Formal VDD scope.** The planner computes `formalSupplies` after the power loop, using the symbols the plan actually saves (`symbolOverrides`, else the source symbol). It then sets the scope of the claims generated in the loop (power markers and deferred formal-supply labels), which are the only name-claim upserts before that point. This happens before the planned-Document preview, so split labels and `powerGeometry` use the same scope. A Pin that is listed in `profile.markers` but not redrawn keeps the local scope, which is the reverted regression's case.
- **Power Label owners.** `markerHasNamingOwner` (in `split-label.ts`) is used by the split-label fallback and by the existing-marker check, which moved after the power loop because `namedNets` is only read by the split-label pass. It accepts a claim owned by the marker's instance, or by a visible label (Net Label or annotation-owned `power-marker`) that binds to the marker's physical conductor on the planned Document. `verifyVisibleSupplies` counts a visible, bound annotation-owned power claim and never adds a refusal for one that does not bind.

| #   | Severity | Where   | Finding                                                                                                                                                                                                                         | Expected fix |
| --- | -------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| 1   | note     | gallery | No gallery drawing changes. `2rmm2vb45f`, the only plain formal VDD Pin, stops at profile compilation; no completed drawing had a duplicate split label next to a Power Label. The change is correctness for constructed cases. | none         |

Lead checks: four new tests fail on the base implementation; the two compatibility guards pass there by design. Vendor check OK (46 local changes). Static checks pass. Bridge and scripts tests: 423 passed. Slow suite: 25 passed. `engines:n2s:test`: known failures only. `test:local`: 10726 passed, 7 skipped.

Independent gallery run `tmp/t248-after-lead` against `tmp/t248-main`: 0 regressions and no newly complete drawings. Two drawings differ, `9r4prxnen5` and `m7jcwrpkex`, and `4fb59zv76m` goes from draft to refused; all three are known adaptive-search variance. Codex's run differs from mine only in the same three.
