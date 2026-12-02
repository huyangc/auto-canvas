# Separate RC reading measures and preserve a matched branch

Baseline: PR #204 at `12da94a2`. The [replay bundle](rc-review.zip) contains the SPICE or project inputs, saved geometry, formal SVGs, hashes, metrics and commands. The review page uses a common scale within each triplet. Branch measurements are initially collapsed. Preferences can be changed or cleared.

## Reading the comparisons

A bend is a change of direction along the physically traceable connection between the two private RC pins. Spacing is the Manhattan distance between the two device origins in grid steps. A missing or ambiguous wire yields an unknown bend count. A facing contact counts as zero bends. Report the number of measurable traces and the number of eligible branches separately.

| Input and reference | Reliable side | Repaired side (bends, spacing in grids) | Whole drawing (crossings, bends) |
| --- | --- | --- | --- |
| Parallel RC netlist `passive0-01`, #204 → T221 | R2/C2 stays at (0, 4), same pin contact | R1/C1 (1, 9) → (0, 4) | (0, 2) → (0, 1) |
| Differential input netlist `diff4-0`, #204 → T221 | R1/C1 retains the same wire at (0, 8) | R2/C2 (0, 10) → (0, 8) | (1, 9) → (1, 8) |
| Authored amplifier: input → #204 → T221 | R1/C1 (0, 6) → (2, 22) → (0, 6) | R2/C2 (1, 6) → (2, 38) → (0, 6) | (17, 29) → (25, 24) → (14, 29) |

The first two netlists were constructed to exercise mixed branches; the baseline positions come from the actual editor-default planner. The source amplifier is a controlled variation of the 25-device benchmark: its already straight R1/C1 pair was moved left six grid steps and R2 was rotated, then the input was routed and saved. The new result preserves the first RC's two poses relative to M3, the inner trace, and all four persisted transistor groups. Compared with the authored input, the global bend count stays at 29 despite one fewer inner RC bend. Compared with the old redraw, there are five more bends and eleven fewer crossings.

Historical #203 → #204 measurements distinguish the two kinds of gains. On extended_23 each inner wire lost two bends, while center spacing fell from 24 and 36 to 6 grid steps. On extended_18 both routes already had zero bends; their spacing fell from 9 to 6. The unchanged #204 → T221 controls include these two circuits and the regulator extended_19. The supplied corpus contains no naturally occurring mixed pair in these earlier RC inputs.

## Validation

The standard suite passes with PostgreSQL (10,399 passed, seven skipped); focused layout, public editor, and gallery tests pass (1,414). The complete slow suite has 28 passes and one inherited failure. Both the parent and this branch draw 12 crossings on the LTC3452 editor case, against a ceiling of 11. The threshold is unchanged. The authored drawing regression tests the public default path and checks actual committed poses, final wire geometry and terminal equivalence.

For residual `twin0-02` and `probe1-0` the placement experiments examined 32 and 43 distinct nearby seats respectively. Keeping port poses fixed still left at least one wrong-direction wire departure on every tested seat. These trials explain the search boundary; they are not a proof that no better circuit drawing exists.
