# T244 — Algorithm B lays out four-contact MOS, off-grid contacts and mixed symbol geometries

- Branch: `task/T244-n2s-mos-bulk`
- Base: `main` at `d19e4e9d`
- Status: approved. Owner decisions on 2026-12-07: a generic landing adapter for every off-grid artwork contact (not only the MOS body); per-geometry engine symbols for every device family (MOS, resistor, capacitor, op-amp and the rest), not only MOS; a drawn-body MOS stays in the engine's MOS class with a fourth pin (engine edit recorded in place, as in T243), not a T243 multi-pin footprint.
- Plan review: self-checked against the code

## Goal

Algorithm B refuses three related drawing features that Algorithm A lays out:

1. a MOS whose symbol draws its body contact (D, G, S and B visible) — `Drawn native pins do not match the supported nmos/pmos interface`;
2. any symbol whose artwork contact is off the routing grid, with an explicit grid landing — `Off-grid artwork contacts need an explicit landing adapter`;
3. a Cell that draws one device family with more than one symbol geometry (for example a three- and a four-contact PMOS, or two resistor symbols) — `Heterogeneous <family> geometries require separate engine symbol types`.

After this task B lays these out: a drawn body is placed, routed and landed like the other MOS pins while the device stays a MOS for recognition (pairs, mirrors, polarity rows); an off-grid contact is routed to its grid landing and verified at its real artwork contact; and each distinct drawn geometry of a family gets its own engine symbol. This is batch 2 of the parity work (T242), after T243 (multi-pin devices).

## Context

- **Audit.** `tasks/T242-n2s-parity-audit/report.md` row `mos-footprint` (26 drawings / 18 netlist-only, all D/G/S/B) and step 2 of its implementation order (line 141). On current main (`tmp/t243-final/results.jsonl`, the T243 round 6 gallery run, 463 / 3 / 195) the first refusals are: `pmos interface` 16, `nmos interface` 10, heterogeneous resistor 3, op-amp 1, capacitor 1, off-grid contact 1 (`2rmm2vb45f`).
- **T239 probe.** `../netlist2schematic-migration-plan-442afc/tmp/t239-analysis/probes/bulk-footprint/changes.patch` (dist-level hack, 130 lines; staged here as `tmp/t239-probe/bulk-footprint.patch`) reached 12/22 drawn-body drawings. It (a) returned pins `D,G,S,B` when B is drawn and stopped appending the synthetic bulk node; (b) gave each drawn-body geometry its own canonical `<polarity>_drawn_<digest>` and its own `.model` name; (c) in the engine's `to_document` (`engines/netlist2schematic/netlist2schematic/netlist/netlist_core.py` around line 338) added `B: 'bulk'` and the per-geometry symbol; (d) staged B at its grid `landing` instead of `at`; (e) in `native-plan.ts` checked the B endpoint at the transformed artwork contact. Of its 10 failures, 5 were native electrical-equivalence failures, 2 attachment placement, 1 route audit (`jz7rweg6gg`) and 2 unrelated resistor-interface refusals. The probe is a reference, not code to copy.
- **Bridge** (`packages/netlist2schematic-bridge/src/`):
  - `profile.ts` `deviceFor` MOS branch at 207-214 returns pins `["D","G","S"]` with `canonical` = polarity;
  - `deviceDefinition` at 271-310: the visible-pin interface check (282-286), the off-grid refusal (287-292), and the staged symbol uses `id: canonical`;
  - the heterogeneous guard after `deviceDefinition` in `compileSnapshot` (about 455-461) keys `profile.definitions` by `canonical`;
  - the MOS bulk node at 480-482 (`aliasFor("B") ?? synthetic("bulk_…")`) and the `.model` tail emission below it;
  - T243's footprint path already keys multi-pin footprints as `footprint_<digest([symbolId, pin geometry, viewBox])>` (profile.ts around line 181) and `stage.ts` `canonicalGeometry` (line 73) builds rotations for ids without an upstream original. Reuse these, do not duplicate them.
  - `snapshot.ts` 62/116: each resolved pin carries `at` (artwork contact) and `landing` (`geometry.gridLanding`).
  - `native-plan.ts`: `expectedPins.push` at 364 (devices), 433, 575, 679 record the position each native endpoint must land on.
  - `device-nets.ts` `netsRequiringVisibleContact` (T243) treats a hidden MOS body as handled by the native hidden-terminal path; a drawn B is visible and must count as a contact.
- **Engine** (`engines/netlist2schematic/netlist2schematic/`): `netlist_core.py` parses MOS cards with a `bulk` node (219-227) and lists it in `terminal_nets` (323) but `to_document` drops it from visible pins (338-339). MOS-specific consumers that must keep working with a fourth pin: `plugins/layout_shared/{branch_levels,layout_intent,layout_relations,layout_evidence}.py`, `plugins/attachment/{attachment_folded_evidence,attachment_input_blocks,attachment_integration,attachment_folded}.py`. Local edits are recorded per file in `VENDOR.json` (`local: {sha256, task}`) and `engines/netlist2schematic/LOCAL_CHANGES.md`; `pnpm engines:vendor:check` enforces it.
- **Byte identity.** Every currently complete gallery case uses one geometry per family with on-grid contacts and no drawn body; those must keep their staged ids and produce byte-identical output.

## Scope

Owned paths:

- `packages/netlist2schematic-bridge/src/**`, `packages/netlist2schematic-bridge/test/**`
- `engines/netlist2schematic/netlist2schematic/**` (recorded local changes only), `engines/netlist2schematic/tests/**`, `engines/netlist2schematic/VENDOR.json`, `engines/netlist2schematic/LOCAL_CHANGES.md`
- `tasks/T244-n2s-mos-bulk/**`

