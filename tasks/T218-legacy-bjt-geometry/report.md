# T218 — Legacy BJT geometry verification

The unedited schema-40 LTC3452 fixture now resolves Q1.B at (210, 430). Its original manual legs continue to (210, 330) and (220, 330). The previous main render began at (220, 430). Compared SVGs before and after the fix and verified the same corrected points after serialization and reload.

- Project protocol suite passed with 296 tests across 53 files.
- All six gallery-redline files opened. Two used the historical BJT capture and both reopened after saving.
- Typecheck, protocol and SVG builds, lint, Markdown links and the diff whitespace check passed.

Legacy files with unresolved references keep their original library lookup. A file already resaved with the shortened artwork has no reliable evidence of the earlier geometry.
