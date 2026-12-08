# T231 — Netlist2schematic: verify split supplies and lay out separate same-named groups

- Branch: `task/T231-n2s-supply-and-separate-groups`
- Worktree: `.claude/worktrees/T226-n2s-bridge` (supplied; reused from T226–T230)
- Base: `main` at `19ec11cd`
- Status: approved (owner, 2026-12-04)
- Plan review: self-checked against the code and the T230 prototypes

## Goal

`pnpm n2s:layout` produces a valid, editable drawing for two classes of input
that the bridge refuses today. T230 measured both on the 661-drawing gallery
(`tasks/T230-n2s-gallery-coverage/report.md`):

1. **Split supply verification (69 drawings).** Applying the plan splits one
   supply conductor into several. The verifier then rejects them with
   `NATIVE_SUPPLY_TERMINAL_WRONG_NET`, although the drawing is correct.
2. **Separate same-named groups (359 drawings).** One Logical Net has several
   Base Nets: disjoint conductors joined by a name, such as two ground markers
   or two VDD stubs. The profile refuses these today. After this task, each
   Base Net stays a separate conductor with its own engine alias. A conductor
   without its own naming owner gets a net label with a name claim, so the
   Logical Net stays the same. T230's prototype made 187 of 359 valid.

Expected result: about 330 of 661 gallery drawings valid, up from 74. No
drawing that is valid today may become invalid. All existing checks stay in
force: electrical equivalence, visible routing, supply geometry and
presentation, and guide checks.

## Context

Pipeline (package `@icm/netlist2schematic-bridge`, `packages/netlist2schematic-bridge/src/`):
`run.ts` snapshot → `profile.ts` `compileSnapshot` → `stage.ts` → Python engine →
`native-plan.ts` `buildNativePlan` → `apply.ts` `applyNativePlan` (apply worker)
→ `visible-supplies.ts` / `visible-routing.ts` checks → outputs.

**Supply verification bug (class d).**
`native-plan.ts` files each planned supply's device pins and new marker pins
under the original Base Net ID (`powerGeometry[netId].terminals`). During the
first edit transaction, edit-engine `partitionNet`
(`packages/edit-engine/src/transaction-connectivity-rebuild.ts:40-79,125-145`)
keeps the ID for the first physical component. Other components get new
Base Net IDs, and membership and routes are retargeted to them. The
verifier `verifyVisibleSupplies` (`visible-supplies.ts:145-259`) looks up
`powerGeometry` by the old ID. Its `resolve` throws
`NATIVE_SUPPLY_TERMINAL_WRONG_NET` (`:167-176`) for any terminal now on a new
ID. The split conductors stay in the same Logical Net, with the same name and
scope. Upstream has the same predicate (`visible-supplies.mjs:69` in the
adapter extract), so this fix diverges from upstream on purpose.

**Separate groups (class a).** `profile.ts` `mapNets` (`:77-135`) throws
`"Multiple Base Nets in one Logical Net need explicit consolidation; input left unchanged"`
(`:82-85`) when `group.baseNetIds.length > 1`. Logical-net grouping lives in
`packages/derived/src/logical-net.ts:136-187`. Alias assignment comes after
that check:

- `"0"`/`"vee"` taken literally (`:101`);
- ground domain → `low` list; vdd domain → `positive` list (`assignRail`, `:63-75`, lists `:5-7`);
- otherwise the folded name, or `n_<suffix>`;
- a repeated alias throws `"Distinct native nets cannot share a layout alias"` (`:124-125`).

Two Base Nets with one name therefore collide unless each gets its own alias.

In `native-plan.ts`:

- `hosts` (`:177`, filled `:283`) maps each alias to its visible device contacts;
- the ground-symbol test `item.symbol === "ground" && item.net === "0"` is at `:387`;
- new supply markers get a `name-claim` with `group.name` and `group.scope` on their Base Net (`:410-427`);
- formal supplies get net-label claims (`:370-384`);
- `deferred` edits are appended at `:584`;
- the edit cap of 1024 is at `:595`.

**T230 prototypes** (local only, gitignored, in this worktree):
`tmp/t230-whatif/prepare.py` applies text patches to a copy of `src/`.

- Variant `supply` holds the verifier fix.
- Variant `separate-supply` adds the separate-groups change and the pooling guard.

Read `prepare.py` lines 18-106 and the diff
`diff -r packages/netlist2schematic-bridge/src tmp/t230-whatif/separate-supply/packages/netlist2schematic-bridge/src`.
The prototypes are measurement code, not production code. Re-derive the
change with real types, clear names and tests. Do not paste it.

Prototype behaviour:

