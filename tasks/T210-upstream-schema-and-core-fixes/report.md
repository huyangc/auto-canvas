# T210 report — round 2

## Summary

Cell Manager now shows a single Port with a selected `Mixed` direction when declarations of the same folded name disagree. All eight acceptance checks passed on `task/T210-upstream-schema-and-core-fixes`.

## Steps

| Step | Status | Notes |
| --- | --- | --- |
| 1 | done | Compared the remaining UI and codec test changes with upstream revisions `22f004180` and `90ef3ddae`. |
| 2 | done | Completed the Cell Manager change for #2085 and reran the three core regression suites as part of focused acceptance. |
| 3 | done | Removed the obsolete issue list from the formal Port projection after migrating its last UI consumer. |
| 4 | done | Aligned the Project Code and SPICE tests with the schema-83 file layout and sourced the codec version bounds from the manifest. |
| 5 | done | Formatted the repository and ran all eight acceptance checks. |

## Review findings addressed

1. Cell Manager reads the directions of the projected Port's source terminals and displays `Mixed` when they differ. The dialog tests check the selected option, absence of the conflict badge and ordinary display for agreeing declarations.
2. The Project Code test enters a compact circle center as a tuple and verifies the decoded artwork on each instance. The SPICE import test uses the historical-file helper to expand compact fields before testing the schema-62 migration.
3. The production codec imports `file-format.json`. The package TypeScript configuration includes the manifest in its build. Importing the built codec in Node returned 89 for both reading and writing.
4. Ran `pnpm format`. It rewrote only `pnpm-lock.yaml`. Parsed YAML matched the committed lockfile.

## Acceptance results

```text
pnpm format:check → 0. All matched files use Prettier code style.
pnpm docs:check → 0. Validated local Markdown links in 73 files.
pnpm typecheck → 0. TypeScript passed.
pnpm lint → 0. 2,200 files, 0 errors, 4,360 warnings.
pnpm deadcode → 0. Both Knip runs passed. Tag hint for previewPlannerTransaction.
pnpm build → 0. Recursive build completed, including the editor production bundle.
pnpm test:local packages/model packages/project-protocol packages/derived packages/netlist packages/edit-engine → 0. 255 files passed, 2,796 tests passed, 4 skipped.
pnpm test:local --maxWorkers=3 → 0. 858 files passed, 1 skipped. 9,311 tests passed, 6 skipped. Duration 155.26 s.
```

## Investigation results

Focused tests covered legacy file migration and version gates, hidden MOS body resolution, logical-net joining across Power and Port markers, and bus-member ordering in subcircuit calls. The full suite covered the three previously failing assertions. All database tests that ran completed within their timeouts.

## Deviations and open questions

The full suite used the review-authorized three-worker limit and local PostgreSQL access. A separate Playwright test in `apps/editor/e2e/hierarchy.spec.ts:1573` still expects the removed “Direction conflict” badge. Its path is outside the approved scope and the plan lists no browser acceptance run. The owner can align that assertion with the selected `Mixed` option.

---

# T210 report — round 1

## Summary

Implemented the three core connectivity and netlist fixes on `task/T210-upstream-schema-and-core-fixes` and advanced portable Project files to schema 89. The runtime model stays at 58. Round 1 is partial. The focused suite, build, typecheck, lint, deadcode and documentation checks pass. Repository-wide formatting and tests have outstanding failures.

## Steps

| Step | Status | Notes |
| --- | --- | --- |
| 1 | done | Inspected the specified local upstream revisions and compared the affected files with this branch. |
| 2 | done | Hidden MOS bulk resolution now uses the logical-net resolution object. Folded Cell Pin names join across Power and Port markers. Direction differences no longer produce ERC or export conflicts. Child bus members retain their formal position among scalar pins. Regression tests cover all three. |
| 3 | done | Added custom Cell artwork and terminal mappings, drawing order, instance fill, closed-body validation, optional subcircuit pin ports and pin-name orientation. Closed paths use svg-pathdata. Serif and drafting object unions retain their original members. |
| 4 | done | Added version gates, schema-83 shorthand and legacy capture transforms. Updated the minimal fixture and preserved the original schema-78 scalar fixture as a migration witness. Documented the file, model and netlist contracts. See compatibility adaptations below. |
| 5 | partial | Ran all eight acceptance commands. The lockfile and three external test expectations require owner follow-up. |

