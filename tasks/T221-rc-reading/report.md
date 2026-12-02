# Separate RC reading measures and preserve a matched branch

Baseline: PR #204 at `12da94a2`. The [replay bundle](rc-review.zip) contains the SPICE or project inputs, saved geometry, formal SVGs, hashes, metrics and commands. The review page uses a common scale within each triplet. Branch measurements are initially collapsed. Preferences can be changed or cleared.

## Reading the comparisons

A bend is a change of direction along the physically traceable connection between the two private RC pins. Spacing is the Manhattan distance between the two device origins in grid steps. A missing or ambiguous wire yields an unknown bend count. A facing contact counts as zero bends. Report the number of measurable traces and the number of eligible branches separately.

| Input and reference | Reliable side | Repaired side (bends, spacing in grids) | Whole drawing (crossings, bends) |
| --- | --- | --- | --- |
| Parallel RC netlist `passive0-01`, #204 → T221 | R2/C2 stays at (0, 4), same pin contact | R1/C1 (1, 9) → (0, 4) | (0, 2) → (0, 1) |
| Differential input netlist `diff4-0`, #204 → T221 | R1/C1 retains the same wire at (0, 8) | R2/C2 (0, 10) → (0, 8) | (1, 9) → (1, 8) |
| Cross-output RC netlist `twin0-02`, #204 → T221 | R2/C2 retains its wire at (0, 7), output port retains its pose | R1/C1 (1, 19) → (0, 4) | (1, 6) → (1, 5) |
| Authored amplifier: input → #204 → T221 | R1/C1 (0, 6) → (2, 22) → (0, 6) | R2/C2 (1, 6) → (2, 38) → (0, 6) | (17, 29) → (25, 24) → (14, 29) |

The three netlists were constructed to exercise mixed branches; the baseline positions come from the actual editor-default planner. The source amplifier is a controlled variation of the 25-device benchmark: its already straight R1/C1 pair was moved left six grid steps and R2 was rotated, then the input was routed and saved. The new result preserves the first RC's two poses relative to M3, the inner trace, and all four persisted transistor groups. Compared with the authored input, the global bend count stays at 29 despite one fewer inner RC bend. Compared with the old redraw, there are five more bends and eleven fewer crossings.

Historical #203 → #204 measurements distinguish the two kinds of gains. On extended_23 each inner wire lost two bends, while center spacing fell from 24 and 36 to 6 grid steps. On extended_18 both routes already had zero bends; their spacing fell from 9 to 6. The unchanged #204 → T221 controls include these two circuits and the regulator extended_19. The supplied corpus contains no naturally occurring mixed pair in these earlier RC inputs.

## Validation

The standard suite passes with PostgreSQL (10,407 passed, seven skipped), including the new default-editor and fractional-coordinate regressions. The complete slow suite has 32 passes and one inherited failure. Both the parent and this branch draw 12 crossings on the LTC3452 editor case, against a ceiling of 11. The threshold is unchanged. The authored drawing regression tests the public default path and checks actual committed poses, final wire geometry and terminal equivalence.

On `twin0-02` and `probe1-0` the placement experiments examined 32 and 43 distinct nearby seats, respectively. Moving components alone left a wrong-direction terminal departure. On the cross-output case an open corridor beyond the original output port let the planner extend the first elbow by one grid step. The saved drawing retains the port pose and the good RC wire, and total wire length drops from 1300 to 1080. On `probe1-0` correcting the departure still worsened symmetry, so the old drawing remains.

Two holdouts were selected from variations of the cross-output circuit solely by inspecting the #204 baseline, before testing the candidate. With an additional positive-side output load (`p-load`), one RC still has one bend and spans 18 grids, while its peer has zero bends and spans eight. With the tail resistor (`tail-resistor`), the corresponding readings are two bends at eight grids and zero at seven. Both saved drawings match #204. The first retains one pre-existing terminal-departure observation. These cases bound the demonstrated improvement to the observed layouts.

The first independent review identified a deadline that could discard a protected authored branch and a fractional-coordinate collinear subdivision that could add a phantom bend. The updated tests cover both, including a real small deviation and a collinear reversal. A second review reproduced suppression of the normal R2 lock diagnostic on an authored RC drawing. The local pass now shares the planner’s lock check. The regression covers locked legs and route labels under both ordinary and exhausted search budgets.

For uniquely matched RCs outside an R145 stage, aligning a poor member to its peer’s row is intentional. R145 pairs still retain their exact vertical offset. A translated authored fallback must keep all surrounding placed devices at the same relative positions; moving just the RC and its hosts does not establish a page translation.
