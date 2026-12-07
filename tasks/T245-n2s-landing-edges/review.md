# T245 review

## Round 1 — accepted

Reviewed: the uncommitted round-1 diff on `task/T245-n2s-landing-edges` against `0903715a` (plan on `3f7a4765`), 2026-12-07. Codex gpt-6.2-astra ran the round.

Every changed path is in the owned paths. `plan.md` is unchanged. The vendored engine is unchanged.

Lead checks:

- Acceptance rerun: `pnpm engines:vendor:check` OK (46 recorded local changes, unchanged); format, docs, lint, deadcode and typecheck pass; bridge and scripts tests 395 passed; slow bridge suite 25 passed (a first run under load failed the timing-sensitive "25 RC Cells" budget test, which passed alone twice and in a full rerun; it varied the same way during T244); `pnpm engines:n2s:test` known failures only; `pnpm test:local` 10698 passed, 7 skipped.
- Independent gallery comparison: `compare-corpus.mjs tmp/t245-baseline tmp/t245-after` gives 475 complete in both, drafts 3 → 4, refused 183 → 182; 0 regressions; 948 of 950 baseline-complete files byte-identical (the exception is `p7mrh78gjj`, known adaptive-search variance, cross-applied both ways in the report); `4fb59zv76m` became a draft (known variance).
- Diff read:
  - `native-plan.ts`: a formal supply port's landing is resolved for its rotation on a one-unit grid, and both the engine anchor and the resulting origin join the final grid's gcd, so the landing cannot move when the grid is refined.
  - `native-routes.ts`: with no trunk, an authored body at the shared landing becomes the endpoint of the other contact's escape; a default-bound MOS peer gets a contact-anchored junction so its binding stays default.
  - `profile.ts`: staged primitives combine the variant's base and additional primitives and drop hidden parts; footprint keys include a non-default variant id; family resources include primitives in their digest (first geometry still keeps the family name).
- Changed test fixtures: the two MOS `profile.json` goldens now carry the textbook variant's actual artwork; their geometry and native-output goldens are unchanged, and the report's replay of all 478 baseline wire plans reproduces all 956 published files byte for byte.
- New tests reproduce each finding and fail on `3f7a4765` per the report.
