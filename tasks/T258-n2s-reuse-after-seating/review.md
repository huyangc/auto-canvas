# T258 review

## Round 1 — codex gpt-6.2-astra — accepted

Diff stays in owned paths (`native-plan.ts`, `split-label.ts`, `apply.ts`,
`test/split-label.test.ts`).

- Planner: label construction factored into `labelEdit` / `splitLabelEdits`;
  a reused piece records `labelReuses` with its fallback edits; the field is
  omitted when empty and `transactionId` still hashes only `edits`.
- Apply: `restoreSeatedSplitLabels` runs after `markerSeats` only when seating
  moved something and the plan has reuses; it rechecks with
  `conductorHasNamingLabel` on the seated document and applies the fallback
  in its own transaction.
- Accepted deviation: `web-result.ts` replays
  `nativeMarkerSeats.transactions` as the editor's atomic transaction, so
  the restore transactions are appended there; without them the browser
  replay would reproduce the refusal. Covered by the end-to-end test.
- Note (not blocking): a restored claim skips `claimScope`'s
  `generatedScopes` bookkeeping. Its scope value is the same
  (`effectiveScope`); only formal supply groups could differ, and their
  marker claims already record the scope.
- Tests use real seating (marker y 142 → 140, gap 79.12 → 81.12): restore,
  still-near and no-seat cases plus an end-to-end `applyNativePlan` and
  `browserResult` check. Codex reports the same fixture is refused on main
  with `NATIVE_SUPPLY_CONNECTION_OPEN`.

Lead acceptance rerun (all as expected):

- vendor check, format, docs, lint, deadcode, typecheck: 0
- bridge + scripts: 441 passed
- slow: only the known RC golden failure (`plan.slow.test.ts`)
- `engines:n2s:test`: 0 (known failures only)
- `test:local`: 11059 passed, 7 skipped
- gallery `tmp/t258-lead` vs `tmp/t256-main`: 521/1/139 both, regressed 0,
  differ 0, 1042 files checked

## Round 2 — changes requested (PR #252 codex review)

Owner chose: fix P2-1, rebut P2-2.

Must fix:

1. **Restored label on the host piece's current Base Net**
   (`split-label.ts` `restoreSeatedSplitLabels`). When the plan transaction
   partitions a routed supply rail, the host endpoint can land on a fragment
   with a new Base Net ID, but `reuse.edits` still name the source Base Net.
   The native restore then labels the sibling stub and apply still throws
   `NATIVE_SUPPLY_CONNECTION_OPEN`.
   - In native apply, resolve the host endpoint's current Base Net on the
     seated document. Use that ID in the annotation `netId`, its
     `net-name` binding and the claim `netId`. Also use the current net
     for the recheck: pass it to `conductorHasNamingLabel` if the reused
     label's saved claim moved with the fragment. Investigate this and
     report what the saved claim's `netId` is after a partition.
   - Keep the original (source) IDs in the transactions appended to
     `nativeMarkerSeats.transactions`. The editor replays them inside one
     atomic transaction, before the Edit Engine partitions the rail
     (docs/specs/connectivity-and-routing.md, lines 115–120). Check this
     with the browser replay.
   - Done means a regression test where the plan partitions the supply
     rail and the reused label's host is on the renamed fragment. Native
     apply then completes with the label on the host piece, and
     `browserResult` also completes. The existing T258 tests stay green.
   - Run the full acceptance again, gallery included (expected unchanged:
     521/1/139, 0 regressions, 0 differences).

Not fixed (rebutted on the PR):

- P2-2, a rerun overwriting a customized split label with the same
  deterministic ID. The planner's normal path on main already upserts the
  same deterministic split-label ID on every run: the host path searches
  only power-marker claims, or skips the check entirely when the marker
  was not reused. Restore matches that behavior. Keeping user edits to
  generated labels is a planner-wide question and belongs in its own task.

## Round 2 result — accepted

- `restoreSeatedSplitLabels` resolves the host endpoint's current Base Net on
  the seated document. It uses that net for the native annotation, its
  binding and its claim, and for the recheck (`savedNetId`). The editor
  replay transactions keep the source IDs.
- Investigation: after a partition, the reused label's saved claim follows
  its host onto the renamed fragment.
- The new regression test partitions the rail: the native apply and the
  browser both complete, and the near case adds nothing.
- Lead rerun: all checks 0; bridge + scripts 443 passed; slow suite only
  the known RC golden failure; `test:local` 11061 passed; gallery
  521/1/139, regressed 0, differ 0.
