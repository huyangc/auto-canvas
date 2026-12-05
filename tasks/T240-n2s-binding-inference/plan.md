# T240 — Algorithm B: infer library bindings and map P1/P2 passive pins

- Branch: `task/T240-n2s-binding-inference`
- Base: `main` at `63a992ac`
- Status: approved. On 2026-12-05 the owner asked to start "the T239 fixes that only change the bridge": "T239 那几个只改桥接层的修复先做起来".
- Plan review: self-checked against the code and the T239 probes

## Goal

Algorithm B completes more gallery drawings, through two fixes made only in the TypeScript bridge, with no engine change:

1. **Binding inference.** An instance with no explicit `netlist.binding` takes its binding from the device class captured in its component definition (`electrical.deviceClass`), or from the built-in op-amp descriptor. An explicit binding always wins.
   - T239 measured +74 complete over 191 binding refusals.
2. **P1/P2 passives.** Variable capacitors and resistors draw pins `P1`/`P2`, while the engine expects `1`/`2`. The bridge maps the names to the engine and back to native endpoints.
   - T239 measured +2 complete out of 8.

No drawing that completes today may change.

## Context

- **T239 analysis.** It is in `tasks/T239-algorithm-b-coverage-causes/report.md`, on PR #225 and in the T239 worktree:
  - the cause table rows "Library primitive or built-in op-amp has no explicit instance binding" (110 primary) and "Variable capacitor/resistor draws P1/P2";
  - the "What explains the five largest groups" item 1.
- **Probes.** The probes were applied to the built `dist/` copies. The lead copied them into this worktree:
  - `tmp/t239-probes/binding.patch`;
  - `tmp/t239-probes/passive.patch`.
  Treat them as sketches, not as code to paste.
- **Where the code is.** `packages/netlist2schematic-bridge/src/profile.ts`:
  - `deviceFor(instance, resolved, snapshot)` is around L169–L226. It throws `Unsupported native instance binding` when `instance.netlist?.binding` is missing or the definition's `targetPolicy` is `child-cell`.
  - The model-card naming uses `digest(instance.netlist?.binding)`. The probe used `?? null` to keep it stable.
  - `deviceDefinition(device, resolved)` and the per-component `pins` and `aliasFor` live in the profile loop around L237–L260.
- **Native endpoints.** `packages/netlist2schematic-bridge/src/native-plan.ts` builds the native endpoints from `component.pins` with `terminal(id, pin.name)` around L212 and L359.
- **What the probe kept strict.**
  - The built-in op-amp still has to match the expected five-port signature (`resolved.builtInSubcircuit?.target === "opamp"`, `IN+`/`IN-`/`OUT` node order).
  - Child-cell definitions stay refused.
  - Some of the 191 then fail at a later stage, such as switches or unsupported classes. That is expected; those belong to other T239 causes.
- **Inputs.** The lead stages the gallery in `tmp/inputs/gallery/` (661 projects plus `catalog.json`). The Python is `tmp/n2s-venv/bin/python` (3.13, networkx 3.7).
- **Corpus command.** This is the T239 command, with the web job's settings:
  ```bash
  export AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python"
  gallery=(--input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json)
  pnpm n2s:corpus --result-policy editable --layout-budget adaptive "${gallery[@]}" --out-dir tmp/t240-after
  ```
- **Baseline.** The baseline run on `main` is in `tmp/t239-baseline/`, copied by the lead from T239: `results.jsonl` with 328 valid, 1 draft and 332 failed, plus the per-case outputs.

## Scope

Owned paths:

- `packages/netlist2schematic-bridge/src/profile.ts`, `native-plan.ts`, and their tests under `packages/netlist2schematic-bridge/test/`
- `docs/specs/` only if a bridge contract sentence describes binding handling (search `rg -n "binding" docs/specs`)
- `tasks/T240-n2s-binding-inference/`

Out of scope:

- the vendored engine;
- switches, subcircuit interfaces and MOS bulk (they need engine changes);
- formal VDD (that needs an owner decision);
- the alternate-candidate retry (T241, which runs in parallel and touches `run.ts`/`drafts.ts`; do not edit those).

## Steps

1. **Binding inference** in `deviceFor`, as described in Goal 1. An explicit binding is authoritative. Infer from `electrical.deviceClass` or the built-in op-amp descriptor only when it is absent. Keep `targetPolicy === "child-cell"` refused. Keep model names stable for explicit bindings.
2. **P1/P2 mapping.** Map variable capacitor and resistor pins `P1`/`P2` to the engine's `1`/`2` in the profile. Map them back to the native endpoints in `native-plan.ts`. Restrict the mapping to symbols whose resolved pins are exactly `P1`/`P2`.
3. **Unit tests.**
   - Inference for a primitive with no binding, and for the built-in op-amp.
   - Explicit-binding precedence.
   - A refused child cell.
   - The P1/P2 round trip to native endpoints.
4. **Full gallery run** with the corpus command. Compare with `tmp/t239-baseline/`, and record in the report:
   - the complete, draft and refused counts;
   - the IDs that newly complete;
   - the IDs that changed outcome in any other way.
   Every one of the 328 baseline-complete IDs must still be complete, with a byte-identical published project and SVG; compare the hashes. Expect at least about +70 complete. Report the gain per fix.
5. Spec sentence, if Context found one.

## Acceptance

```bash
pnpm vitest run packages/netlist2schematic-bridge   # expected: pass
AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python" pnpm vitest run --config vitest.config.ts --mode slow --project slow --maxWorkers=1 packages/netlist2schematic-bridge   # expected: pass
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck   # expected: 0
pnpm test:local   # expected: 0; run it alone, not during the corpus run
```

- The gallery comparison from step 4 is in the report. It shows no regression among the 328, byte-identical outputs for them, and the new completion count.

## Notes for the implementer

- Read `AGENTS.md`. Commit nothing. Never commit gallery drawings. Derived IDs and counts are fine.
- Do not run `pnpm test:local` while the corpus runs, because the load causes engine time-outs (seen in T232).
- Use test lane 2 (`AUTO_CANVAS_TEST_DATABASE_URL=postgresql:///auto_canvas_test_2`) if a database is needed.
