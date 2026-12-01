# T208 report — round 2

## Summary

The routing audit indexes pin coordinates and reuses the contact points already resolved for Route endpoints. Signal and rail reroutes preserve the incumbent and carry refinement accounting onto the accepted candidate. The seven held-out fixtures run with both the omitted search and the editor's explicit default.

## Steps

| Step | Status | Evidence |
| --- | --- | --- |
| 1 | done | A closed segment-end contact produces one diagnostic per different-Net Route pair. Disjoint Route envelopes skip the narrow geometry tests. |
| 2 | done | Each audit indexes terminal Base Net membership from the same Net terminal records used by the topology projection. It searches pins by row, column or diagonal bounds and checks visibility on actual foreign contacts. |
| 3 | done | Real transactions exercise seven contact cases. Three two-pair X drawings cover the interaction and separated controls. |
| 4 | done | Rechecked each caller before editing the reroute. The table below records the original dependency. |
| 5–6 | done | An accepted reroute returns the winning result with independent diagnostics and refinement accounting. The alternate previews that return value and skips an unchanged result by identity. |
| 7 | done | Rip-up tests cover unchanged and improved results, original edits and score, translation, separate diagnostics, and the intact-connection guard. |
| 8 | done | Both search modes run the same held-out assertions. The editor mode has its own recorded crossing ceilings and hang timeout. |
| 9 | done | R87 and R144 document contact handling. The testing guide describes both slow-suite modes. |
| 10 | done | All acceptance commands passed. The 48 plans match the baseline, and both timing and profile bounds held. |

## Review findings addressed

1. Removed the extra topology projection and endpoint-object lookup from the pin scan. The index includes pins without a Base Net. Related Route members, no-connect markers and symbol visibility retain their eligibility rules.
2. Followed the amended step 4 exception and migrated the portfolio alternate that consumed mutated edits.
3. Renamed the coincident-bend case to describe the two bends that share a position. Its assertions are unchanged.

## Acceptance results

Final build measurements are from this worktree on `task/T208-routing-audit-hardening`.

```text
pnpm build → 0
  apps/editor build: Done
node tmp/t208/plan-hashes.mjs --out tmp/t208/after.json --check tmp/t208/baseline.json → 0
  48 plans, 0 changed against tmp/t208/baseline.json; delivered drawings with a foreign vertex touch: 0
node tmp/t208/plan-hashes.mjs --one ltc3452:editor → 0 on each of three consecutive runs
  ms: 37036, 37021, 37016
  Each returned 219 edits, 11 crossings, 18 bends, zero unsafe problems, missing connections, floating pins or foreign vertex contacts.
node --cpu-prof --cpu-prof-dir=tmp/t208/prof --cpu-prof-name=final.cpuprofile tmp/t208/plan-hashes.mjs --one ltc3452:editor → 0
  ms: 37637, hash: fe53d2e7e315fff29ae699f89be9f1ce1ad8735cc88066f2a4631a12380bf7e7
node tmp/t208/prof-summary.mjs tmp/t208/prof/final.cpuprofile '^(auditRouting|visiblePinContacts|buildEndpointObjectLookup)' → 0
  1501 ms  4.0% auditRouting
  1215 ms  3.2% buildEndpointObjectLookup
   187 ms  0.5% visiblePinContacts
```

The 16 editor rows total **99,317 ms** in `tmp/t208/after.json` versus **97,476 ms** in `tmp/t208/baseline.json` (+1,841 ms, +1.9%). Those totals come from the checker's concurrent fixture runs. In isolation the fastest `ltc3452` editor plan took **37.016 s** against a 38.0 s ceiling. An additional build of the base package at `317a6a5d` took 36.524 s in this session. The final audit's inclusive share is 0.3 percentage points below the recorded 4.3% base. The endpoint-object builder's share is process-wide. Traversing the final profile's child nodes found zero calls to that builder sampled below `visiblePinContacts`.

```text
pnpm vitest run packages/auto-layout → 0
  Test Files  100 passed (100)
  Tests  1348 passed (1348)
  Duration  27.08s
pnpm test:slow → 0
  Test Files  6 passed (6)
  Tests  25 passed (25)
  Duration  151.67s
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
```

`git diff --check` passed. The nine tracked changes from `git diff --stat` and the two untracked files (the audit tests and this report) are all owned paths.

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

None.
