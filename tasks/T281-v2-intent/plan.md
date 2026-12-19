# T281 — Generate and evaluate V2 layouts by circuit function

- Branch: `codex/T281-v2-intent`
- Base: `main` at `5ca527022524162da6ef4208ae130cb45efeec22`. Integrated T279 at `8e87bb1ebc267458a84f5f0c38a54c4fe3af00a4` before acceptance.
- Status: approved
- Plan review: self-checked against the planner, connectivity projection, energy, and replay contracts.

## Goal

Keep the main signal path, feedback taps, paired branches and loads easy
to follow. Try better initial placements for those relationships. Reduce
crossings and visible corners over all inputs. Extend scoring so a layout
cannot hide a split divider behind a small wire saving. Compare both
layouts with each scorer to isolate changes to the drawings from changes
to the metric. Retain the 50% aggregate time allowance.

## Context

`plan-v2.ts` already separates ordinary placements from additional
functional proposals and has a verified incumbent. `placer-functional.ts`
currently orders units and ranks proposals by placement proxy energy.
`energy.ts` measures the completed drawing. Most terms are global or
count signals, stacks and pairs individually. A local rank change can
improve the number while separating parts of one functional unit.

## Scope

- `packages/auto-layout/src/v2/` for the functional cost, physical
  relationship model, initial candidate generation, projection, routing,
  selection and their types. Use `packages/auto-layout/src/drawing-guards.ts`
  for the distinction between intermediate routing cost and final quality
  where necessary.
- `packages/auto-layout/test/v2-*.test.ts` and corresponding slow tests,
  `docs/specs/auto-layout.md` and this task's plan and review.
- Limit the change to `packages/auto-layout/test/drawing-clarity.test.ts`
  to constructing the existing V1 label test with the actual side of
  the V2 feedback branch. The shorter V2 route can run underneath the
  inverter. A fixed negative Y offset no longer crosses the wire.
  Preserve the before and after checks and the ownership assertion.

Keep V1, gate checks, editor defaults, electrical behavior, existing
tests, limits, fallback behavior, label behavior and input files intact.
No test IDs, names, reference layouts, desired coordinates or tables
of examples in production logic. No source corpus in Git.

## Verification boundaries

- `computeEnergyV2` and `compareEnergyV2` on complete documents must
  explain functional differences. Numbers alone cannot prove readability.
- `planAutoLayout` with V2, editor defaults, replay and Gate 0 exercise
  the actual public behavior. Check layout geometry independently.
- Reviewers compare rendered drawings to assess grouping and the direction
  of signal flow. Record uncertain readings. Do not train on the reviewed
  pairs or the low-scoring cohorts.

## Steps

1. Use the T279 source and fingerprint split. Reserve historical hard
   sets, reviewed examples and the topology holdout from development.
   Gather direct visual feedback and use it to formulate general invariants.
2. Write failing public tests using synthetic nets. Distinguish a tapped
   branch from opposite outputs, a shared supply from a parallel load,
   and a local compensation path from a rail. Check rotated, mirrored
   and renamed equivalents and counterexamples as applicable.
3. Compute a bounded structural cost from electrical roles and contact
   geometry. Retain the previous routing comparisons for a fair baseline.
   Review paired preferences separately from the arithmetic score.
4. Generate bounded independent layout candidates using functional
   branches and stage relationships. Use the actual routing, edit
   replay, placement and connectivity checks for final decisions.
   Preserve an already verified result on interruption or rejection.
5. Validate over all 2,088 inputs, including refusals and fallbacks.
   Compare absolute crossings, visible corners, length, both energy
   definitions, legacy and re-ranked tails and aggregate paired timing.
   Include held-out topologies, alternative seeds and review of actual
   drawings. Report regressions, no-op rates and limitations explicitly.

## Acceptance

Use Node 26 and the pinned pnpm version.

```bash
pnpm --filter @icm/auto-layout... --filter @icm/render-svg... build
pnpm test:local packages/auto-layout
pnpm test:local apps/editor/src/features/auto-layout
pnpm test:slow
pnpm format:check
pnpm docs:check
pnpm typecheck
pnpm lint
pnpm deadcode
git diff --check
```

Keep the release data, rendering and independent evaluation scripts
local. Include the measured comparisons in the review record.

## Preserving an earlier verified result

Development reviews found that wire-only compaction can move a crossing
against a junction. Keep the ordinary result through final selection.
An earlier, longer drawing can win back only when crossings and visible
corners are unchanged, both full energy comparisons favor it and no
other absolute defect increases. Verify such returns against independent
control plans and document hashes. Keep the measurement without this
comparison separate. Test the decision on synthetic nets and recheck
the entire corpus, including the effects of withholding just the initial
arrangements. Report wire increases and scoring disagreements explicitly.

