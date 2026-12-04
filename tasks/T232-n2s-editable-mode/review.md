# T232 review

## Round 1 — dispatched (Codex round 1, gpt-6.2-astra)

First round; nothing to fix yet. Environment (all gitignored, in this worktree):

- Upstream adapter extract (read-only):
  `tmp/lead-adapter/integrations/auto_canvas_huyangc/` (branch
  `adapt/auto-canvas-huyangc`, `c7cdc221`).
- Gallery corpus: `tmp/inputs/gallery/projects/` (661) and
  `tmp/inputs/gallery/catalog.json`. Owner data, never commit.
- T231 final complete-mode run: `tmp/t231-complete/` (`results.jsonl` with
  333 valid, and every `case-*/` output for the byte-identity check).
- Python with `networkx==3.7`:
  `AUTO_CANVAS_N2S_PYTHON=/private/tmp/claude-501/s/931121252636/scratchpad/n2s/.venv/bin/python`.
- `node_modules` is installed. Build the bridge first. Do not commit.

## Round 1 — changes-requested

Reviewed the uncommitted Codex round 1 diff on `dcd83e83`. Every changed path
is owned. `plan.md` is unchanged. Rerun by the lead: the bridge build (0) and
`pnpm vitest run packages/netlist2schematic-bridge` (75 passed). The upstream
sidecar diffs are import and `sys.path` lines only. The complete-mode evidence
(333/333 projects and SVGs byte-identical, 379/379 replayed plans) is
accepted. The code follows upstream closely.

Lead investigation of the refused drafts: re-executing each plan's
transaction and comparing pin membership before and after.

- `ajwgak3wbv` (candidate 2, draft): source Base Nets `net-ui-7` (`vip`,
  4 pins, 4 old routes, 3 old junctions) and `net-b80efc7789b45503`
  (4 pins, 4 old routes, 1 old junction) each end in 3 Base Nets. These are
  exactly the nets the draft reports in `missing_nets`.
- `sda9kxhddy` (candidate 2, draft): `net-ui-1` (`vout`, 7 old routes,
  3 old junctions) ends in 4 pieces. `net-power-vdd1` (5 old routes,
  4 old junctions) ends in 2 pieces.
- `4fb59zv76m` is not a draft: its selected wire plan is `complete`. T231
  refused it with the same `NATIVE_ELECTRICAL_EQUIVALENCE_FAILED`. The report
  counts it as a third refused draft; it is a pre-existing complete-mode
  refusal.

Cause. `rebuildEditedConnectivity`
(`packages/edit-engine/src/transaction-connectivity-rebuild.ts`, lines
255–270 and 310–320) keeps a source net's unrouted members together only
through representatives of the source document's *physical* groups and
through the removed routes' surviving endpoints. On a drawing whose net was
fully wired through junctions, `remove_route_geometry` + `remove_junction`
leave no surviving join. When the draft's new wires connect only part of the
net, the edit engine partitions it into new Base Nets. Complete drawings
never hit this because every pin is rewired. The RC fixture and
`7nmbghagg3` passed because their incomplete nets had no old junction path.
Upstream has the same gap. This is a needed adaptation to the current edit
engine, not a redesign.

