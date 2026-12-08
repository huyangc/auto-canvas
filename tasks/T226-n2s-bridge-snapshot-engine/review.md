# T226 review

## Round 1 — dispatched (Codex round 1, gpt-6.2-astra)

First implementation round; nothing to fix yet. Environment:

- Upstream checkout (read-only; use `git -C … archive c7cdc221 integrations | tar -x -C tmp/n2s-adapter`
  for the adapter extract): `/Users/huzhifeng/workspace/Netlist2schematic`.
- Python with `networkx==3.7` (sandbox has no network):
  `AUTO_CANVAS_N2S_PYTHON=/private/tmp/claude-501/s/931121252636/scratchpad/n2s/.venv/bin/python`
  (Python 3.14.6).
- Gallery corpus (read-only, stage what you use into `tmp/`):
  `/Users/huzhifeng/workspace/auto-canvas-cases/library/gallery`.
- `node_modules` is installed. Do not commit.

## Round 1 — accepted

Reviewed the uncommitted Codex round 1 diff on `a465547b`+notes; acceptance
rerun by Opus.

| # | Severity | Where | Finding | Expected fix |
| --- | --- | --- | --- | --- |
| 1 | note | `src/run.ts:212` | Sets the engine's own `NETLIST2SCHEMATIC_BUDGET_WORKER=1`, which only skips `process_budget.command_main`'s outer supervisor (a re-run of the same CLI under a timeout); the bridge's group kill at engine seconds + 10 replaces it, the margin the adapter used. Engine behavior is unchanged. | none |
| 2 | note | acceptance | The literal `pnpm vitest run …/plan.slow.test.ts` collects nothing (slow tests are excluded from default projects); the slow project form `pnpm vitest run --mode slow --project slow …` passes. | none; plan command was wrong |
| 3 | note | investigation | 13 of 20 gallery drawings are refused before staging, 10 of them with the adapter's "Multiple Base Nets in one Logical Net" rule, identically to upstream. A limit of the ported adapter to raise when merging (T230+), not here. | none |

Independent oracle check: regenerated every golden with a fresh
`git archive c7cdc221` extract of the upstream adapter
(`node scripts/netlist2schematic-parity.mjs --adapter tmp/lead-adapter/...`);
all 23 fixture files hash-identical to the committed ones.

Acceptance rerun:

```text
pnpm --filter @icm/netlist2schematic-bridge build → 0
pnpm vitest run packages/netlist2schematic-bridge → 0 (12 passed)
pnpm vitest run --mode slow --project slow packages/netlist2schematic-bridge/test/plan.slow.test.ts → 0 (2 passed; Python 3.14.6 venv)
pnpm n2s:plan --input …/native-rc-filters/project.icproj.json --out-dir tmp/t226-rc-lead --iterations 2000 → 0 (valid; 3 components, 2 routes, 2 power; wirelength 246, 0 crossings)
pnpm engines:vendor:check → 0; engines/netlist2schematic untouched
pnpm format:check / docs:check / lint (0 errors) / deadcode / typecheck → 0
pnpm test:local → 0 (10492 passed, 7 skipped)
```

## Rebase onto main (after PR #211 merged as `728435b4`)

`git rebase --onto origin/main 354aa7cf` applied cleanly; the base is now
`main` (T225 merged, including its UTF-8/LF normalization of the engine
tree). Acceptance rerun on the rebased head: bridge build 0; bridge tests 12
passed; slow engine tests 2 passed; `n2s:plan` on the RC fixture valid
(wirelength 246, 0 crossings, 2 bends, as before); `engines:vendor:check` OK;
format/docs/lint (0 errors)/deadcode/typecheck 0; `pnpm test:local` 0
(10504 passed, 7 skipped).

## Round 2 — changes-requested (Codex round 2, gpt-6.2-sol)

From the PR #212 codex review round 1 on `bb5cc2b8` (all rated P2/P3),
verified by the lead against the code. Fix before merge. Task round 2.

