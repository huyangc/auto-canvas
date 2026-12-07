# T247 — Algorithm B: formal VDD identity and split-label hosts

- Branch: `task/T247-n2s-rails-labels`
- Base: `main` at `5b0903d9`
- Status: approved. The owner chose scattered VDD symbols and confirmed this scope on 2026-12-07.
- Plan review: self-checked against the code

## Goal

Two rail and label refusals that Algorithm A handles keep Algorithm B from publishing 36 gallery drawings. After this task:

1. **Formal VDD fragments (17 drawings).** B keeps drawing VDD as separate supply symbols (owner decision 2026-12-07: keep the scattered symbols, do not join VDD into one continuous wire), and every generated VDD symbol belongs to the same Logical Net as the Cell's formal VDD Pin, so the export has one VDD and electrical equivalence holds.
2. **Split-label hosts (19 drawings).** A separate piece of a Logical Net that has no visible device contact no longer stops the plan: it is labelled on another visible owner on the same Base Net (an existing marker, a stub), or, when it has no visible conductor at all, it is left unlabelled if its connection is already carried by a binding.

No regression: every drawing that completes on `5b0903d9` still completes, with byte-identical output except known adaptive-search variance.

## Context

Measured on `5b0903d9` (`tmp/t247-main`, 661 drawings, editable adaptive): 475 complete, 3 drafts, 183 refused.

- **Formal VDD fragments.** Refused with `NATIVE_ELECTRICAL_EQUIVALENCE_FAILED` (source graph `ready`, result `uncheckable`): `3kdhdapd4a`, `3ve59qnecc`, `3zwtdefs7v`, `465ye6znxc`, `4sgvvq6dnc`, `57zs7ayept`, `5etmybq44s`, `6c8e267vzp`, `am2bbdtcq2`, `b5dqwtrbn3`, `bsvsx7bmns`, `dc4m5429tm`, `dmwa7gqwqr`, `ezm5g6bhyy`, `r462vjaatg`, `tk5krsz2df`, `xnjc69vr35`. Eight more fail the same way and may share the cause: `4qk6efgw4z`, `59gjj8gczh`, `qv83v5afdg`, `g47e465db5`, `9r4prxnen5`, `wz9txzf2qf`, `4fb59zv76m`, `zsgcm4w69n`.
  - Cause found by T239 (`tasks/T239-algorithm-b-coverage-causes/report.md` item 5): before apply each drawing has one VDD Logical Net owned by a formal Pin and no name claims. `packages/derived/src/logical-net.ts` groups formal Pins by `terminal.scope` (lines 172-184, a supply Pin stands on global scope), but a group with no claims reports `scope: "local"` (lines 249-254). `native-plan.ts` copies `group?.scope ?? "local"` into the generated claims (power markers around lines 735-747, formal-supply labels around lines 660-672, split labels around line 951, and line 1018). After apply the generated claims form a second local group spelled VDD next to the formal one; Spectre export rejects the duplicate name, so the graph becomes `uncheckable`.
  - Native supply placement: `native-plan.ts` around lines 600-760; `supply-glyphs.ts`; verification in `apply.ts` (`verifyVisibleSupplies`, the electrical comparison around lines 230-250).
- **Split-label hosts.** Refused at plan time with `No visible device contact for split net label: <netId>` (`native-plan.ts` lines 918-930): `3ze5gasahn`, `64fy6zcx24`, `6hnztg5nty`, `b23bz45g2q`, `b49gjz5wem`, `dxeky39qvp`, `e6dgpfyw4h`, `gn3g4kzvjv`, `hrn83wyyde`, `hzjdh4d9kn`, `jgpyrcegvt`, `mbpnznx3p5`, `pe5b3st6he`, `rdszbstcny`, `w3sn8wh2jn`, `wyq4sp8ycf`, `xtmvvp3efx`, `yjnmyn657x`, `zevf5z56bn`. T239 found the first ten all on logical ground: four pieces have only hidden substrate/body terminals, six have a ground marker (one also a hidden MOS body). For each piece of a multi-Base-Net group not already in `namedNets`, the loop takes `hosts.get(...)?.[0]` (visible device contacts only) and throws when there is none.
- Contracts: `docs/specs/connectivity-and-routing.md` (name claims, scope, labels), `docs/specs/schematic-model.md` (power markers, MOS body binding). Owner decisions from T231 still hold: label-only split `0` and split VEE stay refused (upstream-consistent).
- Gallery staging, venv and the baseline above are in this worktree's `tmp/`.

