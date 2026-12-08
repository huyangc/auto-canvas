# T245 review

## Round 1 — accepted

Reviewed: the uncommitted round-1 diff on `task/T245-n2s-landing-edges` against `0903715a` (plan on `3f7a4765`), 2026-12-07. Codex gpt-6.2-astra ran the round.

Every changed path is in the owned paths. `plan.md` is unchanged. The vendored engine is unchanged.

Lead checks:

- Acceptance rerun: `pnpm engines:vendor:check` OK (46 recorded local changes, unchanged); format, docs, lint, deadcode and typecheck pass; bridge and scripts tests 395 passed; slow bridge suite 25 passed (a first run under load failed the timing-sensitive "25 RC Cells" budget test, which passed alone twice and in a full rerun; it varied the same way during T244); `pnpm engines:n2s:test` known failures only; `pnpm test:local` 10698 passed, 7 skipped.
- Independent gallery comparison: `compare-corpus.mjs tmp/t245-baseline tmp/t245-after` gives 475 complete in both, drafts 3 → 4, refused 183 → 182; 0 regressions; 948 of 950 baseline-complete files byte-identical (the exception is `p7mrh78gjj`, known adaptive-search variance, cross-applied both ways in the report); `4fb59zv76m` became a draft (known variance).
- Diff read:
  - `native-plan.ts`: a formal supply port's landing is resolved for its rotation on a one-unit grid, and both the engine anchor and the resulting origin join the final grid's gcd, so the landing cannot move when the grid is refined.
  - `native-routes.ts`: with no trunk, an authored body at the shared landing becomes the endpoint of the other contact's escape; a default-bound MOS peer gets a contact-anchored junction so its binding stays default.
  - `profile.ts`: staged primitives combine the variant's base and additional primitives and drop hidden parts; footprint keys include a non-default variant id; family resources include primitives in their digest (first geometry still keeps the family name).
- Changed test fixtures: the two MOS `profile.json` goldens now carry the textbook variant's actual artwork; their geometry and native-output goldens are unchanged, and the report's replay of all 478 baseline wire plans reproduces all 956 published files byte for byte.
- New tests reproduce each finding and fail on `3f7a4765` per the report.

## Round 2 — changes requested (PR #232 review)

Codex PR review on `838fa590`, status passed with two P2 and one P3. All three are in code this task added. Must fix:

1. **P2: a junction-ended dashed route to a contact-anchored peer fails the routing audit.** In `packages/netlist2schematic-bridge/src/native-routes.ts` (around lines 231-239), when a default-bound peer's artwork contact lies inside its symbol envelope (two units inside its shared landing), the junction anchored to the peer's contact resolves to the peer's artwork, but the routing audit recognizes an outward escape only when the route names the terminal, so apply fails with `NATIVE_ROUTE_AUDIT_FAILED`. Fix: make this geometry valid for the audit without making the peer electrically incident to the dashed route (it must keep its default binding). Investigate whether the audit (`@icm/auto-layout` `auditRouting`, or the bridge's own checks) already understands a junction `contactAnchor`; prefer emitting geometry the existing audit accepts over changing the audit, and if the audit must change, the change must be in the bridge's owned paths or reported as a blocker. Test: the review's case (peer contact two units inside its shared landing, no other pin on the span) lays out and verifies, the peer's binding is unchanged.
2. **P2: only one of several authored bodies at a trunkless landing keeps its lead.** In `native-routes.ts` (around lines 206-212) `.find()` picks a single authored body; a second authored body at the same landing gets only a logical join and is hidden (`NATIVE_MOS_BODY_HIDDEN`). Fix: every authored body at the landing keeps a drawn `bulk-dashed` lead. Test: two authored bodies at one trunkless landing plus an off-grid peer lay out with both bodies visible.
3. **P3: formal supply placement refines the Document grid when it does not need to.** In `native-plan.ts` (around lines 508-512) resolving on grid 1 and including the resulting origin can force the Document to grid 10 when the existing grid 20 would fit (`docs/specs/editor-interaction.md` lines 298-301). Fix: resolve the landing on the candidate Document grid first (the grid the other edits require); only if that grid must be refined, recompute the port placement on the refined grid, so the landing matches what the edit engine resolves on the final grid. Test: all planned geometry fits grid 20 and the supply port's preferred landing is 10 units outward → the grid stays 20 and the layout verifies; the round 1 refined-grid reproduction still verifies.

