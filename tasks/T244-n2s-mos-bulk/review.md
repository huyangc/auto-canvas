# T244 review

## Round 1 — accepted

Reviewed: the uncommitted round-1 diff on `task/T244-n2s-mos-bulk` against `a2b91e5d` (plan on `d19e4e9d`), 2026-12-07. Codex gpt-6.2-astra ran the round; its status line said "partial" only because 20 of the 32 targeted drawings still refuse for out-of-scope reasons.

Every changed path is in the owned paths. `plan.md` is unchanged.

Lead checks:

- Acceptance rerun: `pnpm engines:vendor:check` OK (594 files, 46 recorded local changes); format, docs, lint, deadcode and typecheck pass; bridge and scripts tests 383 passed; slow bridge suite 24 passed; `pnpm engines:n2s:test` exits 0 with the two failures already listed in `scripts/netlist2schematic-known-failures.json` (the plan's raw `unittest discover` command reports them as a failure; they reproduce on `d19e4e9d`); `pnpm test:local` 10686 passed, 7 skipped.
- Independent gallery comparison: `compare-corpus.mjs tmp/t244-baseline tmp/t244-after` gives 463 → 475 complete, 4 → 3 drafts, 194 → 183 refused; 0 regressions of baseline-complete cases; 922 of 926 baseline-complete files byte-identical. The two differing cases, `m7jcwrpkex` and `p7mrh78gjj`, are the switch layouts that already varied between T243 rounds; the report shows identical profiles, staged geometry and native snapshots, and cross-applying each saved plan on the other revision reproduces its bytes. `p7mrh78gjj` matches the T243 final run exactly. `4fb59zv76m` (draft → refused) is the known adaptive-search case.
- Diff read:
  - Engine: a private `.layout_symbol <device> <resource> [bulk]` directive after a device card selects a geometry resource and a drawn MOS body without changing class, model or polarity; `to_document` adds `geometry_symbol` and a visible `B`; geometry readers call `geometry_symbol(component)`, falling back to the family symbol. 44 engine files changed, mostly that mechanical lookup change; all are recorded in `VENDOR.json` and `LOCAL_CHANGES.md`.
  - Bridge: per-geometry resources registered in sorted native instance order (first geometry keeps the family name); drawn B carried on the card; pins with an off-grid artwork contact staged at their grid landing, with the native plan expecting the transformed artwork contact and checking the engine's landing coordinate.
- Yield: 11 drawn-body MOS and 1 mixed-resistor drawing newly complete (T239 probe: 12/22 on the same IDs, 10 shared). Remaining targets refuse on native electrical equivalence, attachment placement, route audit, or a child Cell (`2rmm2vb45f`), all out of scope.

Visual check (`tmp/t244-visual/index.html`, six cases): the new drawings are placed and verified, but quality is below A's (overlapping labels such as V_B1/V_DD in `38m8wdesbh`, net labels parked far from the circuit, longer wires). Same follow-up as T243: layout quality of B.

## Round 2 — changes requested (PR #231 review)

Codex PR review on `8d0111f0`, status passed with two P2 findings. Both make the landing adapter refuse valid layouts. Must fix:

1. **P2: formal supply glyphs anchor at the landing, not the artwork contact.** In `packages/netlist2schematic-bridge/src/native-plan.ts` (the `glyphs.add` for a formal supply port, around lines 460-465), when the port's artwork contact differs from its grid landing the route correctly ends at the landing but the supply glyph is also anchored there, so `verifySupplyPresentation` refuses with `NATIVE_SUPPLY_ARTWORK_DETACHED`. Fix: keep the route at the landing and attach the glyph to the instance-transformed artwork contact (plan step 3). Test: the review's reproduction (OTA fixture with a supply port contact moved two units, landing unchanged) lays out and verifies; fails on `8d0111f0`.
2. **P2: newly placed ports are missing from the native grid calculation.** In `native-plan.ts` (around lines 639-643) the final grid computation includes `move_instance` origins but not `place_instance` origins, so an unplaced signal port whose landing offset needs a finer grid gets an off-grid origin and the edit engine refuses with `GRID_ALIGNMENT` (`docs/specs/edit-engine.md` lines 30-32), while the same port already placed is accepted. Fix: include `place_instance` origins in the grid calculation before submitting the transaction. Test: an unplaced signal port with a two-unit landing offset on a 10-unit Document grid lays out; fails on `8d0111f0`.

Then rerun the acceptance commands and the full gallery into `tmp/t244-after-r2`, and compare with `tmp/t244-baseline` and `tmp/t244-after`: no regressions against the baseline, byte-identical baseline-complete files (or the known variance cases only, with cross-apply evidence), and every status change against round 1 with its reason.

Round 2 result — accepted. Diff: `native-plan.ts` passes the transformed artwork contact to `SupplyGlyphs.add` for an off-grid formal supply port (the route still ends at the landing), and the final grid calculation includes `place_instance` origins; `supply-glyphs.ts` anchors the glyph from its own pin contact; two regression tests in `device-geometry.test.ts`. Lead checks: vendor check OK; static checks pass; bridge and scripts tests 385 passed; slow suite 24 passed; `pnpm engines:n2s:test` known failures only; `pnpm test:local` 10688 passed, 7 skipped. `compare-corpus.mjs tmp/t244-baseline tmp/t244-after-r2`: 475 complete, 3 drafts, 183 refused, 0 regressions, 924 of 926 baseline files byte-identical (only `p7mrh78gjj`, the known variance case). Against round 1 all statuses are identical; only `m7jcwrpkex` changed bytes (known variance).

## Round 3 — changes requested (PR #231 review round 2)

Codex PR review on `e6e705a1`, status passed with one P2. This is the task's last allowed round.

1. **P2: an authored dashed MOS body lead is lost while the layout reports complete.** A three-contact MOS symbol whose drawing has a visible `bulk-dashed` route from B to its configured default rail (an explicit body override, `docs/specs/schematic-model.md` lines 103-108; `packages/derived/src/mos-bulk.ts`) has B in the snapshot, but `packages/netlist2schematic-bridge/src/native-plan.ts` (around lines 384-386) exports it as an ordinary route. Replacing the original dashed route makes the native visibility policy hide B again, so the published drawing drops the authored body lead although electrical and exact-pin verification pass. Confirmed on M1 in gallery cases `3ykthcctg8` and `jqzavktq25`. Fix: replacement routes incident to an authored B contact keep the `bulk-dashed` route kind (use the existing route-kind vocabulary, not a new one), and apply verification refuses a result in which an instance's B was visible in the source Document but is hidden in the saved Document (check with the same visibility function the model uses, e.g. `isVisibleEndpoint`). Tests: the review's case lays out with B still visible and the route dashed (fails on `e6e705a1`); a body made visible only by T244's four-contact symbols is unaffected; a hidden body stays hidden.

Then rerun the acceptance commands and the full gallery into `tmp/t244-after-r3`, and compare with `tmp/t244-baseline` and `tmp/t244-after-r2`: no regressions against the baseline, byte-identical baseline-complete files (known variance cases only, with evidence), and every status change against round 2 with its reason. Also re-render `tmp/t244-visual/3ykthcctg8/B.svg` from the new output.
