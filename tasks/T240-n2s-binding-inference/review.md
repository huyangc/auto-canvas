# T240 review

## Round 1 — accepted

Reviewed: the uncommitted diff on `task/T240-n2s-binding-inference` against
`origin/main` (`63a992ac`), 2026-12-05. Opus reran the acceptance commands and
compared the gallery runs independently.

Every changed path is in the owned paths: `profile.ts`, `native-plan.ts` and
a new `test/profile-bindings.test.ts`. `plan.md` is unchanged.

The diff matches the steps:

- `deviceFor` takes the explicit binding first. Without one, it uses
  `electrical.deviceClass` or the built-in op-amp descriptor, which must still
  match the five-port signature. Child-cell definitions stay refused. Model
  names use `digest(binding ?? null)`, so explicit bindings keep their names.
- Variable resistors and capacitors with exactly `P1`/`P2` map to the
  engine's `1`/`2`. The map is applied to the definition, the net aliases and
  the native endpoints. `samePins` now also requires equal lengths.

Independent gallery comparison (`compare-corpus.mjs`, T239 baseline against
`tmp/t240-after`):

- 661 rows: 404 valid, 1 draft, 256 failed. The baseline was 328 / 1 / 332.
- 0 regressions. 76 newly complete.
- All 656 published files of the 328 baseline-complete cases are
  byte-identical.

Acceptance rerun:

```text
pnpm vitest run packages/netlist2schematic-bridge → 0 (93 passed)
slow bridge suite with AUTO_CANVAS_N2S_PYTHON → 0 (12 passed)
pnpm format:check && docs:check && lint && deadcode && typecheck → 0
pnpm test:local → 0 (10646 passed, 7 skipped)
```

## PR review round 1 fix (lead)

Codex PR review on `2f6bdff3`, P2. A P1/P2 variable passive with an explicit subcircuit binding could take the captured passive class and reach the engine as R/C. The P1/P2 map now applies only when there is no binding or the binding has a device class, so that case keeps its refusal. A new test reproduces the case: it fails without the fix and passes with it. Bridge tests: 94 passed. The two passive gains (`2hxyaemr8h`, `ygxdggdh8z`) still complete, with byte-identical outputs.