Then rerun the acceptance commands and the full gallery into `tmp/t245-after-r2`, and compare with `tmp/t245-baseline` and `tmp/t245-after`: no regressions, byte-identical baseline-complete files (known variance only, with evidence), and every status change with its reason.

### Round 2 result — accepted with a lead fix

Codex gpt-6.2-astra ran the round. Findings 2 and 3 are fixed as asked: every authored body at a trunkless landing keeps its own `bulk-dashed` lead, and the formal supply landing is resolved on the candidate Document grid, replanning once on the refined grid only when ports or junctions refine it (the grid strictly decreases, so the recursion ends).

For finding 1 the round added `auditNativeRouting` in `apply.ts`, which audited a rewritten copy of the Document (the lead ending at the peer terminal instead of the contact-anchored junction). The shared `auditRouting` still rejects the saved Document, so B would have published a drawing the product's own audit considers unsafe. The owner decided (2026-12-07) that this geometry keeps being refused. Lead fix: `apply.ts` is restored to `auditRouting(saved, savedResolver)`; the inset-peer case in `body-landing.test.ts` now expects `NATIVE_ROUTE_AUDIT_FAILED`. The non-inset default-peer case still lays out with the peer's default binding unchanged. The case does not occur in the gallery.

## Round 3 — changes requested (PR #232 review of `b9e2b226`)

Codex PR review on `b9e2b226`, status passed with one P2; CI green. It is a regression against `origin/main`, so it must be fixed.

1. **P2: an inset peer whose escape has an exterior grid point is now refused.** In `packages/netlist2schematic-bridge/src/native-routes.ts` (the contact-anchored junction branch, around lines 233-246), when a trunkless authored MOS body lead reaches a default-bound peer whose contact is inset but whose outward escape passes a grid point outside the peer's symbol envelope, the whole span from the body to the contact-anchored junction is one `bulk-dashed` route. The shared `auditRouting` rejects it (`NATIVE_ROUTE_AUDIT_FAILED`) because the route enters the peer's envelope without naming the peer's terminal. The reviewer reproduced a layout that `origin/main` (`3f7a4765`) lays out and this branch refuses. Fix: split the span at the exterior grid point, so the authored body keeps a drawn `bulk-dashed` lead that stays outside the peer's envelope and the peer's own escape names its terminal (an ordinary route from the peer terminal to that point), and the peer keeps its default binding (`mosBulkBinding` unchanged, no `NATIVE_MOS_BULK_BINDING_CHANGED`). Do not change `apply.ts` or the shared audit. When no exterior grid point exists on the span (the existing inset case in `body-landing.test.ts`, peer contact two units inside a landing that is also the envelope edge), the layout stays refused with `NATIVE_ROUTE_AUDIT_FAILED`, as the owner decided in round 2. Tests: (a) the reviewer's case, a layout that passes on `3f7a4765`, lays out and verifies with the body visible, its lead dashed and the peer's binding unchanged; show it fails on `b9e2b226`; (b) the existing `body-landing.test.ts` cases keep their expectations.

Then rerun the acceptance commands and the full gallery into `tmp/t245-after-r3`, and compare with `tmp/t245-baseline`: no regressions, byte-identical baseline-complete files (known variance only, with evidence). This is the last task round; if the fix needs a change outside the owned paths or a product decision, stop and report.

### Round 3 result — accepted

Codex gpt-6.2-astra ran the round; only `native-plan.ts`, `native-routes.ts`, `body-landing.test.ts` and the report changed. For a default-bound MOS peer whose contact is inset, the planner looks for a junction on the peer's escape that lies on or outside its visible ink bounds (Document grid, then electrical grid, then 1); the authored body owns a dashed route to that junction and the peer owns an ordinary route from its contact. With no such point (landing at the envelope edge) it keeps the contact-anchored junction and the shared audit refuses, as the owner decided. `apply.ts` and the shared audit are unchanged.

Lead checks: vendor check OK (46 local changes); static checks pass; bridge and scripts tests 401 passed; slow suite 25 passed; `engines:n2s:test` known failures only; `test:local` 10704 passed, 7 skipped. Independent gallery run `tmp/t245-after-r3-lead` against `tmp/t245-baseline`: 0 regressions, all 950 baseline-complete files byte-identical; `4fb59zv76m` refused → draft (known variance, cross-applied in the report). Codex's own run differs from mine only in `m7jcwrpkex` and `p7mrh78gjj` (known variance).
