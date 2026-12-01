# T208 report — round 3

## Summary

The routing audit accepts a bus Route that starts on its aggregate port and a scalar member tap that ends or starts at the bus Junction. A second contact between the same Routes elsewhere still produces one unsafe finding.

## Steps

| Step | Status | Notes |
| --- | --- | --- |
| 1 | done | The segment-pair scan checks the contact point against both Routes' explicit Junction endpoints. Overlap and proper-crossing checks retain their original behavior. |
| 2 | done | The pin index collects a set of Base Net IDs for each plain terminal key. Each scalar wire or bus lane can match a member of the set. |
| 3 | done | Four additional bus cases cover an aggregate port, a scalar wire on its interior member, a shared Junction and a second contact away from it. The existing scalar and cross-coupled regressions remain in the suite. |
| 4 | done | Rechecked all eight callers listed below. |
| 5–7 | done | Round 2 implemented reroute ownership, migrated the portfolio caller and added the rip-up regression tests. |
| 8 | done | The slow suite exercises all seven held-out fixtures in both search modes. |
| 9 | done | R87 now specifies the shared Junction exception and how aggregate pins match member Nets. R144 and the testing guide retain the round 2 changes. |
| 10 | done | All acceptance commands passed. The final timing series reached 37.855 s against the 38.0 s ceiling. |

## Review findings addressed

1. Every member-qualified terminal contributes its Base Net to the visible pin. A Route is related if any lane shares a Base Net with that pin. An empty membership still yields a foreign contact.
2. The audit exempts each contact at the resolved point of a Junction referenced by both Routes, independent of the selected member. It continues scanning the pair for other contacts.
3. The new cases use model terminals, member Junctions and Routes built with `createRoutePath`. Before the fix, the aggregate-port case reported a foreign pin and the tapped bus also reported a different-Net touch. The control now requires exactly one unsafe finding for the off-Junction contact.

## Acceptance results

All timings below are from this round. The 16 editor rows total **102,486 ms** in `tmp/t208/after.json` and **97,476 ms** in `tmp/t208/baseline.json` (+5,010 ms, +5.1%) when the checker runs the fixture jobs concurrently.

```text
pnpm build → 0
  apps/editor build: Done
pnpm vitest run packages/auto-layout → 0
  Test Files  100 passed (100)
  Tests  1352 passed (1352)
  Duration  25.00s
pnpm test:slow → 0
  Test Files  6 passed (6)
  Tests  25 passed (25)
  Duration  188.46s
node tmp/t208/plan-hashes.mjs --out tmp/t208/after.json --check tmp/t208/baseline.json → 0
  48 plans, 0 changed against tmp/t208/baseline.json; delivered drawings with a foreign vertex touch: 0
pnpm typecheck → 0
  $ tsc -p tsconfig.check.json --noEmit
pnpm lint → 0
  oxlint: 2188 files, 0 errors, 4362 warnings
pnpm format:check → 0
  All matched files use Prettier code style!
pnpm docs:check → 0
  Validated local Markdown links in 73 files
pnpm deadcode → 0
  Tag hints (1)
  Unused tag in packages/edit-engine/src/transaction.ts: previewPlannerTransaction → @internal
node tmp/t208/plan-hashes.mjs --one ltc3452:editor → 0 on all three runs
  ms: 38552, 38362, 38403
  Each plan had 219 edits, 11 crossings, 18 bends and zero unsafe problems, missing connections, floating pins or foreign vertex contacts.
node --cpu-prof --cpu-prof-dir=tmp/t208/prof --cpu-prof-name=final.cpuprofile tmp/t208/plan-hashes.mjs --one ltc3452:editor → 0
  ms: 39688, hash: fe53d2e7e315fff29ae699f89be9f1ce1ad8735cc88066f2a4631a12380bf7e7
node tmp/t208/prof-summary.mjs tmp/t208/prof/final.cpuprofile '^(auditRouting|visiblePinContacts|buildEndpointObjectLookup)' → 0
  1607 ms  4.0% auditRouting
  1235 ms  3.1% buildEndpointObjectLookup
   228 ms  0.6% visiblePinContacts
```

The audit's 4.0% inclusive share is 0.3 percentage points below the recorded 4.3% base. Traversing the profile found zero `buildEndpointObjectLookup` nodes below `visiblePinContacts`.

The first timing series exceeded the 38.0 s wall-clock ceiling. To check the environment, I built the base package from `317a6a5d` in a temporary directory in this worktree and ran the same checker with the installed dependencies. The base took 44.504 s. The three consecutive round 3 runs immediately afterward took 47.027 s, 46.263 s and 46.356 s. All four returned the recorded edit hash.

After a one-minute idle interval, the final three consecutive runs of `node tmp/t208/plan-hashes.mjs --one ltc3452:editor` exited 0 in **38.401 s, 38.061 s and 37.855 s** of measured planning time. All returned the same hash and drawing metrics. The fastest passed the 38.0 s ceiling by 145 ms.

`git diff --check` passed. The round 3 diff touches four owned paths: the routing audit, its tests, R87 and this report.

## Investigation results

The table records membership in the identity-based `finishedLabels` set and downstream reads of the input. Line numbers refer to the pre-change code.

| Caller | Already in `finishedLabels`? | Needs the input mutated? | Evidence |
| --- | --- | --- | --- |
| Deep signals, `auto-layout.ts:936` | No | No | Passes a fresh spread and compares the returned edits to the incumbent's saved edits. |
| Hanan, `auto-layout.ts:985` | No | No | Passes a fresh spread of the current result and reads the returned edits. |
| Drafting groups, `auto-layout.ts:1858` | No | No | `seatDraftingGroups` constructs a new trial before the callback. The callback guards the reroute against that trial and then finishes the selected result. |
| Partition, `auto-layout.ts:3165` | No | No | Compaction and facing produce the baseline before label finishing. The intact guard consumes both the original and the returned candidate. |
| Portfolio, `auto-layout.ts:3176` | No | No | Uses the same pre-label baseline. The later strategy and translation reads use the guarded return value. |
| Portfolio incumbent, `reroute-portfolio.ts:33` | No | No | Receives the caller's pre-label baseline and already uses the returned winner. |
| Portfolio alternate, `reroute-portfolio.ts:82` | No | **Yes, before step 6** | Finishes a fresh spread through `finalizeFacing`. It previously discarded the reroute return, checked the input's edits and previewed them. Step 6 migrates all three reads. |
| Exact-seat trial, `auto-layout.ts:3389` | No | No | Hits return from the seat cache before this call. A new seat passes through facing, rerouting and then `finishLabels`. The preview uses the returned edits. |

## Deviations and open questions

The pin index reads Base Net membership from `document.nets` as accepted in round 2. Round 3 groups those records by visible pin to include all member Nets.
