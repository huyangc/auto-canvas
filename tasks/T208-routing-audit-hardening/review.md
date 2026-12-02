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


## Round 3 — changes-requested

Source: the automatic PR review on `0be0f548`
(https://github.com/huyangc/auto-canvas/pull/188#issuecomment-7299727944, graded P2/P3) plus
Opus's check against `packages/project-protocol/src/bus-persistence.test.ts:9-89`. Per the
workflow a P2/P3 may be left, but these are false unsafe findings from this task's new audit
on a valid committed document, and many planner gates treat any unsafe problem as a refusal,
so they are must-fix here.

| # | Severity | Where | Finding | Expected fix |
| --- | --- | --- | --- | --- |
| 1 | must-fix | `packages/auto-layout/src/routing-audit.ts` `visiblePinContacts` (`netId: baseNets.get(key)`) | On the bus fixture, `port.P` appears in `net-0`…`net-3`, each with a `memberId`, so `baseNets` holds only member-qualified keys. The plain pin key finds no Net, the pin counts as unconnected, and every Route through it is foreign: `auditRouting` reports `Route bus touches pin port.P of another Net` on the one drawing where the pin is the Route's own start. `VISUAL_TERMINAL_ON_FOREIGN_ROUTE` avoids this by keeping a Set of Net ids per `(instanceId, pinName)`. | Keep a Set of Base Net ids per plain `(instanceId, pinName)` key, collected from every `document.nets` terminal regardless of `memberId`, and drop a Route only when the pin's set intersects the Route's Nets (`route.members?.map((m) => m.netId) ?? [route.netId]`). An aggregated pin whose Set is empty stays foreign to every Route, as now. |
| 2 | must-fix | `packages/auto-layout/src/routing-audit.ts` segment-touch check (the `touches` flag in the Route-pair loop) | On the same fixture, the `bus` Route (`net-3`, with member lanes) and the `tap` Route (`net-2`) share the point (100, 0): the tap starts at junction `bus-end` with `memberId: "bit-2"`, an explicit member connection. The check flags `Routes bus/tap of different Nets touch`. | Exempt a contact point that is an explicit shared junction of both Routes: a `Junction` sits at the point and both Routes have an endpoint on that same `junctionId` (with or without a `memberId`). Contacts anywhere else on the same Route pair stay unsafe. Keep one message per Route pair. |
| 3 | should-fix | `packages/auto-layout/test/routing-audit.test.ts` | Neither case is covered; the fixture lives in `packages/project-protocol/src/bus-persistence.test.ts`, which auto-layout tests do not import. | Add two cases in `routing-audit.test.ts` built from real model objects (nets whose terminals carry `memberId`, junctions with `members`, Routes created by `createRoutePath` with member lanes): an aggregate pin that is the Route's own start yields no unsafe problem, and a member tap at a shared junction yields no unsafe problem. Also keep a control where the same two Nets touch away from the junction, which stays unsafe. |

Acceptance for this round: the nine commands in `plan.md`, plus the 48-plan check; the
`ltc3452` timing and profile bounds stay as planned.

## Round 3 — accepted

Reviewed: the round-3 diff on `task/T208-routing-audit-hardening` at 2026-12-01; every
acceptance command rerun by Opus.

1. fixed. `baseNets` keeps a Set of Base Net ids per plain `(instanceId, pinName)` key, and
   a Route is related when any lane Net is in it. The aggregate-port and interior-member
   cases pass.
2. fixed. `unsafeTouch` exempts a contact at a Junction both Routes end on, and keeps
   scanning the pair; the off-junction control still reports exactly one unsafe finding.
3. fixed. Four bus cases added from real model objects; the fixture is not imported from
   `project-protocol`.

Deviation accepted: the timing ceiling is load-sensitive (the same-session base build took
44.5 s once); the profile bound is the stable check and passes (auditRouting 4.2 % against
4.3 % at base).

Acceptance rerun by Opus:

```text
pnpm build → 0
pnpm vitest run packages/auto-layout → 0; 100 files, 1352 tests passed
pnpm test:slow → 0; 6 files, 25 tests passed, 180.02 s
node tmp/t208/plan-hashes.mjs --out tmp/t208/review3-after.json --check tmp/t208/baseline.json → 0
  "48 plans, 0 changed against tmp/t208/baseline.json; delivered drawings with a foreign vertex touch: 0"
node tmp/t208/plan-hashes.mjs --one ltc3452:editor → 36220 ms, 35340 ms, 35583 ms
node tmp/t208/prof-summary.mjs tmp/t208/prof/review3.cpuprofile → auditRouting 4.2 %, visiblePinContacts 0.6 %
pnpm typecheck → 0
pnpm lint → 0
pnpm format:check → 0
pnpm docs:check → 0
pnpm deadcode → 0
git diff --check → 0
```

Verdict: accepted.

## Round 4 — reviewer fix from the independent gpt-6.2-sol review (no codex round)

Source: the manual `codex exec review -m gpt-6.2-sol` on head `599eaa98`
(exit 0, 1855 bytes; output posted verbatim on PR #188). Two findings; I reproduced the
first with a probe on `599eaa98`.

| # | Finding | Action |
| --- | --- | --- |
| 1 | P2: two Routes that explicitly select different members of one aggregate pin and leave in different directions are reported as a different-Net touch. | Reproduced (`Routes wire-bit-3/wire-bit-2 of different Nets touch`). Fixed: `unsafeTouch` now exempts a contact point that is an explicit endpoint contact of both Routes — a shared Junction or one physical pin serving several member Nets — while contacts elsewhere on the pair stay unsafe. Point equality replaces the Junction-id test and covers both. |
| 2 | P3: a pin point missing from the Route-endpoint cache makes `resolveEndpointPoint` scan every instance, so a large, sparsely routed drawing makes pin collection quadratic. | Fixed: the scan passes an `instancesById`/`junctionsById` lookup built once, and `buildEndpointObjectLookup` stays out of it (0 ms under `visiblePinContacts` in the new profile). |

Per `run-task`'s small-fix rule these are a few review-found lines, applied by the reviewer
and covered by two new regression tests:
"accepts two member Routes leaving one aggregate pin in different directions" and
"reports a second contact between the same member Routes away from the pin".

Acceptance rerun by Opus:

```text
pnpm build → 0
pnpm vitest run packages/auto-layout → 0; 100 files, 1354 tests passed
pnpm test:slow → 0; 6 files, 25 tests passed, 171.26 s
node tmp/t208/plan-hashes.mjs --out tmp/t208/f4-after.json --check tmp/t208/baseline.json → 0
  "48 plans, 0 changed against tmp/t208/baseline.json; delivered drawings with a foreign vertex touch: 0"
node tmp/t208/plan-hashes.mjs --one ltc3452:editor → 37203 ms, 37630 ms
node tmp/t208/prof-summary.mjs tmp/t208/prof/f4.cpuprofile → auditRouting 4.1 %, visiblePinContacts 0.5 %
pnpm typecheck → 0
pnpm lint → 0
pnpm format:check → 0
pnpm docs:check → 0
pnpm deadcode → 0
git diff --check → 0
```

Verdict: accepted.

## Round 5 — one fix, one rebuttal, from the independent gpt-6.2-sol review of `cbbfbcc4`

Source: `codex exec review -m gpt-6.2-sol` on head `cbbfbcc4` (exit 0, 1581 bytes; output
posted verbatim on PR #188).

| # | Severity | Finding | Action |
| --- | --- | --- | --- |
| 1 | P2 | `unsafeTouch` exempted any contact where both Routes merely end at one point, even two different Junctions at the same coordinates. | Reproduced by probe. Fixed: the exemption now requires a shared endpoint identity — the same Junction id, or the same physical pin (`instanceId` + `pinName`, member ignored). Coincident geometry alone is reported. New test "reports two Junctions on different Nets that only share a position". R87's wording updated to say so. |
| 2 | P2 | "Changing the member tap from `bit-2` to `bit-3` makes the finding disappear … use member-aware Net comparison." | Rebutted with probes: the finding disappears only when the tap's own Net is `net-3`, the bus's representative Net (its first lane), because then the pair is same-Net and the check skips every same-Net pair, as it does for scalar drawings. With the tap on `net-2`, `bit-2` and `bit-3` both report (probed). The suggested member-aware comparison also intersects at `net-3` for the `net-3` tap, so it does not produce the outcome the finding asks for. Treating a lane's contact with its own trunk as foreign is a bus-lane modelling question (a lane-aware touch test), not a correction to this rule; recorded as a follow-up rather than changed here. |

Acceptance rerun by Opus:

```text
pnpm build → 0
pnpm vitest run packages/auto-layout → 0; 100 files, 1355 tests passed
pnpm test:slow → 0; 6 files, 25 tests passed, 180.05 s
node tmp/t208/plan-hashes.mjs --out tmp/t208/f5-after.json --check tmp/t208/baseline.json → 0
  "48 plans, 0 changed against tmp/t208/baseline.json; delivered drawings with a foreign vertex touch: 0"
node tmp/t208/plan-hashes.mjs --one ltc3452:editor → 36439 ms, 36354 ms
node tmp/t208/prof-summary.mjs tmp/t208/prof/f5.cpuprofile → auditRouting 3.9 %, visiblePinContacts 0.5 %
pnpm typecheck → 0
pnpm lint → 0
pnpm format:check → 0
pnpm docs:check → 0
pnpm deadcode → 0
git diff --check → 0
```

Verdict: accepted; finding 2 rebutted with the evidence above.

## Round 6 — three fixes from the independent gpt-6.2-sol review of `1ce950c5`

Source: `codex exec review -m gpt-6.2-sol` on head `1ce950c5` (exit 0, 2247 bytes; output
posted verbatim on PR #188). All three findings reproduced or verified in code.

| # | Severity | Finding | Action |
| --- | --- | --- | --- |
| 1 | P2 | Two buses whose first lane is the same but whose other lanes differ were skipped as one Net, hiding a contact of their trunks at coincident Junctions. This also supersedes round 5's rebuttal: the pair rule is now Net-set equality, not representative-Net equality. | Fixed: two Routes are compared unless they carry exactly the same set of Base Nets (`netId` plus member lanes). Tests: "reports two buses whose first lane matches but whose lanes differ" and "accepts two buses carrying the same lanes". |
| 2 | P2 | `endpointKey` joins ids with `:`, and ids may contain colons, so a no-connect marker on one terminal could suppress the contact of a different terminal. | Fixed: this audit keys terminals with `instanceId\u0000pinName`, the separator the model itself uses. One key function feeds the contact-point cache, the per-pin Net sets and the no-connect set. |
| 3 | P3 | The final visibility check did not pass the instance lookup, and repeated it per touching Route. | Fixed: `isVisibleEndpoint` receives the lookup and its result is memoized per pin within the audit. |

Acceptance rerun by Opus (`pnpm test:slow` ran while the machine was at load 38–50; its
duration and the `ltc3452` wall clock are not comparable to earlier rounds, so the
interleaved pair below is the latency evidence):

```text
pnpm build → 0
pnpm vitest run packages/auto-layout → 0; 100 files, 1357 tests passed
pnpm test:slow → 0; 6 files, 25 tests passed
node tmp/t208/plan-hashes.mjs --out tmp/t208/f6-after.json --check tmp/t208/baseline.json → 0
  "48 plans, 0 changed against tmp/t208/baseline.json; delivered drawings with a foreign vertex touch: 0"
node tmp/t208/plan-hashes.mjs --one ltc3452:editor, interleaved with the base build under the same load:
  base 60,468 ms; this branch 55,668 ms
node tmp/t208/prof-summary.mjs tmp/t208/prof/f6.cpuprofile → auditRouting 4.1 % (base 4.3 %), visiblePinContacts 0.5 %
pnpm typecheck → 0
pnpm lint → 0
pnpm format:check → 0
pnpm docs:check → 0
pnpm deadcode → 0
git diff --check → 0
```

Verdict: accepted.

## Round 7 — three fixes from the independent gpt-6.2-sol review of `96f2c3fe`

Source: `codex exec review -m gpt-6.2-sol` on head `96f2c3fe` (exit 0, 2262 bytes; posted
verbatim on PR #188).

| # | Severity | Finding | Action |
| --- | --- | --- | --- |
| 1 | P2 | The Net-set filter also applied to proper crossings, so `auditRouting` could count a crossing between a bus and a scalar wire on its first lane while `crossingsByNet`, the rerouter's candidate list, skipped it. | Fixed: crossings keep the representative-Net rule `crossingsByNet` uses; the Net-set comparison applies to contacts and overlaps only. |
| 2 | P3 | The visibility cache was created inside the Route loop, so one pin touched by several Routes was checked repeatedly. | Fixed: one cache and lookup per audit, shared across Routes. |
| 3 | P3 | The `twoBuses` fixture pushed the same three Junctions once per Route and built scalar Junctions for member Routes, so the tests ran on a document the model would reject. | Fixed: each Junction is added once with the member lanes its Routes reference, and the fixture is validated with `SchematicDocumentSchema.parse` before auditing. |

Acceptance rerun by Opus (machine under load 4–8; wall clock noisy, profile is the stable
check as the plan allows):

```text
pnpm build → 0
pnpm vitest run packages/auto-layout → 0; 100 files, 1357 tests passed
pnpm test:slow → 0; 6 files, 25 tests passed, 159.01 s
node tmp/t208/plan-hashes.mjs --out tmp/t208/f7-after.json --check tmp/t208/baseline.json → 0
  "48 plans, 0 changed against tmp/t208/baseline.json; delivered drawings with a foreign vertex touch: 0"
node tmp/t208/plan-hashes.mjs --one ltc3452:editor, interleaved: base 40,547 ms; this branch 46,291 ms and 36,003 ms
node tmp/t208/prof-summary.mjs tmp/t208/prof/f7.cpuprofile → auditRouting 4.0 %, visiblePinContacts 0.5 %
pnpm typecheck → 0
pnpm lint → 0
pnpm format:check → 0
pnpm docs:check → 0
pnpm deadcode → 0
git diff --check → 0
```

Verdict: accepted.

## Round 8 — two fixes from the independent gpt-6.2-sol review of `350220ce`

Source: `codex exec review -m gpt-6.2-sol` on head `350220ce` (exit 0, 1606 bytes; posted
verbatim on PR #188).

| # | Severity | Finding | Action |
| --- | --- | --- | --- |
| 1 | P2 | A member wire ending at a Junction whose `contactAnchor` names the aggregate pin was still reported as a foreign touch, although the anchor is an explicit pin reference. | Fixed: the shared-endpoint test resolves an anchored Junction to the pin it names (`instanceId` + `pinName`, member ignored) before comparing; an unanchored Junction still compares by Junction id, so coincident Junctions remain unsafe. New test "accepts a member tap at a Junction anchored to the aggregate pin", validated with `SchematicDocumentSchema.parse`. |
| 2 | P3 | Both ids may contain NUL, so the NUL-joined key could still alias two pins. | Fixed: pin keys length-prefix the instance id (`"<length>:<instanceId><pinName>"`), which no pair of ids can alias. |

Acceptance rerun by Opus:

```text
pnpm build → 0
pnpm vitest run packages/auto-layout → 0; 100 files, 1358 tests passed
pnpm test:slow → 0; 6 files, 25 tests passed, 167.11 s
node tmp/t208/plan-hashes.mjs --out tmp/t208/f8-after.json --check tmp/t208/baseline.json → 0
  "48 plans, 0 changed against tmp/t208/baseline.json; delivered drawings with a foreign vertex touch: 0"
node tmp/t208/prof-summary.mjs tmp/t208/prof/f8.cpuprofile → auditRouting 4.1 %, visiblePinContacts 0.4 %
pnpm typecheck → 0
pnpm lint → 0
pnpm format:check → 0
pnpm docs:check → 0
pnpm deadcode → 0
git diff --check → 0
```

Verdict: accepted. From here, further P2/P3 findings are recorded with reasons rather than
changed, per the workflow's P2/P3 policy; the audit's rule set is now settled.

## Round 9 — three fixes from the independent gpt-6.2-sol review of `d87fd450`

Source: `codex exec review -m gpt-6.2-sol` on head `d87fd450` (exit 0, 2529 bytes; posted
verbatim on PR #188).

| # | Severity | Finding | Action |
| --- | --- | --- | --- |
| 1 | P2 | Two member wires leaving one aggregate pin through separate anchored Junctions were still reported, because the junction-id branch returned before the anchor identities were compared. | Fixed: equal Junction ids join; otherwise both Junctions resolve to the pin they anchor and compare by pin identity. New test "accepts two anchored member Routes leaving one aggregate pin", validated with the model schema. |
| 2 | P3 | The pin identity still joined ids with U+0001, which both fields can contain. | Fixed: the same length-prefixed key used for pin contacts (`"<length>:<instanceId><pinName>"`) now keys terminal endpoints and `contactAnchor` references. |
| 3 | P3 | `sameNets` allocated a Set per candidate pair; on 2,000 overlapping same-Net wires the audit was about 2× the base. | Fixed: junction-free Routes compare by `netId` as before, and bus Net sets are memoized per Route, so the pair loop allocates nothing for scalar drawings. |

Acceptance rerun by Opus:

```text
pnpm build → 0
pnpm vitest run packages/auto-layout → 0; 100 files, 1359 tests passed
pnpm test:slow → 0; 6 files, 25 tests passed, 159.41 s
node tmp/t208/plan-hashes.mjs --out tmp/t208/f9-after.json --check tmp/t208/baseline.json → 0
  "48 plans, 0 changed against tmp/t208/baseline.json; delivered drawings with a foreign vertex touch: 0"
node tmp/t208/prof-summary.mjs tmp/t208/prof/f9.cpuprofile → auditRouting 4.0 %, visiblePinContacts 0.5 %
pnpm typecheck → 0
pnpm lint → 0
pnpm format:check → 0
pnpm docs:check → 0
pnpm deadcode → 0
git diff --check → 0
```

Verdict: accepted. This is the last change round: further P2/P3 findings are answered with
reasons on the PR rather than changed, per the workflow's P2/P3 policy.

## Round 10 — one fix from the independent gpt-6.2-sol review of `b83a3768`

Source: `codex exec review -m gpt-6.2-sol` on head `b83a3768` (exit 0, 1116 bytes; posted
verbatim on PR #188).

| # | Severity | Finding | Action |
| --- | --- | --- | --- |
| 1 | P2 | A Junction whose `contactAnchor` no longer matches its stored position kept its pin identity in the touch exemption, so two coincident Junctions of different Nets could hide a foreign contact. | Fixed: an anchor counts only while the resolver draws the Junction at the pin (`resolveEndpointConnection(...).gridLanding` equals the stored position), which is the same test the resolver applies; a stale anchor is compared by Junction id. New test "reports coincident Junctions whose pin anchors are stale", validated with the model schema. |

Acceptance rerun by Opus:

```text
pnpm build → 0
pnpm vitest run packages/auto-layout → 0; 100 files, 1360 tests passed
pnpm test:slow → 0; 6 files, 25 tests passed, 151.31 s
node tmp/t208/plan-hashes.mjs --out tmp/t208/f10-after.json --check tmp/t208/baseline.json → 0
  "48 plans, 0 changed against tmp/t208/baseline.json; delivered drawings with a foreign vertex touch: 0"
node tmp/t208/prof-summary.mjs tmp/t208/prof/f10.cpuprofile → auditRouting 4.0 %, visiblePinContacts 0.5 %
pnpm typecheck → 0
pnpm lint → 0
pnpm format:check → 0
pnpm docs:check → 0
pnpm deadcode → 0
git diff --check → 0
```

Verdict: accepted. The audit's rule set is closed; later P2/P3 findings are answered with
reasons on the PR instead of changed.

## Round 11 — one fix from the independent gpt-6.2-sol review of `3353d3dd`

Source: `codex exec review -m gpt-6.2-sol` on head `3353d3dd` (exit 0, 928 bytes; posted
verbatim on PR #188).

| # | Severity | Finding | Action |
| --- | --- | --- | --- |
| 1 | P2 | On drawings with many wide bus Routes whose bounds overlap, `sameNets` copied and scanned the member set for every equal-set pair; 500 parallel 256-lane Routes took about 120 ms against 5 ms at base, with identical results. | Fixed: each Route's Net set becomes one canonical identity string (sorted, length-prefixed Net ids) built once and cached, so a pair costs a string comparison; scalar pairs keep the allocation-free `netId` comparison. No behavior change: unit suite, hashes and all rule tests unchanged. |

Acceptance rerun by Opus:

```text
pnpm build → 0
pnpm vitest run packages/auto-layout → 0; 100 files, 1360 tests passed
pnpm test:slow → 0; 6 files, 25 tests passed, 164.59 s
node tmp/t208/plan-hashes.mjs --out tmp/t208/f11-after.json --check tmp/t208/baseline.json → 0
  "48 plans, 0 changed against tmp/t208/baseline.json; delivered drawings with a foreign vertex touch: 0"
node tmp/t208/prof-summary.mjs tmp/t208/prof/f11.cpuprofile → auditRouting 4.1 %, visiblePinContacts 0.5 %
pnpm typecheck → 0
pnpm lint → 0
pnpm format:check → 0
pnpm docs:check → 0
pnpm deadcode → 0
```

Verdict: accepted. Final rule set; later findings get reasons on the PR.

## Round 12 — two fixes from the independent gpt-6.2-sol review of `aad09382`

Source: `codex exec review -m gpt-6.2-sol` on head `aad09382` (exit 0, 1675 bytes; posted
verbatim on PR #188). Both findings concern round 11's own cache.

| # | Severity | Finding | Action |
| --- | --- | --- | --- |
| 1 | P2 | A bus whose lanes all sit on one Net got key `1|…` while a scalar wire on that Net got `1:…`, so the pair was compared and a same-Net T contact was reported unsafe. | Fixed: one encoder for every Route (`count|` plus sorted, length-prefixed Net ids), so a single-Net bus and a scalar wire on that Net share a key. New test "accepts a bus and a scalar wire whose lanes all sit on one Net", validated with the model schema. |
| 2 | P2 | Pairwise comparison still scanned separately built key strings; 500 parallel 256-lane buses took 44–54 ms against 4–6 ms at base. | Fixed: each distinct key is interned to one integer once per audit and pairs compare integers. |

Acceptance rerun by Opus:

```text
pnpm build → 0
pnpm vitest run packages/auto-layout → 0; 100 files, 1361 tests passed
pnpm test:slow → 0; 6 files, 25 tests passed, 182.96 s
node tmp/t208/plan-hashes.mjs --out tmp/t208/f12-after.json --check tmp/t208/baseline.json → 0
  "48 plans, 0 changed against tmp/t208/baseline.json; delivered drawings with a foreign vertex touch: 0"
node tmp/t208/prof-summary.mjs tmp/t208/prof/f12.cpuprofile → auditRouting 4.0 %, visiblePinContacts 0.6 %
pnpm typecheck → 0
pnpm lint → 0
pnpm format:check → 0
pnpm docs:check → 0
pnpm deadcode → 0
```

Verdict: accepted. Final rule set; later findings get reasons on the PR.

## Round 13 — one fix from the independent gpt-6.2-sol review of `0dcfeb8e`

Source: `codex exec review -m gpt-6.2-sol` on head `0dcfeb8e` (exit 0, 916 bytes; posted
verbatim on PR #188).

| # | Severity | Finding | Action |
| --- | --- | --- | --- |
| 1 | P2 | Two buses carrying the same lanes in another order (`[A, B]` and `[B, A]`) got one key, so the overlap check was skipped although their trunks lie on top of each other and the member mappings are ordered. | Fixed: collinear overlap follows the same representative-Net rule as crossings (`netId` differs), while only the contact check uses Net-set equality. New test "reports overlapping buses whose lanes are the same set in another order", validated with the model schema. |

Acceptance rerun by Opus:

```text
pnpm build → 0
pnpm vitest run packages/auto-layout → 0; 100 files, 1362 tests passed
pnpm test:slow → 0; 6 files, 25 tests passed, 168.86 s
node tmp/t208/plan-hashes.mjs --out tmp/t208/f13-after.json --check tmp/t208/baseline.json → 0
  "48 plans, 0 changed against tmp/t208/baseline.json; delivered drawings with a foreign vertex touch: 0"
node tmp/t208/prof-summary.mjs tmp/t208/prof/f13.cpuprofile → auditRouting 4.1 %, visiblePinContacts 0.6 %
pnpm typecheck → 0
pnpm lint → 0
pnpm format:check → 0
pnpm docs:check → 0
pnpm deadcode → 0
```

Verdict: accepted. Final rule set; later findings get reasons on the PR.

## Round 14 — one fix from the independent gpt-6.2-sol review of `7d0233a2`

Source: `codex exec review -m gpt-6.2-sol` on head `7d0233a2` (exit 0, 899 bytes; posted
verbatim on PR #188).

| # | Severity | Finding | Action |
| --- | --- | --- | --- |
| 1 | P2 | Two buses whose lanes are the same Nets in another order (`[A, B, C]` and `[B, A, C]`) were treated as equivalent by the sorted set key, so their contact at coincident Junctions went unreported although the member mappings are ordered. | Fixed: bus-to-bus contacts compare an ordered lane key; bus-versus-scalar keeps the set key (a single-Net bus matches that wire), and scalar pairs keep the Net-id comparison. The shared-endpoint exemption and crossing counts are unchanged. New test "reports two buses carrying the same lanes in another order"; `twoBuses` now derives each Route's and Junction's Net from its first lane, as the model requires. |

Acceptance rerun by Opus:

```text
pnpm build → 0
pnpm vitest run packages/auto-layout → 0; 100 files, 1363 tests passed
pnpm test:slow → 0; 6 files, 25 tests passed, 170.78 s
node tmp/t208/plan-hashes.mjs --out tmp/t208/f14-after.json --check tmp/t208/baseline.json → 0
  "48 plans, 0 changed against tmp/t208/baseline.json; delivered drawings with a foreign vertex touch: 0"
node tmp/t208/prof-summary.mjs tmp/t208/prof/f14.cpuprofile → auditRouting 3.9 %, visiblePinContacts 0.5 %
pnpm typecheck → 0
pnpm lint → 0
pnpm format:check → 0
pnpm docs:check → 0
pnpm deadcode → 0
```

Verdict: accepted. Final code change; further findings get reasons on the PR.

## Round 15 — one fix from the independent gpt-6.2-sol review of `8646c33a`

Source: `codex exec review -m gpt-6.2-sol` on head `8646c33a` (exit 0, 888 bytes; posted
verbatim on PR #188).

| # | Severity | Finding | Action |
| --- | --- | --- | --- |
| 1 | P2 | Two buses sharing their first lane (`[A, B]` and `[A, C]`) could lie on the same span between bus Junctions without an unsafe finding: the overlap check used the representative Net, and the shared Junctions exempted the endpoint touches. | Fixed: collinear overlap now uses the lane-aware comparison (`[A, B]` and `[B, A]` and `[A, B]` versus `[A, C]` are all reported); crossing counts keep the representative Net ids as `crossingsByNet` does. New test "reports two buses sharing their first lane that overlap", validated with the model schema. |

Acceptance rerun by Opus (`pnpm test:slow` ran before the final test-only type annotation;
the runtime code it exercises is identical):

```text
pnpm build → 0
pnpm vitest run packages/auto-layout → 0; 100 files, 1364 tests passed
pnpm test:slow → 0; 6 files, 25 tests passed, 147.38 s
node tmp/t208/plan-hashes.mjs --out tmp/t208/f15-after.json --check tmp/t208/baseline.json → 0
  "48 plans, 0 changed against tmp/t208/baseline.json; delivered drawings with a foreign vertex touch: 0"
pnpm typecheck → 0
pnpm lint → 0
pnpm format:check → 0
pnpm docs:check → 0
pnpm deadcode → 0
```

Verdict: accepted. This is the closing change; any further note is answered on the PR with
reasons rather than changed, per the P2/P3 policy.

## Round 16 — one fix from the independent gpt-6.2-sol review of `cfe76e90`

Source: `codex exec review -m gpt-6.2-sol` on head `cfe76e90` (exit 0, 1008 bytes; posted
verbatim on PR #188).

| # | Severity | Finding | Action |
| --- | --- | --- | --- |
| 1 | P2 | Near a 45-degree rotated pin, rounding can put a bend within the `1e-6` contact tolerance of another Net's segment; the exact-sign `properCrossing` check classified it as a crossing first, so the tolerant touch check never saw the contact. | Fixed: one `tolerantTouch` helper decides both classifications — a contact within the tolerance wins over a crossing, in `computeAuditRouting` and in `crossingsByNet`, so the rerouter's candidate list agrees with the audit. No new unit test: reproducing the rounding needs a diagonal-pin document the fixtures do not have; the reviewer's committed reproduction exercises it, and the 48-plan hashes plus the full suites verify no regression. |

Acceptance rerun by Opus:

```text
pnpm build → 0
pnpm vitest run packages/auto-layout → 0; 100 files, 1364 tests passed
pnpm test:slow → 0; 6 files, 25 tests passed, 147.18 s
node tmp/t208/plan-hashes.mjs --out tmp/t208/f16-after.json --check tmp/t208/baseline.json → 0
  "48 plans, 0 changed against tmp/t208/baseline.json; delivered drawings with a foreign vertex touch: 0"
node tmp/t208/prof-summary.mjs tmp/t208/prof/f16.cpuprofile → auditRouting 4.2 %, visiblePinContacts 0.5 %
pnpm typecheck → 0
pnpm lint → 0
pnpm format:check → 0
pnpm docs:check → 0
pnpm deadcode → 0
```

Verdict: accepted. Closing change; any later note is answered on the PR with reasons.

## Round 17 — one fix from the independent gpt-6.2-sol review of `92815cfd`

Source: `codex exec review -m gpt-6.2-sol` on head `92815cfd` (exit 0, 949 bytes; posted
verbatim on PR #188).

| # | Severity | Finding | Action |
| --- | --- | --- | --- |
| 1 | P2 | Round 16's tolerance veto ran four point-on-segment checks on every different-Net segment pair in `crossingsByNet`; 400 disjoint 20-segment Routes took about 660 ms against 92 ms at base. | Fixed: the exact straddle test runs first and rejects distant pairs cheaply; only a pair that would otherwise count as a crossing pays for the tolerance veto, so the two classifications stay consistent at the base cost. |

Acceptance rerun by Opus:

```text
pnpm build → 0
pnpm vitest run packages/auto-layout → 0; 100 files, 1364 tests passed
pnpm test:slow → 0; 6 files, 25 tests passed, 148.81 s
node tmp/t208/plan-hashes.mjs --out tmp/t208/f17-after.json --check tmp/t208/baseline.json → 0
  "48 plans, 0 changed against tmp/t208/baseline.json; delivered drawings with a foreign vertex touch: 0"
node tmp/t208/prof-summary.mjs tmp/t208/prof/f17.cpuprofile → auditRouting 4.1 %, visiblePinContacts 0.5 %
pnpm typecheck → 0
pnpm lint → 0
pnpm format:check → 0
pnpm docs:check → 0
pnpm deadcode → 0
```

Verdict: accepted. Closing change; later notes are answered on the PR with reasons.

## Round 18 — one fix from the independent gpt-6.2-sol review of `84eb50e6`

Source: `codex exec review -m gpt-6.2-sol` on head `84eb50e6` (exit 0, 1074 bytes; posted
verbatim on PR #188).

| # | Severity | Finding | Action |
| --- | --- | --- | --- |
| 1 | P2 | Long Routes whose overall bounds overlap but whose segments are disjoint still paid `tolerantTouch` per segment pair and repeated the checks inside `unsafeTouch`; 400 disjoint staircase Routes took 1.25–1.37 s against 0.25 s at base. | Fixed: each segment pair pays a tolerance-padded bounding-box test first; the four on-segment results are computed once and passed to `unsafeTouch`, which no longer recomputes them. |

Acceptance rerun by Opus:

```text
pnpm build → 0
pnpm vitest run packages/auto-layout → 0; 100 files, 1364 tests passed
pnpm test:slow → 0; 6 files, 25 tests passed, 148.25 s
node tmp/t208/plan-hashes.mjs --out tmp/t208/f18-after.json --check tmp/t208/baseline.json → 0
  "48 plans, 0 changed against tmp/t208/baseline.json; delivered drawings with a foreign vertex touch: 0"
node tmp/t208/prof-summary.mjs tmp/t208/prof/f18.cpuprofile → auditRouting 4.0 % (base 4.3 %), segmentsNear 0.0 %
pnpm typecheck → 0
pnpm lint → 0
pnpm format:check → 0
pnpm docs:check → 0
pnpm deadcode → 0
git diff --check → 0
```

Verdict: accepted. Closing change; later notes get reasons on the PR.

## Round 19 — one fix from the independent gpt-6.2-sol review of `1328a886`

Source: `codex exec review -m gpt-6.2-sol` on head `1328a886` (exit 0, 985 bytes; posted
verbatim on PR #188).

| # | Severity | Finding | Action |
| --- | --- | --- | --- |
| 1 | P2 | With `segmentsNear` in place, the pair loop still ran the overlap and crossing tests and allocated a four-element array for every distant pair; 400 disjoint staircase Routes took 392–1,073 ms against 240–250 ms at base. | Fixed: a segment pair whose padded bounds miss is skipped before any geometry test, so distant pairs cost one bounds comparison. |

Acceptance rerun by Opus:

```text
pnpm build → 0
pnpm vitest run packages/auto-layout → 0; 100 files, 1364 tests passed
pnpm test:slow → 0; 6 files, 25 tests passed, 147.65 s
node tmp/t208/plan-hashes.mjs --out tmp/t208/f19-after.json --check tmp/t208/baseline.json → 0
  "48 plans, 0 changed against tmp/t208/baseline.json; delivered drawings with a foreign vertex touch: 0"
node tmp/t208/prof-summary.mjs tmp/t208/prof/f19.cpuprofile → auditRouting 3.9 % (base 4.3 %), visiblePinContacts 0.5 %
pnpm typecheck → 0
pnpm lint → 0
pnpm format:check → 0
pnpm docs:check → 0
pnpm deadcode → 0
git diff --check → 0
```

Verdict: accepted. Final change; later notes get reasons on the PR.

## Round 20 — two fixes from the independent gpt-6.2-sol review of `875a0bec`

Source: `codex exec review -m gpt-6.2-sol` on head `875a0bec` (exit 0, 1744 bytes; posted
verbatim on PR #188).

| # | Severity | Finding | Action |
| --- | --- | --- | --- |
| 1 | P2 | The segment prefilter padded by a fixed `2e-6`, but `pointOnSegment` compares cross and dot products against `1e-6`; on short fractional segments the reachable distance grows as the segment shortens, so the prefilter could drop a contact the exact test accepts. | Fixed: the padding follows `routeBounds`' rule, `2·epsilon / shortest span`, so a short segment keeps every pair the exact test can accept while long ones still skip cheaply. |
| 2 | P3 | The Junction-anchor pass resolved every anchored Junction eagerly, scanning `document.instances` per anchor; 2,000 placed resistors with 2,000 anchored Junctions took about 11 ms per audit. | Fixed: resolution is deferred to the first touch that names the Junction and memoized, with an instance index built on first use. |

Acceptance rerun by Opus:

```text
pnpm build → 0
pnpm vitest run packages/auto-layout → 0; 100 files, 1364 tests passed
pnpm test:slow → 0; 6 files, 25 tests passed, 174.39 s
node tmp/t208/plan-hashes.mjs --out tmp/t208/f20-after.json --check tmp/t208/baseline.json → 0
  "48 plans, 0 changed against tmp/t208/baseline.json; delivered drawings with a foreign vertex touch: 0"
node tmp/t208/prof-summary.mjs tmp/t208/prof/f20.cpuprofile → auditRouting 4.0 % (base 4.3 %), visiblePinContacts 0.5 %
pnpm typecheck → 0
pnpm lint → 0
pnpm format:check → 0
pnpm docs:check → 0
pnpm deadcode → 0
git diff --check → 0
```

Verdict: accepted.

## Round 21 — a bend at the boundary of an overlap

The independent review of `ab617fec` reproduced a duplicate finding. A Route
can follow another Net's Route for one leg and then turn away. The common span
was reported as an overlap and the end of the same span as a touch. Candidate
acceptance uses the number of problems, so the duplicate could affect ranking.

The audit now records the overlap segment pairs and candidate contact points
for each Route pair. It reports a touch if at least one point lies outside all
of those overlaps. Two tests use committed Edit Engine transactions to cover
the boundary alone and a second contact away from the overlap.

Local verification passed the build, 1,366 auto-layout tests, 25 slow tests,
typecheck, lint, format, Markdown links, and dead-code checks. All 48 fixture
plans kept their edit hashes and diagnostics, with zero delivered foreign
vertex contacts. On the ltc3452 editor profile the audit accounted for 3.9%
of CPU samples (baseline 4.3%) and visible pin contacts for 0.5%.

## Round 22 — preserve the extremes of long fractional routes

The independent review of `2e75861d` found a P3 in the route-pair prefilter.
At million-unit coordinates, adding a long width to a fractional origin can
round the reconstructed edge inward. The audit then skips a foreign Route
starting at the exact endpoint. The regression uses a rotated resistor and two
distinct Junctions at that point. Before the fix it produced no finding.

The route bounds now retain and compare all four padded extrema directly.
The committed drawing reports one different-Net touch. All 49 tests across
the three focused suites pass.

