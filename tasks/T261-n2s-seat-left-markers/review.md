# T261 review

Dispatch: task round 1 = Codex round 1, gpt-6.2-astra (hard: seating search, replay and verifier coupling). Main gallery baseline in tmp/t261-main: 521 valid / 2 editable_draft / 138 failed.

## Round 1 — accepted

Reviewed: `git diff d15fd3cc` on `task/T261-n2s-drafting-follow`; acceptance
rerun by the lead.

| # | Severity | Where | Finding | Expected fix |
| --- | --- | --- | --- | --- |
| 1 | note | `leftover-markers.ts` | A named marker alone on its own base net (a separate piece of a multi-base supply, 16 in the gallery) is kept where it was, not seated. | Lead decision: keep (seating would refuse 11 valid drawings); make such markers follow the circuit in T262 with the other drafting. |
| 2 | note | `z9mewmgkst` | Q1's seated ground lands on the authored I_C,M current arrow. | Annotation placement is T262. |

Acceptance rerun:

```text
pnpm engines:vendor:check → OK
format / docs / lint (0 errors) / deadcode / typecheck → 0
pnpm vitest run packages/netlist2schematic-bridge scripts apps/editor/src/features/auto-layout → 55 files, 561 tests pass
slow bridge suite → 24 pass, 1 known RC golden failure
pnpm n2s:corpus … --out-dir tmp/t261-lead → 0
node tmp/compare-corpus.mjs tmp/t261-main tmp/t261-lead → 528/2/131 (main 521/2/138), regressed 0, differ 5 (ced3zr4rr6, gn3g4kzvjv, j8ap3bv7d6, sbdmdbt4wt, z9mewmgkst: markers left behind now seated), newly complete 7
```
