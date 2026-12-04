# T225 review

## Round 1 — changes-requested

Reviewed: `git diff a8bfb681` on `task/T225-remove-inert-rules`, Codex round 1
(gpt-6.2-astra), 2026-12-04. Codex completed step 1 (R44) and step 2 (R72),
found that `rail-marker-hosts.test.ts` (T189) fails without R72, ran build,
typecheck, lint, format, deadcode and docs (all passed) and the full suite
(only that test failing), then started the corpus evaluations. The owner
decided to keep R72; Opus stopped the round before the evaluations because
they measured an obsolete diff. No `report.md` was written.

Plan change (owner-confirmed 2026-12-04): R72 stays; `finish()` keeps its
`alternative` parameter for R173; the per-step test command is
`pnpm exec vitest run packages/auto-layout` from the repository root.

| # | Severity | Where | Finding | Expected fix |
| --- | --- | --- | --- | --- |
| 1 | must-fix | `blocker-repair.ts`, `fanout-repair.ts`, `place-markers.ts`, `pitch-fallback.ts`, `test/blocker-repair.test.ts`, `test/planning-cost.test.ts`, `test/route-quality.test.ts`, `auto-layout.ts` (`repair`, `repairBounds`, `spanProblem` import) | R72 removed; the owner keeps it. | Every R72 file, helper, comment and test identical to the base `a8bfb681`; `git diff a8bfb681 -- <those files>` shows only R44 lines. `rail-marker-hosts.test.ts` passes. |
| 2 | must-fix | `auto-layout.ts` R173 finishing (base `:3577–3600`, now inlined around `:3495`) | The inlined block always polishes `raw` and then calls `selectRoutingAlternative(polished, rawAlt)`. The base `finish(raw, rawAlt, …)` instead collapses only identical alternatives and otherwise repairs `rawAlt`, compares it with the repaired incumbent before polishing, and polishes only the winner. That changes R173 output; T225 is removal only. | Keep `finish(run, alternative, …)` with its base body. R173 calls it exactly as at the base. R44's former callers (`finishFinalist`, the selected-search finish, seat trials) pass `undefined`. |
| 3 | note | `auto-layout.ts` seat trials, `search.ts`, the R44 test edits | Match the R44-ablated branch; accepted as written. | Keep. |

## Round 2 — changes-requested

Reviewed: `git diff a8bfb681` on `task/T225-remove-inert-rules`, Codex round 2
(gpt-6.2-astra), 2026-12-04. Round 1's findings 1 and 2 are fixed: R72 is
back unchanged and R173 calls the base `finish(raw, rawAlt, …)`. The R44,
R156 and R160 removals read correctly (finalist kinds, `place()` positional
arguments, finalist ordering test). The unit suite passed (10,449 tests).
`test:slow` then found three fixture regressions that Codex traced, each by
ablating one unit on the unmodified base: R170-drawing (`fd-two-stage`, two
symmetry violations), R180-ports (`extended_18`, input-lead bends) and
R180-channels (`extended_23`, wire clearance). Typecheck also found
`apps/editor/src/features/auto-layout/local-branches.slow.test.ts` spying on
the deleted `planSeriesRcPorts`. The owner decided to keep R170-drawing and
both R180 units; Opus stopped the round during the corpus runs, which
measured an obsolete diff. Plan revised accordingly.

| # | Severity | Where | Finding | Expected fix |
| --- | --- | --- | --- | --- |
| 1 | must-fix | `auto-layout.ts` (`preserveDrawnSymmetry`, `planNetlistLeads`, `plannedCellPorts`, `portPlan`, R180-ports branch), `route.ts`, `planned-wire-channels.ts`, `cell-port-plan.ts`, `series-rc-layout.ts`, `seat-labels.ts`, `separate-labels.ts`, `rule-trace.ts`, `docs/specs/auto-layout.md` (R170, R180, the moved parallel-clearance text), `test/planned-wire-channels.test.ts`, `test/cell-port-plan.test.ts`, `test/block-direction-generators.test.ts` and any other R170-drawing/R180 test edits | R170-drawing and R180 removed; the owner keeps them. | `git diff a8bfb681` touches only R44, R156 and R160 code, tests, registry entries and spec. Every R170-drawing and R180 line, including spec text, equals the base. `fd-two-stage`, `extended_18`, `extended_23` and the editor slow test pass. |
| 2 | must-fix | acceptance | Not yet run on the final diff. | All acceptance commands, including `pnpm test:slow` (only the pre-existing ltc3452 failure) and the four corpus comparisons, run on the final diff and reported in `report.md` for round 3. |
| 3 | note | R44, R156, R160 edits | Accepted as written. | Keep. |

Round 3 is the last round under the three-round limit.
