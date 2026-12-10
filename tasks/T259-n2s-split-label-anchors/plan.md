# T259 — Algorithm B: unambiguous split-label anchors on multi-pin hosts

- Branch: `task/T259-n2s-split-label-anchors` (task-created worktree `.claude/worktrees/T259-n2s-split-label-anchors`)
- Base: `main` at `92b7205e`
- Status: approved (owner confirmed 2026-12-10: fix in the shared Edit Engine)
- Plan review: self-checked against the code

## Goal

A split label must stay on the conductor it was generated for. This applies
to the planner's ordinary labels and to the labels that T258 restores after
seating. Today, when the Edit Engine partitions a Base Net, a net label
anchored to a part (an instance) can move onto an unrelated net. In that
case the part no longer has a pin on the label's net, and the engine picks
the part's first net by ID. The ID can belong to a pin that was never on
the label's net, such as a gate or another supply.

Codex reproduced this on PR #252. The partitioned-ground fixture completes
in native apply but fails in the editor's atomic replay (`browserResult`)
with conflicting Logical Net names.

After this task, a part-anchored label that loses its net in a partition
follows the fragment that holds that part's former pin on the net. It
never moves to a net that was not part of the original net.

## Context

- Retargeting rule: `packages/edit-engine/src/transaction-connectivity.ts`
  `retargetOwnerEvidenceAfterSplit` (line 429).
  - `partNetId` (lines 452–467) keeps the label's current net if the
    part still has a pin on it.
  - Otherwise it falls back to `objectNetId` → `instanceNetId` (lines
    434–441), the part's lowest net ID over all its pins. This fallback is
    the ambiguity.
  - The comment at lines 448–450 records an earlier instance of the same
    bug class: a substrate's hidden ground label moved onto the emitter's
    net.
- Callers, both in `packages/edit-engine/src/transaction-connectivity-rebuild.ts`:
  - Line 186 is the split path. It has `ids` (the split fragments) and
    `byEndpoint` (old endpoint → new net).
  - Line 463 is the final pass "Route-owned names and formal interfaces
    follow their final conductor". It loops every current net as
    `originalNetId`.
- Spec: docs/specs/connectivity-and-routing.md, "Completed-edit
  connectivity" (lines 115–120). After all geometry edits, one transient
  graph partitions and merges Base Nets and retargets labels.
- Existing tests: `packages/edit-engine/src/power-label-net-split.test.ts`.
  The case at line 221 is "stays on the Net where its part has a pin, not
  the part's first Net".
- Label anchors: `packages/model/src/schema/annotations.ts` lines 14–32.
  An anchor is `free`, `object` (objectId + localOffset), or `route`
  (routeId + legId + t). There is no pin-level anchor.
- Generated split labels (`packages/netlist2schematic-bridge/src/native-plan.ts`
  `splitLabelEdits`):
  - They are anchored with `anchor.kind: "object"` to the host object (a
    device instance, a power marker or a junction).
  - They carry the source Base Net ID in `netId`, in the `net-name`
    binding and in the claim.
  - Native apply runs them in the plan transaction. The editor replays them
    in one atomic transaction (`src/web-result.ts`, lines 101–108), together
    with the seat transactions and T258's restore transactions, which also
    use source IDs.
- T258's native restore (`split-label.ts` `restoreSeatedSplitLabels`) writes
  the host's current Base Net. The editor replay keeps the source IDs.
- Gallery (T258 run, `tmp/t258-main`): 521 complete / 1 draft / 139
  refused. Of the refusals, 83 are `NATIVE_ELECTRICAL_EQUIVALENCE_FAILED`.
  It is unknown whether any of them come from this retargeting.

## Scope

Owned paths:

- `packages/edit-engine/src/transaction-connectivity.ts`
- `packages/edit-engine/src/transaction-connectivity-rebuild.ts`
- `packages/edit-engine/src/power-label-net-split.test.ts` and new tests next to it
- `packages/netlist2schematic-bridge/src/**` and `packages/netlist2schematic-bridge/test/**`, only if step 3 needs them
- `tasks/T259-n2s-split-label-anchors/report.md`

Out of scope (do not change):

- The annotation schema (no new anchor kind).
- Retargeting of route-anchored labels, formal interfaces, bus members,
  power markers and MOS bulk defaults.
- The T256 80-unit rule, marker seating and `verifyVisibleSupplies`.

## Steps

