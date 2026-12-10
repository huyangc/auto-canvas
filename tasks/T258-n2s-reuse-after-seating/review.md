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
