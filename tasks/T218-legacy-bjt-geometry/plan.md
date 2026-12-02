# T218 — Preserve legacy Razavi BJT wire landings

- Branch: `codex/T218-legacy-bjt-geometry`
- Base: `main` at `340dc513`
- Status: approved
- Plan review: checked the original library and the file loader against the LTC3452 gallery drawing.

## Goal and scope

Opening and resaving LTC3452 must retain the drawn Q1 base wire. The built-in NPN and PNP shipped with longer leads through project schema 51. The next published writer used schema 53 and shortened all three leads. Only the original Razavi library lock and files without portable definitions establish which geometry to use.

## Steps

1. In `packages/project-protocol/src`, capture the historical BJT artwork through the existing portable-component mechanism when a complete capture is possible. Preserve existing definitions, custom libraries and unresolved legacy references.
2. Exercise the real gallery fixture through parse, geometry resolution, save and reopen. Cover PNP, intentional diagonals and the format boundary.
3. Update the compatibility contract in `docs/specs/project-file-format.md` and render the corrected drawing for inspection.

## Acceptance

```sh
pnpm exec vitest run packages/project-protocol/src
pnpm typecheck
git diff --check
```