1. **Investigate first and report**, before you change product code:
   - (a) Ordinary split labels. Build a fixture whose plan partitions a
     supply rail so that a device host's pin lands on a fragment with a new
     ID. The device must also have a pin on another net whose ID sorts
     first. Record what native apply and `browserResult` do on main.
   - (b) Gallery. Of the 83 `NATIVE_ELECTRICAL_EQUIVALENCE_FAILED`
     drawings in `tmp/t258-main`, how many have a part-anchored label
     retargeted by the `instanceNetId` fallback onto a net that was not a
     fragment of the label's original net? Instrument temporarily, then
     revert. List the drawing IDs.
2. **Fix the rule in the Edit Engine.** In `retargetOwnerEvidenceAfterSplit`,
   handle an object-anchored label on an instance that has no pin left on
   the label's net:
   - The label must follow a fragment of its original net, meaning the
     net of an instance pin that was on the original net before the
     partition.
   - If several of the instance's pins were on the original net and now
     sit on different fragments, pick the pin whose contact point is
     nearest to the label's anchor position. Break ties by net ID.
   - Use the old `instanceNetId` fallback only when no such pin exists.
     Never move the label to a net that was not part of the original net.
   - Carry the pre-partition membership from the call sites. The split
     path already has `byEndpoint`. For the final pass at line 463,
     investigate what membership is available and report it. If it has
     none, leave that pass as it is and say why.
   - Owner claims follow their annotation as they do today.
3. **Bridge.** With step 2, the editor replay of the T258 restore (source
   IDs) and of ordinary split labels should land on the host fragment. If
   it does not, make the smallest bridge change needed and report it.
   Do not add a new anchor kind.
4. **Tests.**
   - Edit Engine unit tests:
     - a multi-pin part whose pin moves to a new fragment, with another
       pin on a lower-ID net: the label follows the fragment;
     - two of the part's pins on different fragments: the nearest one wins;
     - no pin formerly on the net: the old fallback is unchanged;
     - the existing substrate case still passes.
   - Bridge tests:
     - the PR #252 multi-pin partition case: native apply and
       `browserResult` both complete, with the restored label on the host
       piece;
     - the step 1(a) ordinary-label fixture now completes, or stays refused
       for a reason that you report.
5. **Gallery.** Run the corpus and compare with the T258 baseline.
   - Expected: 0 regressions.
   - Any newly complete drawing must also pass the lead's visual check.
   - Report every byte difference outside the variance list, with its
     cause.

## Acceptance

Run from the repository root; all must pass.

```bash
export AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python"
pnpm engines:vendor:check            # expected: OK
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck   # expected: 0
pnpm vitest run packages/edit-engine packages/netlist2schematic-bridge scripts   # expected: all pass
pnpm vitest run --config vitest.config.ts --mode slow --project slow --maxWorkers=1 packages/netlist2schematic-bridge   # expected: only the known RC golden failure
pnpm engines:n2s:test                # expected: only the 2 known failures (failures=1, errors=1)
AUTO_CANVAS_TEST_DATABASE_URL=postgresql:///auto_canvas_test_2 pnpm test:local   # expected: all pass
pnpm n2s:corpus --result-policy editable --layout-budget adaptive --input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json --out-dir tmp/t259-after   # expected: exit 0
node tmp/compare-corpus.mjs tmp/t258-main tmp/t259-after   # expected: regressed 0; every difference explained
```

Known adaptive-search variance drawings, which may differ for reasons
unrelated to this task: p7mrh78gjj, m7jcwrpkex, 7aevq3rx4z, 4fb59zv76m,
8pvqfhsxqr, ray97q5c2j, 9r4prxnen5. Rerun a differing drawing alone before
attributing it to this task.

Behavioral checks:

- In the editor (`test:local`), splitting a wire still moves labels exactly
  as before whenever the part keeps a pin on the label's net, or when no
  pin of the part was on it.

## Notes for the implementer

- This changes shared Edit Engine behavior that Algorithm A and manual
  editing also use. Keep the change limited to the fallback case.
  Existing edit-engine tests must not be weakened.
- Owner rules: Algorithm B never publishes what `auditRouting` or the
  electrical comparison rejects. Authored claim scopes never change. Losing
  a visible name is worse than a redundant label.
- Inputs are staged by the lead:
  - the gallery in `tmp/inputs/gallery/`;
  - Python in `tmp/n2s-venv/`;
  - the baseline in `tmp/t258-main/`;
  - the compare script in `tmp/compare-corpus.mjs`.

  Use test lane 2.
- The corpus runner resumes from existing results. Use a fresh output
  directory.
- Commit nothing. The lead reviews and commits.
