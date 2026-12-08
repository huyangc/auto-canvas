# T214 review — round 1

## Decision

`needs-fixes` — Round 1 work is solid and clean. `T213` has now been merged into `main` (`0e225ce8`) and this worktree has been rebased cleanly onto `origin/main` with all 166 built-in component definitions (including `fillableBody` declarations) in place.

## Must-fix for round 2

1. **Classify new transactions in Agent adapter (`packages/agent-adapter/src/service.ts`)**:
   - Handle `set_body_fill` and `reorder_drawing_objects` in the exhaustive transaction switch at `packages/agent-adapter/src/service.ts:242` (check upstream `/Users/huzhifeng/workspace/analog-canvas/packages/agent-adapter/src/service.ts` for exact classification).
2. **Project custom Cell symbol artwork (`packages/symbols/src/hierarchical-block.ts`)**:
   - Wire `projectCellSymbolArtwork` from `@icm/model` into `packages/symbols/src/hierarchical-block.ts` (check upstream `/Users/huzhifeng/workspace/analog-canvas/packages/symbols/src/hierarchical-block.ts`) so custom Cells resolve with their authored artwork, fillable body, supply mappings, and rotated pin names.
3. **Verify post-rebase integration & full acceptance**:
   - Re-run all 6 previously blocked test suites (`drawing-presentation.test.ts`, `cell-symbol-artwork.test.ts`, `instance-contact-transform.test.ts`, `system-clipboard.test.ts`, `editor-canvas-hit-layer.test.tsx`, `visual.test.ts`) and fix any remaining integration issues after rebasing onto T213 (including verifying `editor-canvas-hit-layer.tsx`, `instance-geometry.ts`, and `symbol-render.ts` conflict resolutions).
   - Run all acceptance commands in `plan.md`: `pnpm format:check`, `pnpm docs:check`, `pnpm typecheck`, `pnpm lint`, `pnpm deadcode`, `pnpm build`, `node scripts/visual-golden.mjs --check`, `node scripts/export-golden.mjs --check`, and `pnpm test:local --maxWorkers=3`.