- **Verifier:** before the per-net loop, expand each planned `powerGeometry[original]` into one entry per Base Net of its post-apply Logical Net:
  - each expected terminal must belong to exactly one Base Net of that group; otherwise `WRONG_NET`;
  - a group with conflicts → `NATIVE_SUPPLY_IDENTITY_CHANGED`;
  - two planned entries that land on one group must come from the same source Logical Net, with the same name and scope; otherwise `IDENTITY_CHANGED`. This needs the source document, so `apply.ts:245` passes `document`;
  - each split Base Net must have at least one connected naming owner; otherwise `NATIVE_SUPPLY_CONNECTION_OPEN`;
  - the existing name, scope, physical, presentation and guide checks then run per Base Net, unchanged.
- **Profile:**
  - the refusal at `:82-85` is removed;
  - a second ground Base Net named `0` takes the next free `low` alias;
  - a split signal group's repeated alias becomes `n_<suffix(net.id)>`, leaving supply aliases alone;
  - running out of aliases throws the existing vocabulary errors.
- **Plan:**
  - the ground test also accepts a ground-domain group named `0`, so its second Base Net, now aliased `vss`, still draws a ground symbol;
  - after `deferred`, every Base Net of a split group gets a `net-label` annotation and a `name-claim`, anchored at the pin tip of its first `hosts` contact. If a group has no name or a Base Net has no contact, it throws.

T230 measurements (`report.md` table, `stats/supply.json`,
`stats/separate-supply.json`):

- supply fix: 69/69 newly valid;
- separate groups with the supply fix: 187/359 valid (623 labels, all bound to the intended contact and name);
- the other 172 stopped at other refusals: profile 131, engine 8, plan 13 and others;
- the three populations (74 valid, 69 wrong-net, 359 multi-Base-Net) are disjoint.

Tests:

- `test/visible-supplies.test.ts` has fixture-free verifier tests (`:27-141`);
- `test/parity.test.ts` iterates **every** directory under `test/fixtures/` against upstream goldens;
- `scripts/netlist2schematic-parity.mjs:41` lists the oracle cases;
- `test/plan.slow.test.ts` runs the engine end to end.

No fixture has a multi-Base-Net group: all `snapshot.json` `baseNetIds` have
length 1. The parity goldens must therefore stay byte-identical.

## Scope

Owned paths:

- `packages/netlist2schematic-bridge/src/profile.ts`
- `packages/netlist2schematic-bridge/src/native-plan.ts`
- `packages/netlist2schematic-bridge/src/visible-supplies.ts`
- `packages/netlist2schematic-bridge/src/apply.ts` (verifier call only)
- `packages/netlist2schematic-bridge/test/` (new tests; a new fixture directory **outside** `test/fixtures/`, e.g. `test/split-fixtures/`)
- `tasks/T231-n2s-supply-and-separate-groups/report.md`, `stats/`

Out of scope:

- `engines/` (vendored engine) and `packages/edit-engine`, `packages/derived` (no change to `partitionNet` or Logical Net grouping);
- existing goldens under `test/fixtures/` and the oracle tooling;
- the other T230 fixes (binding inference, formal rails, passive pins, consolidation);
- the deferred items: `vee!` classification, `PYTHONSAFEPATH`, unreadable-input report, grid gcd, `signalGeometry`, symlinked CLI.

## Steps

1. **Supply verifier.** In `verifyVisibleSupplies`, add a source-document
   parameter (call site `apply.ts:245`). Then expand the planned
   `powerGeometry` into one entry per Base Net, as described in Context.
   Write it as a named helper with a typed result. Every planned terminal must
   belong to exactly one Base Net of its expected group.

   Keep the existing error codes, and the checks for all non-split nets
   exactly as they are. For a planned net that did not split, the result
   object must stay byte-identical, so the `native-validation.json.golden`
   files still match.
2. **Verifier tests** in `test/visible-supplies.test.ts` (or a new file), with
   hand-built documents:
   - a supply split into two conductors, each with its own marker → valid;
   - a planned terminal moved to a foreign net → `WRONG_NET`;
   - a changed scope on one split conductor → `IDENTITY_CHANGED`;
   - a split conductor with its supply wires removed → open/unresolved error;
   - a split conductor with no naming owner → `CONNECTION_OPEN`;
   - two planned entries from different source Logical Nets landing on one group → `IDENTITY_CHANGED`.
3. **Profile.** Remove the refusal in `mapNets`. Give each Base Net of a split
   group its own alias:
   - ground `0` repeated → next free `low` alias;
   - vdd → `positive` list, as today;
   - signal → `n_<suffix(net.id)>` when the name is taken.

   Running out of aliases keeps the existing errors. Conflicting groups are
   still refused (`:80-81`).
