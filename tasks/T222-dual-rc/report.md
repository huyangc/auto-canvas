# Drawing both compensation branches on a fresh netlist

## Starting drawing

The source is the 25-device amplifier in `extended_23.cir`. The editor imports its raw SPICE with eight Cell Pins, selects netlist presentation, runs its normal layout search, applies the edits and reopens the saved Project. The repository fixture `compensated-amplifier.cir` has the same text after newline normalization. The regression imports that fixture under the original filename. The comparison uses the original input bytes.

On PR #205, R1/C1 and R2/C2 each have two turns between their inner pins. Their Manhattan center distances are 22 and 38 grid steps. The sheet has 21 crossings and 29 wire bends. No connection is missing. Neither branch is initially a short, straight reference.

All three ordinary trial placements on that drawing can route both inner wires straight at six grid steps, but all three worsen the existing netlist reflection score. Even the trial that reduces crossings to 16 fails that check. The baseline preserves its original drawing. The two resistors are associated with a different transistor stage from the capacitors. The netlist reflection pairs both parts across the two branches.

## Changes tested against previous successes

Trying reflected rows first also drew two six-grid RCs through the plain planner on extended_23, but raised whole-sheet bends from 27 to 31 and signal crossings from 9 to 11. Keeping only the first ordinary candidate also failed on the raw extended_18 control. Its first ordinary candidate has 16 crossings and is rejected. Its second candidate has 12 crossings and gives two straight six-grid branches. Replacing that second candidate left both at nine grid steps and raised whole-sheet bends from 21 to 23. The regression suite checks both entry points separately.

The selected policy evaluates the existing ordinary seats against the same netlist reflection score used on the finished drawing. If any available ordinary seat can preserve that score, it keeps the entire ordinary search order. Otherwise it can spend the same three trials on matched placements derived from the other devices' reflection axis. This distinguishes the raw extended_23 import from its plain-planner control and from extended_18, without relying on device names or adjusting global score weights. Distinct reflected seats can use all three available trials. Duplicate placements do not consume one of these slots. A focused test reaches the third clear row while preserving the two-trial prefix.

## Results and reproduction

| Editor measure | #205 | T222 |
| --- | --- | --- |
| R1/C1 inner-wire bends | 2 | 0 |
| R1/C1 center spacing (grid steps) | 22 | 6 |
| R2/C2 inner-wire bends | 2 | 0 |
| R2/C2 center spacing (grid steps) | 38 | 6 |
| Whole-sheet crossings / bends | 21 / 29 | 12 / 23 |
| Total wire length (canvas units) | 10,690 | 9,910 |

Only C1, C2, R1 and R2 changed pose. The other 29 instances, including the ports, and all four groups match the baseline. The editor's presented netlist and the reopened drawing have equivalent terminal connectivity. The outer connections still pass through a group of horizontal nets at the top of the amplifier. Straightening each inner wire addresses only part of the reading task.

The [comparison bundle](rc-review.zip) includes the original inputs, exact output Projects, SVGs, individual measurements, provenance and replay instructions. It covers 17 editor input names with 15 distinct contents. One is a constructed control with R2 changed from 1k to 2k and the original import filename preserved. The 16 editor outputs other than the original extended_23 are byte-identical to #205 in Project and SVG, including extended_18, the authored amplifier, StrongARM and LTC3452. A separate plain-planner control retained the same Project and SVG with 15 crossings and 27 bends. All automatically drawn outputs passed connectivity and routing safety checks. The supplied original LTC3452 drawing is also available in the gallery.

## Validation

The full database-backed standard suite passed 10,425 tests with seven skips. The opt-in slow suite passed 42 tests; its only failure is the same LTC3452 crossing count of 12 against a ceiling of 11, independently reproduced on clean #205. Typecheck, formatting, lint, deadcode, generated documentation and component checks, build and documentation links passed.