| # | Severity | Where | Finding | Expected fix |
| --- | --- | --- | --- | --- |
| 1 | must-fix | `src/native-plan.ts` / `src/apply.ts` | A draft drops the Base Net membership of every net it leaves incomplete when the input already had wires on that net. The 300 s gallery run therefore delivered no draft. | Preserve the unrouted intent explicitly. For every source Base Net (signal and supply), find the planned terminal components after the draft's wires and markers. Join one representative of each extra component to the first with a `connect_endpoints` edit, sorted deterministically. Keep upstream's `edits` and `transactionId` byte-identical: put the joins in a new plan field (for example `draftConnections`, `[]` for complete plans and omitted from the upstream-parity comparison) and append them to the transaction in `applyNativePlan` only when `allowDraft` and `resultKind` is a draft. Do not change `packages/edit-engine`. Record in the report that this departs from upstream and why. |
| 2 | must-fix | `test/` | No test covers a draft on an input that already has wires and junctions. | Add a second deterministic draft fixture. Use the complete-mode RC output (`native-rc-filters` laid out by `n2s:layout`, which has routes and junctions) as the source project. Generate its no-checkpoint draft with `make-draft-fixture.py`. Test that apply publishes `editable_draft`, the reopened project's `projectElectricalGraph` equals the input's, every source Base Net keeps all its pins in one saved Base Net, and `remainingConnections > 0`. Show that the test fails without fix 1. Also apply the round 1 plans of `ajwgak3wbv` and `sda9kxhddy` locally (not committed) and report that both now publish drafts. |
| 3 | should-fix | `scripts/netlist2schematic-corpus.mjs`, `stats/` | The editable corpus ran with the CLI default `legacy` budget. The web (T234) will run `adaptive`. All 12 engine failures and 3 of the 5 lost complete cases stop in about 1 s with `attachment placement no_legal_slot`/`no_safe_reservation`, which is what `adaptive` is for. | Add `--layout-budget` to the corpus script and pass it through. Rerun the editable gallery with `--layout-budget adaptive` after fixes 1–2. Report both the round 1 `legacy` numbers and the new `adaptive` numbers in `stats/editable.json` (complete, draft and failed counts; the 12 engine-failure ids; the ids that are complete in complete mode but not here). Correct the report: `4fb59zv76m` is a complete selection refused as in T231, not a draft. |
| 4 | note | plan acceptance | The plan's "no row reports a wrong-net, short or off-pin error" meant that no such drawing is *published*. A safe refusal with that diagnostic is acceptable, as Codex reported (`95z435k8zx`, `esqdqvs3g7`, `q44rkdkb5b`, same as T231). | None. |

Acceptance for round 2: every round 1 acceptance command, plus the new draft
fixture tests, plus the adaptive editable corpus run.

## Round 2 — dispatched (Codex round 2, gpt-6.2-astra)

Continue on the uncommitted round 1 diff. Fix findings 1–3 above.

## Round 2 — changes-requested

Reviewed the uncommitted Codex round 2 diff. Every changed path is owned. The
`split-supplies.test.ts` change only adds an assertion.

- Findings 2 and 3 are fixed.
- The report correction for `4fb59zv76m` is accepted.
- The wired RC fixture (`add_junction` on the complete RC layout, 5 routes and
  1 junction) fails without the fix and passes with it.

Decision on Codex's scope question: **keep the original file scope**. Do not
change `src/marker-seats.ts`. It is the upstream marker-seat search and is
shared with complete mode, which must stay byte-identical. The `sda9kxhddy`
result (`NATIVE_SIGNAL_LOOP_ADDED`, nothing published) is a safe refusal. It
is recorded as a follow-up together with T231's eight
`NATIVE_ROUTE_AUDIT_FAILED` refusals.

Lead check of the joins: I ran `draftConnections` on both draft fixtures.

- Each produces three joins, including `C1.2 -> V1.-` on the ground net
  `net-89e480092dc336ed`.
- Both pins already sit on their own ground markers
  (`n2s-power-1bb785a16e0db1dfe7`, `n2s-power-7f85d3fe6f6e3f78dc`), so the
  marker name connects them.
- A complete layout keeps them as separate conductors of one Logical Net. The
  draft instead adds an unrouted connection between two ground symbols. The
  editor shows it as a flightline that the user must not draw.
- `verifyAuthoredDivisions(..., { preserveMembership: true })` requires one
  saved Base Net per source Base Net, which forces that join.

| # | Severity | Where | Finding | Expected fix |
| --- | --- | --- | --- | --- |
| 1 | must-fix | `src/native-plan.ts` `draftConnections` | Components that already hold a power marker of the net are joined to each other. Every draft with two or more supply markers on one net gets false flightlines between supply symbols. | A component that contains one of the net's `powerMarkers` is connected by that marker's name. Join only marker-less components, each to the first marker component in the existing sort order. Nets without markers keep the current rule. On both RC draft fixtures the ground-net join `C1.2 -> V1.-` must disappear, and the two signal joins stay. |
| 2 | must-fix | `src/apply.ts` `verifyAuthoredDivisions` | `preserveMembership` checks saved Base Nets, so it rejects the legitimate per-marker split of a supply net. | Check membership by saved **Logical Net**: all pins of one source Base Net must resolve, through `resolveCommittedDocumentLogicalNets(saved)`, to one Logical Net. Keep the existing rule that no saved Base Net holds pins of two source Base Nets. Update the `split-supplies.test.ts` assertion if needed. Add a case where a source net split across two named markers passes, while an unnamed split still throws. |
| 3 | must-fix | `test/drafts.test.ts` (or the draft fixture tests) | No test pins down which joins a draft adds. | Assert the exact `draftConnections` list for both RC draft fixtures: the two signal joins only. After apply, check that the saved ground pins sit in separate Base Nets of one Logical Net, and that `remainingConnections` counts only signal nets. |
| 4 | note | `src/marker-seats.ts` | Scope question answered above. | None in T232. |