## Reuse work inside a joint route

Charging every shared branch again for the two approaches to a tap
makes large exploratory searches expensive. Compare consecutive choices
within one immutable field. Reuse only the leading lines with identical
object identity. Try the last line independently and retain the normal
stop checks and all crossing, turn and length budgets. Check proposed
bodies for collisions before copying the full placement, including all
other devices in the same move. Never reuse an observation across moves,
signals or planner calls.

Compare public plans under both implementations, including interrupted
tree choices. Add synthetic coverage for two ways into a tap and two
members exchanging occupied positions. Measure CPU in both execution
orders separately from the quality comparisons. Check unchanged public
output identities and run the same full release checks.

## Adjacent columns and junctions

A drive can approach its receiver from the correct side but still
require a detour around a different stage. When a short candidate would
occupy a neighbouring column, try moving that column as a unit. Keep
the search bounded. Compare with a fallback that only tries this after
every other approach fails. Exercise a synthetic two-stage circuit
with a blocking series branch. Check both the series column and the
through path on the routed geometry.

Measure the effect separately from ranking projected moves by their
proximity to junctions. Verify the two changes alone and together in
two development samples. The second group uses different topology
families. Do not cross the reserved split before freezing the release
candidate. Retain the independent whole-corpus runs and hard-set checks.

## Check equivalent representations

An extra check on emitted control drawings after candidate selection
revealed two inherited ambiguities. Internal identifiers could decide
which of several equally near column pairs shared a local symmetry axis.
A representative transistor could also hide a physically reflected
member of a bank of parallel devices. Reproduce both issues on synthetic
nets. Resolve the first using the positions of both columns, leaving
a true tie unassigned. Evaluate mirrored orientation using the actual
parallel members of a recognized pair.

Keep the initial placement experiments and their selection frozen.
Apply the correction throughout V2, then repeat all three whole-corpus
checks. Retain both the original evaluator and the pre-correction
functional evaluator. Verify every change to an inherited term against
the corresponding branch or signal charge. Recheck network roles and
each terminal after changing IDs or translating the completed drawings.
Describe this as a post-selection diagnostic. No identifier, score
offset, source or list of examples may select a production path.

## Integrate the reviewed supply comparison

The follow-up on T279 compares independently allocated supply tree
groups by membership. Use the corrected T279 source as the incumbent
for the complete release replays. Both builds include the change.
Retain the measurements against the earlier scorer and report the
effect of these correctness fixes separately from candidate selection.

## Recheck each local return after the final decision

An earlier release candidate failed the independent supplemental
component check. Two drawings could have identical total crossings
and visible corners while a crossing moved onto a local feedback
net. The earlier result could be reinstated without rechecking
the current component limits. The supplemental set that exposed
this problem is now a regression set.

Reject that change even when the earlier result scores better.
Compare the two actual routed drawings and preserve individual
component crossings, turns, wire lengths and functional relationships.
Keep the current result if either graph cannot be recovered or if the
search stops. Exercise a synthetic RC loop next to a separate junction.
Include a valid earlier drawing that clears the junction without
crossing the loop. Keep the algorithm independent of the collection.
Rerun the full paired and supplemental evaluations with the original
checks, including the separate withdrawal of this final decision.

## Carry over the reviewed initial branch and lateral channel changes

Apply the same opening projection check and lateral channel poses as
the reviewed T279 control. Column generation specifically moves controls
on the horizontal axis. Keep that axis explicit. The earlier branch
search can still reverse a shared control across horizontal channels.
Recheck both artifacts and rerun all release comparisons.

## Compare the bounded initial trials on the emitted geometry

Resolve the follow-up on T279's two branch starts and cover the new
column start at the same comparison boundary. Use the existing replay
and visible-corner checks. A continuous polyline can turn at two T
junctions and still contribute zero visible corners. Test both phases
with a generated four-resistor bus and verify connectivity on replay.
Keep the proposal counts, cancellation checks and time limits intact.

## Keep provisional alignment stable while evaluating complete drawings

The shared-load rule for a finished drawing can remove a useful guide
while the search is still changing column pitch. Keep the nearest
proposal in order on a tie during placement and trial routing. Require
unambiguous geometric evidence on complete drawings. Cover both sides
of the shared load, reversed proposals, and changes in pitch. Compare
all inputs again without relaxing any route or functional limits.

## Narrow repeated comparisons to 256 circuits

