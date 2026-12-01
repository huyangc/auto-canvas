# T210 review

## Round 1

Reviewed Round 1 report and diff (`gpt-6.2-astra`, `STATUS: partial`). Core implementation is super clean: all 2,796 focused tests, typecheck, lint, deadcode, docs, and build pass on the first try.

### Must-fix (Round 2)

1. **`apps/editor/src/features/hierarchy/cell-interface-dialog.tsx` & `.test.tsx` (now in Owned Paths)**: Update `cell-interface-dialog.tsx` (our repo's equivalent of upstream `cell-properties-dialog.tsx`) for `#2085` (Port direction is no longer a conflict; keep `Mixed` display when declarations differ, drop direction-conflict error badge) and update `cell-interface-dialog.test.tsx:74` accordingly.
2. **`apps/editor/src/features/project-code/project-code.test.ts` & `packages/spice/src/import-reference.test.ts` (now in Owned Paths)**: Update both test files to match upstream schema-83 (`90ef3ddae`) compact Project JSON conventions so all 3 remaining test failures pass cleanly.
3. **`packages/project-protocol/tsconfig.json` (now in Owned Paths, optional)**: Include `src/file-format.json` if importing `file-format.json` directly is cleaner than duplicated constants (otherwise keeping the verified constants + contract test is fine too).
4. **`pnpm-lock.yaml` formatting**: Run `pnpm format` so `pnpm format:check` exits 0 (Prettier checks root `*.yaml`).

Re-run all acceptance commands (using `--maxWorkers=3` if full-suite DB concurrency hits 5s timeouts, and re-running any timed-out server test files to verify zero real failures) and write Round 2 in `report.md`.
