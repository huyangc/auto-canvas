# T253 — v2 LLM Stage-1 Dual-Blueprint + Hybrid Selection

- Branch: `task/T253-llm-stage1-blueprint`
- Base: `main` at `f0f17682`
- Status: approved
- Plan review: self-checked against `packages/auto-layout/src/v2/plan-v2.ts`, `parametric-placer.ts`, `llm-layout.ts`, and `index.ts`

## Goal

Integrate the empirically validated **1-round parallel dual-blueprint LLM Stage-1 + Hybrid `v2` selection** architecture into `@icm/auto-layout` as an optional, provider-agnostic async enhancement (`planAutoLayoutV2WithLlm`). When an LLM blueprint generator is provided for M/L/XL circuits, `@icm/auto-layout` generates two complementary Stage-1 blueprints in parallel (`"hierarchical"` with explicit symmetry modules & 2-band hints, and `"flat"` with left-to-right columns), evaluates each through `v2`'s placement/routing/Gate-0 pipeline, and selects the strictly lowest `EnergyBreakdownV2` Gate-0-passing layout among `[deterministic v2, hierarchical, flat]` — guaranteeing zero regressions and graceful deterministic fallback on LLM failure or small circuits.

## Context

- `packages/auto-layout/src/index.ts` already exposes a provider-agnostic async LLM contract for v1 (`planAutoLayoutWithLlm`, `LlmPartitioner` in `llm-layout.ts`) with zero network/SDK coupling inside `@icm/auto-layout`.
- `packages/auto-layout/src/v2/plan-v2.ts` runs `compileCircuitV2 → generatePlacementCandidatesV2 → routeLayoutV2 → emitAndPolishLayoutV2 → refineRoutedLayoutV2` with `checkGate0Integrity` and `compareEnergyV2`.
- `packages/auto-layout/src/v2/parametric-placer.ts` defines `realizeCoordinatesV2` (currently module-private at line 145) and `generatePlacementCandidatesV2` (exported at line 882).
- Offline validation on 10 hardest M/L/XL dev circuits (`avgE: 1773.1 → 1371.7`, `-401.4`, `41.1%` of Human gap closed) and 10 completely unseen OOS M/L circuits (`avgE: 1272.5 → 1117.0`, `-155.5`, `35.8%` of Human gap closed, 10/10 Gate 0) confirmed strong generalization with 1-round parallel blueprints and zero overfitting.

## Scope

Owned paths (may be created, edited or deleted):

- `packages/auto-layout/src/v2/stage1-blueprint.ts` (new: blueprint schema, raw netlist extraction, frozen `"hierarchical"` & `"flat"` prompts, strict completeness/symmetry validator, `applyStage1BlueprintV2`, `buildDirectBlueprintStateV2`)
- `packages/auto-layout/src/v2/plan-v2-llm.ts` (new: `planAutoLayoutV2WithLlm`, parallel dual-blueprint orchestration, Direct + Stage1+SA candidate evaluation, Gate-0 + `compareEnergyV2` hybrid selection, deterministic fallback)
- `packages/auto-layout/src/v2/parametric-placer.ts` (export `realizeCoordinatesV2` internally for `plan-v2-llm.ts`)
- `packages/auto-layout/src/v2/plan-v2.ts` (share internal candidate evaluation/selection helper if helpful; preserve all existing `planAutoLayoutV2` behavior)
- `packages/auto-layout/src/index.ts` (export `planAutoLayoutV2WithLlm`, blueprint helpers, and types)
- `packages/auto-layout/test/v2-stage1-blueprint.test.ts` (new: unit + integration tests with deterministic mock generators)
- `tasks/T253-llm-stage1-blueprint/plan.md`

Out of scope (do not change):

- Deterministic `planAutoLayoutV2` behavior when no LLM blueprint generator is supplied
- Existing v1 `llm-layout.ts` / `planAutoLayoutWithLlm` contracts
- `apps/editor` UI or `apps/server` HTTP endpoints (deferred to a follow-up PR once the core `@icm/auto-layout` API lands)
- Energy v2 weights, Gate 0 rules, or `pnpm-lock.yaml`

## Steps