The developer requested shorter iteration time after the editor
comparison had already started. This update supersedes the earlier
repeat counts. Finish that single full run to calibrate the sample
and supply the existing 50-case reference panels. Retain earlier
complete measurements as history. Run the two additional seeds,
the initial placement ablations and the two final selection checks
on the same frozen set of 256. Keep the original budgets, paired
execution order, per-drawing guards and integrity checks. Report
the size and scope of each comparison separately.

Select by circuit source, device and net counts, connectivity roles
and circuit class. Include one member at most per source family and
per matching connectivity signature. Freeze the selection before
looking up any comparison results for its members. Check coverage
against completed runs and record known missed regressions. Keep
synthetic regression tests independent of sampling. The local ordered
ID file has SHA-256
`4e8015ebc09c1b80e5f80c667c1d2d0c3d2dc9ad66e60201963593399dbdd789`.
Keep inputs and the local runner outside Git.

## Independent review of PR 287

Check three boundary conditions with new synthetic tests. Keep the
logical identity for electrical roles, but evaluate a local drive and
return on their own physical trees. Do not treat a remotely driven
tap as an undriven divider. Check the transverse separation at both
ends of a complementary output when their pin normals differ. Test
actual two-output wiring against the symmetric fanout rule, including
unequal pitch and split routes.

Re-run the fixed 256 inputs at the public editor entry point and with
both additional seeds. Compare all saved drawings with the corrected
scorer, without running the layout search on thousands of inputs
again. State which measurements belong to the original build and
which have been reproduced after review. Repeat local acceptance and
the review of the published head.

## Direction of a single control

A control contact can face away from a driver even after a flip if
the driver lies on the conducting line. Check the decision against
both connected conducting pins, including reflected and rotated
transistors with offset symbol origins. Keep the actual routing
costs. Do not infer a required flip from this measurement alone.

Use two independent visual readings of the same marked drawings
from distinct families to examine this limitation. Check the score
on saved drawings and the fixed 256 inputs. Recompute both sides
under one evaluator. Use live, interleaved planner calls for editor
timing. For the two extra seeds, verify the control plans once and
reuse those drawings for the final checks. Report wall time for
cached runs separately. Verify that the tested source and compiled
code match the worktree.

## Restoring an earlier drawing and reading the actual pins

For the second independent review, reproduce fractional pin contacts,
dividers between separately named power rails of the same class, and
a junction improvement which reintroduces a parallel wire clearance
deficit. Use the existing endpoint resolver in the internal pin helper
in `packages/auto-layout/src/geometry.ts` for both exact and rounded
measurements. Preserve rounded points for its existing callers and for
the ordinary routing metrics. Keep acceptance and the fixed sample as
above. Recheck the resulting drawings with the same scorer on both sides.

## Geometric reflection and ownership of wire notes

Check that an orientation match on another row does not turn a parallel
finger into a reflected partner. Apply the same stationary wire caption
check to an earlier drawing as to a new joint placement. Add independent
synthetic cases and check the fixed panel and the scoring archive.

The new displaced-finger test also exposed a change in the symmetry
count on a pure device rename. Choose the completed drawing's
representatives by geometry and retain the test for the complete
score. Check saved drawings and preserve ordinary placement behaviour.

## Physical contacts and final replay checks

Check disconnected trees inside one Base Net. Keep logical driver
exclusion and use the same local component for component grouping
and route measurements. Preserve geometry-only scoring on unwired
inputs. Check a route-anchored note with an unchanged stored object
and a centred tee whose stem terminal has changed. Verify resolved
artwork and apply the existing terminal-subtree guard on restoration.

Scope includes `energy-contact-groups.ts`, `energy-functional.ts`,
`energy-drive-path.ts`, `topology-notes.ts` and `topology.ts` under
the V2 implementation. Keep the same test and scoring gates.

## Separate search heuristics from finished drawing checks

Restore ordinary routing's electrical representative when checking
the flow of a multi-finger bank. Continue to measure reflected
partners by geometry on a finished drawing. Verify both stages on
the same synthetic latch. Count a span recovery inside each bounded
functional search, including a recovery on its final available slot.
Preserve the separate budgets of ordinary and branch routing.
Use generated trials with early and late rejections to test the cap.
Repeat the three fixed comparisons and check real emissions.

## Keep circuit motifs and check the origin of passive feeds

Retain recognition of composite motifs when scoring ordinary proposals.
Only the geometry-based expansion of parallel fingers belongs to the
finished drawing. Verify this on a differential pair with an active
load. A passive feed must also have exactly two physical contacts
at its driver. Check equivalent forks on both sides of a resistor.
Re-evaluate the same archives and the fixed three runs.
