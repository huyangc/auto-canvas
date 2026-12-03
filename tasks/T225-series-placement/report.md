# Reading the signal-to-rail branch and the differential input stage

The baseline is PR #208 at `13db7f63`. Open the [offline comparison](drawing-review.zip) for the human references, #208 and new drawings, traced paths, inputs, rendered projects and replay scripts. Each editor result was saved, reopened, checked against its input terminal partition and rendered again. All distances below are in drawing grids.

## LTC3452

The native project contains the free-text note VBG. M3.S, R7.1 and R5.1 identify the corresponding electrical node. The placement proposal uses the actual signal hosts and a physical supply marker. It places the two resistors on one column and routes their three incident nets. The previous proposal, all other device positions and all unrelated route geometry remain available. Candidate selection measures the entire connection to the rail marker through any intermediate taps.

| Reading                                       | Human project |    #208 | New editor |
| --------------------------------------------- | ------------: | ------: | ---------: |
| M3.S to R5.1, length / turns                  |        28 / 1 |  22 / 3 |     15 / 1 |
| R5.2 to R6.1, length / turns                  |         4 / 0 |  14 / 0 |      1 / 0 |
| R6.2 to ground symbol, length / turns         |        29 / 1 |  37 / 2 |      7 / 1 |
| R5 / R6 center spacing, horizontal × vertical |         0 × 8 |  14 × 0 |      0 × 5 |
| Minimum positive parallel wire gap            |             3 |       1 |          1 |
| Overlap of wires less than two grids apart    |             0 |      54 |         40 |
| Whole sheet, crossings / turns                |        2 / 12 | 12 / 28 |    10 / 25 |
| Total wire length                             |           318 |     489 |        469 |

The human reference arranges the MOS bank above the bipolar branches. Its saved native project superimposes M4/M5 and M6/M7, which affects both its footprint and its geometry measurements. The automatic drawing still spreads the current-mirror and bipolar groups across the sheet. The local improvement leaves ten crossings and forty grids of close parallel wires.

## Differential input

Both input branches have a scalar port, a private series RC, a gate, same-side resistive feedback and a shared tail current source. The proposal keeps the input order and uses gate and source pin positions to arrange the two columns. Existing space around the input pair, feedback connectivity and pin exits determine whether it is applicable. A changed geometry must retain each intended terminal connection, private RC path and visible caption.

| Reading                                    |    #208 | New editor |
| ------------------------------------------ | ------: | ---------: |
| R1 to M1.G, length / turns                 |  11 / 1 |      3 / 0 |
| R2 to M2.G, length / turns                 |  10 / 0 |      3 / 0 |
| M1.S and M2.S to tail source, each         |  18 / 1 |      8 / 1 |
| Vin1 and Vin2 to their capacitors, each    |   1 / 0 |      1 / 0 |
| R/C center spacing, left and right         |   6 / 6 |      6 / 6 |
| Input pair center spacing                  |      26 |         12 |
| Minimum positive parallel wire gap         |       1 |          1 |
| Overlap of wires less than two grids apart |     100 |         49 |
| Whole sheet, crossings / turns             | 12 / 17 |      7 / 9 |
| Total wire length                          |     533 |        480 |

The textbook circuit is a raster reference. Its upstream CAD and the historical input differ in gate naming and in connections at the capacitors’ external terminals. Its drawing is shown in the gallery. The geometric measurements in this table use the two native editor outputs.

## Regression coverage

Of 17 editor input names (15 distinct inputs), only LTC3452 and extended_18 changed. The other 15 saved projects and their SVGs match #208 byte for byte, including extended_23, cross-output-rc and StrongARM. All 17 reopened drawings preserved connectivity with zero missing connections, floating pins or unsafe geometry. An independent plain-planner run on extended_23 also retained the previous drawing.

## Generalization checks

Changing the input-port and private net names, reversing the netlist instance order and swapping several passive terminal orders in the differential-input example changed crossings / turns from 14 / 21 to 7 / 9. The saved drawings of four independent controls matched #208 exactly. These cover the renumbered and reordered native LTC project, a source follower, a resistor chain with a third terminal on its midpoint, and a feedback source with a control input at the resistor junction. Renumbering the native project changed its incumbent layout, and this proposal did not improve that incumbent. The controlled-source input was copied from the neighboring netlist2schematic repository's search_feedback.cir. The archive includes the control inputs and their measured results.

The rail proposal currently covers a two-resistor chain with a private midpoint, a unique physical marker and an appropriately facing signal host. The differential proposal requires two matched RCs, outward-facing gates, same-side feedback and a centered tail source. Both proposals currently search drawings with up to 40 instances including interface markers. Selecting relative positions for several connected transistor groups together remains open.

## Verification

The PostgreSQL-backed regular suite passed 10,502 tests with seven skips. The full slow search suite passed all 45 tests, including the existing LTC3452 editor crossing limit. Typecheck, production build, lint, dead-code analysis, formatting, documentation links, generated agent documents and the component library checks passed. The catalog check validated 166 components. The two new matchers have focused positive, polarity/terminal-order and ambiguous-topology cases. A label clearance test checks whether the same caption has acquired a new obstruction after its old obstruction disappears.

## Independent review follow-up

A compact vertical resistor pair may still have long outer leads. The planner now evaluates a translation of that pair, skips its existing pose and accepts a relocation only when all three actual paths are preserved or shortened and at least one gets shorter. An added regression starts with a straight one-grid midpoint twenty grids away from the rail and signal column.

The differential matcher now groups eligible branches by their actual common source and looks for a unique complete input stage. In tests an unrelated private RC retains its pose, and a third competing branch on the same tail disqualifies the match. Both the rail and differential stages preserve the minimum positive conductor gap and the weighted spacing shortfall alongside the total close parallel length. A five-grid gap narrowing to two grids now fails the acceptance check even when both drawings have zero overlap below two grids.

The differential input also requires distinct drain and feedback nets on the two sides. A bias marker may turn only if it exclusively drives the matched folded pair or its matched rail-fed loads at the input drains. In the historical drawing Vb4 owns the two load gates. A gate port on an independent circuit keeps its pose. Each of the three baseline paths on a resistor column must also have measurable physical wire geometry. Missing paths and dashed representations disqualify that proposal.

Each differential side now has to show an actual axial straight wire or a legal direct pin contact on its own private RC midpoint after routing. The mirrored control has a five-grid unbent private wire on each side. A separate four-grid preference used to evaluate device proximity would have rejected these correct traces. The candidate verifies the physical path and compares device spacing independently. Publishing a two-resistor midpoint through a net name or cell interface disqualifies it from the private-column proposal, even if the view contains only those two pins.

An absent minimum wire gap means that the drawing contains no overlap between parallel projections on different nets. It can acquire a well-separated pair, while a newly crowded run is still rejected. Minimum gaps are compared when both are measurable. The label clearance guard conservatively identifies an obstacle by its object identity. Replacing a wire under a previously obstructed caption can therefore retain the incumbent even when the wire stayed on the same track. Identifying unchanged conductor ink across route replacements remains a follow-up.

Differential ownership is evaluated on the logical electrical node. A stage that spans multiple name-joined base-net fragments cannot use one fragment's local terminal count as proof of separate feedback paths or exclusive port ownership. The final trace checks still follow physical wires on the sheet.
