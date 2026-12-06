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

## Round 2 — changes requested (PR #230 review)

Codex PR review on `299575f0`, status passed with two findings. Must fix:

1. **P2: a Cell Pin on a VCCS control net is left unplaced while the result reports complete.** The staged `Y` card carries only the VCCS's two drawn contacts, so a control net whose only drawn terminal is a Cell Pin has no host. `buildNativePlan` skips a formal port without hosts (`packages/netlist2schematic-bridge/src/native-plan.ts`, the `if (!choices?.length) continue;` in the port loop around line 591), and verification never checks it. Before T243 every connected device terminal was staged, so a connected port always had a host; this case is new. The control net is referenced only through `instance.netlist.control` on the VCCS, so the Cell Pin may be the net's only drawn terminal. Fix: when a formal port's net has no staged host and that net is referenced by any instance's netlist control (or otherwise carries an electrical connection that the staged netlist omits), refuse the layout with a clear bridge error, or place and verify that Cell Pin properly. Do not invent a VCCS contact. Keep the existing skip only for a port whose net has no other electrical connection at all, so baseline outputs stay byte-identical. (Lead correction 2026-12-06: an earlier wording of this item said to keep the skip for any port without other drawn terminals, which would keep the bug; the round was restarted.) Add a test that reproduces the review's case (imported VCCS with a resistive load and a control-input Cell Pin) and fails without the fix.
2. **P3: the vendor check passes when a file has a `local` override but no ledger.** In `scripts/netlist2schematic-vendor.mjs`, require `localChangesSha256` (and therefore `LOCAL_CHANGES.md`) whenever any file record has `local`. Update the vendor test that currently uses exactly the missing-ledger setup, and add a rejection test.

Then rerun the acceptance commands and the full gallery into `tmp/t243-after-r2`, and compare with `tmp/t243-baseline` and `tmp/t243-after`: no regressions against the baseline, byte-identical baseline-complete files, and list any T243 completion that now refuses because of fix 1.

Round 2 result — accepted. Diff: `profile.ts` refuses a layout when a formal port or interface marker sits on a net that needs a staged contact (a voltage-control reference, or a net with more than one terminal outside hidden bulk and supply nodes) but no staged card carries it; the vendor manifest now requires `localChangesSha256` when any file has a `local` record; tests cover both. Lead checks: `compare-corpus.mjs tmp/t243-baseline tmp/t243-after-r2` gives 465 complete, 4 drafts, 192 refused, 0 regressions and 820 byte-identical baseline files (`4fb59zv76m` became a draft, a known timing-sensitive case). Against round 1, only `m7jcwrpkex` changed bytes; the report shows all 661 profiles replay identically, so the change comes from the adaptive, time-dependent search, not from the fix.

## Round 3 — changes requested (PR #230 review round 2)

Codex PR review on `9f4ced34`, status passed with two findings. This is the task's last allowed round. Must fix:

1. **P2: a standalone power marker on a VCCS control net escapes the no-host check.** In `packages/netlist2schematic-bridge/src/profile.ts` (the staged-contact check after `netsRequiringContact`, around lines 547-559), the loop covers `profile.ports` and only markers with `m.interface`. When a VCCS control net's only drawn terminal is a standalone power marker (for example a `vdd-port`), the marker is skipped, the layout reports `complete: true`, and the marker stays unplaced. Fix: apply the same check to every standalone marker (power markers included) whose net is in `netsRequiringContact` and has no staged contact; refuse with a clear bridge error. Do not invent a VCCS contact. Markers on nets that a staged card does carry, and markers on nets outside `netsRequiringContact`, keep their current handling so baseline outputs stay byte-identical. Add a test reproducing the review's case (imported VCCS whose control net's only drawn terminal is a `vdd-port`) that fails without the fix.
2. **P3: vendor `--sync` leaves the ledger inconsistent.** In `scripts/netlist2schematic-vendor.mjs` (around lines 149-150 and the sync path), after the last local override is reconciled, `--sync` writes a manifest without `localChangesSha256` but leaves `LOCAL_CHANGES.md` on disk, so the next `--check` reports `Unexpected: LOCAL_CHANGES.md`. Fix: `--sync` keeps the ledger and its checksum together whenever `LOCAL_CHANGES.md` exists (record its current hash), so sync followed by check passes. Add a test: a sync with no remaining `local` records but a ledger on disk, followed by check, passes.

Then rerun the acceptance commands and the full gallery into `tmp/t243-after-r3`, and compare with `tmp/t243-baseline` and `tmp/t243-after-r2`: no regressions, byte-identical baseline-complete files, and list any completion that now refuses because of fix 1.

Round 3 result — accepted. Diff: the staged-contact check in `profile.ts` now covers every formal port and standalone marker, power markers included, and names the marker kind in the refusal; vendor `--sync` validates and records the checksum of a retained `LOCAL_CHANGES.md`; one regression test each, both failing on round 2 per the report. Lead checks: `pnpm engines:vendor:check` OK (6 recorded local changes); static checks pass; bridge and scripts tests 366 passed; slow bridge suite 23 passed; `pnpm test:local` 10669 passed, 7 skipped. `compare-corpus.mjs tmp/t243-baseline tmp/t243-after-r3`: 465 complete, 4 drafts, 192 refused, 0 regressions, 820 baseline files byte-identical. Against round 2, statuses are identical; only `p7mrh78gjj` changed bytes (adaptive search, same staged profile per the report).
