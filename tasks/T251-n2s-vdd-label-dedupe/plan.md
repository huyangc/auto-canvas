# T251 — Algorithm B: dedupe redundant VDD labels

- Branch: `task/T251-n2s-vdd-label-dedupe`
- Base: `main` at `a12dbb0f`
- Status: approved
- Plan review: self-checked against the code
- Scope change (2026-12-09, owner): step 1 (P2, marker display label) is
  withdrawn after three PR review rounds; only P3 ships. A reused marker
  keeps its own display label. See review.md, round 3.

## Goal

Algorithm B must not save a generated VDD label on a conductor that a visible,
correctly bound authored label already names. T248 (PR #239) left two such
cases in `packages/netlist2schematic-bridge`. Each one saves a redundant
visible label: drawings are not refused and connectivity is unchanged. After
this task, the saved Document has the same Logical Nets, names and scopes as
today, with fewer generated labels in these cases.

## Context

All paths are under `packages/netlist2schematic-bridge/`.

- **Marker display label.** In the power loop in `src/native-plan.ts`
  (`buildNativePlan` → `planOnGrid`, around lines 568–785), every non-ground
  marker gets a generated `net-label` through `label(id, "net-label", …)`
  (lines ~753–768). The label is skipped only when an annotation is anchored
  to the marker itself (`a.anchor.objectId === id`). A relocated reused marker
  (`marker` from `pools`; `reusedMarkerNets`, line 568) whose stub is already
  named by a visible Power Label anchored elsewhere (for example on `RD`)
  still gets the label. The result is two visible VDD labels on one stub.
  - Reproduce: the `splitFormalRail("vdd-port")` fixture in
    `test/split-label.test.ts` (lines 311–331), with the global Power Label
    from the "names the relocated VDD marker's conductor" case (lines 333–366)
    anchored to `RD` instead of `Z2`. The split-label loop already skips
    correctly; only the marker label is extra.
- **Stale preview.** `plannedDocument()` (lines ~1040–1059) caches
  `executeTransaction(doc, edits)` in `preview` on first use. The split-label
  loop (lines ~1064–1129) then pushes new label annotations and name claims
  into `edits`, but later `conductorHasNamingLabel` calls still see the old
  preview.
  - Reproduce: a three-piece formal VDD group with local Power Labels on
    pieces 2 and 3. Piece 2 needs a generated global claim. Piece 3 could
    reuse its local label because the group then carries global scope, but it
    gets a label too.
- **Reuse rule.** `conductorHasNamingLabel` (`src/split-label.ts` ~133–196)
  accepts a claim when its label binds on the planned Document to the same
  physical component as the host endpoint. The claim's saved scope must equal
  the target scope, or the saved group must already have another claim of
  the target scope (`logicalNetByBaseNet`). A claim owned by a marker instance
  (not an annotation) never counts (`doc.annotations.some(a => a.id === labelId)`).
- **Opposite-scope label: unchanged (owner decision).** When the only
  visible label on a piece has the opposite scope (typically a local Power
  Label on a formal VDD group, which `effectiveScope`, line ~854, makes
  global), the loop keeps adding a split label to write the global claim.
  Authored claims keep their scope. These tests pin that behavior and must
  stay unchanged:
  - the third row of "names the relocated VDD marker's conductor" (expects
    anchors `["Z2", "RD"]`);
  - "keeps the resistor stub in global VDD when its Power Label is local"
    (lines ~406–436).
- **Claim scopes are finalized** by the loop at lines ~868–875
  (`claimScope`), before the preview is built. Any new claim edit added later
  must get its scope from `claimScope(group)` so `generatedScopes` (used in
  `powerGeometry`) stays right.
- **Native verification** of visible supply owners is in
  `src/visible-supplies.ts`. Power Label claims are
  `owner: {kind: "power-marker", objectId: <annotation id>}`.
- **Constructed fixtures.** Engine wire plans for new fixtures: write the
  project, call `planDocument({projectPath, outDir, python:
$AUTO_CANVAS_N2S_PYTHON, iterations: 2000})` from `src/run.ts`, and save the
  JSON (prettier-formatted) under `test/fixtures/native-common-source/`.
  Existing fixtures (`split-rail-wire-plan.json`, `*-vdd-wire-plan.json`) can
  be reused when the geometry fits.
- **Gallery.** The 661 projects are staged in `tmp/inputs/gallery/`, the
  venv in `tmp/n2s-venv/`, and the baseline run of this base is
  `tmp/t251-main` (506 complete, 3 drafts, 152 refused, same as after T248). Known adaptive-search variance (differences there are not
  regressions if a cross-apply reproduces them): `p7mrh78gjj`, `m7jcwrpkex`,
  `7aevq3rx4z`, `4fb59zv76m`, `8pvqfhsxqr`, `ray97q5c2j`, `9r4prxnen5`.

## Scope

Owned paths (may be created, edited or deleted):

- `packages/netlist2schematic-bridge/src/native-plan.ts`
- `packages/netlist2schematic-bridge/src/split-label.ts`
- `packages/netlist2schematic-bridge/test/split-label.test.ts`
- `packages/netlist2schematic-bridge/test/fixtures/native-common-source/` (new fixture files only)
- `tasks/T251-n2s-vdd-label-dedupe/report.md`

Out of scope (do not change):

- The vendored engine, `src/apply.ts`, `src/visible-supplies.ts`,
  `src/visible-routing.ts`, and anything outside the bridge package.
- Ground markers, label placement, and which pieces need a name at all.

## Steps

1. **Marker display label (P2).** Make the generated `net-label` for a
   non-ground marker subject to the same planned-conductor check as split
   labels. It must be skipped when `conductorHasNamingLabel` finds a visible,
   correctly bound label of the right name and scope on the marker's
   conductor (endpoint `terminal(id, pin.name)`).
   - The preview exists only after the grid is final. Keep the label edit in
     its current position in `edits`, so edit order and `transactionId` stay
     unchanged elsewhere. Record its index, check it after `plannedDocument`
     is available, and remove the edit if it is redundant. Then invalidate the
     preview.
   - Do not change the marker's own claim or `namedNets`.
   - Investigate: whether to apply this only to reused markers or to newly
     created markers too. Report how many gallery drawings each choice
     changes, and apply it to both unless that changes a complete drawing in
     a way you cannot explain.
2. **Fresh preview (P3).** After each edit that adds or changes an annotation
   or claim the later checks depend on, set `preview = undefined`. This
   covers the split-label loop and step 1. Do not rebuild the preview when
   nothing changed.
3. **Tests.** Add tests in `test/split-label.test.ts`, each failing on the
   base:
   - (a) the P2 case: a global Power Label on `RD`, no `n2s-label-*` on `Z2`;
   - (b) the P3 three-piece case: exactly one generated label.

   Each must also check that `applyNativePlan` reports
   `electricalEquivalent: true` and that the saved Logical Net has name `VDD`,
   global scope and all base nets. Every authored claim keeps its saved scope.
   Keep every existing test unchanged.

4. **Gallery.** Run the corpus and compare it with `tmp/t251-main`. Report
   every drawing whose files changed, and why.

## Acceptance

Run from the repository root; all must pass.

```bash
pnpm engines:vendor:check                                   # expected: OK, 46 recorded local changes, unchanged
pnpm vitest run packages/netlist2schematic-bridge scripts   # expected: pass
AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python" pnpm vitest run --config vitest.config.ts --mode slow --project slow --maxWorkers=1 packages/netlist2schematic-bridge   # expected: pass
pnpm engines:n2s:test                                       # expected: exit 0 (only the known failures)
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck   # expected: 0
pnpm test:local                                             # expected: pass
export AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python"
gallery=(--input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json)
pnpm n2s:corpus --result-policy editable --layout-budget adaptive "${gallery[@]}" --out-dir tmp/t251-after   # expected: exit 0
```

Behavioral checks:

- Zero regressions against `tmp/t251-main` (no complete drawing becomes a
  draft or a refusal). Every complete drawing with changed files differs only
  by removed generated labels, explained per drawing.
- Every new test fails without its fix (state this in the report).

## Notes for the implementer

- B never publishes what the shared `auditRouting` or the electrical
  comparison rejects. Do not weaken native verification.
- Owner decision: never change the scope of an authored claim to avoid a
  label. An opposite-scope authored label still gets the generated split
  label that writes the target-scope claim.
- Do not derive scope from `profile.markers` or from the power domain. That
  approach was reverted in T247.
- Commit nothing; the lead reviews and commits.