Acceptance for round 3: every round 2 acceptance command, plus both editable
gallery runs (legacy and adaptive). `ajwgak3wbv` must still publish a draft.
The report must state its join count before and after fix 1.

## Round 3 — dispatched (Codex round 3, gpt-6.2-astra)

Continue on the uncommitted round 2 diff. Fix findings 1–3 above. This is the
last round the workflow allows.

## Round 3 — accepted with a lead fix

Reviewed the uncommitted Codex round 3 diff. Every changed path is owned.

- Marker-aware joins (finding 1) and the Logical Net membership check
  (finding 2) are correct.
- The join tests (finding 3) pin the two RC signal joins.

**Lead correction of my round 2 premise.** Round 2 said that a complete
layout keeps the two RC ground pins as separate conductors. That is wrong.
In the complete RC layout (the `wired-rc-filters` source), `C1.2`, `V1.-` and
both ground markers share one Base Net, `net-89e480092dc336ed`. The edit
engine keeps that source membership as unrouted intent.

Codex followed the round 2 wording and added `disconnect_endpoint`
releases. They forced the ground pins into separate Base Nets, so drafts
diverged from complete layouts and from upstream.

Lead fix (a few lines, `src/native-plan.ts` `draftMembership` and
`src/apply.ts`):

- Removed the release step. Marker components now keep whatever source
  membership the edit engine retains, exactly as in complete mode.
- Only marker-less components are joined, as finding 1 asked.
- `test/drafts.test.ts` now asserts that no join touches `C1.2` or `V1.-`,
  and that the two pins keep one Base Net as in complete mode.

The Logical Net check from finding 2 is kept; it is correct and slightly
more permissive.

Lead replays with the fix, using the saved round 3 plans through the apply
worker:

- `ajwgak3wbv` publishes `editable_draft` with 7 remaining connections.
- `sda9kxhddy` is refused with `NATIVE_SIGNAL_LOOP_ADDED`, the accepted
  follow-up.

Acceptance rerun by the lead after the fix:

```text
pnpm --filter @icm/netlist2schematic-bridge... build → 0
pnpm vitest run packages/netlist2schematic-bridge → 0, 79 passed
pnpm vitest run --mode slow --project slow packages/netlist2schematic-bridge/test → 0, 10 passed
pnpm engines:n2s:test → 0 (engine 2714 tests, the 2 known failures; bridge Python 21 OK)
node scripts/netlist2schematic-parity.mjs --adapter tmp/lead-adapter/... → 0; test/fixtures unchanged
sidecar diffs vs upstream → import / sys.path lines only; engine_export.py identical
pnpm engines:vendor:check → 0
pnpm format:check / docs:check / lint / deadcode / typecheck → 0
pnpm test:local → 0, 10569 passed, 7 skipped
pnpm n2s:corpus --result-policy editable --layout-budget adaptive (gallery) → 661 rows: 328 complete, 1 draft (ajwgak3wbv), 332 refused; no refused row left a layout file
pnpm n2s:corpus (gallery, complete) → the same 333 valid ids as T231; all 666 project/SVG files byte-identical
```

Follow-ups, not part of T232:

- **Marker seats.** The marker-seat search accepts a trial that the visible
  check later refuses. Seen as `sda9kxhddy` (`NATIVE_SIGNAL_LOOP_ADDED`) and
  as T231's eight `NATIVE_ROUTE_AUDIT_FAILED` refusals.
- **Placement in editable mode.** The 12 engine failures, and 3 cases that
  complete mode can draw, fail in about 1 s in editable mode with attachment
  placement `no_legal_slot` / `no_safe_reservation`. `adaptive` does not help
  these cases. Candidates 2/3 cannot place them.

## PR review round 1 (codex, PR #218, head 4fe1aac0) — lead fixes

