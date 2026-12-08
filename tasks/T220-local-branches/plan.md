# T220 — Readable local branches and visual review

- Branch: `codex/T220-local-branches`
- Base: `codex/T219-reading-layout` at `4e881d1d` (PR #203).
- Status: approved

Implement the approved first increment. Use the editor default budget, keep circuit identity and routing safety, preserve constraints and fixed geometry. Do not refit global weights or change the large-layout algorithm.

1. Try neighboring resistor/capacitor seats on unambiguous series RC branches. Test the 25-device compensated amplifier.
2. Try continuous drain/source columns for matched folded branches while retaining protected pair geometry, readable differential inputs and ports. Test the 21-device folded amplifier.
3. Show fixed-scale baseline, positions used in the delivered layout with wiring hidden, and committed reroute, with detail crops. Provide a no-quiz visual comparison, mutable preference and optional notes. Verify controls (StrongARM, ring50) and holdouts chosen before their candidate results. Label the middle panel as delivered positions; only the right panel shows the actual final wires.
4. Allowed paths include packages/auto-layout/src and tests, editor real-import regression tests and fixtures, layout spec, scripts related to generating visual comparisons, this task directory and separate review artifacts. Verify pnpm typecheck, relevant vitest suites, pnpm test:slow, git diff --check and the eight default-budget replays (including LTC3452 and a second, previously unaligned RC holdout). Document independent PR review and known baseline failures.
