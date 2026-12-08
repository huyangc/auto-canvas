# T245 — Algorithm B: landing-adapter and footprint edge cases

- Branch: `task/T245-n2s-landing-edges`
- Base: `main` at `3f7a4765`
- Status: approved. The owner started this task from the follow-up card on 2026-12-07 ("Do this task here"); scope is the three carried review findings.
- Plan review: self-checked against the code

## Goal

Close three edge cases the PR reviews of T243 (#230) and T244 (#231) found and the owner chose to carry as a follow-up. Two make Algorithm B refuse a valid layout; one makes the engine's intermediate drawing show the wrong symbol variant. None occurs in the 661-drawing gallery; each was reproduced with a constructed fixture, described in the review comments quoted below. After this task each reproduction lays out and verifies (or, for the third, stages the right artwork), with no gallery regression.

## Context

- **Finding 1 (PR #231 review round 5, P2): formal supply landings on a refined grid.** "When layout refines the Document grid, the landing captured on the source grid can differ from the landing the edit engine resolves after applying the plan. I reproduced `NATIVE_SUPPLY_ARTWORK_DETACHED` with a fractional OTA supply contact whose preferred landing was at local `x = 10`: the source grid of 20 snapped it to 20, but the final grid of 2 resolved it at 10."
  - `packages/netlist2schematic-bridge/src/snapshot.ts` (around 107-125) records each pin's `at` (`geometry.contactPoint`) and `landing` (`geometry.gridLanding`) from `resolveEndpointConnection` on the source Document, i.e. on the source grid.
  - `native-plan.ts` `buildNativePlan`: the grid is refined by `include()` (around 212-224) from engine positions, and again after all edits (around 829-840, `set_document_grid`). The formal supply port branch (around 466-500) places the port with `origin = translate(p, rotate(pin.landing, rotation), -1)` and anchors its glyph through `glyphs.add(...)` (`supply-glyphs.ts`, which since T244 round 5 anchors at the landing).
  - The symbol contract (`docs/specs/symbol-dsl.md` lines 39-42): an off-lattice contact uses `routing.preferredLanding`; the runtime resolves contact and landing as one `EndpointConnection`.
- **Finding 2 (PR #231 review round 5, P2): authored dashed body lead at a shared landing with no trunk.** "If an authored MOS body contact sits exactly at a shared landing and the other contact is off-grid, the engine can return no trunk because both pins land at the same point. In that case assigning the body as the tree endpoint has no effect: `connect_endpoints` only joins it logically, and the other pin's escape ends at the junction as an ordinary route. A three-contact MOS body exposed by its original dashed lead can then be hidden again, causing `NATIVE_MOS_BODY_HIDDEN`."
  - `native-routes.ts` `nativeRoutes` (around 190-210): shared-landing groups, `bodyLead()`, the `connect_endpoints` branch, and the escape-only graph vertices added in T244 round 4 (around 111-120).
  - Contracts: `docs/specs/connectivity-and-routing.md` lines 125-127; `docs/specs/schematic-model.md` lines 103-108 (a visible `bulk-dashed` route is the explicit body override).
  - `apply.ts` already refuses `NATIVE_MOS_BODY_HIDDEN` and `NATIVE_MOS_BULK_BINDING_CHANGED`; keep both.
- **Finding 3 (PR #230 review round 6, P3): symbol variants share a footprint key.** "With a round VCCS and a diamond VCCS in the same Cell, both instances share a footprint key, and the staged definition drops the diamond variant's hidden and added primitives. I reproduced both sources appearing round in `engine-result/layout-input-layered.svg`, while the native SVG correctly showed one diamond."
  - `profile.ts` `footprintDevice` (around 166-188) keys by `digest([symbolId, geometry, viewBox])`; `deviceDefinition` (around 271-305) stages `primitives: resolved.variant?.primitives ?? symbol.primitives`. `snapshot.ts` (around 39-50) carries the resolved variant. T244's per-geometry resources for non-footprint families use the same staged definition; check whether they share the defect.

## Scope

Owned paths:

- `packages/netlist2schematic-bridge/src/**`, `packages/netlist2schematic-bridge/test/**`
- `tasks/T245-n2s-landing-edges/**`

Out of scope: the vendored engine (`engines/netlist2schematic/**`), other packages, layout quality, gallery failures not caused by these three cases.

## Steps

1. **Landing on the final grid.** Investigate how `resolveEndpointConnection` derives `gridLanding` from the Document grid, and whether the final grid can be known before formal supply ports are placed (it depends on positions that include those ports). Make the formal supply port's placement and glyph anchor use the landing the edit engine will resolve on the final grid — for example by resolving the landing against the final grid (fixing the grid first, or iterating once when placement changes it), or by choosing a landing that is stable across grid refinement. Report the approach and why it is stable. Test: the review's reproduction (OTA fixture, fractional supply contact, preferred landing at local `x = 10`, source grid 20, final grid 2) lays out and verifies; it fails on `3f7a4765`.
2. **Dashed body lead without a trunk.** When a shared-landing group has no trunk and one member is an authored body lead (`bodyLead(...) === true`), emit a drawn `bulk-dashed` route incident to the body (from the body's terminal to the junction or the other member's escape), so the body stays visible; default-bound bodies keep their binding. Test: the review's reproduction (authored body contact exactly at a shared landing, another off-grid contact, no engine trunk) lays out with B visible and the lead dashed; it fails on `3f7a4765`.
3. **Variant-aware footprint artwork.** Stage the effective variant artwork (the variant's primitives, hidden pins and added primitives, as the native renderer resolves them) and include the variant identity or a digest of the effective artwork in the footprint key, so two variants with identical contacts and view box get distinct resources. Apply the same to T244's per-geometry resources if they share the defect, keeping "first geometry keeps the family name" for byte identity. Test: a Cell with a round and a diamond VCCS stages two resources whose primitives match each variant.
4. **Gallery.** Rerun the B gallery into `tmp/t245-after` and compare with a fresh baseline on `3f7a4765` in `tmp/t245-baseline` (same command; build it from a clean `git archive` or temporary worktree inside `tmp/`, removed afterwards). Report status changes with reasons and any byte differences in baseline-complete files, with cross-apply evidence for known variance cases (`p7mrh78gjj`, `m7jcwrpkex`, `7aevq3rx4z`, `4fb59zv76m`, `8pvqfhsxqr`).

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
pnpm n2s:corpus --result-policy editable --layout-budget adaptive "${gallery[@]}" --out-dir tmp/t245-after   # expected: exit 0
```

Behavioral checks:

- Zero gallery regressions against the baseline; byte-identical published files for every baseline-complete case except known adaptive-search variance, shown by cross-apply.
- The three reproductions behave as described; existing T243/T244 refusal tests still refuse.

## Notes for the implementer

- Setup: `tmp/inputs/gallery` is staged. Create the venv with `/opt/homebrew/bin/python3.13 -m venv tmp/n2s-venv && tmp/n2s-venv/bin/pip install networkx==3.7`.
- Do not change the vendored engine. Do not weaken native verification (`apply.ts`, `visible-supplies.ts`, `visible-routing.ts`) to make a case pass; if a reproduction can only pass that way, stop and report.
- Commit nothing; the lead reviews and commits.
