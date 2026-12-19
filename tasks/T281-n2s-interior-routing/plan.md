# T281 — Plan internal signal paths during route generation

- Branch: `task/T281-n2s-interior-routing-review`
- Base: `main` at `8e87bb1ebc267458a84f5f0c38a54c4fe3af00a4`
- Status: approved
- Experiment: `task/T281-n2s-interior-routing` from `5ca52702` to `a0f98768`.
  Preserve this branch for reproducing the paired measurements. Deliver the
  same engine tree on the updated upstream base so the review contains no
  changes to Algorithm A. Check the integration against the updated base.
- Plan review: checked the two native tree builders, their shared geometry
  oracle, the previous global-penalty experiment and the editor transaction.

## Goal

Generate signals inside the available space between supplies when possible.
Keep compact, legible paths across unfamiliar topologies, preserve usable
external exits and validate the actual drawing returned to the editor.

## Context

Composition builds trees in `plugins/composition/tracks.py`. The other
candidates grow trees in `routing/orthogonal_router.py`. The existing
winner-only corridor step does not control either search. An earlier blanket
surcharge on peripheral steps increased crossing counts and changed layouts.
Measure the two generators with winner cleanup disabled as well as the
actual defaults, using both fixed terminal references and visible supplies.

## Scope

- Only `engines/netlist2schematic` implementation, engine tests, evaluation
  tools, documentation and vendor records, plus this repository task plan.
- No changes to the editor, Algorithm A, bridge, adapter, netlist, symbols,
  electrical equivalence, geometry safety limits or overall time budgets.
- Keep the independent candidate schedule and verified publication path.
  No drawing-specific rules or lookup of existing drawings during generation.

## Steps

1. Reproduce long returns on frozen requests. Identify whether they follow
   from missing internal tracks, route cost, tree growth or competing signals.
2. Compare inside and unrestricted connections before committing a branch.
   Account for terminal direction, crossing congestion and necessary exits.
   Keep all legal routes reachable and limit additional work.
3. Inspect actual selected drawings, especially complex and newly congested
   cases. Measure both the generation change and end-to-end behavior.
4. Check defaults on all 352 imports and independent input variations.
   Validate a live A/B comparison in a local 4174 editor with the same winner.

## Acceptance

```bash
pnpm engines:vendor:check
pnpm engines:n2s:test
pnpm --filter @icm/netlist2schematic-bridge... build
pnpm exec vitest run packages/netlist2schematic-bridge
pnpm test:slow
```

- Test legal exterior fallbacks, asymmetric supplies, real peripheral
  terminals, multi-terminal trees, obstacles, transforms and deadlines.
- Compare return cases, through length, crossings, bends, signal length,
  layout and winner changes, time, completion and geometry. Inspect GT,
  baseline and new drawings, reporting residuals and adverse trade-offs.
- Require electrical equivalence, exact selected geometry and atomic edits.
  Submit the branch for review. Do not merge into main.
