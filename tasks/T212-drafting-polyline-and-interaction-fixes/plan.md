# T212 — Polyline Leg Slide & Rotate, Box Label/Drag Stability Fixes, and Switch Control Phase

- Branch: `task/T212-drafting-polyline-and-interaction-fixes`
- Base: `main` at `7e198c4b9141ac310bf3dba2b83dc2378201461f`
- Status: approved
- Plan review: self-checked against code and upstream `/Users/huzhifeng/workspace/analog-canvas` (`0ed3fc617`); user waived independent Codex plan review.
- Implementation model: `gpt-6.2-sol` (medium — well-scoped editor drafting interaction, live-state drag/ID stability fixes, and switch-control property/agent feature)

## Goal

Port three self-contained editor drafting and property-editing improvements from `/Users/huzhifeng/workspace/analog-canvas` (`0ed3fc617`) that require zero Project schema changes:

1. **Polyline leg slide & `↻` 15° whole-polyline rotation** (`b02d4184a` / #2002 drafting part):
   - Dragging anywhere along a selected polyline's horizontal or vertical leg slides that leg across itself while stretching adjacent legs cleanly.
   - Replace the old dashed-stem rotate dot with a `↻` rotate handle above the selection that rotates the entire polyline in 15° steps around its bounding box center.
2. **Fix intermittent disappearing box labels and connections** (`ed85c4642` / #2659):
   - Allocate drafting, annotation, and routing IDs against the live Document/Project's occupied IDs (`editor-document-helpers.ts`) so upserts never overwrite existing objects after reopen or session reset.
   - Read live committed controller state via `getDocument()`/`getProject()` in drafting drag, annotation drag, and selection move/copy handlers so same-tick text-edit blur commits are preserved and deleted placeholders are never resurrected.
   - Gather unlocked object-anchored drafting labels when mirroring a single selected host rectangle.
3. **2-terminal switch / chopper `control` phase in Properties & Agent `set-switch-control`** (`9100007ca` / #2087):
   - Show `control` in Properties in place of `displayName` for two-terminal switches and choppers so clock phases (e.g. `Φ_A_bar`) can be edited even when the canvas label is hidden.
   - Add `set-switch-control {target, control}` for Agents in `packages/agent-adapter`, `apps/mcp-server`, and `apps/editor/src/agent/property-command.ts`, regenerating agent docs/resources.

## Context

- Upstream reference repository is checked out locally at `/Users/huzhifeng/workspace/analog-canvas` (HEAD `0ed3fc617`). Inspect the exact commits via:
  - `git -C /Users/huzhifeng/workspace/analog-canvas show b02d4184a -- apps/editor/src/canvas/editor-drafting-hit-targets.tsx apps/editor/src/features/drafting/ apps/editor/src/styles/editor-canvas-state.css`
  - `git -C /Users/huzhifeng/workspace/analog-canvas show ed85c4642`
  - `git -C /Users/huzhifeng/workspace/analog-canvas show 9100007ca`
- **Important adaptations to `auto-canvas` on `origin/main` (schema 78)**:
  - In `ed85c4642`, upstream references `drawingOrder` / `draftingIsBackground` (from schema 81/82, which lands in Wave 1 `T210` + Wave 2 `T214`). On `origin/main` (schema 78), `drawingOrder` does NOT exist yet — port the live ID allocation, live `getDocument()`/`getProject()` drag/move/copy reads, and single-Rect anchored-label mirroring cleanly WITHOUT referencing non-existent `drawingOrder` fields!
  - In `9100007ca`, `auto-canvas` does not have upstream's `docs/agent/distribution.generated.json` or Gallery references — use `auto-canvas`'s own generators (`pnpm agent-docs:generate` and `pnpm agent-api:artifacts` if needed) and verify `pnpm agent-docs:check` passes!
  - Check `apps/editor/src/app/App.tsx` carefully: `auto-canvas` has Silicon Notebook / auto-layout UI additions in `App.tsx` that upstream lacks — merge changes surgically rather than overwriting `App.tsx`.
  - Parallel Wave 1 lanes `T210` and `T211` run simultaneously on separate worktrees. Stay strictly within Owned Paths below so Wave 1 merges cleanly with zero conflicts.

## Scope

Owned paths (may be created, edited or deleted):

- `apps/editor/src/features/drafting/**`
- `apps/editor/src/canvas/editor-drafting-hit-targets.tsx`
- `apps/editor/src/styles/editor-canvas-state.css`
- `apps/editor/src/app/App.tsx`
- `apps/editor/src/app/editor-document-helpers.ts`
- `apps/editor/src/app/editor-document-helpers.test.ts`
- `apps/editor/src/features/clipboard/**`
- `apps/editor/src/features/text-editing/annotation-drag-controller.ts`
- `apps/editor/src/features/text-editing/annotation-drag-controller.test.ts`
- `apps/editor/src/features/selection/selection-transform-controller.ts`
- `apps/editor/src/features/selection/use-selection-interaction.ts`
- `apps/editor/src/features/properties/switch-control.ts`
- `apps/editor/src/features/properties/switch-control.test.ts`
- `apps/editor/src/features/properties/component-property-code.ts`
- `apps/editor/src/features/properties/component-property-code-editor.tsx`
- `apps/editor/src/features/properties/property-apply-plan.ts`
- `apps/editor/src/agent/property-command.ts`
- `apps/editor/src/agent/agent-property-parity.test.ts`
- `apps/editor/e2e/component-property-workflows.spec.ts`
- `packages/agent-adapter/src/**`
- `apps/mcp-server/src/**`
- `docs/agent/**`
- `docs/specs/editor-interaction.md`
- `fixtures/agent-api/**` (only if `pnpm agent-api:artifacts` updates them)

Out of scope (do not change):

- `packages/model/**`, `packages/project-protocol/**`, `packages/derived/**`, `packages/netlist/**`, `packages/edit-engine/**` (owned by `T210` / `T211`)
- `packages/exporters/**`, `packages/render-svg/**` (owned by `T211`)
- `packages/components/**`, `packages/symbols/**`, `packages/devices/**` (owned by Wave 2 `T213`)
- `docs/specs/netlist-export.md` (owned by `T210` — do not edit in `T212`)

## Steps

1. **Port polyline leg slide & `↻` rotate** (`b02d4184a` drafting part only):
   - Add `apps/editor/src/features/drafting/arrow-legs.ts`.
   - Update `drafting-manipulation.ts`, `drafting-manipulation.test.ts`, `editor-drafting-hit-targets.tsx`, and `editor-canvas-state.css`.
2. **Port box-label & drag/ID stability fixes** (`ed85c4642`, adapted to schema 78 without `drawingOrder`):
   - Update `editor-document-helpers.ts` & `.test.ts` for live occupied-ID allocation.
   - Update `drafting-drag-controller.ts` & `.test.ts`, `annotation-drag-controller.ts` & `.test.ts`, `use-selection-interaction.ts`, `selection-transform-controller.ts`, `clipboard.ts` & `.test.ts`, `paste-proposal.ts`, `rectangle-label.test.ts`, and `App.tsx` to read live committed document/project state and preserve anchored rectangle labels on mirror.
3. **Port switch `control` property & Agent `set-switch-control`** (`9100007ca`):
   - Add `apps/editor/src/features/properties/switch-control.ts` & `.test.ts`.
   - Wire into `component-property-code.ts`, `component-property-code-editor.tsx`, `property-apply-plan.ts`, `property-command.ts`, `App.tsx`, `packages/agent-adapter/src/authoring-{actions,command,helper}.ts`, and `apps/mcp-server/src/focused-tools.ts`.
   - Update `docs/agent/shared/authoring.md` and `docs/specs/editor-interaction.md` as appropriate, then run `pnpm agent-docs:generate` (and `pnpm agent-api:artifacts` if schema changed).
   - Add/update tests in `agent-property-parity.test.ts` and `component-property-workflows.spec.ts`.
4. **Run full Acceptance** below and verify everything passes cleanly (including `pnpm agent-docs:check` and `pnpm deadcode`).

## Acceptance

Run from the repository root; all must pass.

```bash
pnpm format:check                          # expected: exit 0
pnpm docs:check                            # expected: exit 0
pnpm agent-docs:check                      # expected: exit 0
pnpm typecheck                             # expected: exit 0
pnpm lint                                  # expected: exit 0
pnpm deadcode                              # expected: exit 0 (both knip and knip --production)
pnpm build                                 # expected: exit 0
pnpm test:local apps/editor packages/agent-adapter apps/mcp-server  # expected: all tests pass
pnpm test:local                            # expected: full local suite passes
```

Behavioral checks:

- Dragging a selected polyline's horizontal/vertical leg slides it cleanly and `↻` rotates the whole polyline in 15° steps (`drafting-manipulation.test.ts`).
- Live ID allocation prevents overwriting existing drafting/annotation/route IDs after reopen, and same-tick blur commits survive drags (`editor-document-helpers.test.ts`, `drafting-drag-controller.test.ts`, `annotation-drag-controller.test.ts`).
- A two-terminal switch or chopper edits its clock phase via `control` in Properties and `set-switch-control` via Agent, even when its label is hidden (`switch-control.test.ts`, `agent-property-parity.test.ts`).

## Notes for the implementer

- Do NOT touch `packages/model`, `packages/project-protocol`, `packages/derived`, `packages/netlist`, `packages/edit-engine`, `packages/exporters`, `packages/render-svg`, or `docs/specs/netlist-export.md`.
- Preserve all `auto-canvas`-specific code in `App.tsx` (Silicon Notebook header/menus, auto-layout toolbar/commands, etc.).
- Remember to run `pnpm format` before checking `pnpm format:check`.
