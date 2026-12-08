# T248 — Algorithm B: formal VDD scope from the saved symbol; Power Label owners

- Branch: `task/T248-n2s-formal-vdd-labels`
- Base: `main` at `b37e9e71`
- Status: approved. The owner confirmed this scope on 2026-12-08.
- Plan review: self-checked against the code

## Goal

Two follow-ups left by T247 (PR #234 review), both in the Algorithm B bridge:

1. **Formal VDD scope follows the symbol the plan saves.** When the plan redraws a plain formal Cell Pin (`port`/`port-filled`) on a VDD group as a `vdd-port` marker, the saved Pin carries the supply's global identity (`docs/specs/connectivity-and-routing.md`: "A formal Pin on a supply marker carries the supply's global identity"). Every claim B generates for that group must then use global scope, so the saved Document has one VDD Logical Net with the right scope. When the Pin keeps its plain symbol, nothing changes.
2. **A visible Power Label that owns a supply claim counts as that conductor's naming owner.** A `power-marker` name claim whose `objectId` is an annotation (a Power Label) must be recognized wherever B asks "is this conductor already named?" (the split-label fallback, the existing-marker check) and by `verifyVisibleSupplies`, so B does not add a duplicate label next to it.

No regression: every drawing that completes on `b37e9e71` still completes, byte-identical except known adaptive-search variance or a difference this change explains per drawing.

## Context

Verified on `b37e9e71` (`packages/netlist2schematic-bridge/src`):

- **Scope.** `native-plan.ts` lines 521-553: `formalSupplies` holds groups whose formal Pin (name matching the group) is drawn on a supply symbol (`isSupplyPortSymbol` of the _source_ `instances.get(id)?.symbolId`) or a Power Label. `effectiveScope(group)` returns `"global"` for those, else `group?.scope ?? "local"`. `claimScope(group)` records the scope in `generatedScopes`, which also sets `powerGeometry[].scope` (lines 1088-1098).
  - Generated claims: the formal-supply net label in the protected-formal branch (around line 710), each new power marker (around line 785), and the split labels after the power loop (around line 1061).
  - **Redraw.** `profile.ts` `recordInterface` (around lines 330-350) puts a plain formal Pin on a supply-named net into `profile.markers` with `symbol_id: "vdd-port"` and `original_symbol_id`. This list only says the Pin _may_ be redrawn.
  - The power loop (from line 597) shifts one marker from `pools` per power item. If the net is in `protectedFormals` (lines 554-558: a formal Pin whose group's power domain is not `vdd`), the marker keeps its symbol. Otherwise, when `original_symbol_id` differs from the selected symbol, the plan pushes `set_instance_symbol` and records it in `symbolOverrides` with reason `native-power-interface` (around lines 759-767). A marker that no power item consumes is never redrawn.
  - **Failed attempt (commit 6676521b, reverted in b37e9e71).** It used `profile.markers` symbols when the group's power domain is `vdd`. On a split rail with a plain VDD Pin on one Base Net that keeps its symbol and a local VDD marker on the routed Base Net, it made a generated claim global, and apply failed `NATIVE_ELECTRICAL_EQUIVALENCE_FAILED` where the base applied. The scope must come from the redraws the plan actually makes.
- **Power Label owners.** A Power Label's name claim is `owner: { kind: "power-marker", objectId: <annotation id> }`. The schema accepts an instance, annotation or junction as `objectId` (`packages/model/src/schema/document.ts` around lines 712-730). Three places treat `objectId` only as an instance:
  - `split-label.ts` line 129: `if (owner.kind === "power-marker") return owner.objectId === id;` (the marker's instance id). A bound visible Power Label on the marker's conductor is ignored, so a second label is saved.
  - `visible-supplies.ts` around lines 334-344: the `power-marker` branch looks up an instance and `continue`s when there is none, so a Power Label never counts as an owner. A split conductor named only by a Power Label can be refused with `NATIVE_SUPPLY_CONNECTION_OPEN`.
  - `native-plan.ts` around lines 746-757: an existing marker counts as naming its conductor only through a claim owned by its own instance id.
  - Net Label owners already use the right checks: annotation on the (planned) Document, `visible !== false`, folded name matches, `resolveNetLabelBinding` (which accepts `power-label`) binds to the Net, and, in the fallback, to the marker's physical conductor.
- **Gallery facts** (staged in this worktree's `tmp/inputs/gallery/`):
  - 208 drawings have annotation-owned `power-marker` claims (219 local, 1 global; all on Power Labels). On main 180 of them complete and 15 are refused with `NATIVE_ELECTRICAL_EQUIVALENCE_FAILED`. The rest fail for unrelated reasons.
  - Only `2rmm2vb45f` has a plain formal Pin named like a VDD supply.
  - Baseline run on `b37e9e71`: `tmp/t248-main`.
- **Engine wire plans for constructed fixtures.** A unit test that changes a fixture's nets needs an engine wire plan for that source. The static `engine-wire-plan.json` would trip `NATIVE_AUTHORED_DIVISION_CHANGED` or leave the Pin out of the plan. T247 wrote the project to a temp file, ran `planDocument({ projectPath, outDir, python: $AUTO_CANVAS_N2S_PYTHON, iterations: 2000 })` from `src/run.ts` once, and saved the JSON (prettier-formatted) as a fixture next to `test/fixtures/native-common-source/split-rail-wire-plan.json`.
- Contracts: `docs/specs/connectivity-and-routing.md` (lines 236-243: formal Pin on a supply marker, global names), `docs/specs/schematic-model.md` (power markers).

## Scope

Owned paths:

- `packages/netlist2schematic-bridge/src/**`, `packages/netlist2schematic-bridge/test/**`
- `tasks/T248-n2s-formal-vdd-labels/**`

Out of scope:

- The vendored engine, `packages/derived` and other packages. Their rules are the contract; if a fix needs a change there, stop and report.
- Junction-owned `power-marker` claims.
- The 15 equivalence refusals among the Power Label drawings, unless step 4 shows this change is their cause.
- Layout quality.

## Steps

1. **Scope from actual redraws.** In `native-plan.ts`, decide `formalSupplies` membership for a plain formal Pin by whether the plan redraws it as a supply marker, using `symbolOverrides` with reason `native-power-interface`. Do not use `profile.markers` or the group's power domain as a proxy.
   - Claims generated inside the power loop are created before all redraws are known, so they must end up with the final scope: either finalize their scope (and `generatedScopes`) right after the loop, before split labels and the planned-Document preview, or determine the redraws before the loop without duplicating the pool logic.
   - `powerGeometry[].scope` must agree.
   - Tests (each fails on `b37e9e71` or guards the reverted regression):
     - (a) A plain formal VDD Pin with a local VDD power-marker claim is redrawn as `vdd-port`; after apply the VDD group is global with the formal Pin, and electrical equivalence holds. On `b37e9e71` the group is local.
     - (b) A plain formal VDD Pin without a power domain keeps `port`; the group stays local and apply passes.
     - (c) The reverted regression: a split VDD rail, the plain Pin alone on one Base Net and keeping its symbol, and a local VDD marker on the routed Base Net. It applies, as on `b37e9e71`.
     - Generate a wire plan fixture per source as described in Context. Reproduce the PR #234 reviewer's case (c) faithfully; if it cannot be constructed, say why in the report.
2. **Power Label owners.** Recognize a `power-marker` claim whose `objectId` is an annotation (`power-label` or `net-label`) as a label owner, with the same checks as a Net Label owner:
   - In `splitLabelFallback`: on the planned Document, visible, folded name matches, binding on the Net and on the marker's physical conductor. Then reuse it, as T247 does for Net Labels.
   - In the existing-marker check in `native-plan.ts`: the same test against the marker's conductor.
   - In `verifyVisibleSupplies`: a visible annotation whose binding resolves to the Net adds its endpoint to `owners`. A hidden or unbound one does not count. Do not add a new refusal for an annotation-owned claim whose annotation does not bind; it simply does not count.
   - Instance-owned claims keep today's behavior.
   - Tests:
     - A standalone ground or VDD marker on a split net with a visible bound Power Label saves one label (two on `b37e9e71`).
     - Verification counts that Power Label as the conductor's owner and does not count it when hidden.
3. **Investigate: Power Label drawings.** Using `tmp/t248-main` and this branch's run, count drawings among the 208 whose saved output has a generated split label on a Base Net already named by a visible Power Label (before and after). Report whether any of the 15 equivalence refusals change and why.
4. **Gallery.** Run this branch into `tmp/t248-after` and compare with `tmp/t248-main`.
   - Report every status change with its reason, and byte differences in baseline-complete files per kind (expected: only removed duplicate labels, and global scope where a Pin is redrawn).
   - Cross-apply known variance: `p7mrh78gjj`, `m7jcwrpkex`, `7aevq3rx4z`, `4fb59zv76m`, `8pvqfhsxqr`, `ray97q5c2j`, `9r4prxnen5`.
   - Render human | before | after SVGs for up to three drawings whose output changed into `tmp/t248-visuals/`.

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
pnpm n2s:corpus --result-policy editable --layout-budget adaptive "${gallery[@]}" --out-dir tmp/t248-after   # expected: exit 0
```

Behavioral checks:

- Zero regressions against `tmp/t248-main`. Baseline-complete files are byte-identical except known variance (cross-applied) or a difference explained per drawing.
- The step 1 (c) case applies, and every new test fails without its fix (state this in the report).

## Notes for the implementer

- The venv and the staged gallery are in `tmp/`; the baseline run is `tmp/t248-main`.
- Do not change the vendored engine or weaken native verification (`apply.ts`, `visible-supplies.ts`, `visible-routing.ts`) beyond counting a correctly bound visible Power Label as an owner. B never publishes what the shared `auditRouting` or the electrical comparison rejects.
- Do not repeat the reverted approach (scope from `profile.markers` or from the power domain).
- Commit nothing; the lead reviews and commits.
