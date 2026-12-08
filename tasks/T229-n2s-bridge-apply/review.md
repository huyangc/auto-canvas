# T229 review

## Round 1 — dispatched (Codex round 1, gpt-6.2-astra)

First implementation round; nothing to fix yet. Environment:

- Upstream adapter extract (read-only, gitignored, `c7cdc221`):
  `tmp/lead-adapter/integrations/auto_canvas_huyangc/`.
- Oracle helpers verified by the lead on the RC fixture (status `valid`,
  15 edits): `tmp/t229-oracle/dist-loader.mjs` (drop-in for upstream
  `source-loader.mjs`, resolving `@icm/*` to `packages/*/dist`) and
  `tmp/t229-oracle/build_plan.py` (runs upstream `build_plan` on a bridge
  `private/` directory). Build the workspace first (`pnpm build`).
- Python with `networkx==3.7` (sandbox has no network):
  `AUTO_CANVAS_N2S_PYTHON=/private/tmp/claude-501/s/931121252636/scratchpad/n2s/.venv/bin/python`
  (Python 3.14.6).
- Gallery inputs and T226 wire plans (owner data, never commit):
  `tmp/gallery/`, `tmp/gallery-runs/`.
- `node_modules` is installed. `pnpm install --offline` works for the new
  workspace dependencies. Do not commit.

## Round 1 — accepted

Reviewed the uncommitted Codex round 1 diff on `305a9846`; acceptance rerun by
Opus. All six steps are done within the owned paths. Spot-checked Python
semantics in the port: banker's `round`, first-minimum host selection,
code-point ordering, gcd over integers, the 1024-edit limit, the draft refusal.

| # | Severity | Where | Finding | Expected fix |
| --- | --- | --- | --- | --- |
| 1 | note (fixed by lead) | `scripts/netlist2schematic-parity.mjs`, `test/fixtures/*/native-validation.json.golden` | The validation goldens kept the oracle's absolute local output path (`/Users/...`). | The parity script now records `output` relative to the checkout; the tests already ignore the field. |
| 2 | note | `src/run.ts`, `src/apply-worker.ts` | Apply runs as a Node subprocess (`dist/apply-worker.js`) under the 60 s bound, like upstream's `native.mjs apply`; it needs a built package (`n2s:layout` builds first). | none |
| 3 | note | investigation | All 7 gallery wire plans are refused at apply, identically to upstream (6 × `NATIVE_SUPPLY_TERMINAL_WRONG_NET`, 1 × `NATIVE_ELECTRICAL_EQUIVALENCE_FAILED`); the OTA fixture is valid and byte-identical. Together with T226's 13/20 refusals before staging, the ported complete mode currently draws none of the 20 sampled gallery drawings. A limit to raise in the merge phase, not here. | none |
| 4 | note | plan behavioral check | Changing only a route's `netId` is not an electrical change (membership follows the endpoints); the rejection test moves an endpoint instead. Plan example was wrong. | none |

Lead check: regenerated all fixtures with the upstream oracle
(`node scripts/netlist2schematic-parity.mjs --adapter tmp/lead-adapter/integrations/auto_canvas_huyangc`);
all 49 files byte-identical to Codex's before the path fix, and only the five
`output` fields changed after it.

Acceptance rerun:

```text
pnpm install --frozen-lockfile --offline → 0
pnpm build → 0
pnpm vitest run packages/netlist2schematic-bridge → 0 (55 passed)
pnpm vitest run --mode slow --project slow …/plan.slow.test.ts → 0 (3 passed)
pnpm n2s:layout (RC fixture, 2000 iterations) → 0, valid; project-layout.icproj.json + .svg written
pnpm engines:vendor:check → OK (593 files at e19aad88…)
pnpm format:check / docs:check / lint / deadcode / typecheck → 0
pnpm test:local → 0 (10545 passed, 7 skipped); a first run had 37 server DB failures ("Cannot use a pool after calling end on the pool"), unrelated and gone on rerun
```

## PR review round 1 — lead fixes (few lines)

Codex PR review round 1 on `a7f55f2b`: one P2, one P3, both real.

| # | Severity | Where | Finding | Expected fix |
| --- | --- | --- | --- | --- |
| 1 | fixed by lead | `src/apply.ts` (`applyNativePlan`) | The plan check hashed `bytes` but applied the separately passed `project`; a project object that differed from the bytes (e.g. a changed parameter) was verified against the wrong baseline and published. | Reject with `STALE_INPUT` unless the parsed bytes equal the project (canonical JSON); unit test with a changed instance parameter. |
| 2 | fixed by lead | `test/plan.slow.test.ts` | The layout slow test needs the built `dist/apply-worker.js`; a fresh checkout's `pnpm test:slow` did not build it. | `beforeAll` builds the bridge and its workspace dependencies when the engine Python is available. |

Rerun: bridge tests 56 passed; slow tests 3 passed; typecheck / lint /
format:check / deadcode 0.

## PR review round 2 — lead fix and one deferral

Codex PR review round 2 on `7d7230e3`: two P2.

| # | Severity | Where | Finding | Expected fix |
| --- | --- | --- | --- | --- |
| 1 | fixed by lead | `src/apply.ts` | The round 1 check compared raw objects, so a valid in-memory project whose writer adds definitions on save was refused. | Apply now uses the parsed hashed bytes as the baseline and compares the supplied project through the codec (`parseProject(serializeProject(...))`). |
| 2 | deferred | `src/native-plan.ts` (grid gcd) | `place_instance` positions are not counted in the grid gcd, so an unplaced formal port at an odd coordinate is refused (no wrong drawing). The same omission is upstream; T229 keeps byte parity with upstream. Fix in the merge phase. | Rebutted in a PR comment. |

## PR review round 3 — lead fix

Codex PR review round 3 on `6b8b4bf9`: one P2, real. Only the supplied
project went through `serializeProject`, which can reorder or prune
`componentDefinitions`; a valid file with definitions out of serializer
order was refused. Both sides now pass through the same codec path before
the comparison; the parsed hashed bytes stay the apply baseline. Rerun:
bridge tests 56 passed; typecheck / lint / format:check / deadcode 0.

## PR review round 4 — lead fixes

Codex PR review round 4 on `563b491c`: one P2, two P3 (Windows).

| # | Severity | Where | Finding | Expected fix |
| --- | --- | --- | --- | --- |
| 1 | fixed by lead | `src/apply.ts`, `src/run.ts` | Planning still read the supplied in-memory project; a definition that save prunes (e.g. an unused `vdd-port`) could change the supply artwork without changing the hashed bytes. | New `sourceProject(bytes, supplied)`: both the snapshot and apply now use the parsed hashed bytes; a supplied project is only compared through the codec and never used itself. |
| 2 | fixed by lead | `test/plan.slow.test.ts` | The `beforeAll` build cannot launch a `pnpm.cmd` shim on Windows. | `shell` on win32. |
| 3 | fixed by lead | `scripts/netlist2schematic-oracle/dist-loader.mjs` | The `src/*.ts` redirect matched a platform path, so it missed on Windows. | Match the file URL instead. |

Rerun: bridge tests 56 passed; slow tests 3 passed; the oracle reproduces
every fixture golden byte for byte; typecheck / lint / format:check /
docs:check / deadcode 0.
