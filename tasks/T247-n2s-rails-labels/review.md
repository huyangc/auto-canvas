# T247 review

## Round 1 — accepted

Reviewed: the uncommitted round-1 diff on `task/T247-n2s-rails-labels` against `976eced5` (plan on `5b0903d9`), 2026-12-07. Codex gpt-6.2-astra ran the round.

Every changed path is in the owned paths (`native-plan.ts`, new `split-label.ts` and `split-label.test.ts`, the report); `plan.md` is unchanged; the vendored engine and `packages/derived` are unchanged.

Lead checks:

- Diff read:
  - `native-plan.ts` `claimScope`: for a named VDD Logical Net owned by a formal Pin and with no source name claims, generated claims (formal-supply labels, power markers, split labels, formal supply port terminals) use global scope, the scope the resolver already uses to group the formal supply Pin; otherwise the group's reported scope as before. Scattered supply symbols are kept (owner decision).
  - `split-label.ts` `splitLabelFallback`: for a piece without a visible device contact, a placed marker or port on the same Base Net hosts the label (or its existing matching claim already names it), else a planned junction on that net; a piece whose terminals are all hidden and carried by a binding (MOS body bound to the Net, built-in supply port, reviewed property terminal) needs no label; otherwise the old refusal stands (covered by a fixture).
- Acceptance rerun: vendor check OK (46 local changes); static checks pass; bridge and scripts tests 408 passed; slow suite 25 passed (one failure while the gallery ran in parallel, 25 passed alone); `engines:n2s:test` known failures only; `test:local` 10711 passed, 7 skipped.
- Independent gallery run `tmp/t247-after-lead` against `tmp/t247-main` (`5b0903d9`): 0 regressions, 27 newly complete. Of 950 baseline-complete files, the 20 differing drawings are the 19 the report lists (SVG identical, generated VDD/VB claim scope local → global in the JSON, as intended) and `p7mrh78gjj` (known variance). `4fb59zv76m` refused → draft (known variance). Codex's run and mine differ in `8pvqfhsxqr` (complete there, draft here as on main) and the bytes of `9r4prxnen5` (newly complete in both): adaptive-search variance.
- Visuals: `tmp/t247-visuals/index.html` (human | before | after for three VDD and three split-label recoveries); VDD stays as separate supply symbols. Label overlaps are the known B layout-quality issue, out of scope.

Remaining in scope but not recovered (reported, causes outside this task): VDD — `3kdhdapd4a`, `5etmybq44s`, `tk5krsz2df`, `qv83v5afdg`, `4fb59zv76m` (MOS body binding Net ID changes), `4sgvvq6dnc` (route crosses GND2), `g47e465db5`, `zsgcm4w69n`; split label — `b49gjz5wem`, `mbpnznx3p5`, `jgpyrcegvt`, `wyq4sp8ycf`, `3ze5gasahn` (source graph uncheckable), `b23bz45g2q`, `dxeky39qvp`, `w3sn8wh2jn`, `yjnmyn657x` (`NATIVE_SUPPLY_LABEL_UNBOUND` on a pre-existing label).

## Round 2 — changes requested (PR #234 review)

Codex PR review on `af13874d`: two P2 and one P3, all in code this task added. CI green. Must fix:

1. **P2: an authored local VDD label stops generated claims from joining the formal Pin.** `native-plan.ts` `claimScope` (around lines 529-536) returns the group's reported scope when the group has any source name claim, so an authored local `VDD` label makes generated claims local, although the formal supply Pin still groups globally (`docs/specs/connectivity-and-routing.md` lines 238-241). When layout puts that label on a different fragment from the Pin, the generated markers no longer join the Pin and apply refuses with `NATIVE_ELECTRICAL_EQUIVALENCE_FAILED`. Fix: generated claims take the effective scope under which the resolver groups the matching formal supply Pin, whatever the authored claims are; never rewrite the authored label. Test: the formal-VDD fixture in `split-label.test.ts` plus a local `VDD` label anchored to the voltage source lays out and verifies with one VDD Logical Net, and the authored label keeps its scope.
2. **P2: a bound hidden-only piece passes planning but fails apply.** `split-label.ts` (around lines 124-132) skips the label for a piece whose terminals are all hidden and carried by a binding, but `verifyVisibleSupplies` (`visible-supplies.ts`) still requires a visible naming owner on every Base Net of a split supply, so such a piece (a separate ground Base Net with only a bound MOS body and a valid global ground declaration) fails with `NATIVE_SUPPLY_CONNECTION_OPEN`. Fix: carry the hidden-only exception into apply: a Base Net with no visible conductor whose every terminal is hidden and bound to that Net by its binding needs no visible owner; keep the owner check for every Base Net that has a visible conductor. Use one shared predicate for plan and apply (as T243 did with `netsRequiringVisibleContact`), not two copies. Test: the reviewer's case lays out and verifies; a Base Net with a visible conductor and no owner still fails.
3. **P3: a duplicate label on an already-labelled marker.** `split-label.ts` (around lines 90-101) recognizes only a `power-marker` claim; when a standalone ground marker is already named by a visible, correctly bound `net-label` claim that survives the layout, apply keeps that label and the plan adds a second one. Fix: reuse a matching existing label (same Net, name and scope, anchor that survives the layout) instead of adding one. Test: the reviewer's case saves exactly one label on the marker.

Then rerun the acceptance commands and the full gallery into `tmp/t247-after-r2`, and compare with `tmp/t247-main`: no regressions, byte differences only from this change (explained) or known variance (cross-applied).
