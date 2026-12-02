# T221 — Measure RC trace bends and spacing, preserve a successful matched branch

- Branch: `codex/T221-rc-reading`
- Base: PR #204 at `12da94a2`
- Status: approved
- Plan review: checked against the R178 eligibility, context and finished-candidate selection paths.

## Deliverables

1. Independently measure physical bends on the wire between the inner pins of each eligible series RC and Manhattan center spacing in grid steps. Identify each branch in the output. Keep unavailable traces distinct from measured zero bends and report comparable denominators.
2. On a partially successful matched arrangement, try seating only the poor branch, preserving the successful branch's identity, location, orientation and finished straight connection. Keep non-target geometry, matched order, electrical equivalence and routing checks. Bound the search and retain the incumbent on rejection.
3. Verify final selection through normal planning and committed/reopened drawings. Remeasure the historical two RC examples, cover a mixed starting state with a reproducible comparison, and mark the provenance of each example. Inspect changed and unchanged results, and continue adjusting the bounded candidates when evidence identifies a fix.
4. Publish same-scale comparisons, exact measurements, and reproduction details. Report residual coverage limits and any inherited test failures.

## Paths and checks

Layout and readability sources/tests, evaluator and visual review scripts, editor regressions and fixtures, normative layout and testing docs, and this task's report and evidence bundle. Verify focused tests, typecheck, format, lint, deadcode, build, standard tests with PostgreSQL, full slow tests, default-budget replays and the final PR review. The authoritative baseline for a preserved branch is a complete routed drawing.
