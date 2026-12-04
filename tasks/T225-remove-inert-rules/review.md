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