| # | Severity | Finding | Decision |
| --- | --- | --- | --- |
| 1 | P2 | `draftMembership` treats a conductor named by a junction-owned net label (formal supply on a declared port) as unnamed and joins it to another named conductor of the same net. | Fixed. A planned `net-label` anchored on a junction now names that junction's component, exactly like a power marker. New test `treats a junction-owned net label as naming its conductor`. The `ajwgak3wbv` replay still publishes the same draft (7 remaining connections). |
| 2 | P2 | `stageEngine` runs synchronously before the editable deadline is checked, so a tiny budget with a large custom engine root overruns. | Declined, with a PR comment. Staging copies the vendored engine tree, a small fixed cost, before the engine step. The editable finishing reserve is at least 4 s, and the engine step checks the shared deadline right after staging. Only an unrealistic sub-second budget or a developer-supplied custom engine root can show the overrun. Upstream stages the same way. |
| 3 | P3 | The corpus aborts when an editable budget expires before the snapshot step, because the report has no steps. | Fixed. A failed report with no steps is classified as `native-snapshot`. |

Rerun after the fixes: bridge 80 tests pass; format, lint, typecheck and
deadcode pass.

## PR review round 2 (codex, PR #218, head 52a2f032) — lead fixes

| # | Severity | Finding | Decision |
| --- | --- | --- | --- |
| 1 | P2 | A draft signal pin that already lies beyond the escape boundary gets no fixed stub, and `nativeRoutes` then refuses the geometry-verified draft (`A native terminal is absent from its planned wire tree`). | Fixed. `nativeRoutes` takes `allowIsolated`, passed only for draft signal nets. Complete mode and supply nets stay strict. The isolated pin stays in the net's contacts, so `draftMembership` joins it and progress counts it. New test `lets only a draft signal net keep a pin off its wire tree`. No gallery case hit this refusal, so the gallery numbers are unchanged. |
| 2 | P2 | The corpus resumes by drawing id only, so a rerun with other settings silently reuses rows. | Fixed. The corpus writes `run-settings.json` and refuses a resume with different settings, or with rows but no recorded settings. Checked by hand: unrecorded rows refused, a matching rerun accepted, a policy change refused. |
| 3 | P3 | A failure after an accepted editable timeout (exit 124) is labelled `core-flow`. | Fixed. Exit 124 of an editable `core-flow` step falls through to the artifact-based stage check. |

Rerun after the fixes: bridge 81 tests and the slow suite (10) pass; format,
lint, typecheck, deadcode and docs pass.

## PR review round 3 (codex, PR #218, head 9c94920c) — lead fixes

| # | Severity | Finding | Decision |
| --- | --- | --- | --- |
| 1 | P2 | A timed-out candidate checkpoint on a circuit whose signal nets are all already connected is published as `editable_draft` with `remainingConnections: 0`. | Fixed. `applyNativePlan` refuses such a draft with `NATIVE_DRAFT_WITHOUT_REMAINING_CONNECTIONS`, as the acceptance requires (`remainingConnections > 0`). Promoting it would need complete-mode verification of an unverified engine route, so it is refused instead. New test `refuses a draft that leaves no connection to route`. The gallery's one draft (`ajwgak3wbv`, 7 remaining) is unaffected. |
| 2 | P3 | A failed corpus startup records settings that then block a retry with other settings. | Fixed. Settings are enforced only when finished rows exist; otherwise they are rewritten. Checked by hand. |

Rerun after the fixes: bridge 82 tests and the slow suite (10) pass; format,
lint, typecheck, deadcode and docs pass.

## PR review round 4 (codex, PR #218, head 7ce60fc2) — lead fixes

| # | Severity | Finding | Decision |
| --- | --- | --- | --- |
| 1 | P2 | The sidecar override (`editable-engine-report.json`) checks only the source hash, so it could select candidate 1 or unverified geometry. | Fixed. Checkpoints and the override share `checkCandidate` (same input, candidate 2/3, verified geometry). The test `honors the sidecar selection…` now covers both refusals. |
| 2 | P2 | Editable mode accepts `engineSeconds` and silently ignores it. | Fixed. Editable mode refuses an explicit `engineSeconds` and points to `totalSeconds`; the corpus passes it only in complete mode and records `null` for editable runs. Covered in `rejects incompatible policies…`. |
| 3 | P3 | The bridge Python suite resolved a relative `AUTO_CANVAS_N2S_PYTHON` from the caller's directory, unlike the engine suite. | Fixed. Both run with `cwd` at the engine root; checked with an engine-relative venv path. |

Rerun after the fixes: bridge 82 tests and the slow suite (10) pass; bridge
Python 21 OK, engine 2714 with the 2 known failures; format, lint, typecheck,
deadcode and docs pass.
