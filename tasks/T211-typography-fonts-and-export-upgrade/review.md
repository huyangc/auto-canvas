# T211 review

## Round 1

Reviewed Round 1 report and diff (`gpt-6.2-sol`, `STATUS: partial`). Overall quality is strong: Greek fonts, shared vector overbar geometry, SVG subset font embedding, CJK PDF export, goldens, typecheck, lint, deadcode, build, and tests are all clean.

### Must-fix (Round 2)

1. **`packages/render-svg/src/render.ts` (added to Owned Paths)**: Complete vector overbar wiring for route markers, power labels, voltage markers, and generic annotations matching upstream `b84c65301` (`renderAnnotationText` with `{ x, y, alignment, color }` + `decoratedWith` helper). Update any affected render/annotation tests and re-verify `visual-golden --check` & `export-golden --check`.
2. **`pnpm-lock.yaml` formatting**: Run `pnpm format` (Prettier formats root `*.yaml`, including `pnpm-lock.yaml` modified by the pre-install commit) so `pnpm format:check` exits 0.

Re-run acceptance commands (`pnpm format:check`, `pnpm docs:check`, `pnpm typecheck`, `pnpm lint`, `pnpm deadcode`, `pnpm build`, targeted vitest + `pnpm test:local --maxWorkers 3`) and update `report.md` for round 2.