## Review findings addressed

Round 1. The task directory contained no review.md.

## Acceptance results

```text
pnpm format:check → 1. Prettier flags pnpm-lock.yaml only.
pnpm docs:check → 0. Validated local Markdown links in 73 files.
pnpm typecheck → 0. TypeScript emitted no errors.
pnpm lint → 0. oxlint: 2200 files, 0 errors, 4360 warnings.
pnpm deadcode → 0. Both Knip runs completed. One advisory tag hint for previewPlannerTransaction.
pnpm build → 0. Recursive package and editor production builds completed.
pnpm test:local packages/model packages/project-protocol packages/derived packages/netlist packages/edit-engine → 0. 255 files passed, 2796 tests passed, 4 skipped.
pnpm test:local → 1. 9305 passed, 6 failed, 6 skipped. Three contract failures and three 5000 ms database-test timeouts.
```

A four-worker full rerun on the final implementation had 9306 passed, 5 failed and 6 skipped. The same three contract assertions failed. Two server tests exceeded 5000 ms (failed-login throttling and catalog pagination).

The full suite used approved loopback access after the sandbox denied PostgreSQL connections. The database timeouts in the default-worker run affected account administration, failed-login throttling and component-library routing. Rerunning all four affected server files alone with one worker and a 20-second timeout passed all 73 tests.

## Investigation results

- The three new core regressions passed through connectivity, ERC and design netlist export. The bus regression exports a saved and reopened parent/child Project and compares the actual call with the child header.
- The compatibility corpus passed. The new portable-file test checks schema 89 round-trips, pin orientation, fill, drawing order, rectangle geometry and open-path rejection. It verifies structured diagnostics for artwork in schema 79, drawing order in 80, a closed body path in 81 and pin orientation in 88.
- The formatting failure is confined to the pre-installed dependency commit's lockfile. The worktree has no lockfile diff.

## Deviations and open questions

- This branch's hierarchy editor lives in `apps/editor/src/features/hierarchy/cell-interface-dialog.tsx`. The approved paths use the upstream name `cell-properties-dialog`, which is absent here. The projection keeps an empty issues list for the existing caller. The old assertion at `cell-interface-dialog.test.tsx:74` still requires “Direction conflict” and “Mixed”.
- Two other test files outside the plan need their schema fixtures brought forward. `apps/editor/src/features/project-code/project-code.test.ts:376` writes a circle center as an object in a current compact file and compares encoded artwork directly with runtime artwork. `packages/spice/src/import-reference.test.ts:52` relabels compact bytes as schema 62 without expanding their tuples or collections. The upstream schema-83 commit updates both tests. Each fails independently under the new contract.
- Closed primitives accept the requested body role and upstream's fillableBody field. Rectangles are normalized into four-corner polygons and saved in that form, preserving geometry and paint. Keeping a distinct runtime rectangle would require geometry and SVG consumer changes outside the plan.
- Supply and VOCM repairs check for the matching installed library pin before upgrading a recognized capture. This preserves the current library's electrical export and amplifier regression tests while the new component definitions await T213. ADC and legacy closed-body repairs are connected to load.
- The package's composite TypeScript build excludes the new JSON manifest unless its out-of-scope tsconfig explicitly includes that file. The runtime uses compiled read/write constants and a contract test checks both against file-format.json. A single runtime JSON import would require the upstream tsconfig include change.
- The existing schema-59 codec already passes the additive model fields through its object spreads. Its existing implementation and the deferred font and arc features needed no edits.
