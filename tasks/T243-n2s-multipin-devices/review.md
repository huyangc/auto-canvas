# T243 review

## Round 1 — accepted

Reviewed: the uncommitted round-1 diff on `task/T243-n2s-multipin-devices` against `05661d0b` (plan on `48be32c5`), 2026-12-06. Codex gpt-6.2-astra ran the round.

Every changed path is in the owned paths. `plan.md` is unchanged.

Lead checks:

- Acceptance rerun: `pnpm engines:vendor:check` (594 files, 6 recorded local changes); format, docs, lint, deadcode and typecheck; bridge and scripts tests 359 passed; slow bridge suite 23 passed; the engine's Python tests OK; `pnpm test:local` 10662 passed, 7 skipped.
- Independent gallery comparison (`compare-corpus.mjs tmp/t243-baseline tmp/t243-after`): 410 → 465 complete, 2 → 3 drafts, 249 → 193 refused; 0 regressions; all 820 published files of the baseline-complete cases byte-identical; `8pvqfhsxqr` is a new draft.
- Diff read:
  - Engine: a private `Y` card parsed into a `MULTIPIN` family; its nodes feed `terminal_nets`, placement `_terminals`, recognition and layout evidence; two-contact footprints use the passive attachment rule, larger ones anchor on their first signal net. Existing families are untouched, consistent with the byte-identical gallery.
  - Bridge: `footprintDevice` keys each footprint by symbol id, visible pin geometry and view box, and uses positional `P1…Pn` tokens mapped back through `nativePinNames`. Only switches, explicit subcircuit bindings that do not match a primitive interface, two-pin VCCS, inductor symbols with more than two contacts and unbound non-op-amp descriptors take the path; every connected pin must be drawn.
  - Vendor: per-file `local` hashes with a task label, a hash for `LOCAL_CHANGES.md`, and sync conflicts naming the task.
- Changed tests: two older refusal tests now expect the footprint path for an explicit subcircuit-bound amplifier and check the narrower refusal (connected pins absent from the drawing). This follows the approved scope; no test was weakened.

Visual check of the rendered samples (`tmp/t243-visual/index.html`): the new devices are placed and verified, but layout quality is below A's on the switch network `886ww2h9yh` (crossings, long detours, labels close to symbols). Layout quality of multi-pin footprints is a follow-up, not a defect of this task's goal.
