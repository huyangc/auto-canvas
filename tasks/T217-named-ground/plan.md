# T217 — Place named ground markers in Auto Layout

- Branch: `codex/T217-named-ground`
- Base: `origin/main` at `340dc513`
- Worktree: `.claude/worktrees/t217-named-ground` (task-created)
- Status: approved
- Plan review: self-checked against the model, worker, and placement paths.

## Goal

Route an unplaced named ground as a lower rail marker, preserve its own P terminal and electrical name, and deliver visual comparisons on the existing fixture corpus.

## Context and scope

The model groups named ground with power markers, but placement omits it from the power-marker pass. Collision resolution then reads an absent target. Update the relevant marker handling in packages/auto-layout/src and add regression coverage through the editor worker in apps/editor/src/features/auto-layout. Keep node-0 synthesis, marker cloning permissions and net identity intact. The negative-supply regression belongs in `packages/auto-layout/test/net-roles.test.ts`. An explicit ground on a voltage source's positive terminal keeps its role when the negative terminal has a named return. The worker regressions use the Cell Pin and caption the editor actually authors. Cover physical separation of differently captioned returns on the same Base Net in the worker or in `packages/auto-layout/test/rail-marker-hosts.test.ts`. Visual samples are a local delivery outside the source tree.

## Steps

1. Cover the unplaced VSS and AGND cases through planning and real transaction application.
2. Use the model's marker classification for placement and keep the named-ground pin and rail side distinct from ordinary ground and positive supply.
3. Run the build, auto-layout and worker tests, slow quality suite and fixture redraws with editor-default search. Compare committed drawings and report refusals.
4. Select contrasting examples for side-by-side visual review and verify the rendered output.

## Acceptance

```sh
pnpm build
pnpm exec vitest run packages/auto-layout apps/editor/src/features/auto-layout/auto-layout-core.test.ts
pnpm test:slow
pnpm typecheck
pnpm format:check
git diff --check
```