1. **Create `packages/auto-layout/src/v2/stage1-blueprint.ts`**:
   - Define `Stage1BlueprintStyleV2 = "hierarchical" | "flat"`, `Stage1NetlistV2`, `Stage1BlueprintV2` (supporting `kind: "column"` and `kind: "symmetric"` stages, `bandCount`, `bandSplitIndex`, `preferredAxis`, `rationale`).
   - Implement `extractStage1NetlistV2(ir, title?)` extracting stage core devices, visible pin→net connections with logical net roles, polarity, and `canRotate2Pin`.
   - Implement `buildStage1BlueprintPromptV2(netlist, style)` returning `{ system, user }` prompts matching the validated R2 (`"flat"`) and R3/OOS (`"hierarchical"`) schemas.
   - Implement `parseAndValidateStage1BlueprintV2(raw, expectedDeviceIds)` accepting either raw LLM string (with/without code fences) or pre-parsed object, enforcing exact-once coverage of all `expectedDeviceIds` and valid `symmetric` pair/column membership.
   - Implement `applyStage1BlueprintV2(ir, blueprint)` and `buildDirectBlueprintStateV2(irLlm, blueprint, bandCountOverride?)`.
2. **Export `realizeCoordinatesV2` in `packages/auto-layout/src/v2/parametric-placer.ts`**.
3. **Create `packages/auto-layout/src/v2/plan-v2-llm.ts`**:
   - Define `Stage1BlueprintGeneratorV2` callback and `AutoLayoutV2LlmOptions` (`generator`, `styles?: readonly Stage1BlueprintStyleV2[]` defaulting to `["hierarchical", "flat"]`, `minCoreDevices?: number` defaulting to `8`, `maxSaCandidates?: number` defaulting to `4`, `title?: string`).
   - Implement `planAutoLayoutV2WithLlm(document, resolver, options)`:
     - Always run deterministic `planAutoLayoutV2(document, resolver, options)` as the baseline.
     - Skip LLM if `options.llmBlueprint` is absent, all instances are fixed, or stage core device count `< minCoreDevices`.
     - Run all configured `styles` concurrently via `Promise.all`; isolate exceptions and validation failures into non-fatal `AUTO_LAYOUT_LLM_BLUEPRINT_SKIPPED` warnings.
     - For each valid blueprint, evaluate Direct (`tight` + `polishPlacementV2`) and top `maxSaCandidates` from `generatePlacementCandidatesV2(irLlm, options)` through `routeLayoutV2 → emitAndPolishLayoutV2 → refineRoutedLayoutV2` with Gate 0 + drafting conflict checks.
     - Compare all Gate-0-valid outcomes via `compareEnergyV2`; return the strictly lowest-energy layout (ties keep deterministic `v2`), attaching `blueprintSelection` summary metadata.
4. **Re-export public APIs and types from `packages/auto-layout/src/index.ts`**.
5. **Add `packages/auto-layout/test/v2-stage1-blueprint.test.ts`** covering schema validation edge cases, IR transformation, parallel dual-style execution, zero-regression hybrid selection (bad blueprint never beats deterministic), graceful error/timeout fallback, and `minCoreDevices` gating.
6. **Verify all acceptance checks** (format, typecheck, lint, deadcode, build, unit tests).

## Acceptance

Run from the repository root; all must pass.

```bash
pnpm format:check
pnpm typecheck
pnpm lint
pnpm deadcode
pnpm --filter @icm/auto-layout... build
pnpm --filter @icm/auto-layout exec vitest run test/v2-stage1-blueprint.test.ts
pnpm --filter @icm/auto-layout exec vitest run test/v2-*.test.ts
```

Behavioral checks:

- Without `llmBlueprint`, `planAutoLayoutV2WithLlm` returns identical results to `planAutoLayoutV2`.
- A broken or high-energy LLM blueprint can never cause Gate 0 failure or energy regression vs deterministic `v2`.
- A valid improved blueprint is selected automatically when it passes Gate 0 with strictly lower `EnergyBreakdownV2`.

## Notes for the implementer

- Keep `@icm/auto-layout` 100% free of network/LLM SDK dependencies; the caller injects `Stage1BlueprintGeneratorV2`.
- Keep files concise and follow `CODING_STANDARDS.md` (strict TS, no `any`, no unused exports that trip `pnpm deadcode`).