| # | Severity | Where | Finding | Expected fix |
| --- | --- | --- | --- | --- |
| 1 | must-fix | `src/profile.ts:120-124` | When a net's hint or alias is already used, the fallback `n_<digest>` is assigned without checking `used`; if an earlier net already took that string (e.g. as its hint), two native nets share one engine alias and the engine verifies a different topology. The Python adapter has the same bug upstream. | After choosing the fallback, refuse with `Distinct native nets cannot share a layout alias` if it is also in `used` (no silent merge, nothing staged). Test with a Project whose earlier net's name hint equals a later net's `n_<digest>` alias. Note in the report that this intentionally diverges from upstream. |
| 2 | must-fix | `src/stage.ts:50-64` (`canonicalGeometry` bounds) and `test/parity.test.ts:52` | Python keeps float type through `min`/`max`/subtraction (e.g. `25.0`); TS writes `25`, so `symbol-geometry.json` bytes and `geometry_sha256` differ for symbols with fractional view-box origins. The parity test parses the golden, which hides this. | Carry Python's int/float distinction through the bounds computation and the JSON writer (same rule as `pythonJsonDumps` for floats). Compare staged `symbol-geometry.json` **bytes** to the golden. Add a fixture or unit case with a fractional view-box origin and integral extent, with its golden produced by the Python adapter (`scripts/netlist2schematic-parity.mjs`). |
| 3 | must-fix | `src/run.ts:205-214` | A path-like interpreter (`./.venv/bin/python`) is resolved against the engine `cwd` and fails with ENOENT. | Resolve values containing a path separator against the caller's cwd before spawning; bare commands stay on PATH. Unit test. |
| 4 | must-fix | `src/run.ts:86-91` (Windows branch) | A failed or missing `taskkill` is ignored, so a timeout/abort can wait forever. | Use `%SystemRoot%\System32\taskkill.exe`; if it errors or exits nonzero, fall back to `child.kill("SIGKILL")` and still resolve with 124/130. Windows is not a target platform; keep it minimal, no Windows CI. |
| 5 | must-fix | `src/run.ts:97` | Budgets above Node's 2^31−1 ms timer limit fire after 1 ms. | Reject `seconds` that, with the margin, exceed the timer limit (clear error before spawning). Unit test. |

Acceptance: plan.md Acceptance (use `pnpm vitest run --mode slow --project slow …plan.slow.test.ts` for the slow tests), plus the new tests. Python:
`AUTO_CANVAS_N2S_PYTHON=/private/tmp/claude-501/s/931121252636/scratchpad/n2s/.venv/bin/python`.
Adapter oracle extract: `tmp/lead-adapter/integrations/auto_canvas_huyangc` (already present). Do not commit.

## Round 2 — accepted

Reviewed the uncommitted Codex round 2 diff on `bea58b81`; acceptance rerun by
Opus. All five must-fix findings fixed: a fallback alias that is already used
now refuses before staging (deliberate divergence from upstream, noted in the
report); `canonicalGeometry` carries Python's int/float distinction through
transform, `min`/`max` (first match) and extents, and the parity test compares
staged `symbol-geometry.json` bytes; path-like interpreters resolve against
the caller's cwd; Windows uses `%SystemRoot%\System32\taskkill.exe` with a
`SIGKILL` fallback; budgets past Node's timer limit (including the 10 s
margin) are rejected before anything is opened.

| # | Severity | Where | Finding | Expected fix |
| --- | --- | --- | --- | --- |
| 1 | note | `test/fixtures/formal-port/` | The parity script now sets the captured resistor's view box to `x: -0.5, width: 25`, so this case covers a fractional origin with an integral extent (`"width": 25.0`). Fixture goldens became `symbol-geometry.json.golden` so Prettier cannot respell Python floats. | none |

Lead check: regenerated every fixture with
`node scripts/netlist2schematic-parity.mjs --adapter tmp/lead-adapter/integrations/auto_canvas_huyangc`
(Python adapter as oracle); all 24 fixture files byte-identical to Codex's.

Acceptance rerun:

```text
pnpm build → 0
pnpm vitest run packages/netlist2schematic-bridge → 0 (16 passed)
pnpm vitest run --mode slow --project slow …/plan.slow.test.ts → 0 (2 passed)
pnpm n2s:plan (RC fixture, 2000 iterations) → 0, validation.valid true
pnpm engines:vendor:check → OK (593 files at e19aad88…); engines/ unchanged
pnpm format:check / docs:check / lint / deadcode / typecheck → 0
pnpm test:local → 0 (10508 passed, 7 skipped)
```

## PR review round 2 — lead fixes (few lines)

Codex PR review round 2 on `c424b097`: three P2, none blocking. Verified each
against the code.

| # | Severity | Where | Finding | Expected fix |
| --- | --- | --- | --- | --- |
| 1 | fixed by lead | `src/profile.ts` (`floating_`/`bulk_` nodes) | A native net hint equal to a generated floating-pin or bulk node name joins the two in the engine netlist. Same class as round 2 finding 1. | Generated nodes are checked against native aliases and refuse with `Distinct native nets cannot share a layout alias`; unit test in `run.test.ts`. |
| 2 | fixed by lead | `src/run.ts` (`execute`) | An inherited `ANALOG_CANVAS_ROOT` overrides the staged definitions. | Every engine stage gets `ANALOG_CANVAS_ROOT` set to the staged `analog-canvas-main`; the slow RC test now runs with a stale value set. |
| 3 | deferred | `src/profile.ts` (formal port classification) | A formal terminal named like a supply with a trailing `!` (`vee!`) is classified as a signal port while the engine treats it as a supply. Inherited unchanged from the upstream adapter, which T226 ports for parity; the supply vocabulary is reconciled when merging with auto-canvas net roles (T230+). | Rebutted in a PR comment. |

Rerun: bridge tests 17 passed; slow tests 2 passed; typecheck / lint /
deadcode / format:check 0.
