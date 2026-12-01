# T208 review

## Round 1 — changes-requested

Reviewed: `git diff 317a6a5d` on `task/T208-routing-audit-hardening` at 2026-12-01, plus
`tasks/T208-routing-audit-hardening/report.md` and the round-1 event log. Codex stopped at
step 4 of the plan with `STATUS: partial`; the ambiguity it hit is a plan defect and is fixed
in `plan.md` (step 4 now names the exception). Acceptance rerun by Opus:

```text
pnpm vitest run packages/auto-layout → 0; Test Files 100 passed, Tests 1347 passed
node tmp/t208/plan-hashes.mjs --out tmp/t208/review-after.json --check tmp/t208/baseline.json → "48 plans, 0 changed …; delivered drawings with a foreign vertex touch: 0"
node tmp/t208/plan-hashes.mjs --one ltc3452:editor   (base commit) 37091 ms, 37518 ms
node tmp/t208/plan-hashes.mjs --one ltc3452:editor   (this round)  38936 ms, 38932 ms
node tmp/t208/prof-summary.mjs tmp/t208/prof/cur.cpuprofile → auditRouting 10.2 % inclusive
  (base profile 4.3 %), visiblePinContacts 4.5 %, buildEndpointObjectLookup 3.0 %,
  pointOnSegment 1.0 %
```

The audit logic and its ten new tests are accepted as written: the segment-contact test
runs inside the existing pair loop, the pin test follows `VISUAL_TERMINAL_ON_FOREIGN_ROUTE`'s
eligibility and Net test, the new cases go through real transactions, and all 48 plans keep
their hashes.

| # | Severity | Where | Finding | Expected fix |
| --- | --- | --- | --- | --- |
| 1 | must-fix | `packages/auto-layout/src/routing-audit.ts:201-245,376-406` | The pin scan costs about 1.5 s (+4 %) on ltc3452's editor-mode plan: every visible pin is tested against every segment of every Route, and each audit builds an `EndpointObjectLookup`, whose `resolveCommittedDocumentLogicalNets` resolves connectivity a second time per candidate. `auditRouting` runs for every candidate drawing, so hardening that is meant to be hash-neutral must not slow planning measurably. | Keep the result identical (the ten new tests unchanged) and reduce the scan to per-pin coordinate lookups (pins grouped by `x` and `y`; a segment is tested only against pins on its row, column or bounding box), built once per audit from data the function already computes. Acceptance in `plan.md`: fastest of three `--one ltc3452:editor` runs ≤ 38.0 s and the profile bounds stated there. |
| 2 | must-fix (plan) | `tasks/T208-routing-audit-hardening/plan.md` step 4 | Step 4 (stop at any caller that relies on the mutated input) contradicted step 6 (migrate exactly that caller), which is why round 1 stopped. | Plan amended: the two portfolio call sites are the named exception. Continue with steps 5–9; no workaround. |
| 3 | should-fix | `packages/auto-layout/test/routing-audit.test.ts:96-113` | The case titled "reports a shared end position on different Nets" exercises two coincident interior bends, not Route ends; the title would mislead the next reader. | Rename it to say what it tests (two Routes whose bends share a position); keep the assertions. |

Acceptance rerun: see the block above for the commands run this round; the full nine-command
rerun happens on the final round.

## Round 2 — accepted

Reviewed: `git diff 317a6a5d` on `task/T208-routing-audit-hardening` at 2026-12-01; every
acceptance command rerun by Opus on the final work.

Round-1 findings:

1. fixed. The pin scan indexes pins by coordinate, takes contact points from the Route
   endpoints' resolved connections, and checks visibility only on pins that are actually
   touched. Profile of the final build on ltc3452 editor mode: `auditRouting` 4.3 % inclusive
   (base 4.3 %), `visiblePinContacts` 0.7 %, no `buildEndpointObjectLookup` under it.
   `--one ltc3452:editor` three times: 33.85 s, 34.36 s, 34.72 s (bound 38.0 s).
2. fixed. `rerouteNets` returns its input unchanged when nothing is rerouted; an accepted
   reroute returns a derived result that carries the drafting translation and its own copy of
   the refinement accounting. `reroutePortfolio` takes the return value and compares by
   identity. The intact guard now receives two different objects when the edits changed.
3. fixed. The case is named "reports two Routes on different Nets whose bends share a
   position"; assertions unchanged.

Notes accepted without change:

- The pin scan reads each pin's Net from `document.nets`, which is also where
  `endpointToBaseNet` takes terminal membership, so the relatedness test is identical and
  cheaper than building the projection; accepted as a deviation from the plan's wording.
- The Route bounding-box prefilters for the interior-cross check and the Route pair loop are
  sound (a segment inside a box implies its bounding box intersects the box).

Acceptance rerun by Opus:

```text
pnpm build → 0
pnpm vitest run packages/auto-layout → 0; 100 files, 1348 tests passed
pnpm test:slow → 0; 6 files, 25 tests passed, 140.95 s
node tmp/t208/plan-hashes.mjs --out tmp/t208/review2-after.json --check tmp/t208/baseline.json → 0
  "48 plans, 0 changed against tmp/t208/baseline.json; delivered drawings with a foreign vertex touch: 0"
node tmp/t208/plan-hashes.mjs --one ltc3452:editor → 33852 ms, 34358 ms, 34723 ms
node tmp/t208/prof-summary.mjs tmp/t208/prof/review2.cpuprofile → auditRouting 4.3 %, visiblePinContacts 0.7 %
pnpm typecheck → 0
pnpm lint → 0
pnpm format:check → 0
pnpm docs:check → 0
pnpm deadcode → 0
git diff --check → 0
```

Verdict: accepted.