## Scope

Owned paths:

- `packages/netlist2schematic-bridge/src/**`, `packages/netlist2schematic-bridge/test/**`
- `tasks/T247-n2s-rails-labels/**`

Out of scope: the vendored engine, `packages/derived` and other packages (their rules are the contract; if a fix needs a change there, stop and report), joining VDD into one continuous wire, the other rail/label refusals (`vdd-membership`, `bound-label-format`, `rail-alias-capacity`, `net-claim-conflict`, `split-label-name`), drawings whose source graph is already `uncheckable`, layout quality.

## Steps

1. **Investigate: formal VDD identity.** Replay two of the 17 (e.g. `3kdhdapd4a`, `6c8e267vzp`) and record the Logical Nets before and after apply (names, scopes, owners) and the export diagnostic. Confirm the T239 cause, and check the eight other `ready → uncheckable` drawings: which share it and what stops the rest (report, do not fix unrelated causes).
2. **Generated claims carry the formal identity.** When a Logical Net's name comes from a formal Pin, the claims B generates for its markers and labels must group with that Pin under the resolver's rules (same effective scope and name), so the saved Document has one VDD Logical Net. Keep the scattered supply symbols. Do not change grouping in `packages/derived`; derive the scope the resolver uses for the formal Pin and apply it in `native-plan.ts`. Handle every generated-claim site, not only power markers. Tests: a fixture with a formal VDD Pin and generated VDD markers keeps one Logical Net after apply and passes electrical equivalence; it fails on `5b0903d9`.
3. **Split-label hosts.** For a piece with no visible device contact: (a) if the piece has a visible conductor owner on the same Base Net (an existing or planned marker, a port, a visible route stub), label it there or let that owner's name claim cover it; (b) if the piece has no visible conductor and its terminals are all hidden ones whose connection is carried by a binding (e.g. a MOS body bound to the Net), do not require a label; (c) otherwise keep refusing with the existing message. Report which of the 19 fall in each case. Tests: one fixture for (a) and one for (b) lay out and verify; (c) still refuses.
4. **Gallery.** Run this branch into `tmp/t247-after` and compare with `tmp/t247-main` (the baseline on `5b0903d9`). Report every status change with its reason, the count recovered in each of the two groups, and byte differences in baseline-complete files with cross-apply evidence for known variance (`p7mrh78gjj`, `m7jcwrpkex`, `7aevq3rx4z`, `4fb59zv76m`, `8pvqfhsxqr`, `ray97q5c2j`). Render human | before | after SVGs for three recovered VDD drawings and three recovered split-label drawings into `tmp/t247-visuals/` for the owner.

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
pnpm n2s:corpus --result-policy editable --layout-budget adaptive "${gallery[@]}" --out-dir tmp/t247-after   # expected: exit 0
```

Behavioral checks:

- Zero regressions against `tmp/t247-main`; byte-identical baseline-complete files except known variance (cross-applied) or a difference this change explains per drawing.
- Recovered VDD drawings show separate supply symbols, not one VDD wire, and export one VDD.
- Existing refusals that are owner decisions (label-only split `0`, split VEE) still refuse.

## Notes for the implementer

- The venv and the staged gallery are in `tmp/`; the baseline run is `tmp/t247-main`.
- Do not change the vendored engine or weaken native verification (`apply.ts`, `visible-supplies.ts`, `visible-routing.ts`); B never publishes what the shared `auditRouting` or the electrical comparison rejects.
- Commit nothing; the lead reviews and commits.
