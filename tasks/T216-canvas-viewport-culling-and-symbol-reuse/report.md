# T216 report — round 1

## Summary

Cells with 512 or more drawing objects now use an overscanned viewport to limit mounted paint runs and hit targets. Captured objects stay available during a drag. Repeated symbol geometry uses surface-specific SVG definitions, while each instance keeps its own placement, fill and labels. Navigation fits the destination from its committed scene bounds before paint.

## Steps

| Step | Status | Notes |
| --- | --- | --- |
| 1 | done | Inspected upstream commits `0ba57c231`, `d22e33f1a` and the navigation changes in `f9d08c3eb` against local base `98422a3d`. |
| 2 | done | Added ordered canvas paint runs, per-scene artwork reuse and access to browser font-face names. The renderer test expands shared references and checks the result against the original symbol markup. |
| 3 | done | Connected viewport observation, spatial queries, hit filtering and drag retention. Deferred instance move planning until the drag crosses its threshold and preserved local detach and stale-document handling. |
| 4 | done | Wired canvas paint runs into the editor and deferred cross-Cell Fit until layout. Navigation tests cover both committed bounds and the deferred request. |
| 5 | done | Ported the 640-instance fixture and four browser cases for picking, pan during drag, font fallback, tall formula ink and scene recovery. |
| 6 | done | Ran every acceptance command and five targeted browser cases. |

## Review findings addressed

Round 1 had no review findings.

## Acceptance results

```text
pnpm format:check → 0; All matched files use Prettier code style!
pnpm docs:check → 0; Validated local Markdown links in 74 files
pnpm typecheck → 0; tsc -p tsconfig.check.json --noEmit
pnpm lint → 0; oxlint: 2290 files, 0 errors, 4441 warnings
pnpm deadcode → 0; both Knip modes passed, with an unused @internal tag hint in packages/edit-engine/src/transaction.ts
pnpm build → 0; editor built and server bundled its headless workspace
node scripts/visual-golden.mjs --check → 0; Validated 5 visual goldens
node scripts/export-golden.mjs --check → 0; Export goldens match.
pnpm test:local packages/render-svg apps/editor/src/canvas apps/editor/src/app apps/editor/src/features/hierarchy apps/editor/src/features/selection → 0; 85 files and 670 tests passed
pnpm test:local --maxWorkers=3 → 0; 887 files passed, 2 skipped; 10259 tests passed, 7 skipped
```

The four new Playwright cases passed in Chrome. The existing hierarchy case for entering a Cell with E and leaving it also passed, verifying that both views match the F-key fit.

## Investigation results

The local editor already computes committed scene bounds and has additional composite-selection and detached-region behavior. The port reuses those bounds in the layout effect and retains the source-document and detached-region inputs when the move gesture starts.

## Deviations and open questions

The first full-suite run exited 1 in the sandbox, which denied local PostgreSQL connections and server port binding. The first browser fixture also stopped before launching Chrome for that reason. Both passed with loopback access on the repository's third test lane (`auto_canvas_test_3`, editor port 4373 and API port 4331). The separate committed-scene builder from upstream #2675 remains scheduled for integration after T215.
