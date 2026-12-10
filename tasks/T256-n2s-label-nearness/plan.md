# T256 — Algorithm B: nearness rule for reusing authored labels

- Branch: `task/T256-n2s-label-nearness` (worktree directory `T254-n2s-label-nearness`; renumbered because T254 was taken)
- Base: `main` at `804fa212`
- Status: approved (owner confirmed 2026-12-10: 80 units, verifier too, no marker dedupe)
- Plan review: self-checked against the code

## Goal

Algorithm B must count an authored label as the visible name of a supply
conductor only when the label's text is drawn near that conductor. Today
electrical binding alone decides. `resolveNetLabelBinding` binds a label to
the nearest same-net wire or endpoint with no distance limit, so a label
drawn far away still "names" a conductor. That has two effects:

- The split-label planner skips the generated label, so the piece shows no
  name near its symbol. This happens for the first piece on main and, since
  T251, for later pieces too (PR #245 review).
- The supply verifier accepts the far label as the piece's visible naming
  owner.

After this task, both decisions use one shared nearness rule. A far authored
label no longer suppresses a generated split label and no longer satisfies
the verifier. Logical Nets, names and claim scopes stay as they are.

## Context

- `packages/netlist2schematic-bridge/src/split-label.ts`
  - `visibleNamingLabelBinding` (line 98) checks that the label is visible,
    on the net and has the right name, then returns
    `resolveNetLabelBinding(...)`.
  - `conductorHasNamingLabel` (line 132) is the reuse decision. It finds a
    matching claim, binds the label on the planned document, requires the
    binding to be on the same physical component as the host `endpoint`, and
    then applies the scope rule. Its only caller is the split-label loop in
    `src/native-plan.ts` (call at line 1092).
- `packages/netlist2schematic-bridge/src/visible-supplies.ts`,
  `verifyVisibleSupplies` (line 248), collects naming-owner points per supply
  net:
  - net-label owners use `resolveNetLabelBinding` directly (line 331) and are
    pushed when visible;
  - power-marker claims whose object is a Power Label annotation use
    `visibleNamingLabelBinding` (line 341);
  - markers (`ground`, `vdd-port` instances) push their pin contacts.

  `verifySupplyConductors` (line 30) then requires every physical wire group
  of the net to hold an owner, and a split piece needs at least one owner
  (`NATIVE_SUPPLY_CONNECTION_OPEN`).

- `packages/derived/src/net-label.ts:28` `resolveNetLabelBinding`:
  - route anchors bind to their route and junction anchors to their junction;
  - otherwise it takes `resolveVisualAnchor(...).position` (object origin plus
    `localOffset`, or a free position) and picks the nearest same-net route
    segment, then the nearest endpoint, with no limit.
- Text box: `resolveAnnotationPresentation(document, resolver, annotation,
resolveDocumentStyleProfile(document.presentation), routing).inkBounds`
  (`packages/derived/src/annotation-presentation.ts:137`). This is what
  `label-clearance.ts` measures.
- Existing "far" line: `VISUAL_LABEL_OWNER_DISTANCE`
  (`packages/derived/src/label-clearance.ts:311`) reports an attached label
  whose ink is more than `grid * 8` from its owner part.
  - The default document grid is 10 (`packages/model/src/factories.ts:34`).
  - Algorithm B often refines a saved document's grid to 1 or 2. A rule in
    grid pitches would then shrink to 8–16 units, so this task uses absolute
    document units.
- Gallery measurement on main `804fa212` (temporary probe, not committed;
  baseline outputs in `tmp/t254-main`, results 521 complete / 1 draft / 139
  refused):
  - `conductorHasNamingLabel` never reaches the reuse stage in any gallery
    drawing, so the planner change is constructed-case only.
  - The verifier counts 184 authored labels in 181 drawings as naming owners,
    almost all free-anchored Power Labels. 173 of them are more than 32
    pitches from the conductor they name: they stay at their old coordinates
    while B moves the parts.
  - In every complete drawing, each split piece with such a label also has a
    marker or generated label (1,507 pieces checked; 177 with a far label;
    0 named only by it).
  - The check was per base net, not per physical wire group, so the gallery
    rerun in Acceptance is the real proof.
- Tests:
  - `test/split-label.test.ts` has the split-label fixtures (`splitFormalRail`,
    `addLabel`, `powerLabelOwner`, `claimMarker`, `addRailMarker`).
  - `test/visible-supplies.test.ts` and `test/split-supplies.test.ts` cover
    the verifier.

## Scope

Owned paths (may be created, edited or deleted):

- `packages/netlist2schematic-bridge/src/split-label.ts`
- `packages/netlist2schematic-bridge/src/visible-supplies.ts`
- `packages/netlist2schematic-bridge/src/label-nearness.ts` (new, if a
  separate module reads better)
- `packages/netlist2schematic-bridge/test/split-label.test.ts`
- `packages/netlist2schematic-bridge/test/visible-supplies.test.ts`
- `tasks/T256-n2s-label-nearness/` (report only)

Out of scope (do not change):

- `packages/derived` (binding and diagnostics stay as they are; no distance
  limit added to `resolveNetLabelBinding`, which the editor uses)
- `native-plan.ts`'s marker display label: a reused marker keeps its own
  label (T251 owner decision). Re-adding that dedupe is not part of this task.
- authored claim scopes, label positions (no re-anchoring of stale authored
  labels), the vendored engine.

## Steps

1. **Shared rule.** Add one function, for example
   `nearNamingLabelBinding(document, resolver, labelId, netId, name)`, that
   returns `visibleNamingLabelBinding`'s binding only when the label is near
   its bound conductor:
   - The text box is `resolveAnnotationPresentation(...).inkBounds` on that
     document.
   - The conductor is the physical component of `binding.endpoint` (from
     `deriveElectricalTopologyProjection(document, resolver)
.endpointToPhysicalComponent`): the drawn segments of routes whose
     endpoints are in that component, plus the contact points of the
     component's endpoints (`resolveEndpointConnection(...).contactPoint`).
   - Near means the smallest distance from the text box to any of those
     segments or points is at most `LABEL_NEAR_CONDUCTOR = 80` document units
     (8 pitches of the default grid 10, the `VISUAL_LABEL_OWNER_DISTANCE`
     line). Name the constant with a comment that says why it is not scaled
     by a refined grid.
   - Reuse the routing geometry and topology projection a caller already has
     where that is easy. Correctness first.
2. **Reuse decision.** In `conductorHasNamingLabel`, use the shared rule in
   place of `visibleNamingLabelBinding`. Keep the component and scope checks
   as they are.
3. **Verifier.** In `verifyVisibleSupplies`, count a visible net-label owner
   (line 331) and a Power Label owner (line 341) only when the shared rule
   holds. Keep the existing `NATIVE_SUPPLY_LABEL_UNBOUND` checks: a label
   bound to the wrong net is still an error, while a far label is just not an
   owner. Hidden labels stay uncounted, and `hiddenOnly` pieces stay exempt.
4. **Tests** (each new case must fail before the change):
   - `split-label.test.ts`:
     - the first piece, with a global Power Label on `Z2` drawn far (a large
       `localOffset`, and a free anchor), gets a generated split label;
     - the same label drawn near keeps today's reuse (no generated label);
     - the three-piece T251 fixture with the third piece's label far gets a
       split label on the third piece.
   - `visible-supplies.test.ts`: a split piece whose only owner is a far
     authored label is refused with `NATIVE_SUPPLY_CONNECTION_OPEN`. The same
     label near is accepted.
   - Existing tests must pass unchanged. If one fails, stop and report rather
     than editing it.
5. **Investigate: gallery.** Run the gallery and compare with `tmp/t254-main`.
   Expected: the same statuses, and every published file byte-identical. For
   any drawing that changes status or output, report the drawing, the piece,
   the label and its gap. Do not tune the threshold to hide it.

## Acceptance

Run from the repository root; all must pass.

```bash
export AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python"
pnpm engines:vendor:check            # expected: OK
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck   # expected: 0
pnpm vitest run packages/netlist2schematic-bridge scripts   # expected: all pass
pnpm vitest run --config vitest.config.ts --mode slow --project slow --maxWorkers=1 packages/netlist2schematic-bridge   # expected: all pass
pnpm engines:n2s:test                # expected: only the 2 known failures (failures=1, errors=1)
AUTO_CANVAS_TEST_DATABASE_URL=postgresql:///auto_canvas_test_2 pnpm test:local   # expected: all pass
pnpm n2s:corpus --result-policy editable --layout-budget adaptive --input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json --out-dir tmp/t254-after   # expected: exit 0
node tmp/compare-corpus.mjs tmp/t254-main tmp/t254-after   # expected: 521/1/139, regressed 0, differ 0
```

Known adaptive-search variance drawings, which may differ for reasons
unrelated to this task: p7mrh78gjj, m7jcwrpkex, 7aevq3rx4z, 4fb59zv76m,
8pvqfhsxqr, ray97q5c2j, 9r4prxnen5. Report any difference there and rerun
that drawing alone before attributing it.

Behavioral checks:

- With the PR #245 constructed cases (an authored label on `Z2` or `Z3` with
  `localOffset` (2000, 2000), or a free anchor far away), the saved drawing
  has a generated label next to that piece, and the result stays
  electrically equivalent.

## Notes for the implementer

- Owner decisions:
  - authored claim scopes are never changed;
  - losing a visible name is worse than a redundant label;
  - B never publishes what `auditRouting` or the electrical comparison
    rejects.
- One rule in one place, used by both the planner and the verifier (lesson
  from T243). Do not add per-case exceptions.
- Do not change `packages/derived`. The editor relies on today's binding.
- Commit nothing and push nothing; the lead reviews and commits.
