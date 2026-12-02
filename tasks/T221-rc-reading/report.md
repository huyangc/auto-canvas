# Matched RC repair and independent reading measures

The [replay bundle](rc-review.zip) contains the exact inputs, persisted projects, full and cropped schematic drawings, source hashes and reproduction commands. Entries identify the planner mode and baseline. The current baseline is PR #204 at `12da94a2`. Each triplet uses a common scale. The bundle contains 18 comparisons and 35 saved scenes; repeated source files are identified as aliases.

## Editor results

The editor sends a fresh netlist to its layout worker with `presentation: "netlist"`. It sends an already routed drawing without that option. In both cases the worker chooses its default search budget. The comparisons below measure the finished, saved geometry. The metric counts direction changes along the unique physical path between the two inner RC pins. Spacing is the Manhattan distance between device origins in grid steps. Facing pins sharing a confirmed contact measure zero bends even if a wire leaves that point and returns through a different coincident endpoint ID. A dead-end spur or a loop returning to the same confirmed physical junction does not change the observed path, including when imported junction IDs differ. Missing or ambiguous paths have an unknown bend count.

| Input | Protected branch | Repaired branch (bends, spacing in grids) | Whole drawing (crossings, bends) |
| --- | --- | --- | --- |
| Cross-output RC, `twin0-02.cir`, editor #204 → T221 | R2/C2 stays at (0, 7), with its inner wire and output port pose intact | R1/C1 (1, 19) → (0, 4) | (0, 6) → (0, 5); total wire length 1550 → 1330 |
| Parallel RC, `passive0-01.cir` (same circuit as `bent-parallel-rc.cir`), editor #204 → T221 | R2/C2 retains the (0, 4) contact | R1/C1 (1, 9) → (0, 4) | (0, 2) → (0, 1) |
| Differential input, `diff4-0.cir`, editor #204 → T221 | R1/C1 stays at (0, 7) | R2/C2 (0, 9) → (0, 7) | (2, 1) → (2, 1); wire length 1270 → 1210 |
| Authored amplifier: input → #204 redraw → T221 | R1/C1 (0, 6) → (2, 22) → (0, 6) | R2/C2 (1, 6) → (2, 38) → (0, 6) | (17, 29) → (25, 24) → (14, 29) |

The amplifier is a controlled edit of the 25-device `extended_23` benchmark, with 33 instances including ports. The input was constructed by shifting its readable R1/C1 six grids left, rotating R2, then routing and saving the drawing. Only R2's pose changes from that input in the T221 drawing. The other 32 instance poses, R1/C1 inner wire and all four persisted transistor groups survive. The whole drawing has five more bends and eleven fewer crossings than the #204 redraw. The input and T221 each have two terminal-departure observations, while the #204 redraw has zero.

The cross-output pair also comes from a constructed circuit. Bringing R1 and C1 into contact and extending the output wire's first elbow by one grid step keeps the opposite branch readable without moving the port. In the cropped drawing R1 now lies close to the I2 label. The spacing and wire-turn measures capture improvements to the branch, while the full drawing makes this remaining label crowding visible.

The single-sided output capacitor (`p-load`) and tail-resistor (`tail-resistor`) inputs were selected from 14 constructed variants using #204 results in **plain planner mode** before examining candidate outcomes. In the editor worker the first keeps both straight connections at four and six grids. On the tail-resistor case R1/C1 grows from six to seven grids; its peer stays at seven. Both inner wires still have zero bends, whole-drawing crossings and bends stay at two and four, and wire length falls from 1650 to 1630. This is a spacing regression on one branch. The unmodified extended_23 netlist has no pre-existing good side in the worker: #203, #204 and T221 all return two bends per branch at 22 and 38 grids. Its controlled authored variant exercises a different starting state.

## Scope of the comparisons

In the plain planner, the same cross-output case has one crossing in both versions and total wire length drops from 1300 to 1080. Earlier comparisons that called this mode the default editor path were incorrect. The archived comparisons identify this mode explicitly. One old scratch directory also contained an experimental placement source. The final baseline was rebuilt from a clean Git archive. Identical SPICE inputs under project and gallery filenames produce identical geometry and count as one circuit. The plain #203 → #204 measurements on extended_23 saw two bends removed per RC, at center spacings of 24 and 36 grids reduced to six. On extended_18 both inner wires already had zero bends, and spacing fell from nine grids to six. Import filenames, planner modes and reference revisions must agree within a comparison.

Placement trials examined 32 and 43 distinct nearby seats on the plain cross-output and probe1-0 cases. A clear one-grid terminal approach produced the cross-output improvement. Correcting a departure on probe1-0 still regressed symmetry, so the planner kept the previous drawing. Outside an R145 stage, a unique matched peer may move onto its partner's row. Within an R145 stage both partners keep their original vertical offset. An authored redraw moving a protected RC must verify the same translation against all surrounding devices outside the RCs still to repair.

## Validation

The standard suite passes with PostgreSQL (10,424 passed, seven skipped). Each accepted drawing is checked for missing or floating connections and unsafe routing. In the fresh-netlist mode the editor may replace a power port with a supply symbol. The comparison checks the allowed R165 presentation change and then verifies terminal equivalence between the presented input and the reopened drawing. The slow suite has 40 passes and one inherited LTC3452 failure: this branch and #204 produce 12 crossings against a ceiling of 11. The threshold remains in place. Review regressions cover deadline expiry, locked routes and annotations, whole-page translation, fractional collinear segments, open stubs, and actual editor invocation. The editor-mode regressions apply the layout transaction and reopen the saved project.

Additional regressions apply the actual authored repair with R2 spelled `1000` instead of `1k`, reject newly intersecting same-Net branches inside a port approach, and leave an ordinary candidate available for an unrelated third RC within the four mixed trials across candidate regeneration. Tests also exercise opposed polarized capacitor terminals and diagonal wire continuations in both the normalized drawing and the underlying edit.

A controlled fully routed four-device drawing demonstrates a bend-only improvement. Both RC centers stay seven grids apart. The default planner retains all four placements and the first straight wire, while changing the other inner path from two bends to zero.

The same in-place repair succeeds with seven grids on the left and six on the right. The planner first tries the existing short facing gap. A separate compensation-stage regression verifies that resistor and capacitor pairings found in different stages require an independently confirmed netlist reflection.

Both authored and global placement stages now spend from one request budget. A four-RC editor fixture uses two of four mixed trials on its authored positions and starts the global retry with two remaining. Fault-injection regressions exercise the public delivery boundary for planner errors, invalid transactions, floating connections, changed terminal partitions, unsafe wires, valid redraws and explicit ownership refusals.

Each matched proposal moves at most one poor branch. In a two-family regression, a resistor obstructs the first family and the second still improves, taking the combined alignment from two of four branches to three of four. Subsequent proposals preserve the newly repaired branch. A separate translated-redraw regression rejects rotation of an unrelated port or mirroring of a tail transistor.

On the hosted Linux runner, the default-worker cross-output regression took 47.5 seconds in the full suite. Its hang guard uses the 90-second allowance of the adjacent editor integration tests. The editor still uses its standard planning budget and all geometry assertions run in CI.
