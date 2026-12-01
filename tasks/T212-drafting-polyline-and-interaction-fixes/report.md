# T212 report — round 1

## Summary

Selected polylines support horizontal and vertical leg sliding and 15° rotation
from the ↻ handle. Drafting and annotation drags preserve committed text and
skip deleted objects. ID allocation checks occupied IDs in the live Document
or Project, and mirroring a rectangle carries its unlocked anchored text.
Properties and Agent `set-switch-control` edit the same clock phase for
two-terminal switches and choppers, including hidden labels.

## Steps

| Step | Status | Notes |
| --- | --- | --- |
| 1 | done | Added leg hit targets and a whole-polyline rotate handle. Covered horizontal sliding, the shared vertex of a closed polyline, curved-leg rejection and stepped rotation. |
| 2 | done | Updated ID allocators, drafting and annotation drags, selection movement, clipboard capture and placement, and rectangle label mirroring. Tested reopen collisions, same-tick blur, deletion and mirroring through editor transactions. |
| 3 | done | Added the Properties field, shared edit planner, Agent action and MCP exposure. Updated the specs and regenerated Agent documentation, resources and API fixtures. |
| 4 | done | Ran every acceptance command and checked the diff against the owned paths. |

## Review findings addressed

No review record was present for round 1.

## Acceptance results

The tests used Node 26.7.0 and pnpm 11.16.0. Integration and browser runs used
lane 3 (`auto_canvas_test_3`, editor port 4373 and API port 4331).

```text
pnpm format → 0
pnpm format:check → 0, all matched files use Prettier code style
pnpm docs:check → 0, validated Markdown links in 73 files
pnpm agent-docs:check → 0, six generated outputs current and eight tests passed
pnpm typecheck → 0
pnpm lint → 0, zero errors and 4,361 warnings
pnpm deadcode → 0, both Knip modes passed with one tag hint
pnpm build → 0, Vite reported the chunk-size warning
pnpm test:local apps/editor packages/agent-adapter apps/mcp-server → 0, 3,676 passed and one skipped
pnpm test:local → 0, 9,316 passed and six skipped
node scripts/agent-api-artifacts.mjs --check → 0, three artifacts validated
git diff --check → 0
```

Four focused Playwright workflows passed. They covered hidden switch phase
editing, rectangle label entry, arrow endpoint styles, and polyline vertex
and bounds handles. A temporary Chrome test also dragged a straight leg by
its stroke and verified a 31° pointer turn committed a 30° whole-path rotation.

The first focused suite run exited 1 with an unhandled
`ChunkLoadError: RNL import could not load` from
`editor-file-commands.test.ts:762`. All its test assertions passed. The file
passed on its own, and the focused and full suites both passed on the final
code.

## Investigation results

The schema-78 port excludes upstream dependencies on `drawingOrder`,
`draftingIsBackground` and `instanceGroups`. The upstream clipboard planner
hunks operate on drawing order. The existing clipboard payload and paste
planner work at schema 78, so the live-state change is at the capture and
placement call sites. The Agent generator in this checkout produces
`docs/agent/distribution.generated.json` and reads the API request fixture.
Refreshing the API fixtures before generating the docs resolves the registry
hashes.

## Deviations and open questions

The Agent action accepts `{target, control}` and uses a dedicated
`switchControl` field on the underlying `set-properties` command. This makes
`null` reset a switch phase while preserving the separate controlled-source
command. The API generator also picked up the existing base-path patterns in the
response fixtures. The Project schema remains at 78.