4. **Plan.**
   - Extend the ground-symbol test at `native-plan.ts:387` as described in Context.
   - Investigate first: for each Base Net of a split group, does the plan already give it a naming owner? That is a generated or kept power marker with a `name-claim`, or a formal-terminal claim. Report how often each case occurs on the 359-drawing cohort.
   - Add a `net-label` annotation plus `name-claim` only for Base Nets that lack an owner. Use the group's name and scope, and anchor at the first `hosts` contact as the prototype does.
   - Use deterministic IDs from `stableId`.
   - Throw a clear error when a group has no name, or a Base Net that needs a label has no visible contact.
   - Keep the 1024-edit cap.
5. **Split fixture and slow test.** Add a small hand-made project under
   `test/split-fixtures/`. Do not copy any gallery drawing. Its contents:
   - one ground name on two disjoint conductors;
   - one VDD name on two disjoint stubs;
   - one signal name on two disjoint conductors.

   Add a slow test that runs `layoutDocument` on it and checks:
   - status `valid`;
   - one engine alias per Base Net;
   - the Logical Nets of the output equal those of the input (same names, same Base Net partition);
   - a label exists only where Step 4 requires one.

   Keep it out of `test/fixtures/` so parity enumeration is unchanged.
6. **Gallery measurement.** Run `pnpm n2s:corpus` over all 661 drawings into a
   fresh directory. Write `report.md` with:
   - the totals;
   - each baseline-valid case that is no longer valid (must be none);
   - new valid counts for the wrong-net cohort and the multi-Base-Net cohort;
   - the new refusal codes, and the label counts from Step 4.

   Commit only counts and case IDs, as `stats/coverage.json`.
7. **Visual sample.** Render 8 newly valid drawings from both cohorts, with
   the human drawing next to the layout, under `tmp/t231-visual/`. Do not
   commit them. In `report.md`, note any label that overlaps a wire or a
   symbol.

## Acceptance

Run from the worktree root; all must pass. `<venv>` is the Python with
`networkx==3.7` named in `review.md`.

```bash
pnpm --filter @icm/netlist2schematic-bridge... build                        # expected: 0
pnpm vitest run packages/netlist2schematic-bridge                           # expected: pass, including the new verifier tests
AUTO_CANVAS_N2S_PYTHON=<venv> pnpm vitest run --mode slow --project slow packages/netlist2schematic-bridge/test   # expected: pass, including the split fixture
AUTO_CANVAS_N2S_PYTHON=<venv> node scripts/netlist2schematic-parity.mjs --adapter tmp/lead-adapter/integrations/auto_canvas_huyangc && git status --short packages/netlist2schematic-bridge/test/fixtures   # expected: no changes
rm -rf tmp/t231-corpus && AUTO_CANVAS_N2S_PYTHON=<venv> pnpm n2s:corpus --input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json --out-dir tmp/t231-corpus   # expected: 661 rows; valid ≥ 330; all 74 baseline-valid ids still valid; 0 NATIVE_SUPPLY_TERMINAL_WRONG_NET
pnpm engines:vendor:check                                                    # expected: OK
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck   # expected: 0
pnpm test:local                                                              # expected: 0
```

The baseline-valid ids are the `status: "valid"` rows of the T230 lead run,
`tmp/t230-lead/results.jsonl`.

Behavioral checks:

- The six negative controls in Step 2 each fail with the stated code.
- In every valid output, each added label resolves (`resolveNetLabelBinding`)
  to the intended Base Net, with the group's name and scope. Check this with a
  script over the corpus run and report the counts.
- The input `.icproj.json` files stay byte-identical. `git status` shows
  nothing under `engines/` or `test/fixtures/`.

## Notes for the implementer

- **Product decision (confirmed by the owner):** keep authored divisions as
  separate Base Nets and label them. Do not merge them with `merge_nets`.
  Add a label only where a Base Net has no planned naming owner (also
  confirmed).
- This is an intentional divergence from upstream, but only for inputs that
  upstream refuses or wrongly rejects. Every input that validated before must
  give byte-identical outputs and validation reports.
- The prototype is the measured reference: if production code yields fewer
  than 187 of the 359, or fewer than 69 of the wrong-net 69, find out why and
  report it before changing the design.
- Do not weaken a verifier check to make a case pass. A new refusal is
  acceptable; a false "valid" is not.
- Do not commit gallery drawings, outputs or renders (owner data). Counts and
  case IDs are fine.
- Do not commit; the lead reviews and commits. Never push, merge, rebase or
  switch branches.
