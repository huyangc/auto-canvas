# T229 — Netlist2schematic bridge, part 2: wire plan to an editable drawing (TypeScript)

- Branch: `task/T229-n2s-bridge-apply`
- Base: `main` at `503b6788` (T226 merged)
- Checkout: the T226 worktree `.claude/worktrees/T226-n2s-bridge`, reused
  for this task after T226 merged (branch created from `origin/main`)
- Status: approved
- Plan review: self-checked against the code; no codex plan review requested

## Goal

Finish the bridge's **complete** mode. Today `planDocument` in
`@icm/netlist2schematic-bridge` (T226) stops at the engine's verified wire
plan. After this task, one call takes a native `.icproj.json` and produces:

- the engine layout applied to the selected Document as typed
  `SchematicEdit`s;
- a full set of checks on the result: electrical equivalence, pin geometry,
  serialization roundtrip, routing audit, visible signal and supply wires;
- an editable `<name>-layout.icproj.json` and its SVG.

The input project stays byte-identical. The TypeScript port reproduces the
upstream adapter (`adapt/auto-canvas-huyangc`, `c7cdc221`,
`integrations/auto_canvas_huyangc/`): `native_plan.py` + `supply_glyphs.py`
build the edit plan; `native.mjs apply` + `native-marker-seats.mjs` +
`visible-routing.mjs` + `visible-supplies.mjs` apply and verify it. Parity
fixtures prove the same edit plan and the same output bytes. The output is
what the user opens in the editor; the web entry (server job, Auto Layout
switch) is a later task.

Series (T227 and T228 were taken by other work, so numbers moved):