Out of scope:

- Native electrical-equivalence, attachment-placement and route-audit failures not caused by this task's features (report them per case).
- Resistor/other interface mismatches (`Drawn native pins do not match the supported resistor interface`), split net labels, rail vocabulary, child Cells, MOS metadata (`mos-metadata`).
- Layout quality tuning; the vendor sync script; anything outside the owned paths.

## Steps

1. **Per-geometry engine symbols for every family.** Generalize the definition key: a device whose staged definition (visible pins, directions, view box) equals the first-registered geometry for its canonical name keeps that name, so existing cases stay byte-identical; any other geometry gets its own id derived from the canonical name and a digest of the geometry (reuse T243's digest helper). Replace the heterogeneous refusal with this. The engine must still see the device's family and polarity (for MOS: the `.model` type stays NMOS/PMOS; the per-geometry symbol id reaches `to_document` through a defined field, not by parsing a model-name convention like the probe). Investigate: how the engine maps a device to its symbol for each family, and the smallest recorded engine edit that lets a staged id override the default symbol. Report it. Make the choice of "first" deterministic and independent of instance order where possible; if it cannot be, document why output stays stable.
2. **Four-contact MOS.** When the resolved symbol draws D, G, S and B, `deviceFor` returns pins `D,G,S,B`; the card carries B's net (no synthetic bulk). The engine's `to_document` adds a visible `B` pin for such devices only; three-contact MOS behave exactly as before. Investigate: every MOS consumer listed in Context that iterates or counts pins, and whether a fourth visible pin changes recognition, row placement, pin escaping or wire-plan export; adjust only what is needed and record each edit in `LOCAL_CHANGES.md`. `netsRequiringVisibleContact` must treat a drawn B as a visible contact.
3. **Generic landing adapter.** Remove the off-grid refusal. For any pin whose `at` differs from `landing`, stage the engine pin at `landing`; when building the native plan, record the expected endpoint at the instance-transformed artwork contact (`at`) and connect the routed wire from the landing to it in the way native routing expects (investigate how A and the native model represent a pin whose artwork contact is off grid, for example `transformPoint` in `@icm/model` and the snapshot's `gridLanding`; report the representation used). Verification must check the real contact, not the landing. This covers MOS B and any other symbol (for example `2rmm2vb45f`).
4. **Tests.** Bridge unit tests: four-contact NMOS and PMOS compile with B; a Cell mixing three- and four-contact PMOS compiles to two engine symbols; a Cell mixing two resistor geometries compiles to two symbols; a single-geometry Cell keeps the canonical id; an off-grid contact stages at its landing and the native plan expects the artwork contact. A slow end-to-end test lays out a small drawing with a drawn-body MOS and an off-grid contact and passes native verification. Engine tests for the fourth MOS pin and the symbol override. Vendor test: the new local hashes are recorded.
5. **Gallery.** Rerun the B gallery into `tmp/t244-after` and compare with a fresh baseline on `d19e4e9d` in `tmp/t244-baseline` (both commands below): no regressions; byte-identical published files for every baseline-complete case; report newly complete and draft counts per feature (drawn body, mixed geometry, off-grid) with IDs, compared with the probe's 12/22; list remaining failures of the targeted cases with their first error.
6. **Visual sample.** For up to six newly complete drawings (at least two drawn-body MOS and one mixed-geometry), save human, A and B SVGs under `tmp/t244-visual/<id>/{human,A,B}.svg` (A via the existing auto-layout path used in T243's `tmp/t243-visual`).

## Acceptance

Run from the repository root; all must pass.

```bash
pnpm engines:vendor:check                                   # expected: OK, local changes recorded
pnpm vitest run packages/netlist2schematic-bridge scripts   # expected: pass
AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python" pnpm vitest run --config vitest.config.ts --mode slow --project slow --maxWorkers=1 packages/netlist2schematic-bridge   # expected: pass
(cd engines/netlist2schematic && ../../tmp/n2s-venv/bin/python -B -m unittest discover -s tests)   # expected: OK
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck   # expected: 0
pnpm test:local                                             # expected: pass
export AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python"
gallery=(--input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json)
pnpm n2s:corpus --result-policy editable --layout-budget adaptive "${gallery[@]}" --out-dir tmp/t244-after   # expected: exit 0
```

The baseline run uses the same command on a clean checkout of `d19e4e9d` (for example a temporary `git worktree` inside `tmp/`, removed afterwards) with `--out-dir tmp/t244-baseline`.

Behavioral checks:

- Zero gallery regressions against the baseline and byte-identical published files for every baseline-complete case.
- Three-contact MOS, single-geometry families and on-grid contacts behave exactly as before.
- Newly complete counts per feature with IDs.

## Notes for the implementer

- Setup: `tmp/inputs/gallery` is staged. Create the venv with `/opt/homebrew/bin/python3.13 -m venv tmp/n2s-venv && tmp/n2s-venv/bin/pip install networkx==3.7`.
- Record every engine edit in `VENDOR.json` (`local` hash with task `T244`) and `LOCAL_CHANGES.md`; keep T243's entries.
- Never invent a contact: a drawn B connects to B's real net; an unconnected drawn B keeps the current behavior for unconnected pins.
- Do not weaken T243's contact checks or the native verification to make a case pass; report such cases instead.
- Commit nothing; the lead reviews and commits.
