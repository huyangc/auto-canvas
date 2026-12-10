# T258 — Algorithm B: decide authored-label reuse after marker seating

- Branch: `task/T258-n2s-reuse-after-seating` (task-created worktree `.claude/worktrees/T258-n2s-reuse-after-seating`)
- Base: `main` at `b6d56844`
- Status: approved (owner confirmed 2026-12-10)
- Plan review: self-checked against the code

## Goal

T256 (PR #250) lets the split-label planner reuse an authored label as a
supply piece's visible name only when the label text is within 80 units of
that piece's conductor. The planner makes that decision on the planned
document, before `markerSeats` may move a power marker and rewrite its route.
If seating moves the conductor away from the label, the label can end up
more than 80 units away. No split label was planned for that piece, so
`verifyVisibleSupplies` then refuses an otherwise valid drawing with
`NATIVE_SUPPLY_CONNECTION_OPEN`. Codex's review of PR #250 constructed this
case: a two-unit seat moved the gap from 79.12 to 81.12.

After this task, every reuse decision is checked again on the seated
document. Where the reused label is no longer near enough, the split label
the planner would otherwise have generated is added. The drawing then passes
with a generated label instead of being refused. Nothing changes when
seating moves nothing or when reused labels stay near.

## Context

- `packages/netlist2schematic-bridge/src/native-plan.ts`
  - The split-label loop runs at lines 1059–1135. For each Base Net piece
    of a multi-piece Logical Net, it picks an anchor (a device `host`, or
    `splitLabelFallback`).
  - It then calls `conductorHasNamingLabel(...)` (line 1092) when there is
    no device host or the net reused a marker (`reusedMarkerNets`, line
    568/712). If that returns true, `continue` skips the label.
  - Otherwise it emits two edits: `label(objectId, "net-label", ...)`, an
    `upsert_schematic_annotation` anchored to the host object with a
    `localOffset`, so the label follows a moved marker; and an
    `upsert_connectivity_evidence` name-claim with `scope: claimScope(group)`.
    Then it resets `preview` (T251).
  - `plannedDocument()` (line 1040) previews the plan's transaction (plus
    draft joins).
  - The plan object is built at lines 1143–1196. `NativePlan` is at lines
    92–120. The plan is an in-process object: only `apply.ts`, `marker-seats.ts`
    and tests read it. `transactionId` hashes `edits`.
  - `NativePlanCandidates.junctionGridFallback` (line 89) is a second
    complete plan, applied the same way.
- `packages/netlist2schematic-bridge/src/split-label.ts`
  - `conductorHasNamingLabel(doc, resolver, netId, target, endpoint,
    plannedDocument, claims)` makes the reuse decision. It requires a
    visible matching label whose binding is on the same physical component
    as `endpoint`, `labelNearBoundConductor` (80 units), and the scope rule.
    It works for any document returned by `plannedDocument`.
- `packages/netlist2schematic-bridge/src/apply.ts` `applyOnGrid`
  - It executes `plan.edits` (line 222), then `markerSeats` (line 240), then
    `after = seating.document` (line 246).
  - After that it checks identity and the electrical comparisons on `after`,
    then serializes and round-trips.
  - Later checks run on `saved`: `verifyMarkerPlacements`, the pin geometry
    (seat-aware), `auditRouting`, `verifyVisibleRouting`, and
    `verifyVisibleSupplies` (line 392).
  - The report includes `nativeMarkerSeats` (line 419).
- `packages/netlist2schematic-bridge/src/marker-seats.ts` `markerSeats`
  - It runs only while `auditRouting` reports unsafe problems.
  - For each power marker with exactly one incident route, it tries
    offsets (±2, ±4, ±span), moves the instance and rewrites that route
    with `set_route_path`. It keeps a move only if the move strictly
    reduces the audit problems.
  - It returns `{document, audit, transactions, actions, attempts}`.
    `actions` is empty when nothing moved.
- `visible-supplies.ts` `verifyVisibleSupplies` uses the same
  `labelNearBoundConductor`, so a generated split label next to the host
  satisfies it.
- Gallery (T256 rebased run): 521 complete / 1 draft / 139 refused. The
  planner never reuses an authored label in the gallery, so no gallery
  drawing should change.
- Tests: `test/split-label.test.ts` covers the T256 near/far cases;
  `test/marker-seats.test.ts` builds a seating scene by hand;
  `test/apply.test.ts` and `test/apply-fixture.ts` cover `applyNativePlan`.
- Known baseline: in the slow suite, the RC golden test in
  `test/plan.slow.test.ts` already fails on main (verified in T256). Two
  `engines:n2s:test` failures are known (failures=1, errors=1).

## Scope

Owned paths:

- `packages/netlist2schematic-bridge/src/native-plan.ts`
- `packages/netlist2schematic-bridge/src/split-label.ts`
- `packages/netlist2schematic-bridge/src/apply.ts`
- `packages/netlist2schematic-bridge/test/**` (new or changed tests and fixtures)
- `tasks/T258-n2s-reuse-after-seating/report.md`

Out of scope (do not change):

- `label-nearness.ts`: the 80-unit rule and its geometry stay as they are.
- `marker-seats.ts`: seating does not consider labels.
- `visible-supplies.ts`: the verifier stays the final judge.
- Authored claims, their scopes and authored annotations: never edited.
- Any change to what the planner decides before seating.

## Steps