| Task | Content |
| --- | --- |
| T226 (merged, PR #212) | snapshot, profile, engine staging and run, wire plan |
| T229 (this) | wire plan → edits, apply and verify, `.icproj.json` + SVG output; complete mode only |
| next | editable mode: 300 s schedule, candidates 2/3, safe drafts (`engine_runner.py`, `candidate_schedule.py`, `drafts.py`, `editable_adapter.py`) |
| next | web entry: server job API + Auto Layout engine switch |
| later | compare engines on the corpus, merge |

## Context

Upstream sources (read-only extract in this worktree, gitignored:
`tmp/lead-adapter/integrations/auto_canvas_huyangc/`; same bytes as
`git -C /Users/huzhifeng/workspace/Netlist2schematic show c7cdc221:integrations/auto_canvas_huyangc/<file>`):

- `cli.py:run` lines 94–133, after the wire plan:
  - `build_plan(snapshot, profile, wire_plan)`, then
    `native_plan['nativeModelVersion'] = snapshot['nativeModelVersion']`;
  - write `native-plan.json` to the output root;
  - `native.mjs apply` writes `<stem>-layout.icproj.json` (stem = input file
    name without `.icproj.json`), `<stem>-layout.svg` and
    `native-validation.json`, with a 60 s budget;
  - recheck the input hash and the staged source hashes;
  - the report gains `validation`, `native_project`, `native_svg`,
    `native_grid` and `original_grid`. Field list at lines 129–133.
- `native_plan.py` (436 lines): `stable_id`, `point`, `on_segment`,
  `continuation_exit`, `attach_to_last_contact`, `native_routes`,
  `build_plan`. `build_plan` does the following:
  - refuses an unverified wire plan;
  - computes the grid as the gcd of every persisted coordinate;
  - converts old geometry-anchored annotations to free ones;
  - removes old routes and junctions;
  - places components with `place_instance`, or with
    `rotate`/`mirror`/`move_instance` when already placed;
  - adds instance labels;
  - places power markers: existing pools, new `n2s-power-*` caps, negative
    caps rotated 180°, formal power ports via `SupplyGlyphs`;
  - seats formal signal ports beside a host pin, with collision-checked
    offsets;
  - emits `native_routes` per net, and limits a transaction to 1024 edits.
  - The returned plan has `expectedPins`, `powerMarkers`, `symbolOverrides`,
    `powerPresentation`, `pinEscapes`, `signalGeometry`, `powerGeometry`,
    `nativeGrid`, `originalGrid`, and
    `transactionId = stable_id('transaction', [source.sha256, edits])`.
- `supply_glyphs.py` (109 lines): `SupplyGlyphs`, drafting arrows
  `n2s-supply-ink-<18 hex>` with no arrowheads, anchored on the owner.
  - Removes the adapter's own previous ink and `n2s-label-*` supply labels.
  - `add` returns the label position.
  - `move_formal_label` re-anchors the formal terminal label.
  - `report()` returns `{version:'native-supply-glyph-v1', glyphs}`.
- `native.mjs` `apply` branch, lines 104–212:
  - checks the plan against the source hash, project, Document, revision and
    model version (`STALE_INPUT`);
  - validates `symbolOverrides` (port → vdd-port only for power nets; regex
    at line 126);
  - runs `executeTransaction`, then `markerSeats`;
  - checks device identity and model, then electrical equivalence of the
    whole project and of the selected cell (`projectElectricalGraph` /
    `compareElectricalGraphs`);
  - checks that unselected Documents are unchanged after the roundtrip, and
    that pin positions are exact (1e-7, seat actions override);
  - checks roundtrip equivalence, `auditRouting` with no unsafe problems,
    `verifyVisibleRouting` and `verifyVisibleSupplies`;
  - only then writes the project, the SVG (`renderDocumentSvg`) and the
    report. The report's fields are at lines 202–210.
  - Error codes are part of the contract: `NATIVE_TRANSACTION_REJECTED`,
    `NATIVE_ELECTRICAL_EQUIVALENCE_FAILED` (writes the failure report),
    `NATIVE_CELL_ELECTRICAL_EQUIVALENCE_FAILED`, `UNSELECTED_DOCUMENT_CHANGED`,
    `NATIVE_PIN_GEOMETRY_MISMATCH`, `NATIVE_ROUNDTRIP_ELECTRICAL_MISMATCH`,
    `NATIVE_ROUTE_AUDIT_FAILED`.
- `native-marker-seats.mjs` (115 lines): repairs only power-marker seats
  that the audit flags. Bounds are 64 attempts and 5 s (`performance.now()`).
  Its transaction IDs are `${plan.transactionId}-marker-${n}`.
- `visible-routing.mjs` (85 lines) / `visible-supplies.mjs` (111 lines): the
  conductor graph checks and their `NATIVE_*` error codes.
- Upstream tests worth porting as Vitest cases: `tests/visible-routing.test.mjs`,
  `tests/native-marker-seats.test.mjs`, `tests/visible-supplies.test.mjs`,
  `tests/test_supply_glyphs.py`.
- Not in scope: the `import-spice` operation and `spice-compat.mjs`
  (auto-canvas has its own SPICE import), `web*`, and the editable/draft path.

auto-canvas side (all exist on `main` `503b6788`):

- Bridge: `packages/netlist2schematic-bridge/src/run.ts`.
  - `planDocument` (line 148) runs snapshot → profile → stage → engine →
    `engine_export.py`, writes `private/` and `logs/`, keeps
    `adapter-report.json` in `finally` and returns the `WirePlan`.
  - `stableId` (`python-json.ts:107`) already equals upstream `stable_id`
    (sha256 of `json.dumps(sort_keys=True)`, first 18 hex). `pythonJsonDumps`,
    `PythonFloat` and `isPythonFloat` carry Python's int/float distinction.
  - `stage.ts:42` has a type-preserving `transform`, equal to
    `profile.transform`.
- APIs the apply step needs:
  - `executeTransaction`: `packages/edit-engine/src/transaction.ts`
  - `projectElectricalGraph`, `compareElectricalGraphs`:
    `packages/netlist/src/equivalence.ts`
  - `renderDocumentSvg`: `packages/render-svg/src/render.ts`
  - `auditRouting`: `packages/auto-layout/src/routing-audit.ts:553`, **not**
    exported from `packages/auto-layout/src/index.ts`; add an export
  - from `@icm/derived`: `resolveEndpointConnection`, `resolveEndpointPoint`,
    `resolveRouteGeometry`, `resolveDocumentRoutingGeometry`,
    `resolveCommittedDocumentLogicalNets`, `resolveDraftingObjectGeometry`,
    `resolveNetLabelBinding`, `resolveAnnotationName`, `assessImportReference`
  - from `@icm/model`: `transformPoint`, `foldNetName`,
    `CURRENT_MODEL_SCHEMA_VERSION`
  - The bridge's `package.json` does not yet depend on `@icm/edit-engine`,
    `@icm/netlist` or `@icm/render-svg`. Adding them needs
    `pnpm install --offline` and a `pnpm-lock.yaml` update.
- Fixtures: `packages/netlist2schematic-bridge/test/fixtures/<case>/`.
  - Each case has `project.icproj.json`, `snapshot.json`, `profile.json` and
    `symbol-geometry.json.golden`.
  - `constrained-rc` is a refusal case.
  - The goldens are regenerated by `scripts/netlist2schematic-parity.mjs
    --adapter <dir>`, which runs the Python adapter as the oracle.
- Upstream apply as an oracle under Node 26 (verified by the lead on the RC
  fixture: status `valid`, 15 edits).
  - `native.mjs` cannot import package TypeScript sources: Node 26 strip-only
    mode rejects parameter properties, and `--experimental-transform-types` is
    gone.
  - It runs unchanged when `source-loader.mjs` is swapped for a loader that
    resolves `@icm/<p>` to `packages/<p>/dist/index.js`, and
    `packages/<p>/src/<f>.ts` file URLs to `packages/<p>/dist/<f>.js`.
  - Third-party bare specifiers resolve from a package directory that has
    them, e.g. `packages/model/`; `svg-pathdata` lives in
    `packages/model/node_modules`.
  - The lead's working loader is
    `/private/tmp/claude-501/s/931121252636/scratchpad/t229probe/dist-loader.mjs`;
    it is copied into this worktree as `tmp/t229-oracle/dist-loader.mjs`.
  - Upstream `build_plan` runs from Python with
    `sys.path.insert(0, 'tmp/lead-adapter')` and
    `from integrations.auto_canvas_huyangc.native_plan import build_plan`.
- Gallery inputs for the investigation step (owner's drawings, local only,
  never committed): `tmp/gallery/<group>/<case>.json`. The T226 runs that
  produced wire plans are under `tmp/gallery-runs/<case>/`: `am2bbdtcq2`,
  `296p9s5vn2`, `2b6xxwhh59`, `2bqpr5kx5c`, `2effzpvkdq`, `2fth4gkqvw`,
  `2gyc7hhwm4`.
- Python with networkx for the oracle and slow tests:
  `AUTO_CANVAS_N2S_PYTHON=/private/tmp/claude-501/s/931121252636/scratchpad/n2s/.venv/bin/python`.

## Scope

Owned paths (may be created, edited or deleted):

- `packages/netlist2schematic-bridge/**` (new `src/native-plan.ts`,
  `src/supply-glyphs.ts`, `src/apply.ts`, `src/marker-seats.ts`,
  `src/visible-routing.ts`, `src/visible-supplies.ts`; edits to `run.ts`,
  `index.ts`, `package.json`; new tests and fixture goldens)
- `packages/auto-layout/src/index.ts`: one added export for `auditRouting`
- `scripts/netlist2schematic-parity.mjs` (extend the oracle),
  `scripts/netlist2schematic-plan.mjs` (or a new
  `scripts/netlist2schematic-layout.mjs`), `package.json` scripts
- `pnpm-lock.yaml` (only the three new workspace dependencies)
- `engines/README.md`, `README.md` (the bridge line), `tsconfig.check.json` if needed
- `tasks/T229-n2s-bridge-apply/report.md`

Out of scope (do not change):

- `engines/netlist2schematic/**` (vendored; `pnpm engines:vendor:check` must stay OK)
- `packages/netlist2schematic-bridge/python/engine_export.py` (upstream bytes)
- Every other package's behavior. Do not change `edit-engine`, `derived`,
  `netlist` or `render-svg` to make a check pass; report the mismatch.
- Editable mode, drafts (`resultKind: 'editable_draft'`, `--allow-draft`),
  the web server, the editor UI.

## Steps

1. **Edit plan.** Port `native_plan.py` and `supply_glyphs.py` to
   `src/native-plan.ts` and `src/supply-glyphs.ts`.
   - Export `buildNativePlan(snapshot, profile, wirePlan)`; it returns the
     upstream plan object plus `nativeModelVersion` from the snapshot.
   - Port only complete mode: refuse a wire plan whose
     `result_kind === 'editable_draft'` ("Editable drafts require an explicit
     geometry-checked export policy"), and one with `validation.valid !== true`.
     Keep `resultKind: 'complete'` and `draft: null` in the output.
   - Match Python exactly:
     - `sorted` on point tuples is numeric lexicographic;
     - member sorting by `(instanceId, pinName)` uses code-point order
       (`compareText`);
     - `min(..., key=...)` keeps the first minimum;
     - dict insertion order is the order of the emitted keys;
     - `round()` is banker's rounding, so implement Python `round` for the
       `.5` cases in `supply_glyphs.world` and `add`;
     - `math.gcd` is applied over ints only (`point` refuses non-integers);
     - `transactionId` is computed with `stableId` over the edits.
   - Where a JSON value can be a Python float (power `origin`, symbol pin
     `at`, view boxes), keep the T226 `PythonFloat` rule so
     `stableId`/`transactionId` match.
2. **Apply and verify.** Port the `apply` branch of `native.mjs` (minus
   `import-spice` and drafts), `native-marker-seats.mjs`, `visible-routing.mjs`
   and `visible-supplies.mjs` to `src/apply.ts`, `src/marker-seats.ts`,
   `src/visible-routing.ts` and `src/visible-supplies.ts`.
   - Export `applyNativePlan({ project, bytes, documentId, plan, svg: boolean })`.
     It returns `{ project, serialized, svg?, report }`, or throws the
     upstream error code.
   - Keep every check, its order and its error code. On electrical
     inequivalence, return or record the upstream failure report object.
   - No file is written by this function; the caller writes outputs only
     after it returns.
   - Import packages normally (`@icm/edit-engine`, `@icm/netlist`,
     `@icm/render-svg`, `@icm/derived`, `@icm/model`, `@icm/symbols`,
     `@icm/devices`, `@icm/project-protocol`, `@icm/auto-layout`).
   - Add the three missing dependencies to the bridge's `package.json`, and
     export `auditRouting` from `packages/auto-layout/src/index.ts` with a
     `/** @public */` or `/** @internal */` tag consistent with the file.
3. **Pipeline.** Add `layoutDocument(options)` in `run.ts`. It takes the same
   options as `planDocument`; share the code rather than duplicating it.
   - Run the planning steps, then build the plan and write
     `native-plan.json`, then run `applyNativePlan` as stage
     `native-apply-and-verify`, recorded in `steps` like upstream with
     `returncode` 0 or 1 and its seconds.
   - Write `<stem>-layout.icproj.json`, `<stem>-layout.svg` and
     `native-validation.json`. The stem comes from the input file name;
     in-memory input uses `project`.
   - Recheck the input hash and the staged source hashes.
   - Fill the report fields at upstream `cli.py:129–133`.
   - Keep `planDocument` working as it is (the T226 tests stay).
   - The failure path follows T226: report status `failed` and a message;
     no success artifact is left behind.
4. **CLI.** Add `pnpm n2s:layout`
   (`scripts/netlist2schematic-layout.mjs`, same flags as `n2s:plan`). It
   prints upstream `cli.py:141`'s JSON line: `status`, `native_project`,
   `native_svg`, `selected_candidate`, `routing_stage`, `engine_metrics`,
   `seconds`. Document it in `engines/README.md` and update the bridge line
   in `README.md`.
5. **Parity oracle and goldens.** Extend `scripts/netlist2schematic-parity.mjs`.
   For every non-refusal fixture:
   1. Generate `engine-wire-plan.json` with the bridge
      (`planDocument`, `--iterations 2000`, default seed; the engine runs with
      `PYTHONHASHSEED=0`), and store it as a fixture input.
   2. Run upstream `build_plan` (Python) on the fixture's snapshot, profile
      and that wire plan, and store `native-plan.json.golden`.
   3. Run upstream `native.mjs apply` with the dist loader from Context on
      that plan, and store `layout.icproj.json.golden`, `layout.svg.golden`
      and `native-validation.json.golden`.

   Keep golden bytes verbatim (no Prettier, as T226 did for geometry). Then
   add `test/apply.test.ts`, which needs no Python. For each fixture it
   checks:
   - `buildNativePlan` output bytes, written as upstream `write_json` does
     (`pythonJsonDumps(plan, { indent: 2, ensureAscii: false }) + "\n"`),
     equal the plan golden;
   - `applyNativePlan` gives the project bytes, SVG bytes and report
     (deep-equal, ignoring the absolute `output` path) of the goldens.

   Also port the upstream unit cases listed in Context into Vitest. Extend
   `test/plan.slow.test.ts` with one `layoutDocument` run on the RC fixture
   (status `valid`, input bytes unchanged, outputs present).
6. **Investigate (report only, nothing committed):** run upstream
   `build_plan` + `native.mjs apply` and the TS `buildNativePlan` +
   `applyNativePlan` on the 7 gallery wire plans in `tmp/gallery-runs/`, and
   on the `sky130-ota-…` fixture if its engine run succeeds. Report per case:
   same plan bytes (yes/no), same output project bytes, status or error code,
   and seconds. Any difference is a bug in the port unless it traces to
   upstream nondeterminism; explain each.

## Acceptance

Run from the worktree root; all must pass.

```bash
pnpm install --frozen-lockfile --offline                                  # expected: 0 (after the lockfile update)
pnpm --filter @icm/netlist2schematic-bridge... build                       # expected: 0
pnpm vitest run packages/netlist2schematic-bridge                          # expected: pass (parity, python-json, run, apply)
AUTO_CANVAS_N2S_PYTHON=<venv> pnpm vitest run --mode slow --project slow packages/netlist2schematic-bridge/test/plan.slow.test.ts   # expected: pass
rm -rf tmp/t229-rc && AUTO_CANVAS_N2S_PYTHON=<venv> pnpm n2s:layout --input packages/netlist2schematic-bridge/test/fixtures/native-rc-filters/project.icproj.json --out-dir tmp/t229-rc --iterations 2000   # expected: exit 0, status valid, tmp/t229-rc/project-layout.icproj.json and .svg
AUTO_CANVAS_N2S_PYTHON=<venv> node scripts/netlist2schematic-parity.mjs --adapter tmp/lead-adapter/integrations/auto_canvas_huyangc && git status --short packages/netlist2schematic-bridge/test/fixtures   # expected: no changes (goldens reproduce)
pnpm engines:vendor:check                                                   # expected: OK (engine untouched)
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck   # expected: 0
pnpm test:local                                                             # expected: 0
```

Baseline on `main` `503b6788` (lead, T226 acceptance): bridge tests 17
passed, slow tests 2 passed, `test:local` 10508 passed / 7 skipped (count
moves with new tests only).

Behavioral checks:

- The RC output project opens: `parseProject` succeeds, and the selected
  Document has the planned routes and placements. The SVG is non-empty and
  equals `renderDocumentSvg` of the saved Document.
- Tampering with `native-plan.json` (wrong revision) makes apply fail with
  `STALE_INPUT`; swapping one route's net fails electrical equivalence. Both
  leave no `-layout.icproj.json` or `.svg` (unit tests).
- The input `.icproj.json` stays byte-identical; `git status` shows nothing
  under `engines/`.

## Notes for the implementer

- **Behavior and bytes must equal upstream.** Upstream is the oracle, so a
  golden mismatch means the port is wrong unless proven otherwise. Do not
  "improve" algorithms, thresholds, IDs, offsets (`24`, `-8`, `14`, `±4`,
  `48`, `span`, `step`, seat order), error strings or report field names.
  Divergences from upstream need a reason in the report. Known divergences
  from T226 are the alias refusals and the staged `ANALOG_CANVAS_ROOT`.
- Idiomatic TypeScript with real types for the plan (`NativePlan`), edits
  (use `SchematicEdit` from `@icm/model` where the shapes match) and reports.
  No `any` outside JSON boundaries.
- Marker seats use wall-clock bounds (5 s, 64 attempts) as upstream does; keep
  them, and keep the fixtures far from the bound.
- The oracle loader and the Python `build_plan` driver are test tooling: put
  them under `scripts/` (e.g. `scripts/netlist2schematic-oracle/`), not in the
  package. The vendored upstream adapter is **not** committed; the parity
  script takes `--adapter <dir>`, as in T226.
- Do not commit gallery drawings or their outputs (owner's data).
- Do not commit; the lead reviews and commits. Never push, merge, rebase or
  switch branches.
