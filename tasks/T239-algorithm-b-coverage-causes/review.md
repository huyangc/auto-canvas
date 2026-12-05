# T239 review

## Round 1 — accepted

Reviewed: the uncommitted analysis on `task/T239-algorithm-b-coverage-causes`,
2026-12-05. Only `tasks/T239-algorithm-b-coverage-causes/` changed. No product
code changed.

Opus checked:

- `tmp/t239-adaptive/results.jsonl`: 661 rows, 328 valid, 1 editable_draft
  and 332 failed. This matches T232.
- `stats/causes.json` maps all 333 non-complete IDs. It holds derived
  statistics only: stage, cause, reason code and probe outcomes, with no
  drawings.
- The probe tallies were recounted from their `results.jsonl`: binding 74/191
  complete, formal 16 complete and 1 draft out of 36.

The prototype gains are per cohort. The report says so, and says that a
combined change needs a fresh full-gallery run.