1. **Record each reuse in the plan.** In `native-plan.ts`, when
   `conductorHasNamingLabel` returns true and the loop would `continue`, do
   not drop the label. Record a reuse entry instead:
   - `netId`, `name`, the target `{name, scope}` and the anchor
     `endpoint`;
   - which claim set was searched: `powerClaims` when there is a device
     host, all of `doc.connectivityEvidence` otherwise;
   - the two fallback edits that would otherwise have been pushed: the
     label annotation and its name claim, built with the same ids,
     anchor, offset and `claimScope(group)`. Factor the edit construction
     into one helper so the reuse path and the normal path cannot drift
     apart.

   Add an optional `labelReuses` field to `NativePlan`. Leave it out when no
   piece is reused, so plans and outputs for the gallery stay
   byte-identical. Do not add the fallback edits to `edits`, and leave
   `transactionId` as it is. Each plan, including `junctionGridFallback`,
   gets its own entries.
2. **Recheck after seating.** In `apply.ts`, add a step right after
   `markerSeats` and before `after` is used. Run it only when
   `seating.actions.length > 0` and `plan.labelReuses` is not empty.
   - Walk the entries in plan order. For each one, call
     `conductorHasNamingLabel` with `plannedDocument` returning the current
     seated document, and with the same `netId`, target, endpoint and claim
     set. Take the claim set from the original `document`, as the planner
     did.
   - Where it now returns false, apply that entry's fallback edits to the
     current document in their own `executeTransaction`. The actor is the
     adapter, and the transaction id is derived from `plan.transactionId`.
     Later entries are checked on the updated document, matching the
     planner's `preview = undefined`.
   - If the transaction is rejected, throw `NATIVE_TRANSACTION_REJECTED`
     the same way line 228 does.
   - `after` becomes the resulting document. All later checks then run on
     it unchanged.
   - Put this logic in a small exported function in `split-label.ts` (for
     example `restoreSeatedSplitLabels`), so it can be tested without a
     full apply.
3. **Report it.** Add the ids of the restored labels to the report, for
   example `nativeMarkerSeats.restoredSplitLabels`. Add the field only when
   it is non-empty, so reports for drawings without a restored label do not
   change.
4. **Tests.**
   - (a) A unit test of the function from step 2. Use a document where a
     reused authored label is within 80 units of the piece's stub. Seat
     the marker by a small move (as `markerSeats` would, with
     `move_instance` and `set_route_path`) so the label ends up more than
     80 units away. Expect the fallback label and claim to be added, and
     `verifyVisibleSupplies` to accept the result.
   - (b) The same document where the label stays near after the move:
     nothing is added.
   - (c) Without seating actions: nothing is added.
   - (d) Investigate: build an end-to-end `applyNativePlan` case where
     real seating takes a reused label from at most 80 units to more than
     80 units, for example from a `marker-seats.test.ts`-style scene with a
     footprint conflict and a free authored label 79 units from the stub.
     On main the drawing is refused with `NATIVE_SUPPLY_CONNECTION_OPEN`;
     after this task it should be complete with the generated label. If no
     such case can be built in reasonable effort, report why and keep
     (a)–(c).
   - Existing T256 near/far tests stay green unchanged.
5. **Gallery.** Run the corpus and compare it with the T256 baseline
   (commands below). Expect 521/1/139, 0 regressions and no byte
   differences outside the known variance drawings.

## Acceptance

Run from the repository root; all must pass.

```bash
export AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python"
pnpm engines:vendor:check            # expected: OK
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck   # expected: 0
pnpm vitest run packages/netlist2schematic-bridge scripts   # expected: all pass
pnpm vitest run --config vitest.config.ts --mode slow --project slow --maxWorkers=1 packages/netlist2schematic-bridge   # expected: only the known RC golden failure
pnpm engines:n2s:test                # expected: only the 2 known failures (failures=1, errors=1)
AUTO_CANVAS_TEST_DATABASE_URL=postgresql:///auto_canvas_test_2 pnpm test:local   # expected: all pass
pnpm n2s:corpus --result-policy editable --layout-budget adaptive --input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json --out-dir tmp/t258-after   # expected: exit 0
node tmp/compare-corpus.mjs tmp/t256-main tmp/t258-after   # expected: 521/1/139, regressed 0, differ 0 outside the variance list
```

Known adaptive-search variance drawings, which may differ for reasons
unrelated to this task: p7mrh78gjj, m7jcwrpkex, 7aevq3rx4z, 4fb59zv76m,
8pvqfhsxqr, ray97q5c2j, 9r4prxnen5. Report any difference there, and rerun
that drawing alone before attributing it to this task.

Behavioral checks:

- The step 4 tests show a reused label that seating pushes past 80 units
  gets the generated split label, and that nothing is added otherwise.
- `verifyVisibleSupplies` is unchanged and still refuses any piece that
  ends without a near visible name.

## Notes for the implementer

- Owner decisions carried from T256: the threshold is 80 absolute units;
  the verifier uses the same rule; marker labels are not deduplicated.
  Losing a visible name is worse than a redundant label. Algorithm B never
  publishes what `auditRouting` or the electrical comparison rejects.
- Do not try to make the planner predict seating, and do not add a safety
  margin to the 80-unit rule.
- The extra transaction adds only an annotation and a name claim of a name
  the group already has, so the electrical comparisons must still be equal.
  If they are not, stop and report; do not weaken a check.
- Inputs are staged by the lead: the gallery in `tmp/inputs/gallery/`, the
  Python in `tmp/n2s-venv/`, the baseline in `tmp/t256-main/` and the
  compare script in `tmp/compare-corpus.mjs`. Use test lane 2.
- Commit nothing; the lead reviews and commits.
